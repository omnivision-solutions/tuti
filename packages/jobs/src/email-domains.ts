import { type EmailDomain, type Prisma, prisma } from "@tuti/db";
import { log } from "@tuti/shared";
import { emailProvider } from "./email-provider";
import type { JobLogger, JobResult } from "./index";

/**
 * Asks the provider (Amazon SES) whether a project's own domain may send (docs/plan.md, Support inbox, item 11), and keeps
 * the answer: verified once SES finds its DKIM records, and no longer when it stops (replies come from
 * the project's support address meanwhile, with why on Settings → Inbox › Email). Null without a provider that has
 * teams' domains, or without a domain.
 */
export async function checkEmailDomain(projectId: string, now = new Date()) {
  const api = emailProvider().domains;
  const domain = await prisma.emailDomain.findUnique({ where: { projectId } });
  if (!api || !domain) {
    return null;
  }
  const identity = await api.get(domain.domain);
  // Only the identity added for this project: SES has one per domain.
  const verified = !!identity && identity.verified && identity.projectId === projectId;
  // Kept only for the domain asked about: one removed and replaced meanwhile isn't this answer's.
  await prisma.emailDomain.updateMany({
    where: { projectId, domain: domain.domain, createdAt: domain.createdAt },
    data: {
      checkedAt: now,
      verifiedAt: verified ? (domain.verifiedAt ?? now) : null,
      // Once verified, a failing domain says why until it's verified again (and isn't let go as never verified).
      error: verified
        ? null
        : !identity || identity.projectId !== projectId
          ? "Amazon SES doesn't have this domain for you any more: remove it and add it again"
          : domain.verifiedAt || domain.error
            ? "Amazon SES no longer finds its DKIM records: check them with your DNS provider"
            : null,
      ...(identity && identity.projectId === projectId && { dkimTokens: identity.tokens }),
    },
  });
  return prisma.emailDomain.findUnique({ where: { projectId } });
}

/**
 * Runs `fn` holding these locks, one change at a time to each: a project's domain setup (adding,
 * removing, its tenant's associations) and each domain, whichever project it's for. SES calls
 * happen under them, so `fn` reads what it changes again first, through `tx` (the locks' own
 * connection: callers waiting for them can't take the one it needs).
 */
export async function withEmailDomainLocks<T>(keys: string[], fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      for (const key of [...new Set(keys)].sort()) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`email-domain:${key}`}))`;
      }
      return fn(tx);
    },
    { maxWait: 60_000, timeout: 60_000 },
  );
}

/**
 * After its project is deleted: the provider forgets the domain it sent from, if it still has it as that project's. Under the
 * domain's lock, so another project adding the domain meanwhile either finds it gone or has it, untouched.
 */
export async function forgetDeletedProjectDomain(projectId: string, domain: string) {
  const api = emailProvider().domains;
  await withEmailDomainLocks([projectId, domain], async () => {
    if ((await api?.get(domain))?.projectId === projectId) {
      await api!.forget(projectId, domain);
    }
  });
}

/**
 * Stops a project sending from its own domain: the provider forgets it (if it's still the project's), and the
 * project's tenant is set up again before its next email, so the same domain added back is associated anew.
 */
export async function dropEmailDomain(projectId: string, only: (setup: EmailDomain) => boolean = () => true) {
  const first = await prisma.emailDomain.findUnique({ where: { projectId } });
  if (!first) {
    return;
  }
  const api = emailProvider().domains;
  await withEmailDomainLocks([projectId, first.domain], async (tx) => {
    // Still the setup it was meant for (`only`), not one changed or added meanwhile.
    const own = await tx.emailDomain.findUnique({ where: { projectId } });
    if (!own || own.domain !== first.domain || own.createdAt.getTime() !== first.createdAt.getTime() || !only(own)) {
      return;
    }
    if ((await api?.get(own.domain))?.projectId === projectId) {
      await api!.forget(projectId, own.domain).catch(async (error: unknown) => {
        // The domain is kept (this rolls back), but may be off a tenant its setup says it's on: outside the rollback,
        // the setup is forgotten, so the next email sets its tenant up again. Only locks are held here, not its row.
        await prisma.project
          .update({ where: { id: projectId }, data: { sesTenant: null } })
          .catch((reset: unknown) => log.warn("Forgetting a project's tenant setup after a failed removal failed", { projectId, error: reset }));
        throw error;
      });
    }
    await tx.emailDomain.deleteMany({ where: { projectId, domain: own.domain } });
    await tx.project.update({ where: { id: projectId }, data: { sesTenant: null } });
  });
}

/** A domain nobody verified this long after it was added is let go, so a project can't hold one it doesn't own. */
export const UNVERIFIED_FOR_MS = 7 * 24 * 60 * 60_000;

/** Every team's domain checked again, daily; one never verified in UNVERIFIED_FOR_MS is let go. */
export async function checkEmailDomains(_: unknown, log: JobLogger, now = new Date()): Promise<JobResult> {
  if (!emailProvider().domains) {
    return { skipped: "This server's email provider has no teams' domains" };
  }
  const domains = await prisma.emailDomain.findMany({ select: { projectId: true } });
  let failed = 0;
  let dropped = 0;
  for (const { projectId } of domains) {
    try {
      const checked = await checkEmailDomain(projectId, now);
      // Never verified (one that was and stopped says why, and stays for the team to fix).
      const expired = (setup: EmailDomain) => !setup.verifiedAt && !setup.error && now.getTime() - setup.createdAt.getTime() > UNVERIFIED_FOR_MS;
      if (checked && expired(checked)) {
        await dropEmailDomain(projectId, expired);
        dropped++;
      }
    } catch (error) {
      failed++;
      log.warn(`Checking a project's email domain failed: ${String(error)}`);
    }
  }
  return { checked: domains.length - failed, dropped, failed };
}
