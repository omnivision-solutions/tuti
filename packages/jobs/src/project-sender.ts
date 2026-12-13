import { type EmailSenderKind, prisma } from "@tuti/db";
import type { RawSend } from "@tuti/email";
import { planIncludes, plansEnabled } from "@tuti/shared";

import { sendsFrom, stepsAtSender } from "./email-domains";
import { type BulkAnswer, type BulkEmail, emailProvider } from "./email-provider";
import { mailSubdomain, oldFormRefused, onHost, projectAddress } from "./mail-subdomain";

/** What sendingDomain reads of a project's own domain: select it so wherever a project's sender is worked out. */
export const sendingDomainSelect = () => ({ domain: true, verifiedAt: true, keys: stepsAtSender() });

/**
 * The one check of whether a project's email goes from one of the team's own domains: once the provider has it
 * verified, on a plan with it. Null: not from this one. ownSender asks it of each domain.
 */
export const sendingDomain = <Domain extends { verifiedAt: Date | null; keys: unknown[] }>(project: { plan: Parameters<typeof planIncludes>[0]; emailDomain: Domain | null }) =>
  sendsFrom(project.emailDomain) && emailProvider().domains && planIncludes(project.plan, "emailDomain") ? project.emailDomain : null;

/** The kinds of a project's mail with a sender each (docs/plan.md, Email providers, EP9); the rest goes from `DEFAULT`'s. */
export type EmailKind = Exclude<EmailSenderKind, "DEFAULT">;

/** What ownSender reads of a project: select it so wherever a project's sender is worked out. */
export const ownSenderSelect = () =>
  ({
    plan: true,
    emailDomain: { select: { ...sendingDomainSelect(), address: true } },
    emailDomains: { select: { ...sendingDomainSelect(), address: true } },
    emailSenders: { select: { kind: true, name: true, address: true } },
  }) as const;

type SenderDomain = { domain: string; address: string; verifiedAt: Date | null; keys: unknown[] };
type OwnSenderProject = {
  plan: Parameters<typeof planIncludes>[0];
  emailDomain: SenderDomain | null;
  emailDomains: SenderDomain[];
  emailSenders: { kind: EmailSenderKind; name: string | null; address: string }[];
};

/**
 * Who a kind of a project's mail comes from on its own domains (EP9), or null: from the default address. The kind's
 * sender, else the project's default sender, else (none set, as before senders) the first domain: replies from its
 * address, the rest from `updates@` it. Each only while its domain sends (sendingDomain), so a sender whose domain was
 * removed or isn't verified gives way to the next, never to a refused send. `name`: null, the project's.
 */
export function ownSender(project: OwnSenderProject, kind: EmailKind): { domain: string; address: string; name: string | null } | null {
  const domainOf = (address: string) => address.slice(address.lastIndexOf("@") + 1);
  const sends = (domain: SenderDomain | null): domain is SenderDomain => !!sendingDomain({ plan: project.plan, emailDomain: domain });
  const domains = [project.emailDomain, ...project.emailDomains].filter(sends);
  for (const wanted of [kind, "DEFAULT"]) {
    const sender = project.emailSenders.find((s) => s.kind === wanted);
    const domain = sender && domains.find((own) => own.domain === domainOf(sender.address));
    if (domain) {
      return { domain: domain.domain, address: sender.address, name: sender.name };
    }
  }
  const first = project.emailDomain;
  return first && sends(first) ? { domain: first.domain, address: kind === "CONVERSATIONS" ? first.address : `updates@${first.domain}`, name: null } : null;
}

/** A sender's display name, quotes and line breaks dropped. */
export const fromName = (name: string) => name.replace(/["\\\r\n]/g, "");

export type ProjectSender = { from?: string; replyTo?: string; send?: RawSend; bulk?: (email: BulkEmail) => Promise<BulkAnswer> };

/**
 * Who a project's own emails to its users come from (docs/plan.md, Support inbox, item 13): "shipped",
 * portal sign-in links and password resets, "<name> gave you access". From `"<Project>" <<name>@<SUPPORT_EMAIL_DOMAIN>>`
 * where the project's address is on the host (Email providers, EP7), else `<updates@<name>.<SUPPORT_EMAIL_DOMAIN>>`
 * (or `updates@` the team's own domain once the provider has it
 * verified, on a plan with it), through the provider and under the project's tenant there (`emailProvider`), Reply-To the project's support address
 * when its inbox is on and the Inbox product isn't off (so answers land there), else `replyTo` as before. Without SUPPORT_EMAIL_DOMAIN,
 * nothing changes: EMAIL_FROM and `replyTo`. Spread into sendEmail.
 */
export async function projectSender(projectId: string, kind: EmailKind, replyTo?: string): Promise<ProjectSender>;
/**
 * `ownOnly`: from the team's own domain or not at all (null), read once with the sender it gives (EP5's changelog emails).
 * `bulk`: with the provider's bulk send too, where it has one (EP8's changelog emails).
 */
export async function projectSender(projectId: string, kind: EmailKind, replyTo: string | undefined, options: { ownOnly: boolean; bulk?: boolean }): Promise<ProjectSender | null>;
export async function projectSender(projectId: string, kind: EmailKind, replyTo?: string, options?: { ownOnly: boolean; bulk?: boolean }): Promise<ProjectSender | null> {
  const domain = process.env.SUPPORT_EMAIL_DOMAIN?.trim().toLowerCase();
  if (!domain) {
    return options?.ownOnly ? null : { replyTo };
  }
  const [project, subdomain] = await Promise.all([
    prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { name: true, supportInbox: true, productsOff: true, ...ownSenderSelect() },
    }),
    mailSubdomain(projectId),
  ]);
  const sender = ownSender(project, kind);
  const own = sender?.domain ?? null;
  if (options?.ownOnly && !own) {
    return null;
  }
  const refused = !own && oldFormRefused(projectId, subdomain);
  if (refused) {
    throw new Error(refused);
  }
  return {
    from: `"${fromName(sender?.name ?? project.name)}" <${sender ? sender.address : onHost(subdomain) ? `${subdomain}@${domain}` : `updates@${subdomain}.${domain}`}>`,
    replyTo: project.supportInbox && !project.productsOff.includes("INBOX") ? projectAddress(subdomain, domain) : replyTo,
    ...(await emailProvider().sending(projectId, domain, own)),
    ...(options?.bulk && emailProvider().bulk && { bulk: await emailProvider().bulk!.sending(projectId, domain, own) }),
  };
}

/**
 * Whether a project's news (its "shipped" emails) waits: while its email is paused (its bounces or
 * complaints went over, packages/jobs/src/email-limits.ts), as its replies do. Sign-in links never
 * wait (people need to sign in).
 */
export async function projectEmailWaits(projectId: string): Promise<boolean> {
  // Only where projects are paused at all: a server that stops selling plans lets them all go.
  if (!plansEnabled()) {
    return false;
  }
  const { emailPausedAt } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { emailPausedAt: true } });
  return !!emailPausedAt;
}

/**
 * What changelogEmailNeeds says is missing: its line in a few words (the editor's Email row, the API's), and the
 * settings page (`/app/<project>/settings/<page>`, named `place`) where it's fixed.
 */
export const CHANGELOG_EMAIL_NEEDS = {
  plan: { line: "Needs a plan with your own email domain", page: "billing", place: "Settings → Billing" },
  // Own domains are set up on the Inbox's Email page, not found while the Inbox is off.
  inbox: { line: "Needs the Inbox on, for your own email domain", page: "general", place: "Settings → General" },
  domain: { line: "Needs your own email domain", page: "email", place: "Settings → Inbox › Email" },
  verify: { line: "Needs your email domain verified", page: "email", place: "Settings → Inbox › Email" },
} as const;

/**
 * What a project needs before its changelog is emailed to subscribers (docs/plan.md, Email providers, EP5), or null: it
 * can be. Where a provider is set (one with teams' own domains), a list the team can fill itself goes from the team's
 * domain or not at all: from one the sender would send from (sendingDomain), so a domain it would fall back from
 * doesn't count. `plan`: the plan doesn't include an own domain; `inbox`: the Inbox, where one is set up, is off; `domain`:
 * none added; `verify`: not one sent from yet.
 * A server on plain SMTP emails them as before. Subscribers are kept either way.
 */
export async function changelogEmailNeeds(projectId: string): Promise<keyof typeof CHANGELOG_EMAIL_NEEDS | null> {
  if (!emailProvider().domains) {
    return null;
  }
  const { project, sender } = await steadyChangelogSender(projectId);
  if (sender) {
    return null;
  }
  return !planIncludes(project.plan, "emailDomain") ? "plan" : project.productsOff.includes("INBOX") ? "inbox" : !project.emailDomain && project.emailDomains.length === 0 ? "domain" : "verify";
}

/**
 * Who the changelog goes from once any key step standing is done (EP3): a step holds a domain's mail only till it's done,
 * so its entries wait for it (changelogKeyStep) and it counts as sending, as Settings still shows it verified.
 */
async function steadyChangelogSender(projectId: string) {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { productsOff: true, ...ownSenderSelect() } });
  const stepsDone = <Domain extends { keys: unknown[] }>(domain: Domain) => ({ ...domain, keys: [] });
  const sender = ownSender({ ...project, emailDomain: project.emailDomain && stepsDone(project.emailDomain), emailDomains: project.emailDomains.map(stepsDone) }, "CHANGELOG");
  return { project, sender };
}

/** Whether the domain the changelog goes from (steadyChangelogSender) is taking a new key at the sender. */
export async function changelogKeyStep(projectId: string): Promise<boolean> {
  const { project, sender } = await steadyChangelogSender(projectId);
  if (!sender) {
    return false;
  }
  // In whichever table the domain is: `email_domain_key` for the project's first, `project_email_domain_key` for the others.
  const where = { domain: sender.domain, ...stepsAtSender().where };
  const count = project.emailDomain?.domain === sender.domain ? prisma.emailDomainKey.count({ where }) : prisma.projectEmailDomainKey.count({ where });
  return (await count) > 0;
}
