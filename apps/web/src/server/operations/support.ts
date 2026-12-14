import { randomBytes } from "node:crypto";

import { type Prisma, prisma } from "@tuti/db";
import { emailConfigured, emailDomainTestEmail, sendEmail } from "@tuti/email";
import { checkEmailDomain, DEFAULT_TEAM_LANGUAGE, dropEmailDomain, emailProvider, fixBy, languageCode, type OwnDomain, ownSender, ownSenderSelect, projectAddress, projectDomains, sendsFrom, stepsAtSender, withEmailDomainLocks } from "@tuti/jobs";
import { aiEnabled, log, ownDomainRecords, planIncludes, plansEnabled, projectEmailDkimKey } from "@tuti/shared";
import { z } from "zod";

import { appUrl } from "@/lib/hosts";
import { mailProvider } from "@/lib/mail-providers";

import { mxHosts } from "../custom-domains";
import { oneClickDns } from "../domain-connect";
import { mailSubdomain, supportDomain, supportEmailReceived } from "../inbound";
import { defineOperation, OperationError } from "./define";
import { supportContact } from "./docs-escalate";
import { requirePlan } from "./plan";
import { person } from "./team";

/** The support inbox's settings (Settings → Inbox › General, and Settings → Tuti AI → Answers; docs/plan.md, Support inbox). */

export const MAX_DRAFT_INSTRUCTIONS = 2000;

/** The kinds of a project's mail with a sender each (docs/plan.md, Email providers, EP9), as the API names them. */
const SENDER_KIND = { default: "DEFAULT", conversations: "CONVERSATIONS", changelog: "CHANGELOG", feedback: "FEEDBACK", signIn: "SIGN_IN" } as const;
const SENDER_KINDS = Object.keys(SENDER_KIND) as (keyof typeof SENDER_KIND)[];
const senderKindInput = z
  .enum(SENDER_KINDS)
  .describe("Which email: `default` (every kind without its own), `conversations` (replies), `changelog`, `feedback` (status changes and comments) or `signIn` (sign-in links, password resets and invites)")
  .meta({ examples: ["changelog"] });

export const supportSettings = async (projectId: string) => {
  const domain = supportDomain();
  const domains = emailProvider().domains;
  const [project, subdomain, last, owns] = await Promise.all([
    prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: {
        supportInbox: true,
        supportDraftInstructions: true,
        language: true,
        teamLanguage: true,
        translateConversations: true,
        emailPausedAt: true,
        emailPausedReason: true,
        ...ownSenderSelect(),
      },
    }),
    prisma.mailSubdomain.findUnique({ where: { projectId }, select: { subdomain: true } }),
    prisma.inboundEmail.findFirst({ where: { projectId }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
    projectDomains(projectId),
  ]);
  // A domain's records (the two leading to the server's own host; a domain added before, its provider's own), its
  // verification and when it was last checked; replies come from the first once verified.
  // Those taking a new key at the sender (EP3): verified, but nothing goes from them till it's done.
  const stepping = new Set([project.emailDomain, ...project.emailDomains].filter((own) => own && own.keys.length > 0).map((own) => own!.domain));
  const view = (own: OwnDomain) => ({
    address: own.address,
    records: own.token ? ownDomainRecords(own.domain, own.token, domain!) : domains!.records(own.domain, own.dkimTokens),
    verified: !!own.verifiedAt,
    // As sendingDomain has it: verified, no new key under way, a provider with teams' domains, and on the plan.
    sending: !!own.verifiedAt && !stepping.has(own.domain) && !!domains && planIncludes(project.plan, "emailDomain"),
    checkedAt: own.checkedAt,
    error: own.error,
    returnPathMissing: own.returnPathMissing,
    fixBy: fixBy(own),
    receivedAt: own.receivedAt,
  });
  return {
    inbox: project.supportInbox,
    // Drafts-only instructions, kept from before drafts read AI answers' own (docs/plan.md ST24): shortened or emptied, never added to.
    draftInstructions: project.supportDraftInstructions,
    // Inbox in the team's language (docs/plan.md L22).
    // Unset: the project's default language.
    teamLanguage: project.teamLanguage ?? project.language ?? DEFAULT_TEAM_LANGUAGE,
    // On by default; without AI on the server it can't translate, so it says off (and Settings can't turn it on).
    translate: project.translateConversations && aiEnabled(),
    // Email: whether this server receives it, the project's address (once it has one) and the latest email's time.
    email: domain
      ? {
          address: subdomain ? projectAddress(subdomain.subdomain, domain) : null,
          lastReceivedAt: last?.createdAt ?? null,
          // Paused (on a server selling plans, when its bounces or complaints went over): replies wait to be emailed till it's resumed.
          paused: plansEnabled() && project.emailPausedAt ? { at: project.emailPausedAt, reason: project.emailPausedReason ?? "" } : null,
          // Sending from the team's own domain: offered where the server's email provider has teams' domains (`included`: on the project's plan).
          // Its first domain's fields (the one replies come from), and every domain it has (EP3; one screen for them comes with EP10).
          ownDomain: domains
            ? {
                included: planIncludes(project.plan, "emailDomain"),
                ...(owns[0]?.first ? view(owns[0]) : { address: null, records: [], verified: false, sending: false, checkedAt: null, error: null, returnPathMissing: false, fixBy: null, receivedAt: null }),
                domains: owns.map((own) => ({ domain: own.domain, ...view(own) })),
                senders: SENDER_KINDS.flatMap((kind) => {
                  const sender = project.emailSenders.find((stored) => stored.kind === SENDER_KIND[kind]);
                  return sender ? [{ kind, name: sender.name, address: sender.address }] : [];
                }),
                // Worked out by ownSender, as each is sent: what a kind comes from without its own sender. The default
                // sender's without it: what a kind other than replies, without its own, comes from.
                defaults: Object.fromEntries(
                  SENDER_KINDS.map((kind) => {
                    const senders = kind === "default" ? [] : project.emailSenders.filter((stored) => stored.kind !== SENDER_KIND[kind]);
                    // The changelog waits out a domain's key step and then goes from it (steadyChangelogSender): steps count as done.
                    const done = <Domain extends { keys: unknown[] }>(own: Domain) => ({ ...own, keys: [] });
                    const domains =
                      kind === "changelog" ? { emailDomain: project.emailDomain && done(project.emailDomain), emailDomains: project.emailDomains.map(done) } : {};
                    const from = ownSender({ ...project, ...domains, emailSenders: senders }, kind === "default" ? "FEEDBACK" : SENDER_KIND[kind]);
                    return [kind, from && { name: from.name, address: from.address }];
                  }),
                ) as Record<keyof typeof SENDER_KIND, { name: string | null; address: string } | null>,
              }
            : null,
        }
      : null,
  };
};

const when = (description: string) => z.string().nullable().describe(`${description} (ISO 8601)`).meta({ examples: ["2026-11-18T09:30:00.000Z"] });

/** Who a kind of email comes from on one of the team's verified domains; null: the project's Tuti address. */
const senderFrom = (description: string) =>
  z
    .object({
      name: z.string().nullable().describe("The name it's from; null: the project's").meta({ examples: [null] }),
      address: z.string().describe("The address it's from").meta({ examples: ["updates@example.com"] }),
    })
    .nullable()
    .describe(description);

/** One of the team's own domains, as `email.ownDomain` shows its first. */
const ownDomainFields = {
  address: z.string().nullable().describe("The address replies come from once it's verified; null when not set").meta({ examples: ["support@example.com"] }),
  records: z
    .array(
      z.object({
        type: z.literal("CNAME").describe("The record's type").meta({ examples: ["CNAME"] }),
        name: z.string().describe("Its name").meta({ examples: ["tuti._domainkey.example.com"] }),
        value: z.string().describe("Its value").meta({ examples: ["k3x9q2m7d4w8b5n1c6v0.dkim.tuti.email"] }),
      }),
    )
    .describe("The CNAMEs to add to your DNS: its DKIM record and its return path (a domain added before has its email provider's own DKIM records)"),
  sending: z
    .boolean()
    .describe("Whether mail goes from it now: verified, and not taking a new key (a sender on it gives way to the next meanwhile)")
    .meta({ examples: [true] }),
  verified: z
    .boolean()
    .describe(
      "Whether replies come from the address: its records are found and the email provider has verified the domain, or it was sending when its record was first answered flattened (then `error` says what to fix, and `fixBy` when to fix it by)",
    )
    .meta({ examples: [false] }),
  checkedAt: when("When it was last checked; null before it has"),
  error: z.string().nullable().describe("What went wrong when it last checked; null when nothing did").meta({ examples: [null] }),
  returnPathMissing: z
    .boolean()
    .describe("Whether its return path record (rp.<domain>) wasn't found when it last checked: it still sends, on DKIM alone")
    .meta({ examples: [false] }),
  fixBy: when("When its DNS record must be fixed by: if it's still missing then, the domain is removed; null while it isn't missing").optional(),
  receivedAt: when("When an email forwarded from the address last came (forward it to the support address); null before one has"),
};

const supportEmailOutput = z
  .object({
    address: z.string().nullable().describe("The project's support email address; null until it has one").meta({ examples: ["support@acme.tuti.example.com"] }),
    lastReceivedAt: when("When the latest email came; null before the first"),
    paused: z
      .object({
        at: z.string().describe("When it was paused (ISO 8601)").meta({ examples: ["2026-11-18T09:30:00.000Z"] }),
        reason: z.string().describe("Why").meta({ examples: ["Too many bounces"] }),
      })
      .nullable()
      .describe("Where plans are sold: email paused, as its bounces or complaints went over; replies wait to be emailed till it's resumed. Null when not paused")
      .meta({ examples: [null] }),
    ownDomain: z
      .object({
        included: z.boolean().describe("Whether the project's plan includes email from your own domain").meta({ examples: [true] }),
        ...ownDomainFields,
        domains: z
          .array(z.object({ domain: z.string().describe("The domain").meta({ examples: ["example.com"] }), ...ownDomainFields }))
          .describe("Every domain of your own the project has, its first (the one above) first. Without `senders`, replies come from the first's address and other emails from `updates@` it"),
        senders: z
          .array(
            z.object({
              kind: senderKindInput,
              name: z.string().nullable().describe("The name it's from; null: the project's").meta({ examples: ["Acme Support"] }),
              address: z.string().describe("The address it's from").meta({ examples: ["help@example.com"] }),
            }),
          )
          .describe("The senders set (`support.setEmailSender`), in the order of their kinds; a kind without one goes from `default`'s, and with none set as before"),
        defaults: z
          .object({
            default: senderFrom("Without a default sender: who a kind other than replies, without its own sender, comes from; null: your Tuti address"),
            conversations: senderFrom("Without its own sender: who replies come from; null: your Tuti address"),
            changelog: senderFrom("Without its own sender: who the changelog comes from; null: it isn't emailed"),
            feedback: senderFrom("Without its own sender: who feedback updates come from; null: your Tuti address"),
            signIn: senderFrom("Without its own sender: who sign-in emails come from; null: your Tuti address"),
          })
          .describe("Who each kind of email comes from without its own sender, as it's sent: only senders on domains that send count"),
      })
      .nullable()
      .describe("Sending from your own domain (the fields here are its first domain's); null where the server doesn't offer it"),
  })
  .meta({ id: "SupportEmail", description: "The support inbox's email" });

const supportSettingsFields = {
  inbox: z.boolean().describe(`Whether the support inbox is on: Messages in the widget, and "Ask a person" starts a conversation, while Messages' tab is shown too (widget.get's messages)`).meta({ examples: [true] }),
  draftInstructions: z
    .string()
    .describe(
      "Instructions for replies drafted by AI only (conversations.suggestReply), after the shared ones (assistant.get); empty on most projects. They can be shortened or emptied but take no new text",
    )
    .meta({ examples: ["Keep it short and friendly; sign off as the Acme team."] }),
  teamLanguage: z
    .string()
    .describe("The language the team reads and writes conversations in (a BCP 47 code): the project's default language unless set")
    .meta({ examples: ["en"] }),
  translate: z
    .boolean()
    .describe("Translate conversations: the user's messages in another language are translated into the team's, and the team's replies into the user's (credits, as the translation role)")
    .meta({ examples: [false] }),
  email: supportEmailOutput.nullable().describe("Email; null where the server doesn't receive email"),
};

const settingsOutput = z.object(supportSettingsFields).describe("The support settings as they are now");

/** Every domain a domain is under, itself first (help.acme.com: help.acme.com, acme.com). */
const domainAndParents = (domain: string) =>
  domain
    .split(".")
    .slice(0, -1)
    .map((_, i, labels) => domain.split(".").slice(i).join("."));

export const setEmailSender = defineOperation({
  name: "support.setEmailSender",
  title: "Set an email sender",
  summary:
    "Choose who a kind of email comes from: a name and an address on one of your verified domains. A kind without its own goes from the default sender, and so does one whose domain is removed or stops being verified; with no default, as before. Replies still come back to the project's support address.",
  method: "POST",
  path: "/support/email-sender",
  scope: "write",
  access: "admin",
  errors: [409],
  input: z.object({
    kind: senderKindInput,
    address: z
      .email()
      .max(254)
      .refine((address) => address.lastIndexOf("@") <= 64, "The part before the @ is 64 characters at most")
      .nullable()
      .describe(
        "The address it comes from, on one of your verified domains (`email.ownDomain.domains`; 409 otherwise); null removes the kind's sender. Replies' sender (or the default one, while replies have none) becomes its domain's address, the one to forward to the support address, unless that one was typed (`support.setEmailDomain`'s `address`) or is already forwarded",
      )
      .meta({ examples: ["news@example.com"] }),
    name: z.string().trim().max(100).nullish().describe("The name it comes from; unset or empty: the project's name").meta({ examples: ["Acme News"] }),
  }),
  example: { kind: "changelog", address: "news@example.com", name: "Acme News" },
  output: settingsOutput,
  run: async ({ projectId }, { kind: given, address: wanted, name }) => {
    const kind = SENDER_KIND[given];
    if (!wanted) {
      await changeSender(projectId, (tx) => tx.projectEmailSender.deleteMany({ where: { projectId, kind } }));
      return supportSettings(projectId);
    }
    if (!emailProvider().domains) {
      throw new OperationError(409, "ses_off", "This server doesn't send email from teams' own domains");
    }
    const address = wanted.toLowerCase();
    const domain = address.slice(address.lastIndexOf("@") + 1);
    const data = { address, name: name || null };
    await changeSender(projectId, async (tx) => {
      const verified = { projectId, domain, verifiedAt: { not: null } };
      if (!(await tx.emailDomain.findFirst({ where: verified })) && !(await tx.projectEmailDomain.findFirst({ where: verified }))) {
        throw new OperationError(409, "not_verified", "Use an address on one of your verified domains");
      }
      await tx.projectEmailSender.upsert({ where: { projectId_kind: { projectId, kind } }, create: { projectId, kind, ...data }, update: data });
    });
    return supportSettings(projectId);
  },
});

/**
 * Changes a sender under the project's domain lock (the one setEmailDomain takes), then moves the address its domain is
 * written to (forwarding, the docs' escalation) to the one replies come from (repliesFrom), as a domain added by name has
 * only support@ it. Only an address Tuti chose (`addressFollows`) and not yet forwarded: one the team typed (support@ the
 * domain too), or mail already reaches, stays.
 */
/**
 * Who replies come from once their domain sends, from the stored senders: Conversations' own while its domain is verified
 * (or is `also`, a domain being added), else the Default one's. ownSender's choice without what holds a domain back for a
 * while (a key step, the plan), so an address follows the sender it will send from, not only the one sending right now.
 */
async function repliesFrom(tx: Prisma.TransactionClient, projectId: string, also?: string): Promise<{ domain: string; address: string } | null> {
  const senders = await tx.projectEmailSender.findMany({ where: { projectId, kind: { in: ["CONVERSATIONS", "DEFAULT"] } }, select: { kind: true, address: true } });
  for (const kind of ["CONVERSATIONS", "DEFAULT"] as const) {
    const address = senders.find((one) => one.kind === kind)?.address;
    if (!address) {
      continue;
    }
    const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
    const where = { projectId, domain, verifiedAt: { not: null } };
    if (domain === also || (await tx.emailDomain.findFirst({ where })) || (await tx.projectEmailDomain.findFirst({ where }))) {
      return { domain, address };
    }
  }
  return null;
}

async function changeSender(projectId: string, change: (tx: Prisma.TransactionClient) => Promise<unknown>) {
  await withEmailDomainLocks([projectId], async (tx) => {
    await change(tx);
    await followReplies(tx, projectId);
  });
}

/** The domain replies come from takes their sender's address, where Tuti chose it and nothing's forwarded yet (changeSender). */
async function followReplies(tx: Prisma.TransactionClient, projectId: string) {
  const replies = await repliesFrom(tx, projectId);
  if (replies) {
    const where = { projectId, domain: replies.domain, receivedAt: null, address: { not: replies.address }, addressFollows: true };
    const moved = { address: replies.address, addressFollows: true };
    await tx.emailDomain.updateMany({ where, data: moved });
    await tx.projectEmailDomain.updateMany({ where, data: moved });
  }
}

/** A domain name: dot-separated labels of letters, digits and inner hyphens. */
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Own domains a project can have (EP3). */
export const MAX_EMAIL_DOMAINS = 10;

/** Which of the project's own domains (`email.ownDomain.domains`); unset: its first. */
const ownDomainInput = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .optional()
  .describe("Which of your domains (`email.ownDomain.domains`); unset: the first")
  .meta({ examples: ["example.com"] });

export const setEmailDomain = defineOperation({
  name: "support.setEmailDomain",
  title: "Set the email domain",
  summary:
    "Send replies by email from your own address: its domain's two CNAMEs (`email.ownDomain.records`) go in your DNS. Replies come from it once they're found and the domain is verified (`support.checkEmailDomain`); otherwise from the project's support address.",
  method: "POST",
  path: "/support/email-domain",
  scope: "write",
  access: "admin",
  errors: [402, 409],
  input: z.object({
    address: z
      .email()
      .max(254)
      .optional()
      .describe(
        "The address to send from (`support@yourcompany.com`), or `domain` alone. One on another domain adds that domain beside the first (`email.ownDomain.domains`), which replies still come from; 10 domains at most (409). A domain is one project's alone. Where plans are sold, it takes a plan with email from your own domain (402)",
      )
      .meta({ examples: ["support@example.com"] }),
    domain: z
      .string()
      .trim()
      .toLowerCase()
      .max(253)
      .optional()
      .describe("Instead of `address`: the domain alone (`yourcompany.com`). A new one's address is `support@` it; one the project has keeps its own")
      .meta({ examples: ["example.com"] }),
    first: z
      .boolean()
      .optional()
      .describe("Only the first domain: an address on another domain than a first the project has is refused (409), not added beside it"),
    adding: z
      .boolean()
      .optional()
      .describe("Only a new domain: an address on a domain the project already has is refused (409), not made that domain's address"),
  }),
  example: { address: "support@example.com" },
  output: settingsOutput,
  run: async ({ projectId }, { address: given, domain: named, first: onlyFirst, adding }) => {
    const api = emailProvider().domains;
    const support = supportDomain();
    if (!api || !support) {
      throw new OperationError(409, "ses_off", "This server doesn't send email from teams' own domains");
    }
    await requirePlan(projectId, "emailDomain");
    // The domain alone (Settings' "Add domain"): pasted as a link or not.
    const address = given?.toLowerCase() ?? null;
    const domain = address ? address.slice(address.lastIndexOf("@") + 1) : (named ?? "").replace(/^https?:\/\//, "").replace(/[/:?#].*$/, "");
    if (!address && !HOSTNAME.test(domain)) {
      throw new OperationError(400, "invalid_domain", "Enter a domain like yourcompany.com");
    }
    if (!domain.includes(".") || domain === support || domain.endsWith(`.${support}`)) {
      throw new OperationError(400, "invalid_domain", address ? "Use an address on your own domain" : "Use your own domain");
    }
    // One change at a time to the project's domains, and to this domain and those above it.
    await projectDomains(projectId);
    await withEmailDomainLocks([projectId, ...domainAndParents(domain)], async (tx) => {
      const first = await tx.emailDomain.findUnique({ where: { projectId } });
      const further = first?.domain === domain ? null : await tx.projectEmailDomain.findFirst({ where: { projectId, domain } });
      const current = first?.domain === domain ? first : further;
      // Settings adds a first alone: one another admin added meanwhile isn't joined by a domain it can't show.
      if (onlyFirst && first && first.domain !== domain) {
        throw new OperationError(409, "domain_set", `Remove ${first.domain} first`);
      }
      // Settings' "Add domain" adds one: an address on one it has (another admin's, since the page was read) would change
      // where that domain's emails come from, unseen.
      if (adding && current) {
        throw new OperationError(409, "domain_added", `${domain} is already added`);
      }
      if (!current) {
        // Each is checked daily and held at the provider, whose account has room for so many: no project takes it all.
        if ((first ? 1 : 0) + (await tx.projectEmailDomain.count({ where: { projectId } })) >= MAX_EMAIL_DOMAINS) {
          throw new OperationError(409, "domain_limit", `A project can have up to ${MAX_EMAIL_DOMAINS} domains. Remove one first.`);
        }
        // Every new domain signs with the server's key (docs/plan.md, Email providers, EP3); a server without it keeps the
        // domains it has, and their addresses can still change.
        if (!projectEmailDkimKey()) {
          throw new OperationError(409, "dkim_key_missing", "This server can't add domains until its operator sets its DKIM key (PROJECT_EMAIL_DKIM_KEY)");
        }
        // In either table: a domain is one project's.
        if ((await tx.emailDomain.findUnique({ where: { domain } })) || (await tx.projectEmailDomain.findUnique({ where: { domain } }))) {
          throw new OperationError(409, "domain_taken", "Another project sends from this domain");
        }
        // SES has one identity per domain, and a domain sends as a verified domain above it allows.
        for (const name of domainAndParents(domain)) {
          const identity = await api.get(name);
          if (!identity || identity.projectId === projectId) {
            continue;
          }
          // Left by a project since deleted: free again.
          if (identity.projectId && !(await tx.project.findUnique({ where: { id: identity.projectId }, select: { id: true } }))) {
            await api.forget(identity.projectId, name);
            continue;
          }
          // The server's own (no project), the domain itself, or a domain above it that sends.
          if (!identity.projectId || name === domain || identity.verified) {
            throw new OperationError(409, "domain_taken", "This domain is set up for sending elsewhere");
          }
        }
        // On the server's own records, leading to a token of the domain's own; the provider is given it once Tuti finds them
        // (checkEmailDomain). The project's first goes where the release before reads it, any after it beside it.
        // The domain alone: the stored replies sender's address where it's on this domain (one kept when the domain was
        // removed, the domain now added back), else support@ it, as Settings asked for before; either follows replies' sender.
        const replies = address ? null : await repliesFrom(tx, projectId, domain);
        const chosen = replies?.domain === domain ? replies.address : `support@${domain}`;
        const data = { projectId, domain, address: address ?? chosen, addressFollows: !address, token: randomBytes(10).toString("hex") };
        await (first ? tx.projectEmailDomain.create({ data }) : tx.emailDomain.create({ data: { ...data, dkimTokens: [] } }));
      } else if (address) {
        // Another address on the domain hasn't been forwarded yet; the team's own stays put (changeSender).
        const data = { address, addressFollows: false, ...(address !== current.address && { receivedAt: null }) };
        await (current === first ? tx.emailDomain.update({ where: { projectId }, data }) : tx.projectEmailDomain.update({ where: { domain }, data }));
      }
    });
    return supportSettings(projectId);
  },
});

export const checkEmailDomainOperation = defineOperation({
  name: "support.checkEmailDomain",
  title: "Check the email domain",
  summary: "Check now whether your domain's records are in place and it's verified (it's checked again daily on its own)",
  method: "POST",
  path: "/support/email-domain/check",
  scope: "write",
  access: "admin",
  errors: [404],
  input: z.object({ domain: ownDomainInput }),
  output: settingsOutput,
  run: async ({ projectId }, { domain }) => {
    if (!(await checkEmailDomain(projectId, undefined, "team", domain))) {
      throw new OperationError(404, "not_found", "No domain to check");
    }
    return supportSettings(projectId);
  },
});

/**
 * Internal: Settings → Inbox › Email's "Send a test email": one to whoever asks, from the team's verified address, under
 * the project's tenant, as replies go. People only: it goes to their own address.
 */
export const testEmailDomain = defineOperation({
  name: "support.testEmailDomain",
  title: "Send a test email from the email domain",
  summary: "Email yourself a test from the project's verified address, as replies are sent.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({}),
  output: z.object({}),
  run: async ({ actor, projectId }) => {
    const userId = person(actor, "sends a test email");
    const domain = supportDomain();
    const provider = emailProvider();
    if (!provider.domains || !domain) {
      throw new OperationError(409, "ses_off", "This server doesn't send email from teams' own domains");
    }
    await requirePlan(projectId, "emailDomain");
    const [own, project, user] = await Promise.all([
      prisma.emailDomain.findUnique({ where: { projectId }, include: { keys: stepsAtSender() } }),
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true } }),
      prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } }),
    ]);
    if (!own?.verifiedAt) {
      throw new OperationError(409, "not_verified", "Your address isn't verified yet: check it first");
    }
    // Its provider is checking it again with the server's new key (EP3): replies come from the support address meanwhile.
    if (!sendsFrom(own)) {
      throw new OperationError(409, "key_step", "Your address is being checked again with a new key: try again later");
    }
    // Without a mail server, sendEmail only logs it: not a test of anything.
    if (!emailConfigured()) {
      throw new OperationError(409, "email_off", "This server doesn't send email (SMTP_HOST isn't set)");
    }
    try {
      await sendEmail({
        to: user.email,
        from: `"${project.name.replace(/["\\\r\n]/g, "")}" <${own.address}>`,
        ...(await provider.sending(projectId, domain, own.domain)),
        ...emailDomainTestEmail({ projectName: project.name, address: own.address }),
      });
    } catch (error) {
      log.warn("A test email from a team's own address failed", { projectId, error });
      throw new OperationError(502, "email_failed", `The test email couldn't be sent: ${String(error).slice(0, 200)}`);
    }
    return {};
  },
});

/**
 * Internal: Settings → Inbox › Email's one-click DNS: while the team's own address waits for its DKIM records, its DNS
 * provider's link that adds them (Domain Connect), coming back to the page; null where there's none. Read on its own,
 * so the page doesn't wait for its lookups.
 */
export const getEmailDomainConnect = defineOperation({
  name: "settings.emailDomainConnect",
  title: "Get the email domain's one-click DNS link",
  summary: "Settings → Inbox › Email: the own address's DNS provider's link that adds its records in one click, while it waits for them; null where there's none.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z.object({ oneClick: z.object({ provider: z.string(), url: z.string() }).nullable() }),
  run: async ({ projectId }) => {
    const [own, row, { slug }] = await Promise.all([
      supportSettings(projectId).then((settings) => settings.email?.ownDomain),
      prisma.emailDomain.findUnique({ where: { projectId }, select: { domain: true, token: true } }),
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } }),
    ]);
    if (!own?.included || own.verified || !row) {
      return { oneClick: null };
    }
    const returnTo = new URL(`/app/${slug}/settings/email`, appUrl()).href;
    // On the server's own records (EP3): their template, beside the one for SES's own, since a DNS provider can't be asked which version of one it has.
    const host = supportDomain();
    if (row.token && host) {
      return { oneClick: await oneClickDns(row.domain, "email-records", { token: row.token, mailhost: host }, returnTo) };
    }
    const dkim = own.records.map((record) => record.name.split("._domainkey."));
    return dkim.length === 3 ? { oneClick: await oneClickDns(dkim[0]![1]!, "email-domain", { dkim1: dkim[0]![0]!, dkim2: dkim[1]![0]!, dkim3: dkim[2]![0]! }, returnTo) } : { oneClick: null };
  },
});

/**
 * Internal: Settings → Inbox › Email's forwarding guide: who receives the own address's email (its domain's MX), until
 * an email forwarded from it has come; null then, or without an address. Read on its own, as above.
 */
export const getEmailReceiver = defineOperation({
  name: "settings.emailReceiver",
  title: "Get who receives the own address's email",
  summary: "Settings → Inbox › Email: the mail provider of the own address's domain, for how to forward it, until it's forwarded.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z.object({ receiver: z.union([z.object({ name: z.string(), docs: z.string() }), z.enum(["none", "other"])]).nullable() }),
  run: async ({ projectId }) => {
    const own = (await supportSettings(projectId)).email?.ownDomain;
    if (!own?.address || own.receivedAt) {
      return { receiver: null };
    }
    return { receiver: await mxHosts(own.address.slice(own.address.lastIndexOf("@") + 1)).then(mailProvider, () => "other" as const) };
  },
});

export const removeEmailDomain = defineOperation({
  name: "support.removeEmailDomain",
  title: "Remove the email domain",
  summary:
    "Stop sending from your own domain, and the email provider forgets it. Removing the first, replies come from the project's support address again until the next of its domains (`email.ownDomain.domains`), which takes its place, is verified.",
  method: "DELETE",
  path: "/support/email-domain",
  scope: "write",
  access: "admin",
  input: z.object({ domain: ownDomainInput }),
  output: settingsOutput,
  run: async ({ projectId }, { domain }) => {
    await dropEmailDomain(projectId, undefined, domain);
    // Replies' own sender on the domain gone: they come from the default one now, whose domain's address follows it.
    await withEmailDomainLocks([projectId], (tx) => followReplies(tx, projectId));
    return supportSettings(projectId);
  },
});

/**
 * Internal: Settings → Inbox › General's setup steps done: the widget seen on a site with its Messages tab (so people
 * can write from it), the support email working (its first email in; null where the server takes no email), single sign-on set up; and how people can write
 * in now, as the portal's "Contact us" says it (supportContact): the widget's Messages tab, and email (the support
 * address once Messages is on or an email to it has come in, not one made for sending alone; the team's own once one
 * came through it).
 */
export const getInboxSettings = defineOperation({
  name: "settings.inbox",
  title: "Get Inbox › General",
  summary: "Settings → Inbox › General: its setup steps done (the widget, the support email, single sign-on), and how people can write in now.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z.object({
    setup: z.object({ widget: z.boolean(), email: z.boolean().nullable(), sso: z.boolean() }),
    contact: z.object({ messages: z.boolean(), email: z.boolean() }),
  }),
  run: async ({ projectId }) => {
    const [project, email] = await Promise.all([
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, widgetSeenAt: true, ssoSecret: true } }),
      supportDomain() === null ? null : supportEmailReceived(projectId),
    ]);
    const contact = await supportContact(project.slug);
    return {
      setup: { widget: project.widgetSeenAt !== null && !!contact?.messages, email, sso: project.ssoSecret !== null },
      contact: { messages: contact?.messages ?? false, email: !!contact?.email },
    };
  },
});

export const getSupportSettings = defineOperation({
  name: "support.get",
  title: "Get the support settings",
  summary: "Get the support inbox's settings: whether it's on, the team's instructions for replies drafted by AI, the team's language and whether conversations are translated, and its email.",
  method: "GET",
  path: "/support",
  scope: "read",
  access: "team",
  input: z.object({}),
  output: settingsOutput,
  run: async ({ projectId }) => supportSettings(projectId),
});

export const updateSupportSettings = defineOperation({
  name: "support.update",
  title: "Update the support settings",
  summary:
    "Turn the support inbox on or off, give the project its support email address, shorten or empty the drafts-only AI instructions, or set the team's language and whether conversations are translated. Turning the inbox on gives the project its address too, where the server receives email.",
  method: "PATCH",
  path: "/support",
  scope: "write",
  access: "admin",
  errors: [409, 503],
  input: z
    .object({
      inbox: z
        .boolean()
        .optional()
        .describe("Turn the support inbox on or off; it takes “Ask a person” after a Tuti AI answer too (docs.escalate), while Messages' tab is shown (widget.update's messages turns both on)")
        .meta({ examples: [true] }),
      email: z
        .literal(true)
        .optional()
        .describe("true gives the project its support email address, which is its for good (409 where the server doesn't receive email)")
        .meta({ examples: [true] }),
      draftInstructions: z
        .string()
        .trim()
        .max(MAX_DRAFT_INSTRUCTIONS, "Keep the instructions under 2,000 characters")
        .optional()
        .describe(
          "Shorten or empty the instructions for replies drafted by AI only (conversations.suggestReply). They take no new text: anything but the saved text with words cut out is refused (400); drafts follow the shared instructions (assistant.update)",
        )
        .meta({ examples: [""] }),
      teamLanguage: z
        .string()
        .trim()
        .max(35)
        .transform((value, ctx) => languageCode(value) ?? (ctx.addIssue("Give a language code, like en or pt-BR"), z.NEVER))
        .optional()
        .describe("The language the team reads and writes conversations in: a BCP 47 code, like en or pt-BR")
        .meta({ examples: ["en"] }),
      translate: z
        .boolean()
        .optional()
        .describe("Turn Translate conversations on or off: the user's messages translated into the team's language, and replies into theirs")
        .meta({ examples: [true] }),
    })
    .refine((input) => Object.values(input).some((value) => value !== undefined), "Send inbox, email, draftInstructions, teamLanguage or translate")
    .meta({ anyOf: [{ required: ["inbox"] }, { required: ["email"] }, { required: ["draftInstructions"] }, { required: ["teamLanguage"] }, { required: ["translate"] }] }),
  example: { inbox: true },
  output: settingsOutput,
  run: async ({ projectId }, input) => {
    if (input.translate && !aiEnabled()) {
      throw new OperationError(503, "ai_unavailable", "AI isn't set up on this server, so conversations can't be translated");
    }
    // Drafts read the shared instructions; the drafts-only ones a project has stay until emptied, and take no new text (ST24).
    // Only cut from: what's sent is the saved words in order with some taken out (empty, or unchanged, included). Whole
    // words, so new text can't be spelt out of letters kept here and there.
    // ponytail: read then write, so a save racing another can bring back at most text that was there.
    if (input.draftInstructions !== undefined) {
      const { supportDraftInstructions: saved } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { supportDraftInstructions: true } });
      // Words and punctuation marks, each on its own, so a sentence can end early ("Be brief and kind." → "Be brief.").
      // Marks (accents, vowel signs) and an apostrophe or any dash (U+2011's too) inside a word stay in it, so dropping one can't make another
      // ("can’t" isn't "can").
      const words = (text: string): string[] => text.normalize("NFC").match(/[\p{L}\p{M}\p{N}]+(?:['’\p{Pd}][\p{L}\p{M}\p{N}]+)*|[^\s\p{L}\p{M}\p{N}]/gu) ?? [];
      const savedWords = words(saved);
      let at = 0;
      for (const word of words(input.draftInstructions)) {
        const found = savedWords.indexOf(word, at);
        at = found === -1 ? -1 : found + 1;
        if (at === -1) break;
      }
      if (at === -1) {
        throw new OperationError(400, "draft_instructions_closed", "Instructions only for drafts can be shortened or emptied, not added to: put new ones in the instructions on Tuti AI › Answers, which drafts follow too", "draftInstructions");
      }
    }
    if (input.email && !supportDomain()) {
      throw new OperationError(409, "email_off", "This server doesn't receive email (SUPPORT_EMAIL_DOMAIN isn't set)");
    }
    // Turning Messages on gives it the address too (where the server receives email), so replies can be emailed. The
    // address first: if that fails, Messages stays off, as the switch shows, and trying again does both.
    if (input.email || (input.inbox && supportDomain())) {
      await mailSubdomain(projectId);
    }
    if (input.inbox !== undefined || input.draftInstructions !== undefined || input.teamLanguage !== undefined || input.translate !== undefined) {
      await prisma.project.update({
        where: { id: projectId },
        data: {
          ...(input.inbox !== undefined && { supportInbox: input.inbox }),
          ...(input.draftInstructions !== undefined && { supportDraftInstructions: input.draftInstructions }),
          ...(input.teamLanguage !== undefined && { teamLanguage: input.teamLanguage }),
          ...(input.translate !== undefined && { translateConversations: input.translate }),
        },
      });
    }
    return supportSettings(projectId);
  },
});
