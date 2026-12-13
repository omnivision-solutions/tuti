import { createPrivateKey, createSign, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import nodemailer from "nodemailer";

export type SesFakeTenant = { suppression: unknown; resources: Set<string> };
export type SesFakeIdentity = {
  tags: Record<string, string>;
  tokens: string[];
  configurationSet: string | undefined;
  verified: boolean;
  /** A key of one's own (SES's EXTERNAL signing): its selector and the private key given, base64. */
  signing?: { selector: string; privateKey: string };
  /** Its DKIM status where it isn't what `verified` gives (SUCCESS or PENDING): e.g. TEMPORARY_FAILURE. */
  dkimStatus?: string;
  /** Its MAIL FROM domain and what SES does while that domain's MX isn't found; `status` where it isn't PENDING (FAILED: SES gave up, until it's set again). */
  mailFrom?: { domain: string; behaviorOnMxFailure: string; status?: string };
};

/** An email SES was given to send (`SendEmail`): its raw message, recipients, tenant, configuration set and tags, and the id SES answered with. */
export type SesFakeEmail = { raw: string; to: string[]; tenant: string | undefined; configurationSet: string | undefined; tags: Record<string, string>; messageId: string };

export type SesFake = {
  url: string;
  /**
   * Env vars that make this fake the server's provider for projects' email (all of SES's settings, and the server's
   * DKIM key for teams' domains, made for this fake).
   */
  env: Record<string, string>;
  /** The TXT the operator publishes at `*.dkim.<SUPPORT_EMAIL_DOMAIN>` for `env`'s PROJECT_EMAIL_DKIM_KEY: its public half. */
  dkimRecord: string;
  /** Tenants by name: their suppression settings and the ARNs associated with them. */
  tenants: Map<string, SesFakeTenant>;
  /** Domains added, by name; set `verified` to have SES find their DKIM records. A key replaced makes it unverified again (SES checks it again). */
  identities: Map<string, SesFakeIdentity>;
  /** Domains whose DKIM records SES finds as soon as it's given them, or given a key (also `POST /_fake/verify` for a domain it doesn't have yet). */
  findable: Set<string>;
  /** Every call, as `<method> <path>`. */
  calls: string[];
  /**
   * Every email sent, oldest first. Each is then delivered, as SES would, to the test's own mail server: `smtp` as given
   * to the fake, else SMTP_HOST and SMTP_PORT as they are when it's sent (none set: kept here alone).
   */
  sent: SesFakeEmail[];
  /** The email sent with this Message-ID header (the one Tuti set: the fake delivers it as it came), if SES was given it. */
  sentAs(messageId: string | undefined): SesFakeEmail | undefined;
  /** Paths that answer 500 while they're in it, to test failures. */
  failing: Set<string>;
  /** The account's sending limits, as `GetAccount` answers them (`/v2/email/account`); change them to have SES raise or lower them. */
  quota: { MaxSendRate: number; Max24HourSend: number };
  /** Whether the account may send (`GetAccount`'s `SendingEnabled`): false as when SES pauses it, its quota kept. */
  sendingEnabled: boolean;
  /** SES's own count of the emails it sent in the last 24 hours (`GetAccount`'s `SentLast24Hours`); undefined: left out of the answer. */
  sentLast24Hours: number | undefined;
  /** The AWS account the keys are of, as STS's `GetCallerIdentity` answers it (`POST /sts/`; failing with `failing.add("/sts/")`). */
  account: string;
  /**
   * Called with each SES call before it's answered: it may wait (to hold the answer back), and a status
   * it returns is the answer instead (500: a failure of that call alone); "cut-off" starts a 200 and
   * drops the connection partway through its body.
   */
  respond?: (path: string, body: Record<string, unknown>) => Promise<number | "cut-off" | void> | number | "cut-off" | void;
  /**
   * A message as SNS posts it for the events topic, signed with the fake's key (its certificate is on
   * the fake): a Notification carries an SES event, a SubscriptionConfirmation a link to confirm.
   * `signed: false` gives it another key's signature.
   */
  sns(type: "Notification" | "SubscriptionConfirmation", message: string, options?: { messageId?: string; topicArn?: string; signed?: boolean }): Record<string, string>;
  /** How many times the subscription was confirmed. */
  confirmations: number;
  close(): Promise<void>;
};

/** What SNS signs for each type, in this order. */
const SNS_SIGNED = {
  Notification: ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"],
  SubscriptionConfirmation: ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"],
};

/**
 * A key of one's own as SES takes it: an RSA key of 1024 or 2048 bits, base64 (PKCS #1), under a selector; undefined
 * where none is given, "invalid" where SES would refuse it.
 */
function signingOf(given: unknown): { selector: string; privateKey: string } | "invalid" | undefined {
  if (!given) {
    return undefined;
  }
  const { DomainSigningSelector, DomainSigningPrivateKey } = given as { DomainSigningSelector?: string; DomainSigningPrivateKey?: string };
  const signing = { selector: String(DomainSigningSelector), privateKey: String(DomainSigningPrivateKey) };
  const bits = (() => {
    try {
      return createPrivateKey({ key: Buffer.from(signing.privateKey, "base64"), format: "der", type: "pkcs1" }).asymmetricKeyDetails?.modulusLength;
    } catch {
      return undefined;
    }
  })();
  return /^[a-zA-Z0-9+/]+={0,2}$/.test(signing.privateKey) && (bits === 1024 || bits === 2048) && /^[a-z0-9-]{1,63}$/i.test(signing.selector) ? signing : "invalid";
}

/**
 * A local stand-in for Amazon SES's API (v2): the calls Tuti makes. Tenants, created with their own
 * suppression list (a name SES would refuse refused), and resources associated with them; domains (identities), with their DKIM
 * tokens and tags; emails sent under a tenant (`SendEmail`, a tenant it doesn't have refused as SES does), then delivered; the account's sending limits and count (`GetAccount`), and STS's `GetCallerIdentity`.
 * A repeated create answers SES's
 * `AlreadyExistsException`. Requests must be signed; signatures themselves aren't checked. And SNS's
 * side of the events: signed messages, the certificate, and the link that confirms a subscription.
 */
export async function startSesFake({ smtp }: { smtp?: { host: string; port: number } } = {}): Promise<SesFake> {
  const sent: SesFakeEmail[] = [];
  const tenants = new Map<string, SesFakeTenant>();
  const identities = new Map<string, SesFakeIdentity>();
  const calls: string[] = [];
  const failing = new Set<string>();
  const findable = new Set<string>();
  const key = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const dkim = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const dkimKey = dkim.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  let confirmations = 0;
  const topicArn = "arn:aws:sns:us-east-1:000000000000:tuti-test-events";
  let url = "";
  const sns: SesFake["sns"] = (type, message, { messageId = randomUUID(), topicArn: topic = topicArn, signed = true } = {}) => {
    const fields: Record<string, string> = {
      Type: type,
      MessageId: messageId,
      TopicArn: topic,
      Message: message,
      Timestamp: new Date().toISOString(),
      SignatureVersion: "2",
      SigningCertURL: `${url}/sns/SimpleNotificationService-fake.pem`,
      ...(type === "SubscriptionConfirmation" && { Token: "fake-token", SubscribeURL: `${url}/sns/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(topic)}&Token=fake-token` }),
    };
    const text = SNS_SIGNED[type]
      .filter((field) => field in fields)
      .map((field) => `${field}\n${fields[field]}\n`)
      .join("");
    return { ...fields, Signature: createSign("RSA-SHA256").update(text).sign((signed ? key : otherKey).privateKey, "base64") };
  };

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", async () => {
      const path = new URL(req.url ?? "/", "http://fake").pathname;
      const query = new URL(req.url ?? "/", "http://fake").searchParams;
      // For journeys in other processes: SES finds a domain's DKIM records (POST /_fake/verify?domain=…).
      if (req.method === "POST" && path === "/_fake/verify") {
        const domain = query.get("domain") ?? "";
        const identity = identities.get(domain);
        if (identity) {
          identity.verified = true;
        } else {
          findable.add(domain);
        }
        return res.writeHead(204).end();
      }
      // For journeys in other processes: an SES event (the body) signed as SNS posts it, to post to /api/email/events.
      if (req.method === "POST" && path === "/_fake/sns") {
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(sns("Notification", Buffer.concat(chunks).toString())));
      }
      if (req.method === "GET" && path === "/sns/SimpleNotificationService-fake.pem") {
        return res.writeHead(200).end(key.publicKey.export({ type: "spki", format: "pem" }));
      }
      if (req.method === "GET" && path === "/sns/" && query.get("Action") === "ConfirmSubscription") {
        if (query.get("TopicArn") !== topicArn || query.get("Token") !== "fake-token") {
          return res.writeHead(400).end();
        }
        confirmations++;
        return res.writeHead(200).end("<ConfirmSubscriptionResponse/>");
      }
      calls.push(`${req.method} ${path}`);
      const answer = (status: number, body: unknown = {}, errorType?: string) =>
        res.writeHead(status, { "content-type": "application/json", ...(errorType && { "x-amzn-errortype": `${errorType}:http://internal.amazon.com/` }) }).end(JSON.stringify(body));
      if (!req.headers.authorization?.startsWith("AWS4-HMAC-SHA256 ")) {
        return answer(403, { message: "Missing Authentication Token" }, "UnrecognizedClientException");
      }
      if (failing.has(path)) {
        return answer(500, { message: "Internal failure" }, "InternalFailure");
      }
      // STS's GetCallerIdentity (a form, answered in XML), which every key may call.
      if (req.method === "POST" && path === "/sts/") {
        if (new URLSearchParams(Buffer.concat(chunks).toString()).get("Action") !== "GetCallerIdentity") {
          return res.writeHead(400).end();
        }
        return res
          .writeHead(200, { "content-type": "text/xml" })
          .end(
            `<GetCallerIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><GetCallerIdentityResult><Arn>arn:aws:iam::${fake.account}:user/tuti-test</Arn><UserId>AIDAFAKE</UserId><Account>${fake.account}</Account></GetCallerIdentityResult></GetCallerIdentityResponse>`,
          );
      }
      const body = (chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}) as Record<string, unknown>;
      // A hook that throws (or rejects) answers 500, rather than leaving the call waiting for its deadline.
      let status: Awaited<ReturnType<NonNullable<SesFake["respond"]>>>;
      try {
        status = await fake.respond?.(path, body);
      } catch {
        status = 500;
      }
      if (status === "cut-off") {
        res.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
        // Dropped once that much has gone out, so the client has its headers and part of the body.
        return res.write('{"DkimAttributes": {"Tok', () => setTimeout(() => res.socket?.destroy(), 20));
      }
      if (status) {
        return answer(status, { message: "Internal failure" }, "InternalFailure");
      }
      if (req.method === "POST" && path === "/v2/email/tenants") {
        const name = String(body.TenantName);
        // Like SES: 64 characters at most, letters, digits, `-` and `_` alone.
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
          return answer(400, { message: `Invalid tenant name ${name}` }, "BadRequestException");
        }
        if (tenants.has(name)) {
          return answer(400, { message: `Tenant ${name} already exists` }, "AlreadyExistsException");
        }
        tenants.set(name, { suppression: body.SuppressionAttributes, resources: new Set() });
        return answer(200, { TenantName: name });
      }
      if (req.method === "POST" && path === "/v2/email/tenants/resources") {
        const tenant = tenants.get(String(body.TenantName));
        if (!tenant) {
          return answer(404, { message: "Tenant not found" }, "NotFoundException");
        }
        const arn = String(body.ResourceArn);
        if (tenant.resources.has(arn)) {
          return answer(400, { message: `Resources ${arn} has already been associated` }, "AlreadyExistsException");
        }
        tenant.resources.add(arn);
        return answer(200);
      }
      if (req.method === "POST" && path === "/v2/email/tenants/resources/delete") {
        const tenant = tenants.get(String(body.TenantName));
        if (!tenant?.resources.delete(String(body.ResourceArn))) {
          return answer(404, { message: "Resource association not found" }, "NotFoundException");
        }
        return answer(200);
      }
      if (req.method === "POST" && path === "/v2/email/identities") {
        const domain = String(body.EmailIdentity);
        if (identities.has(domain)) {
          return answer(400, { message: `Email identity ${domain} already exist.` }, "AlreadyExistsException");
        }
        const signing = signingOf(body.DkimSigningAttributes);
        if (signing === "invalid") {
          return answer(400, { message: "Invalid DKIM signing attributes" }, "BadRequestException");
        }
        const tokens = signing ? [signing.selector] : [1, 2, 3].map((n) => `${domain.replace(/\W/g, "")}token${n}`);
        const tags = Object.fromEntries(((body.Tags as { Key: string; Value: string }[] | undefined) ?? []).map((tag) => [tag.Key, tag.Value]));
        const verified = findable.has(domain);
        identities.set(domain, { tags, tokens, configurationSet: body.ConfigurationSetName as string | undefined, verified, ...(signing && { signing }) });
        return answer(200, { IdentityType: "DOMAIN", VerifiedForSendingStatus: verified, DkimAttributes: { Status: verified ? "SUCCESS" : "PENDING", Tokens: tokens } });
      }
      const signingPath = /^\/v2\/email\/identities\/([^/]+)\/dkim\/signing$/.exec(path);
      if (signingPath && req.method === "PUT") {
        const domain = decodeURIComponent(signingPath[1]!);
        const identity = identities.get(domain);
        if (!identity) {
          return answer(404, { message: "Email identity does not exist." }, "NotFoundException");
        }
        const signing = body.SigningAttributesOrigin === "EXTERNAL" ? signingOf(body.SigningAttributes) : "invalid";
        if (!signing || signing === "invalid") {
          return answer(400, { message: "Invalid DKIM signing attributes" }, "BadRequestException");
        }
        // Like SES: a new key starts its check again.
        Object.assign(identity, { signing, tokens: [signing.selector], verified: findable.has(domain), dkimStatus: undefined });
        return answer(200, { DkimStatus: identity.verified ? "SUCCESS" : "PENDING", DkimTokens: identity.tokens });
      }
      if (req.method === "POST" && path === "/v2/email/outbound-emails") {
        const tenant = body.TenantName as string | undefined;
        if (tenant !== undefined && !tenants.has(tenant)) {
          return answer(404, { message: `Tenant ${tenant} does not exist` }, "NotFoundException");
        }
        const content = body.Content as { Raw?: { Data?: string } } | undefined;
        const to = (body.Destination as { ToAddresses?: string[] } | undefined)?.ToAddresses ?? [];
        if (!content?.Raw?.Data || to.length === 0) {
          return answer(400, { message: "Raw content and recipients needed" }, "BadRequestException");
        }
        // SES's form: hex, then a UUID, then six digits.
        const email: SesFakeEmail = {
          raw: Buffer.from(content.Raw.Data, "base64").toString(),
          to,
          tenant,
          configurationSet: body.ConfigurationSetName as string | undefined,
          tags: Object.fromEntries(((body.EmailTags as { Name: string; Value: string }[] | undefined) ?? []).map((tag) => [tag.Name, tag.Value])),
          messageId: `${randomBytes(8).toString("hex")}-${randomUUID()}-000000`,
        };
        sent.push(email);
        const relay = smtp ?? (process.env.SMTP_HOST ? { host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 25) } : null);
        if (relay) {
          // Answered once it's delivered, so a test reads it from its mail server as soon as the send returns; refused if that refuses it.
          try {
            await nodemailer.createTransport({ host: relay.host, port: relay.port, secure: false, ignoreTLS: true }).sendMail({ envelope: { from: "bounces@amazonses.test", to }, raw: email.raw });
          } catch (error) {
            return answer(400, { message: String(error) }, "MessageRejected");
          }
        }
        return answer(200, { MessageId: email.messageId });
      }
      const mailFromPath = /^\/v2\/email\/identities\/([^/]+)\/mail-from$/.exec(path);
      if (mailFromPath && req.method === "PUT") {
        const identity = identities.get(decodeURIComponent(mailFromPath[1]!));
        if (!identity) {
          return answer(404, { message: "Email identity does not exist." }, "NotFoundException");
        }
        identity.mailFrom = { domain: String(body.MailFromDomain), behaviorOnMxFailure: String(body.BehaviorOnMxFailure) };
        return answer(200);
      }
      const identityPath = /^\/v2\/email\/identities\/([^/]+)$/.exec(path);
      const identity = identityPath && identities.get(decodeURIComponent(identityPath[1]!));
      if (identityPath && !identity) {
        return answer(404, { message: "Email identity does not exist." }, "NotFoundException");
      }
      if (identity && req.method === "GET") {
        return answer(200, {
          IdentityType: "DOMAIN",
          VerifiedForSendingStatus: identity.verified,
          DkimAttributes: {
            Status: identity.dkimStatus ?? (identity.verified ? "SUCCESS" : "PENDING"),
            Tokens: identity.tokens,
            SigningAttributesOrigin: identity.signing ? "EXTERNAL" : "AWS_SES",
          },
          ...(identity.mailFrom && {
            MailFromAttributes: { MailFromDomain: identity.mailFrom.domain, MailFromDomainStatus: identity.mailFrom.status ?? "PENDING", BehaviorOnMxFailure: identity.mailFrom.behaviorOnMxFailure },
          }),
          Tags: Object.entries(identity.tags).map(([Key, Value]) => ({ Key, Value })),
        });
      }
      if (identity && req.method === "DELETE") {
        const domain = decodeURIComponent(identityPath![1]!);
        // Like SES: not while a tenant uses it.
        if ([...tenants.values()].some((t) => [...t.resources].some((arn) => arn.endsWith(`:identity/${domain}`)))) {
          return answer(400, { message: `Cannot delete ${domain} because it has tenant associations` }, "BadRequestException");
        }
        identities.delete(domain);
        return answer(200);
      }
      if (req.method === "GET" && path === "/v2/email/account") {
        return answer(200, { SendQuota: { ...fake.quota, SentLast24Hours: fake.sentLast24Hours }, SendingEnabled: fake.sendingEnabled, ProductionAccessEnabled: true });
      }
      answer(404, { message: "Not found" }, "NotFoundException");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // `respond` is read from here as each call comes in (the server above answers only after this).
  const fake: SesFake = {
    url,
    get env() {
      return {
        PROJECT_EMAIL_PROVIDERS: "ses",
        SES_API_URL: url,
        SES_REGION: "us-east-1",
        SES_ACCESS_KEY_ID: "fake-ses-key",
        SES_SECRET_ACCESS_KEY: "fake-ses-secret",
        SES_CONFIGURATION_SET: "tuti-test",
        SES_EVENTS_TOPIC_ARN: topicArn,
        PROJECT_EMAIL_DKIM_KEY: dkimKey,
      };
    },
    dkimRecord: `v=DKIM1; k=rsa; p=${dkim.publicKey.export({ type: "spki", format: "der" }).toString("base64")}`,
    tenants,
    identities,
    findable,
    calls,
    sent,
    sentAs: (messageId) => (messageId ? sent.find((email) => /^Message-ID:\s*(\S+)/im.exec(email.raw)?.[1] === messageId) : undefined),
    failing,
    quota: { MaxSendRate: 14, Max24HourSend: 50000 },
    sendingEnabled: true,
    sentLast24Hours: 0,
    account: "000000000000",
    sns,
    get confirmations() {
      return confirmations;
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
  return fake;
}
