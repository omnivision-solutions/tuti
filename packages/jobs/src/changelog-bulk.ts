import { randomUUID } from "node:crypto";

import { Prisma, prisma } from "@tuti/db";
import { log as serverLog } from "@tuti/shared";

import { chargeProjectEmail, type EmailClaim, releaseProjectEmail } from "./email-limits";
import { type BulkAnswer, type BulkEmail, emailProvider } from "./email-provider";
import type { JobLogger } from "./index";
import { lockProject } from "./running-draft";
import { changelogWindows, type LimitWindow, type LongCounts, takeBackUncalled, takeRequestSlot, takeSendSlots } from "./send-limits";

/**
 * Changelog emails through a provider's bulk send (docs/plan.md EP8): one call for up to BULK_MAX subscribers, sent
 * exactly once though the call takes no idempotency key.
 *
 * - A row is claimed (changelog-email.ts), given its room in the sending limits (takeSendSlots, the call sized to the
 *   smallest room any window counting copies has left), its claim's checks read again for the whole batch (consent, the
 *   entry published and due, its groups: an unsubscribe or an unpublish during a wait counts), then charged
 *   (chargeProjectEmail) in one short transaction per row that puts it in flight: the call's `reference` and `sentAt`
 *   written on it, with the charge's month and credits. So the release before, which knows only `sentAt`, never takes a
 *   row in flight, and a row it can take never carries a charge. The entry's state is read once more before the call:
 *   unpublished meanwhile, the call isn't made.
 * - Each call, a split's halves and a call sent again after a Retry-After among them, first takes its room in the windows
 *   counting the API's requests (takeRequestSlot): one a call, whatever its copies. Its row there, with its reference, is
 *   written just before it goes out, so a call with no row was never made.
 * - The call's answer marks its rows accepted (`acceptedAt`), or a known refusal releases them (`reference` and `sentAt`
 *   cleared, their charge given back). A lost answer, or a run that died, leaves them in flight, and once their claims
 *   are old a run looks the call up (lookUpInFlight): never made, released; else by its reference at the provider:
 *   accepted, or not, or kept in flight while it can't tell, but no longer than a day after the call (when the provider
 *   expires what a bulk send still holds), then kept as sent.
 * - A copy the provider can't send comes back as a drop (dropCopy), by the entry and subscriber in its unique args.
 * - Every way a row is let go unsent, and every drop, gives back its stored charge in the same update that clears it,
 *   under the project's lock (taken first, as every charge takes it), so each charge is given back once.
 */

/** A bulk call takes at most this many messages. */
export const BULK_MAX = 1000;
/** A bulk send's copies still waiting this long after the call expire at the provider: past it, a call that can't be looked up is kept as sent. */
const EXPIRES_MS = 24 * 3_600_000;
/** Renewed this often (changelog-email.ts RENEW_MS), well under the age at which a claim looks abandoned. */
const RENEW_MS = 60_000;

/** A row in flight: in a call whose answer isn't recorded (no `acceptedAt`), and not dropped. */
const IN_FLIGHT = { reference: { not: null }, acceptedAt: null, droppedAt: null } satisfies Prisma.ChangelogEmailWhereInput;

/**
 * A changelog email sent, as the editor counts them: `sentAt` set and not dropped, and not in a bulk call whose answer
 * isn't recorded (no `reference`, or `acceptedAt`).
 */
export const SENT_CHANGELOG_EMAIL = {
  sentAt: { not: null },
  droppedAt: null,
  OR: [{ reference: null }, { acceptedAt: { not: null } }],
} satisfies Prisma.ChangelogEmailWhereInput;

/** How many of an entry's rows are in flight: the entry stays due while any is. */
export const inFlight = (entryId: string) => prisma.changelogEmail.count({ where: { entryId, ...IN_FLIGHT } });

type Stored = { month: Date | null; paid: number | null };

/** Gives back what `rows` (none or one, just cleared of its charge) stored, in `tx`. */
async function giveBack(tx: Prisma.TransactionClient, projectId: string, rows: Stored[]) {
  const [row] = rows;
  if (row?.month) {
    const claim: EmailClaim = { month: row.month, paid: row.paid };
    await releaseProjectEmail(projectId, claim, tx);
  }
}

/**
 * Lets a row of a call go unsent, in one transaction under the project's lock: only while it's in that call, not
 * accepted nor dropped, so it runs once whatever crashes or repeats. Its stored charge is given back and cleared with it;
 * `keep`: its claim stays (`reference`, `sentAt` and its slot cleared, for this run to send it again), else it's deleted.
 */
async function releaseRow(projectId: string, entryId: string, subscriberId: string, reference: string, keep: boolean): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await lockProject(tx, projectId);
    const mine = Prisma.sql`"entryId" = ${entryId} AND "subscriberId" = ${subscriberId} AND "reference" = ${reference} AND "acceptedAt" IS NULL AND "droppedAt" IS NULL`;
    const rows = keep
      ? await tx.$queryRaw<Stored[]>`
          WITH old AS (SELECT "chargeMonth", "chargePaid" FROM "changelog_email" WHERE ${mine} FOR UPDATE)
          UPDATE "changelog_email" SET "reference" = NULL, "sentAt" = NULL, "slotAt" = NULL, "chargeMonth" = NULL, "chargePaid" = NULL
          FROM old WHERE ${mine}
          RETURNING old."chargeMonth" AS "month", old."chargePaid"::float8 AS "paid"`
      : await tx.$queryRaw<Stored[]>`DELETE FROM "changelog_email" WHERE ${mine} RETURNING "chargeMonth" AS "month", "chargePaid"::float8 AS "paid"`;
    await giveBack(tx, projectId, rows);
    return rows.length > 0;
  });
}

/** Releases the rows still in a call (releaseRow), each in its own transaction. */
async function releaseCall(projectId: string, entryId: string, reference: string, keep: boolean) {
  const rows = await prisma.changelogEmail.findMany({ where: { entryId, reference, acceptedAt: null, droppedAt: null }, select: { subscriberId: true } });
  for (const { subscriberId } of rows) {
    await releaseRow(projectId, entryId, subscriberId, reference, keep);
  }
}

/** A call's rows, confirmed taken. */
const acceptCall = (entryId: string, reference: string) => prisma.changelogEmail.updateMany({ where: { entryId, reference, acceptedAt: null }, data: { acceptedAt: new Date() } });

/**
 * A copy of entry `entryId` the provider dropped for one subscriber (a suppressed or bounced address, an expired send,
 * or the one address a split left refused): done, in one update only where it isn't dropped yet: `droppedAt` and why,
 * `sentAt` where unset (so every reader, the release before's among them, sees it done, and the run's later write undoes
 * nothing), and its stored charge given back, under the project's lock. A drop repeated (a redelivered event) changes
 * nothing. False: nothing to drop (no such row, or dropped already).
 */
export async function dropCopy(entryId: string, subscriberId: string, reason: string, now = new Date()): Promise<boolean> {
  const entry = await prisma.changelogEntry.findUnique({ where: { id: entryId }, select: { projectId: true } });
  if (!entry) {
    return false;
  }
  return prisma.$transaction(async (tx) => {
    await lockProject(tx, entry.projectId);
    const mine = Prisma.sql`"entryId" = ${entryId} AND "subscriberId" = ${subscriberId} AND "droppedAt" IS NULL`;
    const rows = await tx.$queryRaw<Stored[]>`
      WITH old AS (SELECT "chargeMonth", "chargePaid" FROM "changelog_email" WHERE ${mine} FOR UPDATE)
      UPDATE "changelog_email" SET "droppedAt" = ${now}, "dropReason" = ${reason.slice(0, 500)}, "sentAt" = coalesce("sentAt", ${now}),
        "chargeMonth" = NULL, "chargePaid" = NULL
      FROM old WHERE ${mine}
      RETURNING old."chargeMonth" AS "month", old."chargePaid"::float8 AS "paid"`;
    await giveBack(tx, entry.projectId, rows);
    if (rows.length > 0) {
      serverLog.info("A changelog email was dropped by the email provider", { entryId, subscriberId, reason });
    }
    return rows.length > 0;
  });
}

/**
 * Looks up an entry's calls in flight whose claims are older than `before` (each run, and the safety net for every entry) (a run that died before or after its call, or
 * whose answer was lost). One never made (no row of its call: takeBackUncalled), released without asking the provider;
 * else by its reference, each of the lookup's requests counted in the windows of the API's requests (none left: it can't
 * tell, till the next run's): accepted, kept as sent; not accepted, released (their claims let go, their charges given
 * back); can't tell, kept in flight (logged), but no longer than EXPIRES_MS after the call, then kept as sent (logged),
 * so the entry finishes. `clock`: the sending limits'.
 */
export async function lookUpInFlight(projectId: string, entryId: string, before: Date, log: JobLogger, clock: () => number) {
  const calls = await prisma.changelogEmail.groupBy({ by: ["reference"], where: { entryId, ...IN_FLIGHT, claimedAt: { lt: before } }, _min: { sentAt: true } });
  if (calls.length === 0) {
    return;
  }
  let windows: Promise<LimitWindow[]> | undefined;
  const accepted = emailProvider().bulk?.lookup(async () => {
    windows ??= changelogWindows(clock());
    if ((await takeRequestSlot(await windows, clock())) !== "ok") {
      throw new Error("the API's requests a minute have no room left for it now");
    }
  });
  for (const call of calls) {
    let reference = call.reference!;
    // Its rows' `sentAt` was written before the call was made.
    const since = call._min.sentAt ?? new Date(0);
    let taken: boolean;
    // A call's row is kept longer than this (CALL_KEPT_MS): one missing from a newer call was never made.
    const never = since.getTime() > Date.now() - EXPIRES_MS ? await takeBackUncalled(entryId, reference) : null;
    if (never) {
      reference = never;
      taken = false;
    } else {
      try {
        if (!accepted) {
          throw new Error("the server's email provider has no bulk send to ask");
        }
        taken = await accepted(reference, since);
      } catch (error) {
        if (call._min.sentAt && call._min.sentAt.getTime() < Date.now() - EXPIRES_MS) {
          await acceptCall(entryId, reference);
          log.warn(`changelog entry ${entryId}: couldn't look up bulk call ${reference} for a day, so it's kept as sent: ${(error as Error).message}`);
        } else {
          log.warn(`changelog entry ${entryId}: couldn't look up bulk call ${reference}, so its emails stay in flight: ${(error as Error).message}`);
        }
        continue;
      }
    }
    if (taken) {
      await acceptCall(entryId, reference);
      log.info(`changelog entry ${entryId}: bulk call ${reference}, whose answer was lost, was taken: kept as sent`);
    } else {
      await releaseCall(projectId, entryId, reference, false);
      // Its subscribers are unsent again: the entry due again where the release before finished it meanwhile (it counts
      // rows in flight as sent), while it's still published and emailed. Not where the project resumed since the call: a
      // resume drops what the pause held (email-pause.ts).
      await prisma.changelogEntry.updateMany({
        where: {
          id: entryId,
          subscribersEmailDueAt: null,
          publishedAt: { not: null },
          subscribersEmailedAt: { not: null },
          project: { OR: [{ emailResumedAt: null }, { emailResumedAt: { lt: since } }] },
        },
        data: { subscribersEmailDueAt: new Date() },
      });
      log.info(`changelog entry ${entryId}: bulk call ${call.reference} ${never ? "was never made" : "never reached the provider"}: its emails are sent again`);
    }
  }
}

/** A subscriber a run emails. */
export type BulkPerson = { id: string; email: string; token: string };

/**
 * One run's bulk sending (changelog-email.ts): its claims, renewed every RENEW_MS until each is sent or released (so a
 * run waiting on a window, a Retry-After or a split keeps them), every write keyed on a claim's time going one at a time
 * with the renewals (`serial`), so none reads a time a renewal has just changed.
 */
export function bulkRun(run: {
  projectId: string;
  entryId: string;
  claim: (subscriberId: string) => Promise<Date | null | "stop">;
  /** The claim's checks read again for these subscribers: those still to get it; "stop": nobody is (the entry's state alone for none). */
  still: (subscriberIds: string[]) => Promise<Set<string> | "stop">;
  send: (email: BulkEmail) => Promise<BulkAnswer>;
  windows: () => LimitWindow[];
  counts: () => LongCounts;
  clock: () => number;
  wait: (ms: number) => Promise<unknown>;
  until: number;
  ending: () => boolean;
  log: JobLogger;
}) {
  const { projectId, entryId, log } = run;
  const held = new Map<string, Date>();
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = chain.then(work);
    chain = next.catch(() => {});
    return next;
  };
  const renew = async () => {
    if (held.size === 0) {
      return;
    }
    const ids = [...held.keys()];
    const next = new Date();
    try {
      const kept = await prisma.$queryRaw<{ subscriberId: string }[]>`
        UPDATE "changelog_email" AS e SET "claimedAt" = ${next}
        FROM unnest(${ids}::text[], ${ids.map((id) => held.get(id)!)}::timestamp[]) AS c("subscriberId", "claimedAt")
        WHERE e."entryId" = ${entryId} AND e."subscriberId" = c."subscriberId" AND e."claimedAt" = c."claimedAt"
        RETURNING e."subscriberId"`;
      const mine = new Set(kept.map((row) => row.subscriberId));
      for (const id of ids) {
        if (mine.has(id)) {
          held.set(id, next);
        } else {
          held.delete(id);
          log.warn(`another run took over emailing changelog entry ${entryId} to a subscriber while this one held it`);
        }
      }
    } catch (error) {
      log.warn(`couldn't renew the claims on emailing changelog entry ${entryId}: ${(error as Error).message}`);
    }
  };
  const heartbeat = setInterval(() => void serial(renew), RENEW_MS);

  /** Lets a claim with nothing in flight go (deleted, its slot with it): it carries no charge. */
  const letGo = (id: string) =>
    serial(async () => {
      const claimedAt = held.get(id);
      held.delete(id);
      if (claimedAt) {
        await prisma.changelogEmail.deleteMany({ where: { entryId, subscriberId: id, claimedAt, sentAt: null } });
      }
    });

  /**
   * What a call came to. `later`: may pass later, its rows released (`keep`: their claims kept, to send again after
   * `wait`); `cut`: not made, the requests window's room coming back past the run's time, its rows released.
   */
  type Called = "ok" | { stop: "later"; wait: number | null } | { stop: "full" | "lost" | "cut" } | { stop: "failed"; error: string };

  const counted = { emailed: 0, dropped: 0 };

  /**
   * Sends one call for `rows` (in flight under `reference`), and records its answer; a call refused for one recipient
   * (`invalid` on a message's field) is sent again in halves until that one is alone, which is dropped; one too large
   * (413) in halves too, dropping nobody. Halves already taken stay sent when a later one is refused.
   */
  const call = async (rows: BulkPerson[], reference: string, compose: (rows: BulkPerson[], reference: string) => BulkEmail): Promise<Called> => {
    const slot = await takeRequestSlot(run.windows(), run.clock(), reference);
    if (slot !== "ok") {
      if (typeof slot === "object" && Date.now() + slot.wait <= run.until && !run.ending()) {
        // Waited for with the rows out of flight, their claims kept: charged again after it (send), which reads the
        // subscriber's consent and the entry's state again, so an unsubscribe or an unpublish meanwhile counts.
        await releaseCall(projectId, entryId, reference, true);
        return { stop: "later", wait: slot.wait };
      }
      // No room within the run's time: its rows let go and their charges given back, for the next run. "gone": a lookup
      // let them go (this run's claims looked abandoned), and they're its.
      await releaseCall(projectId, entryId, reference, false);
      for (const row of rows) {
        held.delete(row.id);
      }
      return slot === "full" ? { stop: "full" } : { stop: "cut" };
    }
    const answer = await run.send(compose(rows, reference));
    if (answer.accepted) {
      await acceptCall(entryId, reference);
      for (const row of rows) {
        held.delete(row.id);
      }
      counted.emailed += rows.length;
      return "ok";
    }
    const splits = rows.length > 1 && (answer.refused === "recipient" || answer.refused === "tooLarge");
    if (splits) {
      const half = Math.ceil(rows.length / 2);
      for (const part of [rows.slice(0, half), rows.slice(half)]) {
        const next = randomUUID();
        // A known refusal: the call was never taken, so its rows may take another reference before the next call.
        await prisma.changelogEmail.updateMany({ where: { entryId, reference, subscriberId: { in: part.map((row) => row.id) }, acceptedAt: null, droppedAt: null }, data: { reference: next } });
        const called = await call(part, next, compose);
        if (called !== "ok") {
          // The halves not sent yet are released with it.
          await releaseCall(projectId, entryId, reference, called.stop === "later" && called.wait !== null);
          return called;
        }
      }
      return "ok";
    }
    if (answer.refused === "recipient") {
      await dropCopy(entryId, rows[0]!.id, `refused by the email provider: ${answer.error}`);
      held.delete(rows[0]!.id);
      counted.dropped++;
      log.warn(`changelog entry ${entryId}: the email provider refused a subscriber's address, so their email is dropped: ${answer.error}`);
      return "ok";
    }
    if (answer.refused === "lost") {
      // Left in flight, its claims no longer renewed: once they're old, a run looks the call up (lookUpInFlight).
      for (const row of rows) {
        held.delete(row.id);
      }
      log.warn(`changelog entry ${entryId}: the email provider's answer to bulk call ${reference} was lost, so it's looked up before anything is sent again: ${answer.error}`);
      return { stop: "lost" };
    }
    const wait = answer.refused === "later" && answer.retryAfter !== undefined && Date.now() + answer.retryAfter <= run.until && !run.ending() ? answer.retryAfter : null;
    await releaseCall(projectId, entryId, reference, wait !== null);
    for (const row of rows) {
      if (wait === null) {
        held.delete(row.id);
      }
    }
    log.warn(`changelog entry ${entryId}: the email provider refused bulk call ${reference}: ${answer.error}`);
    return answer.refused === "later" ? { stop: "later", wait } : answer.refused === "full" ? { stop: "full" } : { stop: "failed", error: answer.error };
  };

  /**
   * Emails `people` (all getting the same email, composed by `compose`): claims each, then calls of up to BULK_MAX sized
   * to the room left, each row charged and put in flight just before its call. What it came to: how many emailed and
   * dropped, and why it stopped short, if it did (`held`: a row couldn't be charged; `stopped`: the entry's emails let go;
   * `full`: a window longer than a wait is full, or the provider says so; `cut`: the run is ending; `lost`: a call's
   * answer was lost; `failed`: the provider refused a call for another reason than a recipient, its words).
   */
  const send = async (people: BulkPerson[], compose: (rows: BulkPerson[], reference: string) => BulkEmail) => {
    counted.emailed = 0;
    counted.dropped = 0;
    const out: { held?: boolean; stopped?: boolean; full?: boolean; cut?: boolean; lost?: boolean; failed?: { count: number; error: string } } = {};
    const queue: BulkPerson[] = [];
    for (const person of people) {
      if (run.ending()) {
        out.cut = true;
        break;
      }
      const got = await run.claim(person.id);
      if (got === "stop") {
        out.stopped = true;
        break;
      }
      if (got) {
        held.set(person.id, got);
        queue.push(person);
      }
    }
    let broken: unknown = null;
    while (queue.length > 0 && !out.stopped && !broken) {
      if (run.ending()) {
        out.cut = true;
        break;
      }
      const batch = queue.slice(0, BULK_MAX).filter((person) => held.has(person.id));
      if (batch.length === 0) {
        queue.splice(0, BULK_MAX);
        continue;
      }
      const room = await serial(() => takeSendSlots(batch.map((person) => ({ entryId, subscriberId: person.id, claimedAt: held.get(person.id)!, person })), run.windows().filter((window) => !window.requests), run.clock(), run.counts()));
      if (room === "full") {
        out.full = true;
        break;
      }
      if ("wait" in room) {
        if (Date.now() + room.wait <= run.until && !run.ending()) {
          await run.wait(room.wait);
          continue;
        }
        out.cut = true;
        break;
      }
      const fit = batch.slice(0, room.fit);
      queue.splice(0, queue.findIndex((person) => person === fit.at(-1)) + 1);
      const taken = new Set(room.taken.map((claim) => claim.subscriberId));
      for (const person of fit) {
        if (!taken.has(person.id)) {
          held.delete(person.id);
        }
      }
      const reference = randomUUID();
      const rows: BulkPerson[] = [];
      const slotted = fit.filter((person) => taken.has(person.id));
      // The claim's checks read again in one query just before the charges, outside the project's lock: a subscriber
      // who unsubscribed or left its groups since the claim (a wait for a window or a Retry-After among them) is let go,
      // and an unpublished entry stops the run. An unsubscribe in the moments between this and the call goes unseen, as
      // it does between a claim and its send one at a time.
      const still = slotted.length > 0 ? await run.still(slotted.map((person) => person.id)) : new Set<string>();
      if (still === "stop") {
        out.stopped = true;
      }
      for (const person of slotted) {
        if (out.held || out.stopped || broken || (still !== "stop" && !still.has(person.id))) {
          await letGo(person.id);
          continue;
        }
        try {
          const charged = await serial(async () => {
            // Read here, after any renewal before it: a claim another run took meanwhile is gone from `held`, and
            // its row (that run's now) is never charged or sent by this one.
            const claimedAt = held.get(person.id);
            if (!claimedAt) {
              return "lost" as const;
            }
            return chargeProjectEmail(projectId, new Date(), async (tx, claim) => {
              const { count } = await tx.changelogEmail.updateMany({
                where: { entryId, subscriberId: person.id, claimedAt, sentAt: null },
                data: { reference, sentAt: new Date(), chargeMonth: claim.month, chargePaid: claim.paid },
              });
              return count === 1;
            });
          });
          if (charged === "held") {
            out.held = true;
            await letGo(person.id);
          } else if (charged === "lost") {
            held.delete(person.id);
          } else {
            rows.push(person);
          }
        } catch (error) {
          // Its transaction failed: let go, and the call goes out with the rows already in flight.
          broken = error;
          await letGo(person.id).catch(() => {});
        }
      }
      // Unpublished (or its emails let go) while the batch was charged: no call. Its rows are let go, their charges
      // given back, and the entry stays due, as one at a time leaves it.
      if (rows.length > 0 && (await run.still([])) === "stop") {
        out.stopped = true;
        await releaseCall(projectId, entryId, reference, false);
        for (const row of rows) {
          held.delete(row.id);
        }
        break;
      }
      if (rows.length > 0) {
        const done = counted.emailed + counted.dropped;
        const called = await call(rows, reference, compose);
        if (called !== "ok") {
          if (called.stop === "later" && called.wait !== null) {
            queue.unshift(...rows.filter((row) => held.has(row.id)));
            await run.wait(called.wait);
            continue;
          }
          if (called.stop === "failed") {
            out.failed = { count: rows.length - (counted.emailed + counted.dropped - done), error: called.error };
          } else if (called.stop === "lost") {
            out.lost = true;
          } else if (called.stop === "cut") {
            out.cut = true;
          } else {
            out.full = true;
          }
          break;
        }
      }
      if (out.held || out.stopped) {
        break;
      }
    }
    // Whatever's still claimed and not in flight goes back, for the next run.
    for (const person of queue) {
      if (held.has(person.id)) {
        await letGo(person.id);
      }
    }
    if (broken) {
      throw broken;
    }
    return { ...counted, ...out };
  };

  return {
    send,
    /** Stops renewing (once the run's done with its claims). */
    end: () => clearInterval(heartbeat),
  };
}
