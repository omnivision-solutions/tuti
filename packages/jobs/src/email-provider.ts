import { deliveredMessageId, sesMessageId, type SmtpLogin } from "@tuti/email";
import { projectEmailSender } from "@tuti/shared";
import { ses } from "@tuti/shared/ses";

import { sesEvents } from "./ses-events";
import { sesTenantHeaders } from "./ses-tenant";

/**
 * What became of one of a project's emails, in Tuti's one shape whichever provider says it (docs/plan.md EP2). `suppressed`:
 * the provider didn't send it, since the address is on its own suppression list (not a new bounce).
 */
export type EmailEvent = {
  /** The provider's id for the event: each counts once, however often it comes. */
  id: string;
  type: "sent" | "delivered" | "bounced" | "complained" | "suppressed";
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
  /** The receiving server's words, for a bounce. */
  diagnostic: string | null;
};

/** A provider's webhook, read: Tuti's events to record, or an answer for the provider now (refused, a subscription confirmed). */
export type EmailEvents = { events: EmailEvent[] } | { status: number; error?: string };

/**
 * What sends projects' email (docs/plan.md, Email providers): the provider `PROJECT_EMAIL_SENDER` names, or the
 * server's own SMTP (`SMTP_*`) where none is listed. Each sends its own way behind this, and has teams' own domains
 * or doesn't, so nothing else asks which provider a server uses. Tuti's own email never comes through here.
 */
export type EmailProvider = {
  /**
   * What one of a project's emails goes out with: the SMTP login (unset: Tuti's own) and the headers that put it
   * under the project's tenant, set up before its first email. `domain` is SUPPORT_EMAIL_DOMAIN, `ownDomain` the
   * team's own when the email is from it; `email` says a reply from the inbox (its events mark the reply's message).
   */
  sending(projectId: string, domain: string, ownDomain?: string | null, email?: "reply" | "other"): Promise<{ smtp?: SmtpLogin; headers: Record<string, string> }>;
  /** The Message-ID an email was delivered with, from the SMTP server's answer to it: null where ours is kept. */
  deliveredMessageId(response: string | null): string | null;
  /** Teams' own domains at the provider, or null: it has none (plain SMTP). */
  domains: {
    /**
     * Adds a domain for a project: signing with the server's key (`key`: its selector and private half; docs/plan.md,
     * Email providers, EP3) or, without one, the provider's own records. Its DKIM tokens, or null if the provider
     * already has the domain (`get` says whose).
     */
    add(domain: string, projectId: string, key?: { selector: string; privateKey: string }): Promise<{ tokens: string[] } | null>;
    /** A domain the provider has: whether it may send, its DKIM tokens, the project it was added for and its return path (null: the provider's own). */
    get(domain: string): Promise<{ verified: boolean; tokens: string[]; projectId: string | null; returnPath: string | null } | null>;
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
  events: ((body: string) => Promise<EmailEvents>) | null;
};

/** The server's own SMTP: no tenants, no own domains; whatever SMTP_HOST is says what it delivered. */
const smtp: EmailProvider = {
  sending: async () => ({ headers: {} }),
  deliveredMessageId: (response) => deliveredMessageId(response),
  domains: null,
  events: null,
};

/** Amazon SES: over its own SMTP login, under a tenant by the domain it's from (packages/jobs/src/ses-tenant.ts). */
function sesProvider(): EmailProvider {
  const api = ses()!;
  const env = process.env;
  return {
    sending: async (projectId, domain, ownDomain, email) => ({
      smtp: { host: env.SES_SMTP_HOST!, port: Number(env.SES_SMTP_PORT || 587), username: env.SES_SMTP_USERNAME, password: env.SES_SMTP_PASSWORD },
      headers: await sesTenantHeaders(api, projectId, domain, ownDomain, email),
    }),
    deliveredMessageId: (response) => sesMessageId(response, env.SES_REGION!),
    domains: {
      add: (domain, projectId, key) => api.addDomain(domain, projectId, key),
      get: async (domain) => {
        const identity = await api.identity(domain);
        return identity && { verified: identity.verified, tokens: identity.tokens, projectId: identity.projectId, returnPath: identity.mailFrom };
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
  };
}

/** The provider this server sends projects' email with. */
export function emailProvider(): EmailProvider {
  return projectEmailSender() === "ses" ? sesProvider() : smtp;
}
