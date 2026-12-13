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

/** The sender's last good reading of its limits, when it was last asked (in the run's clock), and that read while it's on its way. */
let reading: { provider: string; windows: SendWindow[] | null; askedAt: number; pending?: Promise<void> } | null = null;

/** The sending provider's limits from its API, read again every few minutes: the last good reading while a read fails (logged), null before any. */
async function providerWindows(now: number): Promise<SendWindow[] | null> {
  const provider = projectEmailSender();
  const limits = emailProvider().limits;
  if (!provider || !limits) {
    return null;
  }
  if (reading?.provider !== provider) {
    reading = { provider, windows: null, askedAt: -Infinity };
  }
  if (now - reading.askedAt >= READ_EVERY_MS) {
    reading.askedAt = now;
    const current = reading;
    current.pending = limits()
      .then(
        (windows) => {
          current.windows = windows;
        },
        (error: unknown) => {
          log.warn(`couldn't read ${provider}'s sending limits, ${current.windows ? "keeping its last reading" : "using the config file's"}: ${(error as Error).message}`);
        },
      )
      .finally(() => {
        current.pending = undefined;
      });
  }
  // A run that starts while the read is on its way waits for it, not for the defaults or the reading before.
  await reading.pending;
  return reading.windows;
}

/**
 * The windows changelog emails keep within now (`now` in milliseconds): the provider's own (read from its API) or, before
 * any reading or for one that can't say (plain SMTP), its config section's or else today's defaults (10 a second, 40,000
 * in rolling 24 hours); then the section's own limits, which can only lower them (every window is kept). Each less the
 * share left for other mail. Where the sender's section isn't set, `email.changelogPerSecond` and `changelogPerDay` are
 * changelog emails' limits as they were, in place of the default of their length (`changelogPerDay: 0`: no daily one).
 */
export async function changelogWindows(now: number): Promise<SendWindow[]> {
  const email = config().email;
  const section = email[projectEmailSender() ?? "smtp"];
  const own = [
    ...(section?.perSecond === undefined ? [] : [perSecond(section.perSecond)]),
    ...(section?.perHour === undefined ? [] : [{ max: section.perHour, ms: HOUR_MS, rolling: true }]),
    ...(section?.perDay === undefined ? [] : [{ max: section.perDay, ms: DAY_MS, rolling: true }]),
  ];
  const defaults = [
    ...(section?.perSecond === undefined && (section || email.changelogPerSecond === undefined) ? [perSecond(DEFAULT_PER_SECOND)] : []),
    ...(section?.perDay === undefined && (section || email.changelogPerDay === undefined) ? [{ max: DEFAULT_PER_DAY, ms: DAY_MS, rolling: true }] : []),
  ];
  const share = section?.otherMailShare ?? 0.1;
  const server = [...((await providerWindows(now)) ?? defaults), ...own].map((window) => lessShare(window, share));
  const old = section
    ? []
    : [
        ...(email.changelogPerSecond === undefined ? [] : [perSecond(email.changelogPerSecond)]),
        ...(email.changelogPerDay ? [{ max: email.changelogPerDay, ms: DAY_MS, rolling: true }] : []),
      ];
  return [...server, ...old];
}

/** A window less the share left for other mail: under one email, one in as much longer a window. */
function lessShare(window: SendWindow, share: number): SendWindow {
  const max = window.max * (1 - share);
  // None at all (an SES account whose sending is paused reports a day of 0): always full.
  if (max <= 0) {
    return { ...window, max: 0 };
  }
  return max >= 1 ? { ...window, max: Math.floor(max) } : { ...window, max: 1, ms: Math.ceil(window.ms / max) };
}

/** The most changelog emails a second the windows let go (Infinity: none of them is that short). */
export const ratePerSecond = (windows: SendWindow[]) => Math.min(...windows.filter((w) => w.ms <= WAIT_WINDOW_MS).map((w) => (w.max * 1000) / w.ms));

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
async function longCount(tx: Prisma.TransactionClient, window: SendWindow, start: Date, end: Date, counts?: LongCounts) {
  const key = `${window.ms}/${window.rolling}`;
  const known = counts?.get(key);
  let count: number;
  if (known && (window.rolling || known.start === start.getTime()) && known.at <= end) {
    const [{ added }] = await tx.$queryRaw<[{ added: number }]>`SELECT count(*)::int AS "added" FROM "changelog_email" WHERE "slotAt" >= ${known.at} AND "slotAt" <= ${end}`;
    count = known.count + added - known.atMoment;
  } else {
    count = await countIn(tx, start, end, window.rolling);
  }
  const [{ atMoment }] = await tx.$queryRaw<[{ atMoment: number }]>`SELECT count(*)::int AS "atMoment" FROM "changelog_email" WHERE "slotAt" = ${end}`;
  counts?.set(key, { start: start.getTime(), at: end, count, atMoment });
  return count;
}

/** A slot further ahead than this is from a clock that's wrong (or was set back): never counted, so it can't hold a window shut. */
const AHEAD_MS = 60_000;

/**
 * Room for one changelog email now (`now` in milliseconds) in every window, for a claim this run holds: "ok", its slot
 * taken (`slotAt` written on the claim, which every worker's count then holds, sent or not); `{ wait }`, the
 * milliseconds until a short window (WAIT_WINDOW_MS) has room; "full", a longer one has none; "lost", the claim isn't
 * this run's any more. One at a time across every worker (a lock), so two never take the same room. Each window counts
 * what's stored (`changelog_email`), so a restart, a deploy or the release before never starts it at zero; a claim let
 * go (deleted) gives its slot back. The limiter's time is `now`, or the latest slot taken if that's later (a caller that
 * read its clock before waiting for the lock, or a worker whose clock is a little ahead), so no slot taken meanwhile is
 * missed; a wait is from `now`.
 * ponytail: one lock, a short window's count for every email and a long one's once a batch (then its new slots); a running count per window if sending outgrows a few hundred a second.
 */
export async function takeSendSlot(
  claim: { entryId: string; subscriberId: string; claimedAt: Date },
  windows: SendWindow[],
  now: number,
  counts?: LongCounts,
): Promise<"ok" | "full" | "lost" | { wait: number }> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(14, 0)`;
    const [{ latest }] = await tx.$queryRaw<[{ latest: Date | null }]>`
      SELECT max("slotAt") AS "latest" FROM "changelog_email" WHERE "slotAt" <= ${new Date(now + AHEAD_MS)}`;
    const time = Math.max(now, latest?.getTime() ?? 0);
    const end = new Date(time);
    let wait = 0;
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
    const { count } = await tx.changelogEmail.updateMany({ where: { ...claim, sentAt: null }, data: { slotAt: end } });
    return count === 1 ? "ok" : "lost";
  });
}
