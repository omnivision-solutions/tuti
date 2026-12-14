import { createHash } from "node:crypto";

import { type EmailDomain, type EmailDomainKey, type Prisma, prisma } from "@tuti/db";
import { emailConfigured, emailDomainFlattenedEmail, sendEmail } from "@tuti/email";
import { config, DKIM_SELECTOR, jobs, log, projectEmailDkimKey, projectEmailProviders, projectEmailSender } from "@tuti/shared";
import { formatDeadline } from "@tuti/shared/dates";
import { cnameTargets, txtRecords } from "@tuti/shared/dns";
import { postShiba } from "@tuti/shared/postshiba";
import { ses } from "@tuti/shared/ses";

import { emailProvider, providerNamed } from "./email-provider";
import type { JobLogger, JobResult } from "./index";
import { hostLapsed, postShibaTenant, SHARED_TENANT } from "./postshiba-tenant";
import { type EmailKind, ownSender, ownSenderSelect } from "./project-sender";

/** A domain on the server's records whose own record is right, while the server's `*.dkim` record doesn't lead to its key: nothing for its team to fix. */
const SERVER_RECORDS_ERROR = "This server's own mail records aren't set up yet, so it can't be verified: nothing to change on your side, it's checked again daily";
/** A domain on the server's records that was verified and stopped: kept, saying why, until it's fixed (as one on a provider's records is). */
const RECORD_LOST_ERROR = "Its DKIM record is no longer found: check it with your DNS provider";
/** A domain that was verified, which the provider stopped verifying while its record is found: waiting for the provider's check. */
const RECHECKING_ERROR = "Its record is right: the email provider is checking it again";
/** One whose provider, asked to check it, still didn't verify it: asked again by the daily check (and the team's). */
const CHECK_FAILED_ERROR = "Its record is right, but the email provider's check didn't pass: it's checked again daily";
/** Leads what a domain that was verified is told when its record changed in a way the team can fix (flattened, elsewhere). */
const STOPPED = "It stopped sending: ";
/** A domain that was verified and lost its record: it keeps saying so, and is never let go as never verified. */
const lostError = (error: string | null) => error === RECORD_LOST_ERROR || error === RECHECKING_ERROR || error === CHECK_FAILED_ERROR || !!error?.startsWith(STOPPED);

/** The `p=` of a DKIM record, whitespace dropped: two records hold the same key when theirs are the same. */
const publicKey = (record: string) => /(?:^|;)\s*p=([^;]*)/i.exec(record)?.[1]?.replace(/\s/g, "") ?? null;

/** A key's fingerprint, from its public half (a DKIM record's `p=`): what's written down for the key a provider took. */
const fingerprint = (p: string) => createHash("sha256").update(p).digest("hex").slice(0, 32);

/**
 * Tuti's own lookup of a team's records (docs/plan.md, Email providers, EP3): whether `tuti._domainkey.<domain>` is a
 * CNAME to its token's name on the server's host and that name's TXT holds the server's key (`found`), leads elsewhere,
 * answers with a DKIM key and no CNAME (its DNS provider flattens CNAMEs, hiding the token), isn't there, or is right
 * while the server's own `*.dkim` record doesn't hold the key (`server`); whether `rp.<domain>` leads to its token; and
 * whether the server's own record at its token holds the key (`keyReady`: a change of key may be given) and the
 * fingerprints of the keys it holds (`held`). `keys`: the
 * fingerprints of the keys a flattened answer holds. Throws when DNS gives no clear answer.
 */
async function lookUpRecords(domain: string, token: string, host: string, keyRecord: string) {
  const target = `${token}.dkim.${host}`;
  const [dkim, rp, server] = await Promise.all([cnameTargets(`${DKIM_SELECTOR}._domainkey.${domain}`), cnameTargets(`rp.${domain}`), txtRecords(target)]);
  const returnPath = rp.includes(`${token}.rp.${host}`);
  const key = publicKey(keyRecord);
  const keyReady = server.some((record) => publicKey(record) === key);
  const held = server.map(publicKey).filter((p): p is string => !!p).map(fingerprint);
  if (dkim.includes(target)) {
    return { dkim: keyReady ? ("found" as const) : ("server" as const), returnPath, keyReady, held, keys: [] };
  }
  if (dkim.length > 0) {
    return { dkim: "elsewhere" as const, returnPath, keyReady, held, keys: [] };
  }
  const keys = (await txtRecords(`${DKIM_SELECTOR}._domainkey.${domain}`)).map(publicKey).filter((p): p is string => !!p);
  // Flattened, whichever key it holds.
  return { dkim: keys.length > 0 ? ("flattened" as const) : ("missing" as const), returnPath, keyReady, held, keys: keys.map(fingerprint) };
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
 * A project's own domain, in either table (docs/plan.md, Email providers, EP3): its first in `email_domain`, one per
 * project, as the release before reads and writes it (the one sent from where no sender is set, EP9), or
 * one added after it, in `project_email_domain`.
 */
export type OwnDomain = EmailDomain & { first: boolean };

/** The table a domain is in. Both have the same columns, and only those are used through it (never `findUnique`). */
const tableOf = (first: boolean, db: Prisma.TransactionClient = prisma) => (first ? db.emailDomain : (db.projectEmailDomain as unknown as Prisma.TransactionClient["emailDomain"]));
/** Where a domain's rows at each provider are: `email_domain_key` for a first, `project_email_domain_key` for the others (the same columns). */
const keysOf = (first: boolean, db: Prisma.TransactionClient = prisma) => (first ? db.emailDomainKey : (db.projectEmailDomainKey as unknown as Prisma.TransactionClient["emailDomainKey"]));

/** A project's domain by name, in either table; without a name, its first. */
async function ownDomain(projectId: string, name?: string | null, db: Prisma.TransactionClient = prisma): Promise<OwnDomain | null> {
  const first = await db.emailDomain.findUnique({ where: { projectId } });
  if (!name || first?.domain === name) {
    return first && { ...first, first: true };
  }
  const further = await db.projectEmailDomain.findFirst({ where: { projectId, domain: name } });
  return further && { ...further, first: false };
}

/**
 * With its first domain gone, a project's oldest other one moves into `email_domain`, as it is: its token, its first-missed
 * day and the emails sent for it are the domain's own. Under the project's lock (`withEmailDomainLocks`).
 */
async function moveFirstIn(tx: Prisma.TransactionClient, projectId: string) {
  if (await tx.emailDomain.findUnique({ where: { projectId }, select: { projectId: true } })) {
    return;
  }
  const others = await tx.projectEmailDomain.findMany({ where: { projectId }, orderBy: [{ createdAt: "asc" }, { domain: "asc" }] });
  for (const next of others) {
    // Under the domain's lock, as the release before adds a first (it reads only `email_domain`), so it can't give this one
    // to another project between the read below and the move. Only tried: one who holds it may be waiting for the project's
    // lock, held here. Busy, nothing moves now, and the next read (`projectDomains`) tries again, the oldest still first.
    const [{ locked }] = await tx.$queryRaw<[{ locked: boolean }]>`SELECT pg_try_advisory_xact_lock(hashtext(${`email-domain:${next.domain}`})) AS locked`;
    if (!locked) {
      return;
    }
    // Not one the release before gave another project as its first meanwhile: that one stays where it is, refused at verifying.
    if (await tx.emailDomain.findUnique({ where: { domain: next.domain }, select: { domain: true } })) {
      continue;
    }
    await tx.emailDomain.create({ data: next });
    // Its rows at each provider with it (the key each took, a step standing).
    await tx.emailDomainKey.createMany({ data: await tx.projectEmailDomainKey.findMany({ where: { domain: next.domain } }) });
    await tx.projectEmailDomain.delete({ where: { domain: next.domain } });
    return;
  }
}

/**
 * A project's own domains, its first first. Where the release before removed its first, knowing nothing of the others,
 * one of them is moved in first.
 */
export async function projectDomains(projectId: string): Promise<OwnDomain[]> {
  const read = () => Promise.all([prisma.emailDomain.findUnique({ where: { projectId } }), prisma.projectEmailDomain.findMany({ where: { projectId }, orderBy: [{ createdAt: "asc" }, { domain: "asc" }] })]);
  let [first, further] = await read();
  if (!first && further.length > 0) {
    await withEmailDomainLocks([projectId], (tx) => moveFirstIn(tx, projectId));
    [first, further] = await read();
  }
  // One the release before added again as the first while it was a further one is that.
  return [...(first ? [{ ...first, first: true }] : []), ...further.filter((own) => own.domain !== first?.domain).map((own) => ({ ...own, first: false }))];
}

/** Who checks a domain: its team (Check DNS), the daily check, or the short job working the steps in their hour. */
export type CheckedBy = "team" | "daily" | "minute";

const HOUR_MS = 60 * 60_000;
/** A step's calls the provider's hourly limit held back: the step waits, its hour with it (`heldSince`). */
const HELD = Symbol("held");

/**
 * The most domain calls an hour a provider's API takes, below `email.domainCallsPerHour`: PostShiba's 60 an hour a key
 * for adding domains, running their checks and making logins (tenants' logins and the server's own host's checks are
 * spent from it too), less 10 kept for whatever else calls it by hand.
 */
const PROVIDER_CALLS_PER_HOUR: Record<string, number> = { postshiba: 50 };
/** How often a step asks the provider for its check while the key it was given isn't verified. */
const CHECK_EVERY_MS = 5 * 60_000;

/**
 * Spends one of the provider's calls this hour (UTC) on teams' domains (`email.domainCallsPerHour`, or the provider's
 * own limit where that's lower): a step's or the daily check's, or a team's own check's, from a tenth kept for those
 * alone, so teams checking can't use up what a change of key and the daily check need. False when this hour's are spent.
 */
export async function spend(provider: string, now: Date, team: boolean) {
  const limit = Math.min(config().email.domainCallsPerHour, PROVIDER_CALLS_PER_HOUR[provider] ?? Infinity);
  const share = Math.floor(limit / 10);
  const hour = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS);
  const rows = await prisma.$queryRaw<unknown[]>`
    INSERT INTO "email_provider_hour" ("provider", "hour", "calls", "teamCalls") VALUES (${provider}, ${hour}, ${team ? 0 : 1}, ${team ? 1 : 0})
    ON CONFLICT ("provider", "hour") DO UPDATE SET "calls" = "email_provider_hour"."calls" + EXCLUDED."calls", "teamCalls" = "email_provider_hour"."teamCalls" + EXCLUDED."teamCalls"
    WHERE CASE WHEN ${team} THEN "email_provider_hour"."teamCalls" < ${share} ELSE "email_provider_hour"."calls" < ${limit - share} END
    RETURNING 1`;
  return rows.length > 0;
}

/**
 * Asks the provider whether a project's own domain may send (docs/plan.md, Support inbox, item 11), and keeps the
 * answer: verified once it finds the domain's DKIM records, and no longer when it stops (replies come from the
 * project's support address meanwhile, with why on Settings → Inbox › Email). A domain on the server's own records (one
 * with a token, EP3) is given to the provider, with the server's key and its return path, only once Tuti's own lookup
 * finds its record at its token: every domain's record leads to the same key, so the provider's check alone would pass
 * a record another project's removed domain left behind. Null without a provider that has teams' domains, or without a domain.
 *
 * Giving a provider the key, the first or after a change of key, is a step written down before any call (`email_domain_key`):
 * the key given until a call takes it, then the provider's state read until it's verified, which ends the step. While it
 * stands nothing is sent from the domain (`sendsFrom`), which keeps its `verifiedAt`; still unverified at the step's hour
 * (minutes the provider's hourly limit held its calls back don't count), it moves off its own address. The short job
 * (`by` "minute") works steps in their hour, the daily check after; the team's check calls no provider in a step's hour,
 * and after it once an hour at most, from the teams' share of the limit.
 */
export async function checkEmailDomain(projectId: string, now = new Date(), by: CheckedBy = "team", name?: string | null): Promise<OwnDomain | null> {
  const api = emailProvider().domains;
  const domain = name ? await ownDomain(projectId, name) : ((await projectDomains(projectId))[0] ?? null);
  if (!api || !domain) {
    return null;
  }
  // Kept only for the domain asked about: one removed and replaced meanwhile isn't this answer's.
  const keep = (data: Prisma.EmailDomainUpdateManyMutationInput, where: Prisma.EmailDomainWhereInput = {}) =>
    // Only over the state read: a check that ran meanwhile (the team's, during the daily one) isn't undone by this older answer.
    tableOf(domain.first).updateMany({
      // The no-answer stop below changes only `verifiedAt` and `error`, so they're part of the state read too.
      where: { projectId, domain: domain.domain, createdAt: domain.createdAt, missedAt: domain.missedAt, checkedAt: domain.checkedAt, verifiedAt: domain.verifiedAt, error: domain.error, ...where },
      data: { checkedAt: now, ...data },
    });
  const current = () => ownDomain(projectId, domain.domain);
  // Its rows at each provider, in the table that goes with its own.
  const keys = keysOf(domain.first);

  if (domain.token) {
    const returnPath = `rp.${domain.domain}`;
    const key = projectEmailDkimKey();
    const host = process.env.SUPPORT_EMAIL_DOMAIN?.trim().toLowerCase();
    const provider = projectEmailSender()!;
    const where = { domain_provider: { domain: domain.domain, provider } };
    const row = await keys.findUnique({ where });
    // The step standing, as last written; its hour runs while it hasn't ended or the hourly limit holds its calls back
    // (`sendsFrom`: nothing is sent from the domain while one stands at the sender).
    let step: EmailDomainKey | null = row?.openedAt ? row : null;
    const inHour = (at: EmailDomainKey) => !!at.heldSince || now < at.hourEndsAt!;
    // The short job: a step in its hour, and once more after it, to move a domain still unverified off its own address.
    // And a domain whose check, with no step, waits for it (`heldSince`: the hourly limit held it back, or its team asked).
    if (by === "minute" && !(step && (inHour(step) || !domain.checkedAt || domain.checkedAt < step.hourEndsAt!)) && !(!step && row?.heldSince)) {
      return domain;
    }
    // The team's check during a step shows what the last run stored: no call in its hour, and after it one (a read) an
    // hour at most per project, whichever of its domains it's for, from the teams' share.
    const teamCall = !!step && by === "team";
    // A team's call to the provider: one an hour at most per project, whichever of its domains it's for (a step's read, or
    // a lapsed domain's check), from the teams' share.
    const teamMayCall = async (openedAt: Date | null) => {
      const names = (await projectDomains(projectId)).map((own) => own.domain);
      const calledLately = (db: Prisma.TransactionClient) =>
        Promise.all(
          [true, false].map((first) => keysOf(first, db).findFirst({ where: { provider, domain: { in: names }, teamCalledAt: { gt: new Date(now.getTime() - HOUR_MS) } }, select: { domain: true } })),
        ).then((found) => found.some(Boolean));
      if ((await calledLately(prisma)) || !(await spend(provider, now, true))) {
        return false;
      }
      // Under the project's lock: two checks at once of two of its domains make one call.
      return withEmailDomainLocks([projectId], async (tx) =>
        !(await calledLately(tx)) && (await keysOf(domain.first, tx).updateMany({ where: { domain: domain.domain, provider, openedAt }, data: { teamCalledAt: now } })).count > 0,
      );
    };
    if (step && teamCall && (inHour(step) || !(await teamMayCall(step.openedAt)))) {
      return domain;
    }
    // A call the step makes, from the hourly limit: held back, the step waits for the short job, its hour with it.
    const call = async <T>(fn: () => Promise<T>): Promise<T | typeof HELD> => {
      if (!step || teamCall) {
        return fn();
      }
      if (!(await spend(provider, now, false))) {
        await keys.updateMany({ where: { domain: domain.domain, provider, openedAt: step.openedAt, heldSince: null }, data: { heldSince: now } });
        return HELD;
      }
      if (step.heldSince) {
        // Held back no more: the minutes it was, within its hour, don't count.
        const hourEndsAt = step.heldSince < step.hourEndsAt! ? new Date(step.hourEndsAt!.getTime() + now.getTime() - step.heldSince.getTime()) : step.hourEndsAt;
        step = await keys.update({ where, data: { heldSince: null, hourEndsAt } });
      }
      return fn();
    };
    // A step standing asks the provider for its check of the key it was given (PostShiba checks again on its own for minutes
    // only): every few minutes at most, claimed so two runs at once ask once, since each check is one of its hourly calls.
    // The team's check, once an hour at most, asks each time.
    const check =
      !!step &&
      (teamCall ||
        (
          await keys.updateMany({
            where: { domain: domain.domain, provider, openedAt: step.openedAt, OR: [{ checkAskedAt: null }, { checkAskedAt: { lte: new Date(now.getTime() - CHECK_EVERY_MS) } }] },
            data: { checkAskedAt: now },
          })
        ).count > 0);
    // Between its checks a step reads the provider's state, which PostShiba's hourly limit doesn't count.
    let identity = await (!check && provider in PROVIDER_CALLS_PER_HOUR ? api.get(domain.domain) : call(() => api.get(domain.domain, check)));
    if (identity === HELD) {
      // Not asked after all (the hourly limit held it back): the claim let go, so the next run with calls left asks.
      if (check && !teamCall) {
        await keys.updateMany({ where: { domain: domain.domain, provider, openedAt: step!.openedAt, checkAskedAt: now }, data: { checkAskedAt: null } });
      }
      return domain;
    }
    const currentKey = key && fingerprint(publicKey(key.record)!);
    // A domain the provider took before steps were written down (the release before gave it the key there was) gets its
    // record now, before a lookup without a clear answer can return: one written later would take a key changed since
    // for the one the provider holds, and never give it.
    if (currentKey && identity?.projectId === projectId && !row) {
      await keys.createMany({ data: [{ domain: domain.domain, provider, taken: currentKey }], skipDuplicates: true });
    }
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
        // A step standing: the provider checks the domain again, so its "unverified" says nothing about the record. The
        // short job's run after the hour counts as made (its `checkedAt`, never the daily check's, which would count
        // towards a let-go), so it doesn't call the provider again each minute.
        if (step) {
          if (by === "minute" && !inHour(step)) {
            await keep({});
          }
          return current();
        }
        if (domain.verifiedAt && identity?.projectId === projectId && !identity.verified) {
          await tableOf(domain.first).updateMany({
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
    // The key the provider signs with: the one it took, or for a domain it took before steps were written down (the
    // release before gave it), the current one, the only one there was. None where it doesn't have the domain.
    let taken = identity?.projectId !== projectId ? null : row ? row.taken : currentKey;
    // One PostShiba stopped verifying with no step standing (its own check failed, a DNS blip): it checks an unverified
    // domain again only when asked, so one whose record Tuti finds, holding the key it took, is asked, every few minutes at
    // most (claimed as a step's check is) and from the hourly calls, the claim let go where they're spent. Never counted
    // as given up on (`failed`), which would give the key again, and ask each hour, for a domain whose own record is wrong.
    // A team's check asks from the teams' share, one an hour per project (`teamMayCall`); one the hourly limit holds back
    // is left to the short job (`heldSince`), which asks once calls are left. Unverified meanwhile, asked or not, it's told the
    // provider is checking it again (`RECHECKING_ERROR`), whatever an earlier run said: its record is found, so it's no DNS
    // problem of the team's.
    const noStep = { domain: domain.domain, provider, openedAt: null };
    const lapsed = !step && provider in PROVIDER_CALLS_PER_HOUR && found?.dkim === "found" && taken === currentKey && identity?.projectId === projectId && !identity.verified;
    // Asked in this run, and still not verified: its check didn't pass (not one under way), until an ask passes.
    let checkFailed = false;
    if (lapsed) {
      const claimed =
        (await keys.updateMany({ where: { ...noStep, OR: [{ checkAskedAt: null }, { checkAskedAt: { lte: new Date(now.getTime() - CHECK_EVERY_MS) } }] }, data: { checkAskedAt: now } })).count > 0;
      // The team's ask, and the short job's for it (`heldForTeam`), from the teams' share.
      const forTeam = by === "team" || (by === "minute" && !!row?.heldForTeam);
      if (claimed && (forTeam ? await teamMayCall(null) : await spend(provider, now, false))) {
        identity = await api.get(domain.domain, true);
        checkFailed = !identity?.verified;
        if (checkFailed) {
          log.warn("The email provider's check of a team's domain didn't pass, though its record is found: checked again daily", { projectId, domain: domain.domain, provider });
        }
        await keys.updateMany({ where: noStep, data: { heldSince: null, heldForTeam: false } });
      } else {
        if (claimed) {
          await keys.updateMany({ where: { ...noStep, checkAskedAt: now }, data: { checkAskedAt: null } });
        }
        // Not asked: the short job asks, a team's as soon as the project's hour allows, one the hourly limit held back once
        // calls are left. One a recent or concurrent run asked isn't queued (unless the team asks); the short job's own run
        // keeps its mark and tries the next minute.
        if (by === "team" || (claimed && by !== "minute")) {
          await keys.updateMany({ where: { ...noStep, heldSince: null }, data: { heldSince: now, heldForTeam: by === "team" } });
        }
      }
    } else if (!step && row?.heldSince) {
      // Nothing to ask any more (it's verified again, or its record is gone): off the short job.
      await keys.updateMany({ where: noStep, data: { heldSince: null, heldForTeam: false } });
    }
    // Given in this run: its record was just found, so nothing is wrong while the provider verifies it.
    let given = false;
    let refused = false;
    // A domain whose key the provider took and then gave up on (it stopped looking for the record, and looks again only when
    // given a key), with no step or one past its hour: given it again, so a record fixed since is found.
    const gaveUp = identity?.projectId === projectId && !!identity.failed && (!step || !inHour(step));
    // Another project's in the other table, added before this: the release before, which reads only `email_domain`, gave
    // it this one meanwhile. Never given while that stands.
    const twin =
      identity?.projectId !== projectId &&
      !!(await tableOf(!domain.first).findFirst({ where: { domain: domain.domain, projectId: { not: projectId }, createdAt: { lt: domain.createdAt } }, select: { domain: true } }));
    // The providers kept ready, by the daily check (EP12).
    if (by === "daily" && found && key) {
      await keepReady(projectId, domain, found, key, twin, identity?.projectId === projectId && identity.verified, now);
    }
    if (found && currentKey && (taken !== currentKey || gaveUp) && !teamCall) {
      const ours = identity?.projectId === projectId;
      // Given only once Tuti finds the record: a new domain's own, at its token; a change of key, the server's `*.dkim`
      // holding it (until then the providers keep the key they have, which the record may still hold).
      const ready = ours ? found.keyReady : !identity && found.dkim === "found" && !twin;
      if (ours && !found.keyReady) {
        log.warn(`PROJECT_EMAIL_DKIM_KEY changed and the server's DKIM record (*.dkim.${host}) doesn't hold it yet: the provider keeps the key it has`, { projectId, domain: domain.domain });
      }
      if (ready && !step) {
        // Written down before anything is called, where none stands: one another run opened meanwhile gives the key itself.
        // Its `teamCalledAt` kept: the team's call an hour at most is per project, not per step.
        const opened = { openedAt: now, hourEndsAt: new Date(now.getTime() + HOUR_MS), heldSince: null };
        const { count } = await keys.updateMany({ where: { domain: domain.domain, provider, openedAt: null }, data: opened });
        if (count === 0 && (await keys.createMany({ data: [{ domain: domain.domain, provider, ...opened }], skipDuplicates: true })).count === 0) {
          return current();
        }
        step = await keys.findUniqueOrThrow({ where });
      }
      if (ready) {
        const outcome = await call(() =>
          withEmailDomainLocks([projectId, domain.domain], async (tx) => {
            // Still the domain it was meant for, not one removed (or replaced) meanwhile, and the key not taken meanwhile:
            // a provider checks a domain again when given one, so one taken is never given again.
            // Not moved between the tables meanwhile either (its rows at the provider with it): the next run goes on.
            const still = await ownDomain(projectId, domain.domain, tx);
            if (still?.first !== domain.first || still.createdAt.getTime() !== domain.createdAt.getTime()) {
              return "gone" as const;
            }
            const latest = await keysOf(domain.first, tx).findUnique({ where });
            // Given again only while the step is the one this run read: another run that gave it meanwhile started a new hour.
            const again = gaveUp && latest?.openedAt?.getTime() === step?.openedAt?.getTime() && latest?.hourEndsAt?.getTime() === step?.hourEndsAt?.getTime();
            if (!latest?.openedAt || (ours && latest.taken === currentKey && !again)) {
              return "taken" as const;
            }
            const signing = { selector: DKIM_SELECTOR, privateKey: key!.privateKey };
            if (ours) {
              await api.setKey(domain.domain, signing);
            } else if (!(await api.add(domain.domain, projectId, signing))) {
              return "elsewhere" as const;
            }
            // Its hour starts again from the key taken, and the check asked for just below is its last.
            return keysOf(domain.first, tx).update({ where, data: { taken: currentKey, hourEndsAt: new Date(now.getTime() + HOUR_MS), heldSince: null, checkAskedAt: now } });
          }).catch((error: unknown) => {
            log.warn("The email provider refused a team's domain's key: given again at the next run", { projectId, domain: domain.domain, provider, error });
            return "refused" as const;
          }),
        );
        if (outcome === "gone") {
          return current();
        }
        refused = outcome === "refused";
        if (typeof outcome === "object") {
          step = outcome;
          taken = currentKey;
          given = !ours;
        }
        if (typeof outcome === "object" || outcome === "taken" || outcome === "elsewhere") {
          // Then its state, as the provider has it now.
          const read = await call(() => api.get(domain.domain, true));
          identity = read !== HELD ? read : identity && { ...identity, verified: false };
          if (outcome === "taken") {
            step = await keys.findUnique({ where });
            taken = step?.taken ?? taken;
          }
        }
      }
    }
    // Verified with the key it took: the step ends. So too where the current key can't be given yet (the setting changed
    // again before its record) while the server's record still holds the key the provider took: it keeps that key, which
    // the record vouches for, and the next step gives the new one once its record holds it. Not where the record has moved
    // on from it (a key refused, then the setting changed again): the provider's "verified" is left from a key gone.
    const keptKeyHeld = !!found && !found.keyReady && !!step?.taken && found.held.includes(step.taken);
    if (step && (step.taken === currentKey || keptKeyHeld) && identity?.projectId === projectId && identity.verified) {
      await keys.updateMany({ where: { domain: domain.domain, provider, openedAt: step.openedAt }, data: { openedAt: null, hourEndsAt: null, heldSince: null } });
      step = null;
    }
    // Its hour over and still unverified (the key refused, or the provider's check not passed): off its own address.
    const hourOver = !!step?.openedAt && !inHour(step);
    const miss = !!found && MISSES.includes(found.dkim);
    const looked: Prisma.EmailDomainUpdateManyMutationInput = !found
      ? {}
      : // Missed: the day it first was, kept; a lookup that passes clears it, and the emails sent for it.
        { returnPathMissing: !found.returnPath, ...(miss ? { missedAt: domain.missedAt ?? now } : { missedAt: null, missedMailedAt: null, missedWarnedAt: null }) };
    if (identity?.projectId !== projectId) {
      // Not given: its error is what the lookup found (any the release before wrote, that the provider doesn't have it, is
      // cleared, as are the provider's tokens it wrote); its record found and its key not taken yet, none, until the
      // step's hour is over: then the server's (nothing for its team to fix).
      const waiting = !identity && found!.dkim === "found" && !twin;
      if (waiting && hourOver) {
        log.warn("A team's domain's step ended its hour without the email provider taking the key", { projectId, domain: domain.domain, provider });
      }
      await keep({ verifiedAt: null, dkimTokens: [], error: waiting ? (hourOver ? SERVER_RECORDS_ERROR : null) : lookupError(domain, found!.dkim), ...looked, ...(miss && NOT_TOLD) });
      return current();
    }
    if (miss) {
      // Held and missed: nothing is sent from it, except a flattened one that was sending when first missed that way,
      // while its TXT holds the key its provider signs with, or the current one while a step gives it (its DKIM still
      // passes). Its admins are told, since nothing else tells them.
      const flattened = found!.dkim === "flattened" && (domain.missedAt ? !!domain.missedMailedAt : !!domain.verifiedAt);
      const keyMatches = found!.keys.some((k) => k === taken || (!!step && k === currentKey));
      // While a step stands within its hour, the provider's "pending" is its check of the key just given, not a miss.
      const sending = flattened && keyMatches && (identity.verified || (!!step && !hourOver));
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
    // Or where its check failed (SES gave up finding its MX: it looks again only when it's set again), as after a change
    // of sender, once the return path's records lead to it (EP12).
    if (identity.returnPath !== returnPath || identity.returnPathFailed) {
      await api.setReturnPath(domain.domain, returnPath).catch((error: unknown) => log.warn("Setting a team's domain's return path failed", { projectId, domain: domain.domain, error }));
    }
    // No lookup (the server's key or host unset): one stopped for a miss stays stopped as it is, since the provider's check
    // alone can't show the record is the team's (every domain's leads to the same key).
    if (!found && domain.missedAt) {
      // ...but one still sending (flattened, its key the server's) stops once the provider stops verifying it.
      await keep(domain.verifiedAt && !identity.verified ? { verifiedAt: null, error: RECORD_LOST_ERROR } : {});
      return current();
    }
    if (step) {
      // A step standing: the domain keeps its `verifiedAt` (nothing's sent from it meanwhile) till its hour is over; then,
      // its record right, the error is the server's, never the team's.
      if (hourOver) {
        log.warn("A team's domain is still unverified at its step's hour: it sends from the support address till the provider verifies it", { projectId, domain: domain.domain, provider, refused });
      }
      await keep({ verifiedAt: hourOver ? null : domain.verifiedAt, dkimTokens: [], error: hourOver || found?.dkim === "server" ? SERVER_RECORDS_ERROR : null, ...looked });
      return current();
    }
    const verified = identity.verified;
    await keep({
      verifiedAt: verified ? (domain.verifiedAt ?? now) : null,
      // The provider's selector, which the release before writes here, never shows: its record isn't the team's.
      dkimTokens: [],
      // Lapsed with its record found, it says the provider is checking it again, or that its check didn't pass (kept by runs
      // that don't ask), which still mark it as verified once.
      error:
        verified || given
          ? null
          : domain.verifiedAt || lostError(domain.error)
            ? lapsed
              ? checkFailed || domain.error === CHECK_FAILED_ERROR
                ? CHECK_FAILED_ERROR
                : RECHECKING_ERROR
              : RECORD_LOST_ERROR
            : null,
      ...looked,
    });
    return current();
  }

  // Only the identity added for this project: SES has one per domain.
  const identity = await api.get(domain.domain);
  // The sender, by name: after a change of sender, a domain on the old one's own records isn't the new one's.
  const sender = PROVIDER_NAMES[projectEmailSender()!];
  const verified = !!identity && identity.verified && identity.projectId === projectId;
  await keep({
    verifiedAt: verified ? (domain.verifiedAt ?? now) : null,
    // Once verified, a failing domain says why until it's verified again (and isn't let go as never verified).
    error: verified
      ? null
      : !identity || identity.projectId !== projectId
        ? projectEmailDkimKey()
          ? `${sender} doesn't have this domain for you any more: remove it and add it again`
          : // Removed, it couldn't be added back on this server (a new domain needs the server's key).
            `${sender} doesn't have this domain for you any more, and this server can't add domains until its operator sets its DKIM key`
        : domain.verifiedAt || domain.error
          ? `${sender} no longer finds its DKIM records: check them with your DNS provider`
          : null,
    ...(identity && identity.projectId === projectId && { dkimTokens: identity.tokens }),
  });
  return current();
}

/** Each provider as a team's screen names it. */
const PROVIDER_NAMES: Record<string, string> = { ses: "Amazon SES", postshiba: "PostShiba" };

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

const EMAIL_KINDS: EmailKind[] = ["CONVERSATIONS", "CHANGELOG", "FEEDBACK", "SIGN_IN"];

/**
 * Emails a project's owners and admins that its domain's record is answered flattened (it keeps sending meanwhile):
 * when it's first missed, and once when a run finds it a day or less from being let go, each once per first-missed day.
 * Tried is enough (nobody to send it to, or no way to send, is logged): the domain is let go a day after either way.
 */
async function tellFlattened(projectId: string, domain: string, { first, sending }: { first: boolean; sending: boolean }, now: Date) {
  const setup = await ownDomain(projectId, domain);
  if (!setup?.missedAt) {
    return;
  }
  const letGo = setup.missedAt.getTime() + MISSED_FOR_MS;
  if (!first) {
    if (setup.missedWarnedAt || now.getTime() < letGo - DAY_MS - SLACK_MS) {
      return;
    }
    const { count } = await tableOf(setup.first).updateMany({ where: { projectId, domain, missedAt: setup.missedAt, missedWarnedAt: null }, data: { missedWarnedAt: now } });
    if (count === 0) {
      return;
    }
  }
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { name: true, slug: true, team: { where: { role: { in: ["OWNER", "ADMIN"] }, user: { emailVerified: true } }, select: { user: { select: { email: true } } } }, ...ownSenderSelect() },
  });
  // What goes from it while it sends (its senders' kinds, as ownSender picks them), and which of that another of the
  // team's domains carries while it doesn't.
  // The changelog waits out another domain's key step rather than leaving it (steadyChangelogSender), so for it those
  // steps count as done.
  const withIt =
    (sends: boolean, kind: EmailKind) =>
    <Domain extends { domain: string; verifiedAt: Date | null; keys: unknown[] }>(own: Domain) =>
      own.domain === domain ? { ...own, verifiedAt: sends ? (own.verifiedAt ?? now) : null, keys: [] } : kind === "CHANGELOG" ? { ...own, keys: [] } : own;
  const senderOf = (sends: boolean, kind: EmailKind) =>
    ownSender({ ...project, emailDomain: project.emailDomain && withIt(sends, kind)(project.emailDomain), emailDomains: project.emailDomains.map(withIt(sends, kind)) }, kind);
  // Its own key step standing, mail gives it a miss till that's done: what comes from it is left unsaid meanwhile.
  const stepping = [project.emailDomain, ...project.emailDomains].some((own) => own?.domain === domain && own.keys.length > 0);
  const kinds = stepping ? [] : EMAIL_KINDS.filter((kind) => senderOf(true, kind)?.domain === domain);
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
    sending: sending && kinds.length > 0,
    kinds,
    moved: kinds.filter((kind) => !!senderOf(false, kind)),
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
 * Every listed provider but the sender kept ready for a team's domain on the server's records (docs/plan.md, Email
 * providers, EP12), by the daily check, so a change of sender finds it verified with its records untouched, and a provider
 * listed later, or another account of one, gets it: given the domain with the server's key once Tuti's lookup finds its
 * record at its own token and the server's `*.dkim` record holds the key (one leading to another token reaches none), the
 * key given again where it took another or gave up, its check asked, and its return path set again where it isn't
 * `rp.<domain>` or its check failed (it fails while the return path's records lead to the sender, and passes once they're
 * changed with it). It sends nothing, so there's no step: the key it took is written down (`taken`), the team sees the
 * sender's state alone, and one that hasn't verified a domain the sender has is logged for the operator. PostShiba's calls
 * come from its hourly limit, as the sender's do. A failure at one is logged and leaves the others, and the sender, as they are.
 */
async function keepReady(
  projectId: string,
  domain: OwnDomain,
  found: Found,
  key: { privateKey: string; record: string },
  twin: boolean,
  senderVerified: boolean,
  now: Date,
) {
  const sender = projectEmailSender();
  const currentKey = fingerprint(publicKey(key.record)!);
  const signing = { selector: DKIM_SELECTOR, privateKey: key.privateKey };
  const returnPath = `rp.${domain.domain}`;
  for (const provider of projectEmailProviders().filter((name) => name !== sender)) {
    try {
      const api = providerNamed(provider).domains!;
      // A call from the provider's hourly limit, where it has one.
      const may = async () => !(provider in PROVIDER_CALLS_PER_HOUR) || (await spend(provider, now, false));
      let identity = await api.get(domain.domain);
      if (identity && identity.projectId !== projectId) {
        // Another project's copy, left behind where that project, one on this server (or deleted from it), no longer has the domain (a forget
        // that failed, or a release that forgot it at the sender alone): forgotten, since nothing sends from a provider kept
        // ready. A project this server doesn't have may be another server's on the same account, sending: left as it is.
        const owner = identity.projectId;
        const held = (db: Prisma.TransactionClient) =>
          Promise.all([
            // Deleted here (its tombstone): its copy is one a deletion's forget failed to remove.
            Promise.all([db.project.findUnique({ where: { id: owner! }, select: { id: true } }), db.deletedProject.findUnique({ where: { id: owner! }, select: { id: true } })]).then(
              (known) => !known.some(Boolean),
            ),
            db.emailDomain.findFirst({ where: { projectId: owner!, domain: domain.domain } }),
            db.projectEmailDomain.findFirst({ where: { projectId: owner!, domain: domain.domain } }),
          ]).then((rows) => rows.some(Boolean));
        const forgot =
          !!owner &&
          !(await held(prisma)) &&
          (await withEmailDomainLocks([owner, domain.domain], async (tx) => {
            if (await held(tx)) {
              return false;
            }
            await api.forget(owner, domain.domain);
            return true;
          }));
        if (!forgot) {
          log.warn("An email provider kept ready has a team's domain for another project: left as it is", { projectId, domain: domain.domain, provider });
          continue;
        }
        identity = null;
      }
      const where = { domain_provider: { domain: domain.domain, provider } };
      const row = await keysOf(domain.first).findUnique({ where });
      const due = !identity || row?.taken !== currentKey || !!identity.failed;
      let given = false;
      if (due && found.dkim === "found" && found.keyReady && !twin && (await may())) {
        given = await withEmailDomainLocks([projectId, domain.domain], async (tx) => {
          // Still the domain it was meant for, not one removed (or replaced) meanwhile.
          const still = await ownDomain(projectId, domain.domain, tx);
          if (still?.createdAt.getTime() !== domain.createdAt.getTime()) {
            return false;
          }
          if (identity) {
            await api.setKey(domain.domain, signing);
          } else if (!(await api.add(domain.domain, projectId, signing))) {
            return false;
          }
          await keysOf(still.first, tx).upsert({ where, create: { domain: domain.domain, provider, taken: currentKey }, update: { taken: currentKey } });
          return true;
        });
      }
      // Its check asked (PostShiba's verify, which it doesn't run again on its own) where it was just given the key, or
      // where it isn't verified while Tuti finds the record.
      if ((given || (identity && !identity.verified && found.dkim === "found")) && (await may())) {
        identity = await api.get(domain.domain, true);
      }
      if (identity && (identity.returnPath !== returnPath || identity.returnPathFailed)) {
        await api.setReturnPath(domain.domain, returnPath);
      }
      if (senderVerified && !identity?.verified) {
        log.warn("An email provider kept ready hasn't verified a team's domain the sender has", { projectId, domain: domain.domain, provider });
      }
    } catch (error) {
      log.warn("Keeping an email provider ready for a team's domain failed: tried again tomorrow", { projectId, domain: domain.domain, provider, error });
    }
  }
}

/**
 * The server's own mail host at each provider kept ready (EP12), by the daily check: on PostShiba, the shared tenant made
 * with its login and the host added and checked, as the default address's first email would; on Amazon SES the operator
 * verifies it (docs/support-email.md), and it's logged where SES doesn't.
 */
async function keepHostReady(jobLog: JobLogger) {
  const host = process.env.SUPPORT_EMAIL_DOMAIN?.trim().toLowerCase();
  const sender = projectEmailSender();
  for (const provider of projectEmailProviders().filter((name) => name !== sender)) {
    try {
      if (provider === "postshiba") {
        // Checked again each day: PostShiba doesn't on its own, and what's written down holds only while it sends.
        if (!(await postShiba()!.domain(host!))?.sendingAllowed) {
          await hostLapsed(host!);
        }
        await postShibaTenant(postShiba()!, SHARED_TENANT, host);
      } else if (!(await ses()!.identity(host!))?.verified) {
        jobLog.warn(`Amazon SES, kept ready, hasn't verified ${host}, projects' default address: verify it (docs/support-email.md) before it sends`);
      }
    } catch (error) {
      jobLog.warn(`Keeping ${provider} ready with the server's own mail host failed: ${String(error)}`);
    }
  }
}

/** A domain's steps standing at the sender (select them as its `keys`, for `sendsFrom`). */
export const stepsAtSender = () => ({ where: { provider: projectEmailSender() ?? "", openedAt: { not: null } }, select: { provider: true } });

/**
 * Whether a project's own domain sends: verified, and no step giving its sender a key standing (EP3; it keeps its
 * `verifiedAt` meanwhile, and its mail goes from the default address, as the provider may refuse it while it checks again).
 */
export const sendsFrom = (domain: { verifiedAt: Date | null; keys: unknown[] } | null | undefined) => !!domain?.verifiedAt && domain.keys.length === 0;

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
    // Outlasts the provider calls made under the lock: removing a domain looks it up and forgets it at each listed
    // provider (EP12), at most four calls each, 20 s apiece, and a margin.
    { maxWait: 60_000, timeout: 40_000 + 80_000 * Math.max(1, projectEmailProviders().length) },
  );
}

/**
 * After its project is deleted: the provider forgets the domain it sent from, if it still has it as that project's. Under the
 * domain's lock, so another project adding the domain meanwhile either finds it gone or has it, untouched.
 */
export async function forgetDeletedProjectDomain(projectId: string, domain: string) {
  await withEmailDomainLocks([projectId, domain], async () => {
    // At each listed provider, one failing leaving the others to forget it: the project is gone either way.
    const failed = (
      await Promise.allSettled(
        listedDomains().map(async (api) => {
          if ((await api.get(domain))?.projectId === projectId) {
            await api.forget(projectId, domain);
          }
        }),
      )
    ).find((result) => result.status === "rejected");
    if (failed) {
      throw failed.reason;
    }
  });
}

/**
 * Teams' domains at every listed provider (EP12), the sender's last: a removal that fails at one kept ready stops before
 * the sender forgets it, so the domain keeps sending, as SES's own forget leaves it.
 */
const listedDomains = () => {
  const sender = projectEmailSender();
  return projectEmailProviders()
    .sort((a, b) => Number(a === sender) - Number(b === sender))
    .map((name) => providerNamed(name).domains!);
};

/**
 * A deleted project's email domains forgotten at each listed provider, each one done taken off its tombstone's list
 * (`DeletedProject.emailDomains`), so one a provider failed is tried again by the hourly sweep until it's gone. A failure
 * is logged: the project is gone either way.
 */
export async function forgetDeletedProjectDomains(projectId: string, domains: string[]) {
  for (const domain of domains) {
    try {
      await forgetDeletedProjectDomain(projectId, domain);
      await prisma.$executeRaw`UPDATE "deleted_project" SET "emailDomains" = array_remove("emailDomains", ${domain}) WHERE id = ${projectId}`;
    } catch (error) {
      log.error("Removing a deleted project's email domain at its email providers failed: tried again by the hourly sweep", { projectId, domain, error });
    }
  }
}

/**
 * Who replies come from once their domain sends, from the stored senders: Conversations' own while its domain is verified
 * (or is `also`, a domain being added), else the Default one's. ownSender's choice without what holds a domain back for a
 * while (a key step, the plan), so an address follows the sender it will send from, not only the one sending right now.
 */
export async function repliesFrom(tx: Prisma.TransactionClient, projectId: string, also?: string): Promise<{ domain: string; address: string } | null> {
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

/** The domain replies come from takes their sender's address, where Tuti chose it and nothing's forwarded yet (a sender changed, a domain removed). */
export async function followReplies(tx: Prisma.TransactionClient, projectId: string) {
  const replies = await repliesFrom(tx, projectId);
  if (replies) {
    const where = { projectId, domain: replies.domain, receivedAt: null, address: { not: replies.address }, addressFollows: true };
    const moved = { address: replies.address, addressFollows: true };
    await tx.emailDomain.updateMany({ where, data: moved });
    await tx.projectEmailDomain.updateMany({ where, data: moved });
  }
}

/**
 * Removes one of a project's own domains (`name`; none: its first): the provider forgets it (if it's still the project's).
 * Its first removed, the project's oldest other domain moves in (`moveFirstIn`), and its tenant is set up again before its
 * next email, so the domain it sends from (or the same one added back) is associated anew.
 */
export async function dropEmailDomain(projectId: string, only: (setup: OwnDomain) => boolean = () => true, name?: string | null) {
  const first = await ownDomain(projectId, name);
  if (!first) {
    return;
  }
  let forgetting = false;
  await withEmailDomainLocks([projectId, first.domain], async (tx) => {
    // Still the setup it was meant for (`only`), not one changed or added meanwhile.
    const own = await ownDomain(projectId, first.domain, tx);
    if (!own || own.createdAt.getTime() !== first.createdAt.getTime() || !only(own)) {
      return;
    }
    // At every listed provider that has it for the project, the ones kept ready too.
    for (const api of listedDomains()) {
      if ((await api.get(own.domain))?.projectId === projectId) {
        forgetting = true;
        await api.forget(projectId, own.domain);
      }
    }
    // From both tables: the release before may have added it again as the first while it was a further one.
    await tx.emailDomain.deleteMany({ where: { projectId, domain: own.domain } });
    await tx.projectEmailDomain.deleteMany({ where: { projectId, domain: own.domain } });
    if (own.first) {
      await moveFirstIn(tx, projectId);
    }
    // Its tenant set up again before the next email: the removed domain, which a sender of the project may have sent from
    // (EP9), is off it now, and so is one added back.
    await tx.project.update({ where: { id: projectId }, data: { sesTenant: null } });
    // Replies' own sender on it: they come from the default one now, whose domain's address follows it.
    await followReplies(tx, projectId);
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
  await keepHostReady(log);
  // Projects whose first domain the release before removed, knowing nothing of the others: one of those moves in.
  for (const { projectId } of await prisma.projectEmailDomain.findMany({ where: { project: { emailDomain: null } }, distinct: ["projectId"], select: { projectId: true } })) {
    await projectDomains(projectId).catch((error: unknown) => log.warn(`Moving a project's next email domain in failed: ${String(error)}`));
  }
  // Both tables' (a further one the release before added again as a first is checked as that).
  const firsts = await prisma.emailDomain.findMany({ select: { projectId: true, domain: true } });
  const both = new Set(firsts.map((own) => `${own.projectId} ${own.domain}`));
  const further = await prisma.projectEmailDomain.findMany({ select: { projectId: true, domain: true } });
  const domains = [...firsts, ...further.filter((own) => !both.has(`${own.projectId} ${own.domain}`))];
  // Without the key (or the host) there's no lookup: a miss written down earlier isn't confirmed, so nothing is let go for it.
  const looksUp = canLookUp();
  let failed = 0;
  let dropped = 0;
  for (const { projectId, domain } of domains) {
    try {
      // Only a check that got its answer (one with no clear DNS answer, or without the server's key, changed nothing) lets a domain go.
      const answered = await checkEmailDomain(projectId, now, "daily", domain);
      const checked = answered?.checkedAt?.getTime() === now.getTime() ? answered : null;
      // A domain with a token: still missed 7 days after its first miss. One on a provider's records: never verified
      // (one that was and stopped says why, and stays for the team to fix).
      const goes = (setup: EmailDomain) =>
        setup.token ? looksUp && missedTooLong(setup, now) : neverVerified(setup) && now.getTime() - setup.createdAt.getTime() > UNVERIFIED_FOR_MS;
      if (checked && goes(checked)) {
        // Only the domain as this run found it: not one fixed, or missed anew, meanwhile.
        await dropEmailDomain(projectId, (setup) => goes(setup) && setup.missedAt?.getTime() === checked.missedAt?.getTime(), domain);
        dropped++;
      }
    } catch (error) {
      failed++;
      log.warn(`Checking a project's email domain failed: ${String(error)}`);
    }
  }
  // The hourly limit's counts, a day on.
  await prisma.emailProviderHour.deleteMany({ where: { hour: { lt: new Date(now.getTime() - DAY_MS) } } });
  return { checked: domains.length - failed, dropped, failed };
}

/**
 * The short job (each minute): works the steps giving teams' domains a key (`checkEmailDomain`) in their hour, once
 * more when it's over, and those whose calls the provider's hourly limit held back, once it lets them through. The daily
 * check works the rest.
 */
export async function workEmailKeySteps(_: unknown, log: JobLogger, now = new Date()): Promise<JobResult> {
  const provider = projectEmailSender();
  if (!emailProvider().domains || !provider) {
    return { skipped: "This server's email provider has no teams' domains" };
  }
  // Those whose hour ended lately too, for their run after it (checkEmailDomain skips those that had it); a project's
  // first domain's and its others'.
  // And domains with no step whose check waits for this job (`heldSince`).
  const where = { provider, OR: [{ openedAt: { not: null }, hourEndsAt: { gt: new Date(now.getTime() - DAY_MS) } }, { heldSince: { not: null } }] };
  const select = { domain: true, emailDomain: { select: { projectId: true } } };
  const steps = [...(await prisma.emailDomainKey.findMany({ where, select })), ...(await prisma.projectEmailDomainKey.findMany({ where, select }))];
  let failed = 0;
  for (const { domain, emailDomain } of steps) {
    await checkEmailDomain(emailDomain.projectId, now, "minute", domain).catch((error: unknown) => {
      failed++;
      log.warn(`Working a team's domain's key step failed: ${String(error)}`);
    });
  }
  return { worked: steps.length - failed, failed };
}
