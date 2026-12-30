import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { expect, test, vi } from "vitest";

import { type LongCounts, takeSendSlot } from "./send-limits";

/**
 * The limiter's own cases, called where it's called (changelog-email.ts gives it each claim): fixed windows, a window
 * with no room, a caller behind a slot already taken, and a claim let go mid-count. A whole run's sending through it:
 * apps/web/src/server/changelog-email-chain.db.test.ts.
 */

let clock = Date.now();

/** `count` subscribers of a new entry, each claimed by a run (as changelog-email.ts claims them before asking for room). */
async function claims(count: number) {
  clock += 60 * 60_000;
  const slug = `limits-${randomUUID()}`;
  const project = await prisma.project.create({ data: { slug, name: "Limits" } });
  const { id: entryId } = await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "News" } });
  await prisma.changelogSubscriber.createMany({ data: Array.from({ length: count }, (_, n) => ({ projectId: project.id, email: `e2e-${slug}-${n}@example.com` })) });
  const subscribers = await prisma.changelogSubscriber.findMany({ where: { projectId: project.id }, orderBy: { email: "asc" }, select: { id: true } });
  const claimedAt = new Date();
  await prisma.changelogEmail.createMany({ data: subscribers.map(({ id }) => ({ entryId, subscriberId: id, claimedAt })) });
  return { entryId, subscribers, claim: (n: number) => ({ entryId, subscriberId: subscribers[n]!.id, claimedAt }) };
}

test("a fixed window counts from the clock's own second or hour: a short one full waits for the next, a long one full is full; a slot ahead of the caller's time still counts", async () => {
  const { entryId, subscribers, claim } = await claims(3);
  // A second just after an hour starts, so every time below (second - 2 minutes aside) is in that one hour and second.
  const second = Math.floor(clock / 3_600_000) * 3_600_000 + 1000;
  const fixed = [{ max: 2, ms: 1000, rolling: false }];
  expect(await takeSendSlot(claim(0), fixed, second + 200)).toBe("ok");
  expect(await takeSendSlot(claim(1), fixed, second + 600)).toBe("ok");
  expect(await takeSendSlot(claim(2), fixed, second + 700)).toEqual({ wait: 300 });
  // The next second is a new window, though the other two were less than a second ago.
  expect(await takeSendSlot(claim(2), fixed, second + 1000)).toBe("ok");
  // A window with no room at all (SES's day of 0, its sending paused) is full, never a wait.
  expect(await takeSendSlot(claim(2), [{ max: 0, ms: 1000, rolling: true }], second + 1000)).toBe("full");
  const unslot = () => prisma.changelogEmail.update({ where: { entryId_subscriberId: { entryId, subscriberId: subscribers[2]!.id } }, data: { slotAt: null } });
  await unslot();
  // A caller whose time is behind a slot already taken (it read its clock before waiting for the lock, or its clock is
  // a little behind) still counts it, and waits from its own time.
  const rolling = [{ max: 1, ms: 1000, rolling: true }];
  expect(await takeSendSlot(claim(2), rolling, second + 500)).toEqual({ wait: 1100 });
  // A slot more than a minute ahead is from a clock that's wrong (or was set back): not counted.
  expect(await takeSendSlot(claim(2), rolling, second - 2 * 60_000)).toBe("ok");
  // An hour's window, as full: never waited for.
  await unslot();
  expect(await takeSendSlot(claim(2), [{ max: 2, ms: 60 * 60_000, rolling: false }], second + 1000)).toBe("full");
});

test("a claim let go between the window's count and when its room comes back (they don't take the lock) means room's back: a short wait, not a failed run", async () => {
  const { entryId, subscribers, claim } = await claims(2);
  const window = [{ max: 1, ms: 1000, rolling: true }];
  expect(await takeSendSlot(claim(0), window, clock)).toBe("ok");
  // The first one's send fails just as the second counts the window full: its claim goes before the limiter asks when room comes back.
  const real = prisma.$transaction.bind(prisma) as (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>;
  vi.spyOn(prisma, "$transaction").mockImplementationOnce(((fn: (tx: typeof prisma) => Promise<unknown>) =>
    real((tx) => {
      const client = tx as typeof prisma;
      let reads = 0;
      const queryRaw = client.$queryRaw.bind(client);
      return fn(
        new Proxy(client, {
          get: (target, key) =>
            key === "$queryRaw"
              ? async (...args: Parameters<typeof queryRaw>) => {
                  // The lock's latest slot, the count, then when room comes back.
                  if (++reads === 3) {
                    await prisma.changelogEmail.deleteMany({ where: claim(0) });
                  }
                  return queryRaw(...args);
                }
              : Reflect.get(target, key),
        }),
      );
    })) as unknown as typeof prisma.$transaction);
  expect(await takeSendSlot(claim(1), window, clock + 10)).toEqual({ wait: 1 });
  expect(await takeSendSlot(claim(1), window, clock + 11)).toBe("ok");
});

test("a long window is counted once a batch, then by the slots taken since: another worker's are counted, rows sent before the limiter aren't read again till the next batch", async () => {
  // Two days on: the other tests' slots are out of this day.
  clock += 2 * 24 * 60 * 60_000;
  const { entryId, subscribers, claim } = await claims(4);
  const day = [{ max: 3, ms: 24 * 60 * 60_000, rolling: true }];
  const counts: LongCounts = new Map();
  expect(await takeSendSlot(claim(0), day, clock, counts)).toBe("ok");
  // Another worker (its own batch) takes a slot meanwhile: this batch's count takes it in.
  expect(await takeSendSlot(claim(1), day, clock + 10)).toBe("ok");
  // A row the release before sends meanwhile (sent, no slot) isn't read again within the batch: the day isn't counted afresh.
  const extra = await prisma.changelogSubscriber.create({ data: { projectId: (await prisma.changelogEntry.findUniqueOrThrow({ where: { id: entryId } })).projectId, email: `e2e-extra-${entryId}@example.com` } });
  await prisma.changelogEmail.create({ data: { entryId, subscriberId: extra.id, sentAt: new Date(clock + 15) } });
  expect(await takeSendSlot(claim(2), day, clock + 20, counts)).toBe("ok");
  // Three slots now: full, by this batch's count and by a fresh one alike.
  expect(await takeSendSlot(claim(3), day, clock + 30, counts)).toBe("full");
  expect(await takeSendSlot(claim(3), day, clock + 30, new Map())).toBe("full");
  expect(subscribers).toHaveLength(4);
});


test("sends waiting their turn at the limits hold one database connection together, not one each: other jobs keep theirs", async () => {
  const { claim } = await claims(12);
  let letGo = () => {};
  const gone = new Promise<void>((resolve) => (letGo = resolve));
  let held = () => {};
  const locked = new Promise<void>((resolve) => (held = resolve));
  // Another worker has the limits' lock.
  const other = prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(14, 0)`;
    held();
    await gone;
  });
  await locked;
  // More than the ten connections there are.
  const sends = Array.from({ length: 12 }, (_, n) => takeSendSlot(claim(n), [], clock));
  expect(await prisma.$queryRaw`SELECT 1 AS one`).toEqual([{ one: 1 }]);
  letGo();
  await other;
  expect(await Promise.all(sends)).toEqual(sends.map(() => "ok"));
});
