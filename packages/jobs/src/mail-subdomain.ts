import { prisma } from "@tuti/db";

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
