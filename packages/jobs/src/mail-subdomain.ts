import { prisma } from "@tuti/db";
import { log, projectEmailOnHost, senderSendsFromSubdomains } from "@tuti/shared";

/**
 * The longest mail name given: `<name>+<32-character reply token>` must fit the 64 characters a local part may have
 * (docs/plan.md, Email providers, EP7). Names given before this may be longer, and keep the old form only.
 */
export const MAX_MAIL_NAME = 31;

/**
 * Names no project gets (each kept as a `mail_subdomain` row with no project, so the release before sees them taken),
 * and `<name>@<SUPPORT_EMAIL_DOMAIN>` never takes mail for, whoever holds the row: the host's own role addresses
 * (RFC 2142) and those mail systems send from (a project mailing from them would pass for the domain itself), those a certificate authority may email to prove control of the domain (the CA/Browser Forum's
 * Baseline Requirements, 3.2.2.4.4: whoever reads them could get a certificate for every project's address), and the
 * labels the server's DKIM and return-path records sit under (EP3).
 */
export const RESERVED_MAIL_NAMES = [
  "abuse", "admin", "administrator", "dkim", "hostmaster", "info", "mailer-daemon", "no-reply", "noc", "noreply", "postmaster", "rp", "sales", "security",
  "support", "webmaster",
];

/**
 * The project's mail subdomain, chosen from its slug the first time (with a number added if that's
 * taken: `acme-2`), and its for good: it doesn't follow slug changes, and nobody else ever gets it.
 * A slug longer than MAX_MAIL_NAME is cut so the name, number included, fits, never ending in a dash.
 */
export async function mailSubdomain(projectId: string): Promise<string> {
  const existing = await prisma.mailSubdomain.findUnique({ where: { projectId }, select: { subdomain: true } });
  if (existing) {
    return existing.subdomain;
  }
  const { slug } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } });
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    const subdomain = slug.slice(0, MAX_MAIL_NAME - suffix.length).replace(/-+$/, "") + suffix;
    const taken = await prisma.mailSubdomain.findUnique({ where: { subdomain }, select: { projectId: true } });
    if (taken) {
      if (taken.projectId === projectId) {
        return subdomain;
      }
      continue;
    }
    try {
      await prisma.mailSubdomain.create({ data: { subdomain, projectId } });
      return subdomain;
    } catch {
      // Taken meanwhile (by another project, or this one in another request): look again.
      const mine = await prisma.mailSubdomain.findUnique({ where: { projectId }, select: { subdomain: true } });
      if (mine) {
        return mine.subdomain;
      }
    }
  }
}

/** Whether a mail name takes the new form, `<name>@<SUPPORT_EMAIL_DOMAIN>`: on this server, within the limit, not reserved. */
export const onHost = (name: string) => projectEmailOnHost() && name.length <= MAX_MAIL_NAME && !RESERVED_MAIL_NAMES.includes(name);

/**
 * A project's address on SUPPORT_EMAIL_DOMAIN (`token`: a conversation's reply address on it), as it sends and shows it:
 * `<name>[+<token>]@<domain>` where PROJECT_EMAIL_ON_HOST is on and the name takes it (docs/plan.md, Email providers, EP7),
 * else the old `support[+<token>]@<name>.<domain>`. Both receive (EP6).
 */
export function projectAddress(name: string, domain: string, token?: string): string {
  const plus = token ? `+${token}` : "";
  return onHost(name) ? `${name}${plus}@${domain}` : `support${plus}@${name}.${domain}`;
}

/**
 * Why a project's email can't go from its address, or null: one left on the old form can't be sent with a sender that
 * can't send from subdomains of the host (`subdomains`), so it's refused, never sent unsigned, until its name is renamed
 * by hand. Logged for the operator, unless `quiet` (a page asking whether replies will be emailed, not a send).
 */
export function oldFormRefused(projectId: string, name: string, { subdomains = senderSendsFromSubdomains(), quiet = false } = {}): string | null {
  if (subdomains || onHost(name)) {
    return null;
  }
  if (!quiet) {
    log.error("A project's email was refused: its mail name keeps the old address, which this server's email provider can't send from", { projectId, name });
  }
  return `This project's address, on ${name}, can't be sent from on this server: its mail name needs renaming (docs/support-email.md)`;
}

/**
 * On start, with the new form on: the projects whose mail names keep the old form (longer than MAX_MAIL_NAME, or reserved),
 * named in the log each time until they're renamed by hand. The server still starts.
 */
export async function logOldFormProjects() {
  if (!projectEmailOnHost() || !process.env.SUPPORT_EMAIL_DOMAIN?.trim()) {
    return;
  }
  const names = await prisma.mailSubdomain.findMany({ where: { projectId: { not: null } }, select: { subdomain: true, projectId: true } });
  const left = names.filter(({ subdomain }) => !onHost(subdomain));
  if (left.length > 0) {
    log.warn(
      senderSendsFromSubdomains()
        ? "These projects' mail names keep their old addresses, support@<name>.<domain>: rename them by hand (docs/support-email.md)"
        : "These projects' mail names keep their old addresses, which this server's email provider can't send from, so their email is refused: rename them by hand (docs/support-email.md)",
      { projects: left.map(({ subdomain, projectId }) => ({ name: subdomain, projectId })) },
    );
  }
}
