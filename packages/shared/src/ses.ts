import { AwsClient } from "aws4fetch";

import { log } from "./log";
import { projectEmailProviders } from "./project-email";

/**
 * Amazon SES's API (docs/plan.md, Support inbox, item 11, and Email providers, EP13): projects' email, sent under
 * their tenants, and teams' own domains. On where
 * `PROJECT_EMAIL_PROVIDERS` lists `ses` (its settings are checked at startup, `assertProjectEmailSettings`);
 * `SES_API_URL` points tests at the SES fake (`@tuti/testkit`). Projects' email reaches it through `emailProvider`
 * (@tuti/jobs), never by asking here whether SES is on.
 */

export type Ses = {
  /** The configuration set every support email names (its events go to SES_EVENTS_TOPIC_ARN). */
  configurationSet: string;
  /** The ARNs of an identity (a domain verified in SES) and of the configuration set, for tenants. */
  identityArn(domain: string): string;
  configurationSetArn: string;
  /**
   * A tenant (docs/plan.md, Email providers, EP4): a project's own, which its own domains send under
   * (`<configuration set>_<project id>`), or with null the one every project's mail from the default address shares
   * (`<configuration set>_shared`). Named after the configuration set too, so two servers on one SES account keep apart;
   * the `_` is a name no release before gave, so a tenant one made is never sent under as it is.
   */
  tenant(projectId: string | null): string;
  /**
   * The tenant releases before EP4 gave each project (`<configuration set>-<project id>`, suppressing complaints too):
   * never sent under, only taken off a domain it may still hold, and deleted by hand (docs/support-email.md).
   */
  earlierTenant(projectId: string): string;
  /**
   * Creates a tenant (nothing if it's there), with its own suppression list of hard bounces alone: Tuti keeps
   * complaints itself, per project (`email_block`), so one project's complaint never stops another's mail.
   */
  createTenant(name: string): Promise<void>;
  /** Lets a tenant's mail use a resource (SES refuses mail naming a tenant that a resource it uses isn't associated with). */
  associate(tenant: string, resourceArn: string): Promise<void>;
  /** Undoes that (nothing if it isn't): SES won't delete an identity a tenant still uses. */
  dissociate(tenant: string, resourceArn: string): Promise<void>;
  /**
   * Adds a team's domain (its mail naming the configuration set), tagged with the project it's for: signed with the
   * server's own key under `key.selector` where it's given (DKIM of one's own, EP3), else Easy DKIM's three records;
   * null if SES already has it (see `identity` for whose it is).
   */
  addDomain(domain: string, projectId: string, key?: { selector: string; privateKey: string }): Promise<{ tokens: string[] } | null>;
  /**
   * A domain SES has: whether it may send (its DKIM records found), its DKIM tokens (a key of one's own: its selector),
   * the project it was added for, and its MAIL FROM domain (null: SES's own).
   */
  identity(domain: string): Promise<{ verified: boolean; failed: boolean; tokens: string[]; projectId: string | null; mailFrom: string | null; mailFromFailed: boolean } | null>;
  /** Has a domain's mail go out with `mailFrom` as its return path (MAIL FROM), and SES's own while its MX isn't found. */
  setMailFrom(domain: string, mailFrom: string): Promise<void>;
  /** Replaces the key a domain signs with (a key of one's own): SES checks the domain again, unverified till it finds the key's record. */
  setDkimKey(domain: string, key: { selector: string; privateKey: string }): Promise<void>;
  /** Removes a domain (nothing if SES doesn't have it). */
  removeDomain(domain: string): Promise<void>;
  /**
   * Sends a composed email (`SendEmail`, its raw message) to `to` under `tenant`, naming the configuration set and with
   * `tags` (they come back on its events): SES's id for it, which it sends it with as its Message-ID (`sesMessageId`).
   * Fails if SES refuses it, a tenant it doesn't have included.
   */
  sendEmail(raw: Buffer, to: string[], tenant: string, tags: Record<string, string>): Promise<string>;
  /**
   * The account's sending limits (`GetAccount`'s `SendQuota`): emails a second, and in any 24 hours (-1: no limit); and
   * SES's own count of those it sent in the last 24 hours (null: not in its answer).
   */
  sendQuota(): Promise<{ maxSendRate: number; max24HourSend: number; sentLast24Hours: number | null }>;
  /**
   * The account the keys are of and the region, as `ses/<account>/<region>`: STS's `GetCallerIdentity`, which any key
   * may call (no grant needed). The sending limits keep each account's count apart (EP14).
   */
  account(): Promise<string>;
};

/** The tag naming the project an identity was added for. */
const PROJECT_TAG = "tuti-project";
/** The most an SES call (with its retries) may take. */
const SES_TIMEOUT_MS = 20_000;
/** A send may take longer, by its size: its body uploaded at this many bytes a millisecond (100 KB a second) at the slowest. */
const SEND_BYTES_PER_MS = 100;

/** The SES API, or null on a server that doesn't list it. */
export function ses(): Ses | null {
  const env = process.env;
  if (!projectEmailProviders().includes("ses")) {
    return null;
  }
  const region = env.SES_REGION!;
  // The topic's ARN names the account (arn:aws:sns:<region>:<account>:<name>): the same one as SES's.
  const account = env.SES_EVENTS_TOPIC_ARN!.split(":")[4];
  const client = new AwsClient({ accessKeyId: env.SES_ACCESS_KEY_ID!, secretAccessKey: env.SES_SECRET_ACCESS_KEY!, service: "ses", region, retries: 3 });
  const sts = new AwsClient({ accessKeyId: env.SES_ACCESS_KEY_ID!, secretAccessKey: env.SES_SECRET_ACCESS_KEY!, service: "sts", region });
  const base = (env.SES_API_URL || `https://email.${region}.amazonaws.com`).replace(/\/$/, "");
  const arn = (resource: string) => `arn:aws:ses:${region}:${account}:${resource}`;

  /**
   * Calls SESv2: its answer, or "exists" or "missing" when SES says it already has it or doesn't. `send`: an email, whose
   * deadline grows with its size, and which a 5xx doesn't send again (SES may have taken it; a 429 it didn't).
   */
  const call = async (method: string, path: string, body?: unknown, send = false): Promise<Record<string, unknown> | "exists" | "missing"> => {
    const json = body === undefined ? undefined : JSON.stringify(body);
    // One deadline for the call and its retries: a stalled request ends rather than holding a send (and its lock).
    const signal = AbortSignal.timeout(SES_TIMEOUT_MS + (send ? Math.ceil(Buffer.byteLength(json ?? "") / SEND_BYTES_PER_MS) : 0));
    let response: Response;
    // The client's retries (5xx and 429), by hand: its `fetch` puts the deadline only inside the signed Request, which
    // follows it through a weak reference, so a garbage collection while SES holds its answer lost the deadline.
    for (let attempt = 0; ; attempt++) {
      const request = await client.sign(`${base}/v2/email${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: json,
      });
      response = await fetch(request, { signal });
      if (attempt >= client.retries || (response.status < 500 && response.status !== 429) || (send && response.status !== 429)) {
        break;
      }
      await response.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** attempt));
    }
    if (response.ok) {
      // Read in full first: a body cut off by the deadline fails the call rather than reading as empty.
      const text = await response.text();
      try {
        return (JSON.parse(text) ?? {}) as Record<string, unknown>;
      } catch {
        return {};
      }
    }
    const error = response.headers.get("x-amzn-errortype") ?? "";
    if (error.startsWith("AlreadyExistsException")) {
      return "exists";
    }
    if (error.startsWith("NotFoundException")) {
      return "missing";
    }
    throw new Error(`SES ${method} ${path} failed with ${response.status}: ${(await response.text()).slice(0, 300)}`);
  };
  const tokens = (answer: Record<string, unknown>) => ((answer.DkimAttributes as { Tokens?: string[] } | undefined)?.Tokens ?? []).slice(0, 3);

  return {
    configurationSet: env.SES_CONFIGURATION_SET!,
    identityArn: (domain) => arn(`identity/${domain}`),
    configurationSetArn: arn(`configuration-set/${env.SES_CONFIGURATION_SET}`),
    tenant: (projectId) => `${env.SES_CONFIGURATION_SET}_${projectId ?? "shared"}`,
    earlierTenant: (projectId) => `${env.SES_CONFIGURATION_SET}-${projectId}`,
    createTenant: async (name) => {
      await call("POST", "/tenants", {
        TenantName: name,
        SuppressionAttributes: { SuppressedReasons: ["BOUNCE"], SuppressionScope: "TENANT" },
      });
    },
    associate: async (tenant, resourceArn) => {
      await call("POST", "/tenants/resources", { TenantName: tenant, ResourceArn: resourceArn });
    },
    dissociate: async (tenant, resourceArn) => {
      await call("POST", "/tenants/resources/delete", { TenantName: tenant, ResourceArn: resourceArn });
    },
    addDomain: async (domain, projectId, key) => {
      const answer = await call("POST", "/identities", {
        EmailIdentity: domain,
        ConfigurationSetName: env.SES_CONFIGURATION_SET,
        Tags: [{ Key: PROJECT_TAG, Value: projectId }],
        ...(key && { DkimSigningAttributes: { DomainSigningSelector: key.selector, DomainSigningPrivateKey: key.privateKey } }),
      });
      if (answer === "missing") {
        throw new Error(`SES couldn't add ${domain}`);
      }
      return answer === "exists" ? null : { tokens: tokens(answer) };
    },
    identity: async (domain) => {
      const answer = await call("GET", `/identities/${encodeURIComponent(domain)}`);
      if (answer === "missing" || answer === "exists") {
        return null;
      }
      const tags = (answer.Tags as { Key: string; Value: string }[] | undefined) ?? [];
      return {
        // Its DKIM not being checked again or failed: after a key is replaced SES checks it again, and may still call the
        // domain verified meanwhile (a TEMPORARY_FAILURE, SES's own DNS trouble, keeps it sending).
        verified:
          answer.VerifiedForSendingStatus === true && !["PENDING", "FAILED", "NOT_STARTED"].includes((answer.DkimAttributes as { Status?: string } | undefined)?.Status ?? "SUCCESS"),
        // SES gave up looking for its record (about 72 hours without it): it looks again only when given a key.
        failed: (answer.DkimAttributes as { Status?: string } | undefined)?.Status === "FAILED",
        tokens: tokens(answer),
        projectId: tags.find((tag) => tag.Key === PROJECT_TAG)?.Value ?? null,
        mailFrom: (answer.MailFromAttributes as { MailFromDomain?: string } | undefined)?.MailFromDomain || null,
        // SES gave up finding its MX (it looks again only when it's set again).
        mailFromFailed: (answer.MailFromAttributes as { MailFromDomainStatus?: string } | undefined)?.MailFromDomainStatus === "FAILED",
      };
    },
    setMailFrom: async (domain, mailFrom) => {
      if ((await call("PUT", `/identities/${encodeURIComponent(domain)}/mail-from`, { MailFromDomain: mailFrom, BehaviorOnMxFailure: "USE_DEFAULT_VALUE" })) === "missing") {
        throw new Error(`SES doesn't have ${domain}`);
      }
    },
    setDkimKey: async (domain, key) => {
      const body = { SigningAttributesOrigin: "EXTERNAL", SigningAttributes: { DomainSigningSelector: key.selector, DomainSigningPrivateKey: key.privateKey } };
      if ((await call("PUT", `/identities/${encodeURIComponent(domain)}/dkim/signing`, body)) === "missing") {
        throw new Error(`SES doesn't have ${domain}`);
      }
    },
    removeDomain: async (domain) => {
      await call("DELETE", `/identities/${encodeURIComponent(domain)}`);
    },
    sendEmail: async (raw, to, tenant, tags) => {
      let answer: Awaited<ReturnType<typeof call>>;
      try {
        answer = await call(
          "POST",
          "/outbound-emails",
          {
            Destination: { ToAddresses: to },
            Content: { Raw: { Data: raw.toString("base64") } },
            ConfigurationSetName: env.SES_CONFIGURATION_SET,
            TenantName: tenant,
            EmailTags: Object.entries(tags).map(([Name, Value]) => ({ Name, Value })),
          },
          true,
        );
      } catch (error) {
        // SES's own words go to the server's log only: a refusal names the server's AWS account and user, and the error
        // reaches the team (a message's "Couldn't email it", the API, the test email).
        log.error("SES didn't send an email", { tenant, error: error instanceof Error ? error.message : String(error) });
        throw new Error(`SES didn't send the email under ${tenant}`);
      }
      if (answer === "missing" || answer === "exists" || typeof answer.MessageId !== "string") {
        throw new Error(`SES didn't send the email under ${tenant}${answer === "missing" ? ": it has no such tenant" : ""}`);
      }
      return answer.MessageId;
    },
    sendQuota: async () => {
      const answer = await call("GET", "/account");
      const quota = typeof answer === "object" ? (answer.SendQuota as { MaxSendRate?: unknown; Max24HourSend?: unknown } | undefined) : undefined;
      if (typeof quota?.MaxSendRate !== "number" || typeof quota.Max24HourSend !== "number") {
        throw new Error("SES's account has no sending quota in its answer");
      }
      // Sending switched off for the account (paused, say) though its quota stands: no room, not the quota.
      const sent = (quota as { SentLast24Hours?: unknown }).SentLast24Hours;
      return {
        maxSendRate: quota.MaxSendRate,
        max24HourSend: typeof answer === "object" && answer.SendingEnabled === false ? 0 : quota.Max24HourSend,
        sentLast24Hours: typeof sent === "number" ? sent : null,
      };
    },
    account: async () => {
      // STS's regional endpoint (the SES fake's /sts/ in tests).
      const url = env.SES_API_URL ? `${base}/sts/` : `https://sts.${region}.amazonaws.com/`;
      const request = await sts.sign(url, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "Action=GetCallerIdentity&Version=2011-06-15",
      });
      const response = await fetch(request, { signal: AbortSignal.timeout(SES_TIMEOUT_MS) });
      const text = await response.text();
      const id = /<Account>(\d+)<\/Account>/.exec(text)?.[1];
      if (!response.ok || !id) {
        throw new Error(`STS GetCallerIdentity failed with ${response.status}`);
      }
      return `ses/${id}/${region}`;
    },
  };
}
