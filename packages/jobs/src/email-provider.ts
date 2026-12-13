import { deliveredMessageId, type RawSend, sesMessageId } from "@tuti/email";
import { type ProjectEmailProvider, projectEmailProviders, projectEmailReceiver, projectEmailSender } from "@tuti/shared";
import { postShiba, type PostShibaBulkAnswer } from "@tuti/shared/postshiba";
import { ses } from "@tuti/shared/ses";

import { postShibaEvents } from "./postshiba-events";
import { postShibaInbound } from "./postshiba-inbound";
import { hostLapsed, ownTenant, postShibaTenant, SHARED_TENANT, tenantProject } from "./postshiba-tenant";
import { sesEvents } from "./ses-events";
import { sesTenant } from "./ses-tenant";

/**
 * What became of one of a project's emails, in Tuti's one shape whichever provider says it (docs/plan.md EP2). `suppressed`:
 * the provider didn't send it, since the address is on its own suppression list (not a new bounce); `dropped`: it didn't
 * for another reason (an expired bulk send, say), said only for a changelog copy (`changelog`).
 */
export type EmailEvent = {
  /** The provider's id for the event: each counts once, however often it comes. */
  id: string;
  type: "sent" | "delivered" | "bounced" | "complained" | "suppressed" | "dropped";
  /** A bounce for good (the address doesn't take email), not one for now (a full mailbox). */
  permanent: boolean;
  /** The email's Message-IDs the provider knows: the one Tuti set, its own. */
  messageIds: string[];
  sentAt: Date | null;
  /** The project its tags name (null: Tuti's own email), and whether it was a reply from the inbox. */
  projectId: string | null;
  reply: boolean;
  /** Who it bounced for, or who complained (lowercase). */
  recipients: string[];
  /** The receiving server's words, for a bounce; the provider's, for a drop. */
  diagnostic: string | null;
  /** A changelog copy's entry and subscriber, from its unique args (a bulk send's, EP8): a drop finds its row by them. */
  changelog?: { entryId: string; subscriberId: string };
};

/**
 * One of a provider's sending limits (docs/plan.md, Email providers, EP14): at most `max` emails in `ms`, the window
 * rolling (any `ms`) or fixed (the clock's second, hour or day, UTC). `requests`: it counts its API's requests, not
 * emails, so a bulk call is one however many copies it has (EP8): the bulk send counts its calls against it (takeRequestSlot).
 */
export type SendWindow = { max: number; ms: number; rolling: boolean; requests?: boolean };

export const SECOND_MS = 1000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

/** A rate a second as a rolling window: under one, one email in as many seconds as that takes. */
export const perSecond = (rate: number): SendWindow =>
  rate >= 1 ? { max: Math.floor(rate), ms: SECOND_MS, rolling: true } : { max: 1, ms: Math.ceil(SECOND_MS / rate), rolling: true };

/**
 * One message to many through a provider's bulk send (EP8): its parts once, each recipient's copy rendered with its own
 * `variables` (`{{ name }}` in the parts, which are otherwise taken literally: bulkTemplate), headers and `args` (on its
 * events, beside the project's). `reference` names the call, for a lookup.
 */
export type BulkEmail = {
  from: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  headers: Record<string, string>;
  reference: string;
  messages: { to: string; variables: Record<string, string>; headers: Record<string, string>; args: Record<string, string> }[];
};

/** A provider's answer to a bulk call (PostShiba's, PostShibaBulkAnswer). */
export type BulkAnswer = PostShibaBulkAnswer;

/** A text as a bulk send's Liquid takes it literally: each `{{` and `{%` it holds given as a string (bulkTemplate). */
export const literalLiquid = (text: string) => text.replace(/\{[{%]/g, (open) => `{{ "${open}" }}`);

/** A provider's webhook, read: Tuti's events to record, or an answer for the provider now (refused, a subscription confirmed). */
export type EmailEvents = { events: EmailEvent[] } | { status: number; error?: string };

/**
 * What sends projects' email (docs/plan.md, Email providers): the provider `PROJECT_EMAIL_SENDER` names, or the
 * server's own SMTP (`SMTP_*`) where none is listed. Each sends its own way behind this, and has teams' own domains
 * or doesn't, so nothing else asks which provider a server uses. Tuti's own email never comes through here.
 */
export type EmailProvider = {
  /**
   * What one of a project's emails goes out with, spread into sendEmail: the provider's API that sends it under the
   * project's tenant, set up before its first email (unset: Tuti's own SMTP). `domain` is SUPPORT_EMAIL_DOMAIN, `ownDomain`
   * the team's own when the email is from it; `email` says a reply from the inbox (its events mark the reply's message).
   */
  sending(projectId: string, domain: string, ownDomain?: string | null, email?: "reply" | "other"): Promise<{ send?: RawSend }>;
  /** The Message-ID an email was delivered with, from sendEmail's answer (the SMTP server's, or the provider's id): null where ours is kept. */
  deliveredMessageId(response: string | null): string | null;
  /** Teams' own domains at the provider, or null: it has none (plain SMTP). */
  domains: {
    /**
     * Adds a domain for a project: signing with the server's key (`key`: its selector and private half; docs/plan.md,
     * Email providers, EP3) or, without one, the provider's own records. Its DKIM tokens, or null if the provider
     * already has the domain (`get` says whose).
     */
    add(domain: string, projectId: string, key?: { selector: string; privateKey: string }): Promise<{ tokens: string[] } | null>;
    /**
     * A domain the provider has: whether it may send, its DKIM tokens, the project it was added for and its return path
     * (null: the provider's own). `check`: has the provider check its records first, where it has a call for that and
     * doesn't check again on its own (PostShiba's verify); a step waiting for a key's check asks it (EP3).
     */
    get(
      domain: string,
      check?: boolean,
    ): Promise<{ verified: boolean; failed?: boolean; tokens: string[]; projectId: string | null; returnPath: string | null; returnPathFailed?: boolean } | null>;
    /** Gives a domain the provider has another key (the server's, after a change of key): the provider checks it again. */
    setKey(domain: string, key: { selector: string; privateKey: string }): Promise<void>;
    /** Has a domain's mail use `name` as its return path, and the provider's own while that isn't found. */
    setReturnPath(domain: string, name: string): Promise<void>;
    /** Has the provider forget a domain added for a project (nothing if it doesn't have it). */
    forget(projectId: string, domain: string): Promise<void>;
    /** The DNS records a team adds for a domain with these tokens. */
    records(domain: string, tokens: string[]): { type: "CNAME"; name: string; value: string }[];
  } | null;
  /** Reads the provider's webhook for its emails' events (/api/email/events), or null: it has none (plain SMTP). */
  events: ((body: string, headers: Headers) => Promise<EmailEvents>) | null;
  /**
   * Reads the provider's sending limits from its API, and its own count of the emails it sent in its rolling day (null:
   * it gives none); or null: it can't say (plain SMTP), and the config file's are used.
   */
  limits: (() => Promise<{ windows: SendWindow[]; sent: number | null }>) | null;
  /** Reads which of the provider's accounts the server sends through (its key), or null: it has none (plain SMTP). */
  account: (() => Promise<string>) | null;
  /**
   * The provider's bulk send, or null: it has none, and changelog emails go one at a time. `sending`: the call for a
   * project's changelog emails, under its tenant as `sending` sets it up (`ownDomain`: from the team's own domain);
   * `lookup`: one pass's lookup of calls, whether the provider took one by its reference (throws when it can't say),
   * `request` run before each of its requests (throwing where there's no room for one).
   */
  bulk: {
    sending(projectId: string, domain: string, ownDomain?: string | null): Promise<(email: BulkEmail) => Promise<BulkAnswer>>;
    lookup(request: () => Promise<void>): (reference: string, since: Date) => Promise<boolean>;
  } | null;
};

/** The server's own SMTP: no tenants, no own domains; whatever SMTP_HOST is says what it delivered. */
const smtp: EmailProvider = {
  sending: async () => ({}),
  deliveredMessageId: (response) => deliveredMessageId(response),
  domains: null,
  events: null,
  limits: null,
  account: null,
  bulk: null,
};

/**
 * Amazon SES: through its API (`SendEmail`, EP13), under a tenant by the domain it's from (packages/jobs/src/ses-tenant.ts).
 * Its tags come back on SES's events: the project (for its rates and pause rules, apps/web/src/server/email-events.ts,
 * which stay per project on the shared tenant too) and, on a reply from the support inbox, `email=reply`.
 */
function sesProvider(): EmailProvider {
  const api = ses()!;
  return {
    sending: async (projectId, domain, ownDomain, email) => {
      const tenant = await sesTenant(api, projectId, domain, ownDomain);
      const tags = { project: projectId, ...(email === "reply" && { email: "reply" }) };
      return { send: (raw, to) => api.sendEmail(raw, to, tenant, tags) };
    },
    // SES's id for it, which it sends it with.
    deliveredMessageId: (id) => sesMessageId(id, process.env.SES_REGION!),
    domains: {
      add: (domain, projectId, key) => api.addDomain(domain, projectId, key),
      get: async (domain) => {
        const identity = await api.identity(domain);
        return (
          identity && {
            verified: identity.verified,
            failed: identity.failed,
            tokens: identity.tokens,
            projectId: identity.projectId,
            returnPath: identity.mailFrom,
            returnPathFailed: identity.mailFromFailed,
          }
        );
      },
      setKey: (domain, key) => api.setDkimKey(domain, key),
      // Its MAIL FROM, falling back to SES's own while the name's MX isn't found.
      setReturnPath: (domain, name) => api.setMailFrom(domain, name),
      // Off every tenant that may hold it first, the one a release before EP4 named after it and the project's own: SES
      // won't delete an identity a tenant uses. The earlier one first, so a failure there leaves the domain sending.
      forget: async (projectId, domain) => {
        for (const tenant of [api.earlierTenant(projectId), api.tenant(projectId)]) {
          await api.dissociate(tenant, api.identityArn(domain));
        }
        await api.removeDomain(domain);
      },
      // Easy DKIM's three CNAMEs.
      records: (domain, tokens) => tokens.map((token) => ({ type: "CNAME", name: `${token}._domainkey.${domain}`, value: `${token}.dkim.amazonses.com` })),
    },
    // Through SNS.
    events: sesEvents,
    // Its sending rate and rolling 24 hours (-1: none), and its count of those 24 hours.
    limits: async () => {
      const { maxSendRate, max24HourSend, sentLast24Hours } = await api.sendQuota();
      const windows = [...(maxSendRate > 0 ? [perSecond(maxSendRate)] : []), ...(max24HourSend >= 0 ? [{ max: max24HourSend, ms: DAY_MS, rolling: true }] : [])];
      return { windows, sent: sentLast24Hours };
    },
    // The AWS account (STS) and region.
    account: () => api.account(),
    bulk: null,
  };
}

/**
 * PostShiba's API takes at most this many sends a minute per key (`POST /emails`), whatever its cluster takes; a bulk
 * call is one, whatever its copies (they count against the cluster's caps).
 */
const POSTSHIBA_SENDS_PER_MINUTE = 300;

/**
 * PostShiba (EP8): through its API (`POST /emails`, the email's parts; it keeps every header Tuti sets), under a tenant by
 * the domain it's from (packages/jobs/src/postshiba-tenant.ts). Its unique args come back on its events, as SES's tags do.
 * Teams' domains are on the server's own records (EP3), each in its project's own tenant, whose slug names the project.
 */
function postShibaProvider(): EmailProvider {
  const api = postShiba()!;
  const domainOf = async (domain: string) => {
    const found = await api.domain(domain);
    if (!found) {
      throw new Error(`PostShiba doesn't have ${domain}`);
    }
    return found;
  };
  return {
    sending: async (projectId, domain, ownDomain, email) => {
      const tenant = await postShibaTenant(api, ownDomain ? ownTenant(projectId) : SHARED_TENANT, ownDomain ? undefined : domain);
      const args = { project: projectId, ...(email === "reply" && { email: "reply" }) };
      // One budget for waiting out PostShiba's 429s across every email this sender sends (a job's run, a request's).
      const waits = { ms: 0 };
      return {
        send: async (_raw, to, parts) => {
          try {
            return await api.sendEmail({
              from: parts.from,
              to,
              subject: parts.subject,
              text: parts.text,
              html: parts.html,
              ...(parts.replyTo && { reply_to: parts.replyTo }),
              headers: parts.headers,
              ...(parts.attachments && { attachments: parts.attachments.map((a) => ({ filename: a.filename, content_type: a.contentType, content: a.content.toString("base64") })) }),
              tenant,
              // When it went out, which PostShiba's events don't say (their time is the event's): a bounce or complaint
              // counts on the day of the email, and not against a project resumed since (EP2).
              unique_args: { ...args, sent: String(Date.now()) },
            }, waits);
          } catch (error) {
            // From the default address, refused as unverified: PostShiba stopped verifying the host, checked again next email.
            if (!ownDomain && String(error).endsWith(" domain_unverified")) {
              await hostLapsed(domain);
            }
            throw error;
          }
        },
      };
    },
    // It sends with the Message-ID Tuti set (replies name that one); its events carry both, its own id too.
    deliveredMessageId: () => null,
    domains: {
      // Into the project's own tenant, made with its first domain (with the login its sends need).
      add: async (domain, projectId, key) => {
        // Its id (found, as the setup just made it or found it).
        const slug = await postShibaTenant(api, ownTenant(projectId));
        const tenant = await api.tenant(slug, slug);
        const added = await api.addDomain(domain, tenant, key);
        return added && { tokens: added.manual ? [added.selector] : [] };
      },
      get: async (domain, check) => {
        let found = await api.domain(domain);
        if (found && check) {
          found = await api.verify(found.id);
        }
        // Its own checks keep going while it's verified; it gives up on none, so it's never `failed`.
        return found && { verified: found.sendingAllowed, tokens: found.manual ? [found.selector] : [], projectId: tenantProject(found.tenant), returnPath: found.returnPath.name };
      },
      setKey: async (domain, key) => api.setKey((await domainOf(domain)).id, key),
      // Always `rp.<domain>`: nothing to set.
      setReturnPath: async () => {},
      forget: async (_projectId, domain) => {
        const found = await api.domain(domain);
        if (found) {
          await api.removeDomain(found.id);
        }
      },
      // Every domain at PostShiba is on the server's own records (EP3): none has PostShiba's.
      records: () => [],
    },
    // Its signed webhook.
    events: postShibaEvents,
    // Its cluster's clock hour and rolling 24 hours, and the API's sends a minute; it gives no count of its own.
    limits: async () => {
      const { perHour, perDay } = await api.cluster();
      const windows = [
        { max: POSTSHIBA_SENDS_PER_MINUTE, ms: 60_000, rolling: true, requests: true },
        { max: perHour, ms: HOUR_MS, rolling: false },
        { max: perDay, ms: DAY_MS, rolling: true },
      ];
      return { windows, sent: null };
    },
    // Its limits are its cluster's: the team and cluster the settings name.
    account: async () => `postshiba/${process.env.POSTSHIBA_TEAM_ID}/${process.env.POSTSHIBA_CLUSTER_ID}`,
    // `POST /emails/bulk`, up to 1,000 copies a call; each copy's unique args (the project, when it went out, and its
    // own) come back on its events.
    bulk: {
      sending: async (projectId, domain, ownDomain) => {
        const tenant = await postShibaTenant(api, ownDomain ? ownTenant(projectId) : SHARED_TENANT, ownDomain ? undefined : domain);
        return async (email) => {
          const answer = await api.sendBulk({
            from: email.from,
            subject: email.subject,
            html: email.html,
            text: email.text,
            ...(email.replyTo && { reply_to: email.replyTo }),
            headers: email.headers,
            tenant,
            reference: email.reference,
            unique_args: { project: projectId, sent: String(Date.now()) },
            messages: email.messages.map((message) => ({ to: message.to, variables: message.variables, headers: message.headers, unique_args: message.args })),
          });
          if (!answer.accepted && !ownDomain && answer.error.includes("domain_unverified")) {
            await hostLapsed(domain);
          }
          return answer;
        };
      },
      lookup: (request) => api.bulkLookup(request),
    },
  };
}

/**
 * The reader for a request to the events webhook's first address (/api/email/events), or null where no provider listed has
 * events: every listed provider's are heard, not only the sender's, so a change of sender still counts the late bounces
 * and complaints of the one that sent before. PostShiba's by its signature header, Amazon SES's (SNS) otherwise; each checks
 * its own signature. Kept for the subscriptions made to it; each provider has an address of its own too (emailEvents).
 */
export function emailEventsReader(headers: Headers): EmailProvider["events"] {
  const listed = projectEmailProviders();
  if (listed.includes("postshiba") && (headers.has("x-capsule-signature") || !listed.includes("ses"))) {
    return postShibaEvents;
  }
  return listed.includes("ses") ? sesEvents : null;
}

/** A listed provider's events, at its own address (/api/email/events/<provider>, EP12), or null: it isn't listed. */
export function emailEvents(provider: string): EmailProvider["events"] {
  const readers: Record<ProjectEmailProvider, NonNullable<EmailProvider["events"]>> = { ses: sesEvents, postshiba: postShibaEvents };
  return projectEmailProviders().find((name) => name === provider) ? readers[provider as ProjectEmailProvider] : null;
}

/**
 * The reader for the receiver's own webhook (/api/inbound/email/<provider>, EP12): the provider `PROJECT_EMAIL_RECEIVER`
 * names, or null where it names none or another (the signed POST to /api/inbound/email stays open either way).
 */
export function emailReceiver(provider: string): typeof postShibaInbound | null {
  return projectEmailReceiver() === provider && provider === "postshiba" ? postShibaInbound : null;
}

/** The provider this server sends projects' email with. */
export function emailProvider(): EmailProvider {
  const sender = projectEmailSender();
  return sender ? providerNamed(sender) : smtp;
}

/** A listed provider by name, whether it sends or is kept ready (EP12). */
export function providerNamed(name: ProjectEmailProvider): EmailProvider {
  return name === "ses" ? sesProvider() : postShibaProvider();
}
