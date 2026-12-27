import { randomUUID } from "node:crypto";

import { Prisma, prisma } from "@tuti/db";
import { config, DEFAULT_PER_DAY, DEFAULT_PER_SECOND, log, projectEmailSender } from "@tuti/shared";

import { DAY_MS, emailProvider, HOUR_MS, perSecond, type SendWindow } from "./email-provider";

/**
 * Sending limits by provider (docs/plan.md, Email providers, EP14): the windows changelog emails keep within, and one
 * limiter for them, shared by every worker through the database.
 */

/** How often a provider's limits are read again from its API. */
const READ_EVERY_MS = 5 * 60_000;
/** A window this short whose room comes back is waited for; a longer one that's full ends the run (the entry due again). */
export const WAIT_WINDOW_MS = 60_000;

/**
 * The sending provider's account as this process last read it: its key (null: it couldn't be read, STS failing), and
 * that read's time (the run's clock) and the provider's own count of its rolling day then (null: none read). The
 * limiter stores the read with the others (`email_send_reading`) when it next counts a day.
 */
export type Account = { key: string | null; read: { at: number; sent: number | null } | null };

/** A window the limiter keeps changelog emails within; `account`: the provider's own, counted for its account (below). */
export type LimitWindow = SendWindow & { account?: Account };

/** The sender's last good reading of its limits, its account, when it was last asked (in the run's clock), and that read while it's on its way. */
let reading: { provider: string; windows: SendWindow[] | null; account: Account; askedAt: number; pending?: Promise<void> } | null = null;

/**
 * The sending provider's limits from its API, read again every few minutes: the last good reading while a read fails
 * (logged), null before any; and its account, read with them, where it has accounts.
 */
async function providerWindows(now: number): Promise<{ windows: SendWindow[] | null; account?: Account }> {
  const provider = projectEmailSender();
  const { limits, account } = emailProvider();
  if (!provider || !limits) {
    return { windows: null };
  }
  if (reading?.provider !== provider) {
    reading = { provider, windows: null, account: { key: null, read: null }, askedAt: -Infinity };
  }
  if (now - reading.askedAt >= READ_EVERY_MS) {
    reading.askedAt = now;
    const current = reading;
    current.pending = Promise.all([
      limits().catch((error: unknown) => {
        log.warn(`couldn't read ${provider}'s sending limits, ${current.windows ? "keeping its last reading" : "using the defaults"}: ${(error as Error).message}`);
        return null;
      }),
      account?.().catch((error: unknown) => {
        log.warn(`couldn't read ${provider}'s account, so its own count isn't used: ${(error as Error).message}`);
        return null;
      }) ?? null,
    ])
      .then(([read, key]) => {
        if (read) {
          current.windows = read.windows;
        }
        // The account its keys belong to can't change while the process runs (they're fixed in its settings): one read
        // already made stands when STS fails, so SES's own count isn't dropped for a moment's error. Unread till one
        // succeeds.
        const known = key ?? current.account.key;
        current.account = { key: known, read: known ? { at: now, sent: read?.sent ?? null } : null };
      })
      .finally(() => {
        current.pending = undefined;
      });
  }
  // A run that starts while the read is on its way waits for it, not for the defaults or the reading before.
  await reading.pending;
  return { windows: reading.windows, ...(account && { account: reading.account }) };
}

/**
 * The windows changelog emails keep within now (`now` in milliseconds): the provider's own (read from its API) or, before
 * any reading, today's defaults (10 a second, 40,000 in rolling 24 hours); plain SMTP, which says nothing, its config
 * section's (the defaults unless set). Each less the share left for other mail. Where the sender's section isn't set,
 * `email.changelogPerSecond` and `changelogPerDay` are changelog emails' limits as they were, in place of the default of
 * their length (`changelogPerDay: 0`: no daily one).
 */
export async function changelogWindows(now: number): Promise<LimitWindow[]> {
  const email = config().email;
  const section = email[projectEmailSender() ?? "smtp"];
  const fallback =
    section && "perDay" in section
      ? [perSecond(section.perSecond), ...(section.perHour === undefined ? [] : [{ max: section.perHour, ms: HOUR_MS, rolling: true }]), { max: section.perDay, ms: DAY_MS, rolling: true }]
      : [
          ...(section || email.changelogPerSecond === undefined ? [perSecond(DEFAULT_PER_SECOND)] : []),
          ...(section || email.changelogPerDay === undefined ? [{ max: DEFAULT_PER_DAY, ms: DAY_MS, rolling: true }] : []),
        ];
  const share = section?.otherMailShare ?? 0.1;
  const provider = await providerWindows(now);
  // The server's own windows count by the provider's account and its own count (`dayCount`); the old keys' don't.
  const server = (provider.windows ?? fallback).map((window) => ({ ...lessShare(window, share), ...(provider.account && { account: provider.account }) }));
  const old = section
    ? []
    : [
        ...(email.changelogPerSecond === undefined ? [] : [perSecond(email.changelogPerSecond)]),
        ...(email.changelogPerDay ? [{ max: email.changelogPerDay, ms: DAY_MS, rolling: true }] : []),
      ];
  return [...server, ...old];
}

/** A window less the share left for other mail: under one email, one in as much longer a window. */
export function lessShare(window: SendWindow, share: number): SendWindow {
  const max = window.max * (1 - share);
  // None at all (an SES account whose sending is paused reports a day of 0): always full.
  if (max <= 0) {
    return { ...window, max: 0 };
  }
  return max >= 1 ? { ...window, max: Math.floor(max) } : { ...window, max: 1, ms: Math.ceil(window.ms / max) };
}

/** The most changelog emails a second the windows let go (Infinity: none of them is that short). */
export const ratePerSecond = (windows: LimitWindow[]) => Math.min(...windows.filter((w) => w.ms <= WAIT_WINDOW_MS).map((w) => (w.max * 1000) / w.ms));

/**
 * SQL: a changelog email counted in a window from `start` to `end` (the limiter's time, below): by its slot, or when sent
 * where it has none (sent by a release before, or before this).
 */
const counted = (start: Date, end: Date, rolling: boolean) => {
  const after = Prisma.raw(rolling ? ">" : ">=");
  // One expression, which the migration indexes (a day's count reads the index, not every row sent that day).
  return Prisma.sql`(coalesce("slotAt", "sentAt") ${after} ${start} AND coalesce("slotAt", "sentAt") <= ${end})`;
};

/**
 * A run's counts of its windows longer than a wait (a day's reads every email sent that day), taken once and then added
 * to: by key, where its window started, the limiter's time it was counted at, the count, and how many slots of that very
 * moment it holds (a later count from that moment leaves those out). One map a batch, so they're counted afresh each batch.
 */
export type LongCounts = Map<string, { start: number; at: Date; count: number; atMoment: number }>;

const countIn = async (tx: Prisma.TransactionClient, start: Date, end: Date, rolling: boolean) =>
  (await tx.$queryRaw<[{ count: number }]>`SELECT count(*)::int AS "count" FROM "changelog_email" WHERE ${counted(start, end, rolling)}`)[0].count;

/**
 * A long window's count: the batch's own, plus the slots taken since (a range on `slotAt`, its index). Every slot is taken
 * at the limiter's time, never before the latest one already taken, so none is missed, and those of the counted moment
 * already counted aren't counted again. It errs high only (emails that have left a rolling window since, a claim let go
 * since), except for one thing: a row the release before sends during a deploy (sent, no slot) is read at the next batch's count.
 */
async function longCount(tx: Prisma.TransactionClient, window: LimitWindow, start: Date, end: Date, counts?: LongCounts) {
  // Counted for the provider's account (its own count beside) or of every changelog email (the old keys' caps): apart.
  const key = `${window.ms}/${window.rolling}/${window.account ? "account" : "all"}`;
  const known = counts?.get(key);
  let count: number;
  if (known && (window.rolling || known.start === start.getTime()) && known.at <= end) {
    const [{ added }] = await tx.$queryRaw<[{ added: number }]>`SELECT count(*)::int AS "added" FROM "changelog_email" WHERE "slotAt" >= ${known.at} AND "slotAt" <= ${end}`;
    count = known.count + added - known.atMoment;
  } else {
    count = window.account ? await accountCount(tx, window as LimitWindow & { account: Account }, start, end) : await countIn(tx, start, end, window.rolling);
  }
  const [{ atMoment }] = await tx.$queryRaw<[{ atMoment: number }]>`SELECT count(*)::int AS "atMoment" FROM "changelog_email" WHERE "slotAt" = ${end}`;
  counts?.set(key, { start: start.getTime(), at: end, count, atMoment });
  return count;
}

/** A provider's count lags the sends it counts by minutes: a reading's base is the last at least this long before it. */
const LAG_MS = 15 * 60_000;
/** Readings are kept this long: none older says anything about a day's window. */
const KEEP_READINGS_MS = 2 * DAY_MS;

/** Stores this process's read of the provider (once: by account and time), marking it a change where the reading before was another account's. */
async function storeReading(tx: Prisma.TransactionClient, key: string, read: { at: number; sent: number | null }, now: Date) {
  const at = new Date(read.at);
  await tx.emailSendReading.deleteMany({ where: { at: { lt: new Date(now.getTime() - KEEP_READINGS_MS) } } });
  if (await tx.emailSendReading.findUnique({ where: { account_at: { account: key, at } }, select: { at: true } })) {
    return;
  }
  // A provider's first reading, with nothing stored, records no change: every row is then the current account's.
  const before = await tx.emailSendReading.findFirst({ where: { at: { lte: at } }, orderBy: { at: "desc" }, select: { account: true } });
  await tx.emailSendReading.create({ data: { account: key, at, sent: read.sent, changed: !!before && before.account !== key } });
}

/**
 * A window of the provider's own, counted for the account it sends through now (docs/plan.md EP14): the changelog
 * emails stored for it and, for its rolling day, the provider's own count where that's more. A row records the account
 * it went through; one without (sent before this, by the release before, or while the account couldn't be read) is the
 * current account's when sent after the last change of account, and before it counts only where it adds to the count.
 * The provider's count is its last reading of this account, under a day old, then: less the stored sends that aged
 * out of the day since it; plus the stored sends since it; plus those its count lagged at it: the stored sends since a
 * base reading (the last at least LAG_MS before it, from after the last change of account, with no stored send in the
 * LAG_MS before it) less the reading's growth over the base (the stored sends that aged out between added back), never
 * below 0; with no base, the stored sends of the LAG_MS before it. (EP14 takes any reading as the base; one that lags
 * sends of its own hides as many of the reading's, so a base here is one that lags none.) With the account unread (STS failing): every account's rows, and no reading.
 * ponytail: a reading's other mail is counted till the reading is a day old, not aged as it was sent (its times are
 * unknown); readings come every few minutes, so only reads failing for long keep it, and it errs high.
 */
async function accountCount(tx: Prisma.TransactionClient, window: LimitWindow & { account: Account }, start: Date, end: Date) {
  const { key, read } = window.account;
  if (!key) {
    return countIn(tx, start, end, window.rolling);
  }
  const t = end.getTime();
  if (read && read.at <= t) {
    await storeReading(tx, key, read, end);
  }
  const [{ changedAt }] = await tx.$queryRaw<[{ changedAt: Date | null }]>`
    SELECT max("at") AS "changedAt" FROM "email_send_reading" WHERE "changed" AND "at" <= ${end}`;
  // Rows of this account in (from, to]: `lowers`, where they'd lower the count, without those of no account sent
  // before the last change.
  const rows = async (from: number, to: number, lowers: boolean) => {
    const before = lowers && changedAt ? Prisma.sql` AND coalesce("slotAt", "sentAt") > ${changedAt}` : Prisma.empty;
    const [{ count }] = await tx.$queryRaw<[{ count: number }]>`
      SELECT count(*)::int AS "count" FROM "changelog_email"
      WHERE ${counted(new Date(from), new Date(to), true)} AND ("account" = ${key} OR ("account" IS NULL${before}))`;
    return count;
  };
  const stored = window.rolling ? await rows(start.getTime(), t, false) : await countIn(tx, start, end, false);
  if (window.ms !== DAY_MS || !window.rolling) {
    return stored;
  }
  const kept = await tx.emailSendReading.findFirst({
    where: { account: key, sent: { not: null }, at: { lte: end, gt: new Date(t - DAY_MS) } },
    orderBy: { at: "desc" },
  });
  if (!kept) {
    return stored;
  }
  const r = kept.at.getTime();
  // A base lags none of the stored sends itself: none in the LAG_MS before it (else its own lagged sends, counted in
  // the reading's growth, would hide as many of the reading's).
  const [base] = await tx.$queryRaw<{ at: Date; sent: number }[]>`
    SELECT "at", "sent" FROM "email_send_reading" AS "reading"
    WHERE "account" = ${key} AND "sent" IS NOT NULL AND "at" <= ${new Date(r - LAG_MS)}${changedAt ? Prisma.sql` AND "at" >= ${changedAt}` : Prisma.empty}
      AND NOT EXISTS (
        SELECT 1 FROM "changelog_email"
        WHERE coalesce("slotAt", "sentAt") > "reading"."at" - ${LAG_MS} * interval '1 millisecond' AND coalesce("slotAt", "sentAt") <= "reading"."at"
          AND ("account" = ${key} OR "account" IS NULL))
    ORDER BY "at" DESC LIMIT 1`;
  const lag = base
    ? Math.max(0, (await rows(base.at.getTime(), r, false)) - (kept.sent! - base.sent + (await rows(base.at.getTime() - DAY_MS, r - DAY_MS, true))))
    : await rows(r - LAG_MS, r, false);
  const provider = kept.sent! - (await rows(r - DAY_MS, t - DAY_MS, true)) + (await rows(r, t, false)) + lag;
  return Math.max(stored, provider);
}

/** A slot further ahead than this is from a clock that's wrong (or was set back): never counted, so it can't hold a window shut. */
const AHEAD_MS = 60_000;

/**
 * Room now (`now` in milliseconds) for one bulk call in the windows counting the API's requests (`requests`: PostShiba's
 * a minute per key, less the share left for other mail), which count calls (`changelog_email_call`), not copies, and
 * the changelog emails sent one at a time (no `reference`: the release before's, during a deploy), each a request: "ok",
 * its call stored at the limiter's time; `{ wait }`, the milliseconds until there's room; "full", a window longer than a
 * wait has none. As takeSendSlots does, under a lock of its own, and the limiter's time the latest call's if later.
 *
 * `reference`: a bulk call's, stored on its row (whatever the windows), which is written before the call goes out, so a
 * call with no row was never made (takeBackUncalled); "gone": its rows aren't in flight under it any more (a lookup let
 * them go), so it isn't made. Without one, a request of another kind (a lookup).
 */
export async function takeRequestSlot(windows: LimitWindow[], now: number, reference?: string): Promise<"ok" | "full" | "gone" | { wait: number }> {
  const requests = windows.filter((window) => window.requests);
  if (requests.length === 0 && !reference) {
    return "ok";
  }
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(14, 1)`;
    if (reference) {
      const [{ flying }] = await tx.$queryRaw<[{ flying: boolean }]>`
        SELECT EXISTS (SELECT 1 FROM "changelog_email" WHERE "reference" = ${reference} AND "acceptedAt" IS NULL AND "droppedAt" IS NULL) AS "flying"`;
      if (!flying) {
        return "gone";
      }
    }
    const [{ latest }] = await tx.$queryRaw<[{ latest: Date | null }]>`
      SELECT max("at") AS "latest" FROM "changelog_email_call" WHERE "at" <= ${new Date(now + AHEAD_MS)}`;
    const time = Math.max(now, latest?.getTime() ?? 0);
    const end = new Date(time);
    let wait = 0;
    for (const window of requests) {
      if (window.max <= 0) {
        return "full";
      }
      const start = new Date(window.rolling ? time - window.ms : Math.floor(time / window.ms) * window.ms);
      // Only one sent: a row with no reference and no `sentAt` is a bulk copy between its slot and its charge (its call
      // counted once it takes its slot here), never a request of its own.
      const within = Prisma.sql`
        SELECT "at" FROM "changelog_email_call" WHERE "at" ${Prisma.raw(window.rolling ? ">" : ">=")} ${start} AND "at" <= ${end}
        UNION ALL
        SELECT coalesce("slotAt", "sentAt") FROM "changelog_email" WHERE "reference" IS NULL AND "sentAt" IS NOT NULL AND ${counted(start, end, window.rolling)}`;
      const [{ count }] = await tx.$queryRaw<[{ count: number }]>`SELECT count(*)::int AS "count" FROM (${within}) AS "requests"`;
      if (count < window.max) {
        continue;
      }
      if (window.ms > WAIT_WINDOW_MS) {
        return "full";
      }
      if (!window.rolling) {
        wait = Math.max(wait, start.getTime() + window.ms - now);
        continue;
      }
      // Room comes back as the oldest request past what fits leaves the window.
      const [row] = await tx.$queryRaw<{ at: Date }[]>`SELECT "at" FROM (${within}) AS "requests" ORDER BY 1 OFFSET ${count - window.max} LIMIT 1`;
      wait = Math.max(wait, (row?.at.getTime() ?? 0) + window.ms - now, 1);
    }
    if (wait > 0) {
      return { wait };
    }
    // None older than the longest window counts again; a bulk call's is kept while its call may be looked up.
    const counts = new Date(time - Math.max(0, ...requests.map((window) => window.ms)));
    await tx.changelogEmailCall.deleteMany({ where: { at: { lt: counts }, OR: [{ reference: null }, { at: { lt: new Date(time - CALL_KEPT_MS) } }] } });
    await tx.changelogEmailCall.create({ data: { at: end, reference } });
    return "ok";
  });
}

/** How long a bulk call's row is kept: twice the day a call is looked up for (changelog-bulk.ts), the clocks' skew well within it. */
export const CALL_KEPT_MS = 2 * DAY_MS;

/**
 * A bulk call with no row (takeRequestSlot), so never made (a run that died first): its rows in flight moved to a new
 * reference, which no call has, under takeRequestSlot's lock, so the call can't be made after this; the new reference,
 * for its rows to be let go. Null: its row is there, so it may have gone out.
 */
export async function takeBackUncalled(entryId: string, reference: string): Promise<string | null> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(14, 1)`;
    if (await tx.changelogEmailCall.findFirst({ where: { reference }, select: { id: true } })) {
      return null;
    }
    const next = randomUUID();
    await tx.changelogEmail.updateMany({ where: { entryId, reference, acceptedAt: null, droppedAt: null }, data: { reference: next } });
    return next;
  });
}

/**
 * Room for one changelog email now (`now` in milliseconds) in every window, for a claim this run holds: "ok", its slot
 * taken (`slotAt` written on the claim, which every worker's count then holds, sent or not); `{ wait }`, the
 * milliseconds until a short window (WAIT_WINDOW_MS) has room; "full", a longer one has none; "lost", the claim isn't
 * this run's any more. takeSendSlots, for one.
 */
export async function takeSendSlot(
  claim: { entryId: string; subscriberId: string; claimedAt: Date },
  windows: LimitWindow[],
  now: number,
  counts?: LongCounts,
): Promise<"ok" | "full" | "lost" | { wait: number }> {
  const room = await takeSendSlots([claim], windows, now, counts);
  return typeof room === "object" && "taken" in room ? (room.taken.length === 1 ? "ok" : "lost") : room;
}

/**
 * This process's latest takeSendSlots, which the next waits for before it takes a database connection: they go one at a time
 * anyway (the lock), and a run's thirty senders each waiting for it with a connection left few of the ten for other jobs.
 */
let lastTaking: Promise<unknown> = Promise.resolve();

/**
 * Room now (`now` in milliseconds) in every window for as many of these claims (a run's, in order) as the smallest room
 * any window has left: those it took slots for (`taken`: `slotAt` written on each claim, which every worker's count then
 * holds, sent or not), of the first `fit` (never one that isn't this run's any more, so maybe fewer); `{ wait }`, the milliseconds until a
 * short window (WAIT_WINDOW_MS) has room for one; "full", a longer one has none. One at a time across every worker (a
 * lock), so two never take the same room. Each window counts what's stored (`changelog_email`), so a restart, a deploy
 * or the release before never starts it at zero; a claim let go (deleted, or its slot cleared) gives its slot back. The
 * limiter's time is `now`, or the latest slot taken if that's later (a caller that read its clock before waiting for the
 * lock, or a worker whose clock is a little ahead), so no slot taken meanwhile is missed; a wait is from `now`.
 * ponytail: one lock, a short window's count for every call and a long one's once a batch (then its new slots); a running count per window if sending outgrows a few hundred a second.
 */
export async function takeSendSlots<Claim extends { entryId: string; subscriberId: string; claimedAt: Date }>(
  claims: Claim[],
  windows: LimitWindow[],
  now: number,
  counts?: LongCounts,
): Promise<{ taken: Claim[]; fit: number } | "full" | { wait: number }> {
  // The account it goes through, recorded on its row: a provider with accounts (SES) names its own, or none while it's
  // unread (EP14's rows without one); one without (plain SMTP) its own name, so its rows are never taken for an account's
  // after a switch.
  const withAccount = windows.find((window) => window.account);
  const account = withAccount ? (withAccount.account?.key ?? null) : (projectEmailSender() ?? "smtp");
  const taking = lastTaking.then(() => prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(14, 0)`;
    const [{ latest }] = await tx.$queryRaw<[{ latest: Date | null }]>`
      SELECT max("slotAt") AS "latest" FROM "changelog_email" WHERE "slotAt" <= ${new Date(now + AHEAD_MS)}`;
    const time = Math.max(now, latest?.getTime() ?? 0);
    const end = new Date(time);
    let wait = 0;
    let room = claims.length;
    // The shortest first: a wait for one of them needs no count of the longer ones (a day's is the costly count).
    for (const window of [...windows].sort((a, b) => a.ms - b.ms)) {
      if (wait > 0 && window.ms > WAIT_WINDOW_MS) {
        break;
      }
      // A window with no room at all never has any to wait for.
      if (window.max <= 0) {
        return "full";
      }
      const start = new Date(window.rolling ? time - window.ms : Math.floor(time / window.ms) * window.ms);
      const count = window.ms > WAIT_WINDOW_MS ? await longCount(tx, window, start, end, counts) : await countIn(tx, start, end, window.rolling);
      if (count < window.max) {
        room = Math.min(room, window.max - count);
        continue;
      }
      if (window.ms > WAIT_WINDOW_MS) {
        return "full";
      }
      if (!window.rolling) {
        wait = Math.max(wait, start.getTime() + window.ms - now);
        continue;
      }
      // Room comes back as the oldest email past what fits leaves the window. None: claims let go since the count (they
      // don't take the lock), and room's back already.
      const [row] = await tx.$queryRaw<{ at: Date }[]>`
        SELECT coalesce("slotAt", "sentAt") AS "at" FROM "changelog_email" WHERE ${counted(start, end, true)} ORDER BY 1 OFFSET ${count - window.max} LIMIT 1`;
      wait = Math.max(wait, (row?.at.getTime() ?? 0) + window.ms - now, 1);
    }
    if (wait > 0) {
      return { wait };
    }
    const fit = claims.slice(0, room);
    const taken = await tx.$queryRaw<{ subscriberId: string }[]>`
      UPDATE "changelog_email" AS e SET "slotAt" = ${end}, "account" = ${account}
      FROM unnest(${fit.map((c) => c.entryId)}::text[], ${fit.map((c) => c.subscriberId)}::text[], ${fit.map((c) => c.claimedAt)}::timestamp[]) AS c("entryId", "subscriberId", "claimedAt")
      WHERE e."entryId" = c."entryId" AND e."subscriberId" = c."subscriberId" AND e."claimedAt" = c."claimedAt" AND e."sentAt" IS NULL
      RETURNING e."subscriberId"`;
    const mine = new Set(taken.map((row) => row.subscriberId));
    return { taken: fit.filter((claim) => mine.has(claim.subscriberId)), fit: fit.length };
  }));
  lastTaking = taking.catch(() => {});
  return taking;
}
