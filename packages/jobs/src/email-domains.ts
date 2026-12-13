import { type EmailDomain, type Prisma, prisma } from "@tuti/db";
import { DKIM_SELECTOR, log, projectEmailDkimKey } from "@tuti/shared";
import { cnameTargets, txtRecords } from "@tuti/shared/dns";

import { emailProvider } from "./email-provider";
import type { JobLogger, JobResult } from "./index";

/** A domain on the server's records whose own record is right, while the server's `*.dkim` record doesn't lead to its key: nothing for its team to fix. */
const SERVER_RECORDS_ERROR = "This server's own mail records aren't set up yet, so it can't be verified: nothing to change on your side, it's checked again daily";
/** A domain on the server's records that was verified and stopped: kept, saying why, until it's fixed (as one on a provider's records is). */
const RECORD_LOST_ERROR = "Its DKIM record is no longer found: check it with your DNS provider";
/** Leads what a domain that was verified is told when its record changed in a way the team can fix (flattened, elsewhere). */
const STOPPED = "It stopped sending: ";
/** A domain that was verified and lost its record: it keeps saying so, and is never let go as never verified. */
const lostError = (error: string | null) => error === RECORD_LOST_ERROR || !!error?.startsWith(STOPPED);

/** The `p=` of a DKIM record, whitespace dropped: two records hold the same key when theirs are the same. */
const publicKey = (record: string) => /(?:^|;)\s*p=([^;]*)/i.exec(record)?.[1]?.replace(/\s/g, "") ?? null;

/**
 * Tuti's own lookup of a team's records (docs/plan.md, Email providers, EP3): whether `tuti._domainkey.<domain>` is a
 * CNAME to its token's name on the server's host and that name's TXT holds the server's key (`found`), leads elsewhere,
 * answers with a DKIM key and no CNAME (its DNS provider flattens CNAMEs, hiding the token), isn't there, or is right
 * while the server's own `*.dkim` record doesn't hold the key (`server`); and whether `rp.<domain>` leads to its token.
 * Throws when DNS gives no clear answer.
 */
async function lookUpRecords(domain: string, token: string, host: string, keyRecord: string) {
  const target = `${token}.dkim.${host}`;
  const [dkim, rp] = await Promise.all([cnameTargets(`${DKIM_SELECTOR}._domainkey.${domain}`), cnameTargets(`rp.${domain}`)]);
  const returnPath = rp.includes(`${token}.rp.${host}`);
  if (dkim.includes(target)) {
    const key = publicKey(keyRecord);
    return { dkim: (await txtRecords(target)).some((record) => publicKey(record) === key) ? ("found" as const) : ("server" as const), returnPath };
  }
  if (dkim.length > 0) {
    return { dkim: "elsewhere" as const, returnPath };
  }
  const flattened = (await txtRecords(`${DKIM_SELECTOR}._domainkey.${domain}`)).some((record) => publicKey(record));
  return { dkim: flattened ? ("flattened" as const) : ("missing" as const), returnPath };
}

/**
 * Asks the provider whether a project's own domain may send (docs/plan.md, Support inbox, item 11), and keeps the
 * answer: verified once it finds the domain's DKIM records, and no longer when it stops (replies come from the
 * project's support address meanwhile, with why on Settings → Inbox › Email). A domain on the server's own records (one
 * with a token, EP3) is given to the provider, with the server's key and its return path, only once Tuti's own lookup
 * finds its record at its token: every domain's record leads to the same key, so the provider's check alone would pass
 * a record another project's removed domain left behind. Null without a provider that has teams' domains, or without a domain.
 */
export async function checkEmailDomain(projectId: string, now = new Date()) {
  const api = emailProvider().domains;
  const domain = await prisma.emailDomain.findUnique({ where: { projectId } });
  if (!api || !domain) {
    return null;
  }
  // Kept only for the domain asked about: one removed and replaced meanwhile isn't this answer's.
  const keep = (data: Prisma.EmailDomainUpdateManyMutationInput) =>
    prisma.emailDomain.updateMany({ where: { projectId, domain: domain.domain, createdAt: domain.createdAt }, data: { checkedAt: now, ...data } });
  const current = () => prisma.emailDomain.findUnique({ where: { projectId } });
  let identity = await api.get(domain.domain);

  if (domain.token) {
    const returnPath = `rp.${domain.domain}`;
    // Given in this run: its record was just found, so nothing is wrong while the provider verifies it.
    let given = false;
    if (identity?.projectId !== projectId) {
      const key = projectEmailDkimKey();
      const host = process.env.SUPPORT_EMAIL_DOMAIN?.trim().toLowerCase();
      if (!key || !host) {
        log.warn("A team's domain can't be given to the email provider: PROJECT_EMAIL_DKIM_KEY isn't set", { projectId, domain: domain.domain });
        return domain;
      }
      let found: Awaited<ReturnType<typeof lookUpRecords>>;
      try {
        found = await lookUpRecords(domain.domain, domain.token, host, key.record);
      } catch (error) {
        // No clear answer: nothing changes.
        log.warn("Looking up a team's email domain's records got no clear answer", { projectId, domain: domain.domain, error });
        return domain;
      }
      if (found.dkim === "server") {
        log.warn(`The server's DKIM record (*.dkim.${host}) doesn't hold PROJECT_EMAIL_DKIM_KEY's public half: teams' domains can't be verified`, { projectId, domain: domain.domain });
      }
      if (found.dkim !== "found" || identity) {
        // Not given: its error is what the lookup found (none while the record isn't in yet), and any the release before
        // wrote (that the provider doesn't have it) is cleared, as are the provider's tokens it wrote.
        // One that was verified says its record was lost, with what to fix where the lookup knows (never let go as
        // never verified), until it's fixed.
        const lost = (domain.verifiedAt || lostError(domain.error)) && found.dkim !== "server";
        const said = {
          found: "This domain is set up for sending elsewhere",
          missing: null,
          elsewhere: `Its record ${DKIM_SELECTOR}._domainkey.${domain.domain} points elsewhere: change it to the value shown`,
          flattened: `Your DNS provider answers for ${DKIM_SELECTOR}._domainkey.${domain.domain} with what it points to, not the record: turn off CNAME flattening for it`,
          server: SERVER_RECORDS_ERROR,
        }[found.dkim];
        const error = !lost ? said : said ? STOPPED + said[0]!.toLowerCase() + said.slice(1) : RECORD_LOST_ERROR;
        await keep({ verifiedAt: null, dkimTokens: [], error });
        return current();
      }
      if (!found.returnPath) {
        log.info("A team's email domain has no return path record: it sends on DKIM alone", { projectId, domain: domain.domain });
      }
      identity = await withEmailDomainLocks([projectId, domain.domain], async (tx) => {
        // Still the domain it was meant for, not one removed (or replaced) meanwhile.
        const still = await tx.emailDomain.findUnique({ where: { projectId } });
        if (still?.domain !== domain.domain || still.createdAt.getTime() !== domain.createdAt.getTime()) {
          return null;
        }
        await api.add(domain.domain, projectId, { selector: DKIM_SELECTOR, privateKey: key.privateKey });
        given = true;
        return api.get(domain.domain);
      });
      if (identity?.projectId !== projectId) {
        return current();
      }
    }
    // Its return path, set again where a call setting it failed (it sends on DKIM alone meanwhile) or it was changed at the provider.
    if (identity.returnPath !== returnPath) {
      await api.setReturnPath(domain.domain, returnPath).catch((error: unknown) => log.warn("Setting a team's domain's return path failed", { projectId, domain: domain.domain, error }));
    }
    const verified = identity.verified;
    await keep({
      verifiedAt: verified ? (domain.verifiedAt ?? now) : null,
      // The provider's selector, which the release before writes here, never shows: its record isn't the team's.
      dkimTokens: [],
      error: verified || given ? null : domain.verifiedAt || lostError(domain.error) ? RECORD_LOST_ERROR : null,
    });
    return current();
  }

  // Only the identity added for this project: SES has one per domain.
  const verified = !!identity && identity.verified && identity.projectId === projectId;
  await keep({
    verifiedAt: verified ? (domain.verifiedAt ?? now) : null,
    // Once verified, a failing domain says why until it's verified again (and isn't let go as never verified).
    error: verified
      ? null
      : !identity || identity.projectId !== projectId
        ? projectEmailDkimKey()
          ? "Amazon SES doesn't have this domain for you any more: remove it and add it again"
          : // Removed, it couldn't be added back on this server (a new domain needs the server's key).
            "Amazon SES doesn't have this domain for you any more, and this server can't add domains until its operator sets its DKIM key"
        : domain.verifiedAt || domain.error
          ? "Amazon SES no longer finds its DKIM records: check them with your DNS provider"
          : null,
    ...(identity && identity.projectId === projectId && { dkimTokens: identity.tokens }),
  });
  return current();
}

/**
 * Whether a domain was never verified, so it's let go UNVERIFIED_FOR_MS after it was added: one on a provider's records
 * that failed says why, and one on the server's records keeps a failure that isn't its team's, or one after it was verified.
 */
const neverVerified = (setup: EmailDomain) =>
  !setup.verifiedAt && (setup.token ? setup.error !== SERVER_RECORDS_ERROR && !lostError(setup.error) : !setup.error);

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
    // Outlasts the provider calls made under the lock: at most a lookup and three calls to forget a domain, 20 s each.
    { maxWait: 60_000, timeout: 120_000 },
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
  let forgetting = false;
  await withEmailDomainLocks([projectId, first.domain], async (tx) => {
    // Still the setup it was meant for (`only`), not one changed or added meanwhile.
    const own = await tx.emailDomain.findUnique({ where: { projectId } });
    if (!own || own.domain !== first.domain || own.createdAt.getTime() !== first.createdAt.getTime() || !only(own)) {
      return;
    }
    if ((await api?.get(own.domain))?.projectId === projectId) {
      forgetting = true;
      await api!.forget(projectId, own.domain);
    }
    await tx.emailDomain.deleteMany({ where: { projectId, domain: own.domain } });
    await tx.project.update({ where: { id: projectId }, data: { sesTenant: null } });
  }).catch(async (error: unknown) => {
    // Failed once the provider was asked to forget it (the forgetting, or the transaction after it): the domain is kept,
    // but may be off a tenant its setup says it's on, so the setup is forgotten and the next email sets its tenant up again.
    if (forgetting) {
      // Under the project's lock, so a tenant setup that read the old lines can't write them back after this.
      await withEmailDomainLocks([projectId], (tx) => tx.project.update({ where: { id: projectId }, data: { sesTenant: null } })).catch((reset: unknown) =>
        log.warn("Forgetting a project's tenant setup after a failed removal failed", { projectId, error: reset }),
      );
    }
    throw error;
  });
}

/** A domain nobody verified this long after it was added is let go, so a project can't hold one it doesn't own. */
export const UNVERIFIED_FOR_MS = 7 * 24 * 60 * 60_000;

/** Every team's domain checked again, daily; one never verified in UNVERIFIED_FOR_MS is let go. */
export async function checkEmailDomains(_: unknown, log: JobLogger, now = new Date()): Promise<JobResult> {
  const api = emailProvider().domains;
  if (!api) {
    return { skipped: "This server's email provider has no teams' domains" };
  }
  const domains = await prisma.emailDomain.findMany({ select: { projectId: true } });
  let failed = 0;
  let dropped = 0;
  for (const { projectId } of domains) {
    try {
      // Only a check that got its answer (one with no clear DNS answer, or without the server's key, changed nothing) lets a domain go.
      const answered = await checkEmailDomain(projectId, now);
      const checked = answered?.checkedAt?.getTime() === now.getTime() ? answered : null;
      // Never verified (one that was and stopped says why, and stays for the team to fix).
      const expired = (setup: EmailDomain) => neverVerified(setup) && now.getTime() - setup.createdAt.getTime() > UNVERIFIED_FOR_MS;
      // One on the server's records that the provider has was found at its token: its team showed it's theirs.
      if (checked && expired(checked) && !(checked.token && (await api.get(checked.domain))?.projectId === projectId)) {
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
