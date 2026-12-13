import { type EmailDomain, type Prisma, prisma } from "@tuti/db";
import { emailConfigured, emailDomainFlattenedEmail, sendEmail } from "@tuti/email";
import { DKIM_SELECTOR, jobs, log, planIncludes, projectEmailDkimKey } from "@tuti/shared";
import { formatDeadline } from "@tuti/shared/dates";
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
  const keys = (await txtRecords(`${DKIM_SELECTOR}._domainkey.${domain}`)).map(publicKey).filter(Boolean);
  // Flattened, whichever key it holds; `keyMatches`: the server's own, so its mail's DKIM still passes.
  return { dkim: keys.length > 0 ? ("flattened" as const) : ("missing" as const), returnPath, keyMatches: keys.includes(publicKey(keyRecord)) };
}

type Found = Awaited<ReturnType<typeof lookUpRecords>>;

/** Any clear answer without a CNAME to its own token: the day it was first missed is written down. */
const MISSES: Found["dkim"][] = ["elsewhere", "flattened", "missing"];

/**
 * A miss that isn't (any more) a flattened domain that was sending: the emails about it no longer apply, so they don't
 * hold its let-go, and a later flattened answer is a miss like any other.
 */
const NOT_TOLD = { missedMailedAt: null, missedWarnedAt: null };

const flattenedError = (domain: string) =>
  `Your DNS provider answers for ${DKIM_SELECTOR}._domainkey.${domain} with what it points to, not the record: turn off CNAME flattening for it`;

/**
 * A domain's error for what the lookup found, when it doesn't send: none while its record isn't in yet; one that was
 * verified (or says it stopped) says it stopped, with what to fix where the lookup knows, until it's fixed.
 */
function lookupError(domain: EmailDomain, found: Found["dkim"]) {
  const lost = (domain.verifiedAt || lostError(domain.error)) && found !== "server";
  const said = {
    found: "This domain is set up for sending elsewhere",
    missing: null,
    elsewhere: `Its record ${DKIM_SELECTOR}._domainkey.${domain.domain} points elsewhere: change it to the value shown`,
    flattened: flattenedError(domain.domain),
    server: SERVER_RECORDS_ERROR,
  }[found];
  return !lost ? said : said ? STOPPED + said[0]!.toLowerCase() + said.slice(1) : RECORD_LOST_ERROR;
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
  const keep = (data: Prisma.EmailDomainUpdateManyMutationInput, where: Prisma.EmailDomainWhereInput = {}) =>
    // Only over the state read: a check that ran meanwhile (the team's, during the daily one) isn't undone by this older answer.
    prisma.emailDomain.updateMany({
      // The no-answer stop below changes only `verifiedAt` and `error`, so they're part of the state read too.
      where: { projectId, domain: domain.domain, createdAt: domain.createdAt, missedAt: domain.missedAt, checkedAt: domain.checkedAt, verifiedAt: domain.verifiedAt, error: domain.error, ...where },
      data: { checkedAt: now, ...data },
    });
  const current = () => prisma.emailDomain.findUnique({ where: { projectId } });
  let identity = await api.get(domain.domain);

  if (domain.token) {
    const returnPath = `rp.${domain.domain}`;
    const key = projectEmailDkimKey();
    const host = process.env.SUPPORT_EMAIL_DOMAIN?.trim().toLowerCase();
    // Without the key there's no lookup: one the provider holds keeps the provider's state.
    let found: Found | null = null;
    if (!key || !host) {
      if (identity?.projectId !== projectId) {
        log.warn("A team's domain can't be given to the email provider: PROJECT_EMAIL_DKIM_KEY isn't set", { projectId, domain: domain.domain });
        return domain;
      }
    } else {
      try {
        found = await lookUpRecords(domain.domain, domain.token, host, key.record);
      } catch (error) {
        // No clear answer: nothing changes, and no miss is written, except that one the provider no longer verifies stops
        // sending (as before, when its state alone decided), so replies don't go from an address it refuses.
        log.warn("Looking up a team's email domain's records got no clear answer", { projectId, domain: domain.domain, error });
        if (domain.verifiedAt && identity?.projectId === projectId && !identity.verified) {
          await prisma.emailDomain.updateMany({
            where: { projectId, domain: domain.domain, createdAt: domain.createdAt, missedAt: domain.missedAt, checkedAt: domain.checkedAt },
            data: { verifiedAt: null, error: RECORD_LOST_ERROR },
          });
          return current();
        }
        return domain;
      }
      if (found.dkim === "server") {
        log.warn(`The server's DKIM record (*.dkim.${host}) doesn't hold PROJECT_EMAIL_DKIM_KEY's public half: teams' domains can't be verified`, { projectId, domain: domain.domain });
      }
      if (found.dkim === "found" && !found.returnPath) {
        log.info("A team's email domain has no return path record at its token: it sends on DKIM alone", { projectId, domain: domain.domain });
      }
    }
    const miss = !!found && MISSES.includes(found.dkim);
    const looked: Prisma.EmailDomainUpdateManyMutationInput = !found
      ? {}
      : // Missed: the day it first was, kept; a lookup that passes clears it, and the emails sent for it.
        { returnPathMissing: !found.returnPath, ...(miss ? { missedAt: domain.missedAt ?? now } : { missedAt: null, missedMailedAt: null, missedWarnedAt: null }) };
    // Given in this run: its record was just found, so nothing is wrong while the provider verifies it.
    let given = false;
    if (identity?.projectId !== projectId) {
      if (found!.dkim !== "found" || identity) {
        // Not given: its error is what the lookup found, and any the release before wrote (that the provider doesn't
        // have it) is cleared, as are the provider's tokens it wrote.
        await keep({ verifiedAt: null, dkimTokens: [], error: lookupError(domain, found!.dkim), ...looked, ...(miss && NOT_TOLD) });
        return current();
      }
      identity = await withEmailDomainLocks([projectId, domain.domain], async (tx) => {
        // Still the domain it was meant for, not one removed (or replaced) meanwhile.
        const still = await tx.emailDomain.findUnique({ where: { projectId } });
        if (still?.domain !== domain.domain || still.createdAt.getTime() !== domain.createdAt.getTime()) {
          return null;
        }
        await api.add(domain.domain, projectId, { selector: DKIM_SELECTOR, privateKey: key!.privateKey });
        given = true;
        return api.get(domain.domain);
      });
      if (identity?.projectId !== projectId) {
        return current();
      }
    }
    if (miss) {
      // Held and missed: nothing is sent from it, except a flattened one that was sending when first missed that way,
      // while its TXT holds the server's key (its DKIM still passes). Its admins are told, since nothing else tells them.
      const flattened = found!.dkim === "flattened" && (domain.missedAt ? !!domain.missedMailedAt : !!domain.verifiedAt);
      const sending = flattened && !!found!.keyMatches && identity.verified;
      const first = flattened && !domain.missedAt;
      const { count } = await keep(
        {
          verifiedAt: sending ? (domain.verifiedAt ?? now) : null,
          dkimTokens: [],
          error: sending ? flattenedError(domain.domain) : lookupError(domain, found!.dkim),
          ...looked,
          ...(first && { missedMailedAt: now }),
          ...(!flattened && NOT_TOLD),
        },
        // Its first email goes once: only from the run that writes down the day.
        first ? { missedAt: null } : {},
      );
      if (flattened && count > 0) {
        await tellFlattened(projectId, domain.domain, { first, sending }, now);
      }
      return current();
    }
    // Its return path, set again where a call setting it failed (it sends on DKIM alone meanwhile) or it was changed at the provider.
    if (identity.returnPath !== returnPath) {
      await api.setReturnPath(domain.domain, returnPath).catch((error: unknown) => log.warn("Setting a team's domain's return path failed", { projectId, domain: domain.domain, error }));
    }
    // No lookup (the server's key or host unset): one stopped for a miss stays stopped as it is, since the provider's check
    // alone can't show the record is the team's (every domain's leads to the same key).
    if (!found && domain.missedAt) {
      // ...but one still sending (flattened, its key the server's) stops once the provider stops verifying it.
      await keep(domain.verifiedAt && !identity.verified ? { verifiedAt: null, error: RECORD_LOST_ERROR } : {});
      return current();
    }
    const verified = identity.verified;
    await keep({
      verifiedAt: verified ? (domain.verifiedAt ?? now) : null,
      // The provider's selector, which the release before writes here, never shows: its record isn't the team's.
      dkimTokens: [],
      error: verified || given ? null : domain.verifiedAt || lostError(domain.error) ? RECORD_LOST_ERROR : null,
      ...looked,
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
 * Whether a domain on a provider's own records (added before EP3's token) was never verified, so it's let go
 * UNVERIFIED_FOR_MS after it was added: one that failed says why. One with a token goes by its first missed day.
 */
const neverVerified = (setup: EmailDomain) => !setup.token && !setup.verifiedAt && !setup.error;

const DAY_MS = 24 * 60 * 60_000;
/** A domain whose record is still missed this long after it first was is let go, so a new owner can add it. */
const MISSED_FOR_MS = 7 * DAY_MS;
// ponytail: an hour's slack on each of these limits, for the daily run's start drifting a little from day to day; so "a
// day after its second email" is at least 23 hours. Store whole days if the run ever moves by hours.
const SLACK_MS = 60 * 60_000;

/**
 * Whether a domain with a token is let go: still missed MISSED_FOR_MS after it first was, and, if its admins were
 * emailed of it (a flattened one that was sending), no sooner than a day after the second email was tried. The emails
 * warn; they never hold a domain past that.
 */
const missedTooLong = (setup: EmailDomain, now: Date) =>
  !!setup.missedAt &&
  now.getTime() >= setup.missedAt.getTime() + MISSED_FOR_MS - SLACK_MS &&
  (!setup.missedMailedAt || (!!setup.missedWarnedAt && now.getTime() >= setup.missedWarnedAt.getTime() + DAY_MS - SLACK_MS));

/** Whether the server can look teams' records up (its key and host set): without, no missed domain is let go. */
const canLookUp = () => !!projectEmailDkimKey() && !!process.env.SUPPORT_EMAIL_DOMAIN?.trim();

/**
 * When a missed domain is let go if it stays missed: 7 days after its first miss, and for one whose admins were emailed, a
 * day after the second email at least (not yet sent: a day from now at least). None while the server can't look records
 * up (its key or host unset), since the daily check lets nothing go then.
 */
const letGoAt = (setup: Pick<EmailDomain, "missedAt" | "missedMailedAt" | "missedWarnedAt">, now: Date) => {
  if (!setup.missedAt || !canLookUp()) {
    return null;
  }
  const due = Math.max(
    setup.missedAt.getTime() + MISSED_FOR_MS,
    !setup.missedMailedAt ? 0 : setup.missedWarnedAt ? setup.missedWarnedAt.getTime() + DAY_MS : now.getTime() + DAY_MS,
  );
  // The daily run that lets it go: the first at or after `due` (it lets go up to SLACK_MS early), and once that has come and
  // kept it (no clear answer), the next one.
  let run = nextDailyRun(due - SLACK_MS);
  while (run + SLACK_MS < now.getTime()) {
    run += DAY_MS;
  }
  return new Date(run);
};

/** When the daily check (its cron, "M H * * *" in UTC) first runs at or after `at`. It runs only on Hatchet. */
const nextDailyRun = (at: number) => {
  const [minute, hour] = jobs.checkEmailDomains.cron.split(" ").map(Number);
  const day = new Date(at);
  const run = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, minute);
  return run >= at ? run : run + DAY_MS;
};

/**
 * The moment to fix a missed domain's record before, as the team is told it, with its hour in UTC so it reads the same in
 * every time zone (a day alone can't: the run that lets it go comes on the evening before, west of UTC). The run may come
 * up to SLACK_MS early, so that much before, on the hour.
 */
const fixByOf = (letGo: number) => new Date(Math.floor((letGo - SLACK_MS) / SLACK_MS) * SLACK_MS);

/** What the team's screen says to fix a missed domain's record before; null when it isn't missed (or nothing is let go). */
export const fixBy = (setup: Pick<EmailDomain, "missedAt" | "missedMailedAt" | "missedWarnedAt">, now = new Date()) => {
  const letGo = letGoAt(setup, now);
  return letGo && fixByOf(letGo.getTime());
};

/**
 * Emails a project's owners and admins that its domain's record is answered flattened (it keeps sending meanwhile):
 * when it's first missed, and once when a run finds it a day or less from being let go, each once per first-missed day.
 * Tried is enough (nobody to send it to, or no way to send, is logged): the domain is let go a day after either way.
 */
async function tellFlattened(projectId: string, domain: string, { first, sending }: { first: boolean; sending: boolean }, now: Date) {
  const setup = await prisma.emailDomain.findUnique({ where: { projectId } });
  if (!setup?.missedAt || setup.domain !== domain) {
    return;
  }
  const letGo = setup.missedAt.getTime() + MISSED_FOR_MS;
  if (!first) {
    if (setup.missedWarnedAt || now.getTime() < letGo - DAY_MS - SLACK_MS) {
      return;
    }
    const { count } = await prisma.emailDomain.updateMany({ where: { projectId, domain, missedAt: setup.missedAt, missedWarnedAt: null }, data: { missedWarnedAt: now } });
    if (count === 0) {
      return;
    }
  }
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { name: true, slug: true, plan: true, team: { where: { role: { in: ["OWNER", "ADMIN"] }, user: { emailVerified: true } }, select: { user: { select: { email: true } } } } },
  });
  if (!emailConfigured() || !process.env.APP_URL) {
    log.warn("A team's email domain is answered flattened, and this server can't email its admins (SMTP_HOST or APP_URL isn't set)", { projectId, domain });
    return;
  }
  if (project.team.length === 0) {
    log.warn("A team's email domain is answered flattened, and its project has no verified owner or admin to email", { projectId, domain });
    return;
  }
  // The run that lets it go, as the screen says it (the second email, just stamped, holds it a day at least).
  const removed = letGoAt({ ...setup, missedWarnedAt: first ? setup.missedWarnedAt : now }, now)!.getTime();
  const email = emailDomainFlattenedEmail({
    projectName: project.name,
    domain,
    record: `${DKIM_SELECTOR}._domainkey.${domain}`,
    date: new Date(removed).toLocaleDateString("en", { month: "long", day: "numeric", timeZone: "UTC" }),
    fixBy: formatDeadline(fixByOf(removed)),
    last: !first,
    // Replies come from the domain only on a plan that includes it, as every sender has it.
    sending: sending && planIncludes(project.plan, "emailDomain"),
    url: `${new URL(process.env.APP_URL).origin}/app/${project.slug}/settings/email`,
  });
  const sent = await Promise.allSettled(project.team.map(({ user }) => sendEmail({ to: user.email, ...email })));
  for (const result of sent) {
    if (result.status === "rejected") {
      log.error("Emailing a team that its email domain is answered flattened failed", { projectId, domain, error: result.reason });
    }
  }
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

/** Every team's domain checked again, daily; one missed for 7 days (on a provider's records: never verified in UNVERIFIED_FOR_MS) is let go. */
export async function checkEmailDomains(_: unknown, log: JobLogger, now = new Date()): Promise<JobResult> {
  const api = emailProvider().domains;
  if (!api) {
    return { skipped: "This server's email provider has no teams' domains" };
  }
  const domains = await prisma.emailDomain.findMany({ select: { projectId: true } });
  // Without the key (or the host) there's no lookup: a miss written down earlier isn't confirmed, so nothing is let go for it.
  const looksUp = canLookUp();
  let failed = 0;
  let dropped = 0;
  for (const { projectId } of domains) {
    try {
      // Only a check that got its answer (one with no clear DNS answer, or without the server's key, changed nothing) lets a domain go.
      const answered = await checkEmailDomain(projectId, now);
      const checked = answered?.checkedAt?.getTime() === now.getTime() ? answered : null;
      // A domain with a token: still missed 7 days after its first miss. One on a provider's records: never verified
      // (one that was and stopped says why, and stays for the team to fix).
      const goes = (setup: EmailDomain) =>
        setup.token ? looksUp && missedTooLong(setup, now) : neverVerified(setup) && now.getTime() - setup.createdAt.getTime() > UNVERIFIED_FOR_MS;
      if (checked && goes(checked)) {
        // Only the domain as this run found it: not one fixed, or missed anew, meanwhile.
        await dropEmailDomain(projectId, (setup) => goes(setup) && setup.missedAt?.getTime() === checked.missedAt?.getTime());
        dropped++;
      }
    } catch (error) {
      failed++;
      log.warn(`Checking a project's email domain failed: ${String(error)}`);
    }
  }
  return { checked: domains.length - failed, dropped, failed };
}
