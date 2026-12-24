import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { beforeEach, expect, test } from "vitest";

import { DAY_MS } from "./email-provider";
import { type Account, takeSendSlot } from "./send-limits";

/**
 * A provider's day window counted for the account it sends through (send-limits.ts accountCount; docs/plan.md EP14):
 * its own count's last reading, corrected by the stored sends, beside the stored count. What the limiter returns is
 * read as the count: the smallest day that still has room, less one. Readings reach the limiter as changelogWindows
 * hands them over (the account and its read), and are stored as it counts. A whole run on SES's fake:
 * apps/web/src/server/changelog-email-chain.db.test.ts.
 */

const MIN = 60_000;
const A = "ses/111111111111/us-east-1";
const B = "ses/222222222222/us-east-1";

// Four days on each test: the test before's sends are out of every window, and its readings past keeping.
let clock = Date.now();
let projectId = "";
let entryId = "";
beforeEach(async () => {
  clock += 4 * DAY_MS;
  const slug = `account-${randomUUID()}`;
  projectId = (await prisma.project.create({ data: { slug, name: "Accounts" } })).id;
  entryId = (await prisma.changelogEntry.create({ data: { projectId, number: 1, title: "News" } })).id;
});

/** `count` changelog emails sent `at` through `account` (null: no account recorded, as the release before sends). */
async function sends(count: number, at: number, account: string | null) {
  const time = new Date(at);
  await prisma.$executeRaw`
    WITH s AS (
      INSERT INTO "changelog_subscriber" ("id", "projectId", "email")
      SELECT gen_random_uuid()::text, ${projectId}, 'e2e-' || gen_random_uuid()::text || '@example.com' FROM generate_series(1, ${count}) RETURNING "id"
    )
    INSERT INTO "changelog_email" ("entryId", "subscriberId", "claimedAt", "slotAt", "sentAt", "account") SELECT ${entryId}, s."id", ${time}, ${time}, ${time}, ${account} FROM s`;
}

/**
 * The day's count at `now` through `key` (null: the account unread), this process's last read `read` (stored as it's
 * counted): asked of the limiter with a claim of its own, the smallest day with room less one.
 */
async function counted(key: string | null, read: { at: number; sent: number | null } | null, now: number) {
  const { id: subscriberId } = await prisma.changelogSubscriber.create({ data: { projectId, email: `e2e-${randomUUID()}@example.com` } });
  const claimedAt = new Date(now);
  await prisma.changelogEmail.create({ data: { entryId, subscriberId, claimedAt } });
  const account: Account = { key, read };
  const room = async (max: number) => {
    const answer = await takeSendSlot({ entryId, subscriberId, claimedAt }, [{ max, ms: DAY_MS, rolling: true, account }], now);
    if (answer === "ok") {
      await prisma.changelogEmail.update({ where: { entryId_subscriberId: { entryId, subscriberId } }, data: { slotAt: null, account: null } });
    }
    return answer === "ok";
  };
  // Past any count below: each doubling is another ask of the limiter, a dozen queries.
  let [low, high] = [1, 4_096];
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (await room(mid)) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  await prisma.changelogEmail.delete({ where: { entryId_subscriberId: { entryId, subscriberId } } });
  return low - 1;
}

/** The provider read at `at` through `key`, its count `sent` (null: its limits unread), as the limiter stores it. */
const reading = (key: string, at: number, sent: number | null) => counted(key, { at, sent }, at);

test("a reading counts the other mail the stored sends can't see, then the changelog's sends since it, and its own count is used where it's more", async () => {
  const r = clock;
  // 30 sent before the limiter's first use, other mail all (none stored).
  expect(await reading(A, r, 30)).toBe(30);
  // Changelog sends before the next read: on top of it.
  await sends(10, r + MIN, A);
  expect(await counted(A, { at: r, sent: 30 }, r + 2 * MIN)).toBe(40);
  // A reading under the stored count (the stored count is more): the stored count.
  expect(await reading(A, r + 3 * MIN, 0)).toBe(10);
});

test("with no base reading, the stored sends of the quarter hour before the first reading are counted: its count lags them", async () => {
  const r = clock;
  // Newly listed: 3 sent half an hour before the first reading, which counts them, and 5 two minutes before, which it doesn't.
  await sends(3, r - 30 * MIN, A);
  await sends(5, r - 2 * MIN, A);
  expect(await reading(A, r, 103)).toBe(108);
});

test("readings every few minutes through a run lagging two minutes: the lagged sends are counted, a burst the reading already counts isn't counted again, and the count is the real one", async () => {
  const r0 = clock;
  // Before the run: 100 of other mail, no changelog send in the quarter hour before (a base).
  expect(await reading(A, r0, 100)).toBe(100);
  // Two a minute for half an hour, read each five minutes; SES counts each two minutes after it's sent.
  const counts: number[] = [];
  for (let m = 1; m <= 30; m++) {
    await sends(2, r0 + m * MIN, A);
    if (m % 5 === 0) {
      counts.push(await reading(A, r0 + m * MIN, 100 + 2 * (m - 2)));
    }
  }
  // Within a quarter hour of the first reading, no base yet: the quarter hour's sends on top (10, then 20). From then
  // on the real count: 100 and the changelog's sends to then, not the quarter hour's again.
  expect(counts).toEqual([116, 136, 130, 140, 150, 160]);
  // Reads failing for hours (the last good one kept, aged as its sends are), then one that succeeds while its count still lags.
  expect(await counted(A, null, r0 + 3 * 60 * MIN)).toBe(160);
  await sends(10, r0 + 3 * 60 * MIN + MIN, A);
  expect(await reading(A, r0 + 3 * 60 * MIN + 2 * MIN, 160)).toBe(170);
  // A burst of 50 the next reading already counts: counted once.
  await sends(50, r0 + 3 * 60 * MIN + 10 * MIN, A);
  expect(await reading(A, r0 + 3 * 60 * MIN + 25 * MIN, 220)).toBe(220);
});

test("a restart keeps its base reading: the count after it is the same as before", async () => {
  const r0 = clock;
  await reading(A, r0, 0);
  await sends(20, r0 + 10 * MIN, A);
  await sends(4, r0 + 19 * MIN, A);
  // Lagging the last 4, read from a base 20 minutes before.
  expect(await reading(A, r0 + 20 * MIN, 20)).toBe(24);
  // Restarted: the process has no reading of its own but this, its base the stored one.
  expect(await counted(A, { at: r0 + 21 * MIN, sent: 20 }, r0 + 21 * MIN)).toBe(24);
});

test("a reading from another account is neither a base nor kept: a new account starts as a newly listed provider, and doesn't count the old one's sends", async () => {
  const r0 = clock;
  await reading(A, r0, 500);
  await sends(30, r0 + MIN, A);
  // Keys of another account, whose limits read fails: a new account, no reading of its own, and none of A's sends.
  expect(await reading(B, r0 + 20 * MIN, null)).toBe(0);
  // Its first reading, of 0: the new account's limit, not that less A's sends. With no base (A's reading isn't one),
  // its quarter hour's stored sends.
  await sends(2, r0 + 25 * MIN, B);
  expect(await reading(B, r0 + 30 * MIN, 0)).toBe(2);
  // Switched back to A within the day: its old reading is never its base again (newly listed: the quarter hour's
  // sends), and B's sends aren't A's.
  await sends(7, r0 + 50 * MIN, A);
  expect(await reading(A, r0 + 60 * MIN, 537)).toBe(544);
});

test("on a provider that gives no count, account A, a switch to B and back within the day: A's own stored sends", async () => {
  const r0 = clock;
  await reading(A, r0, null);
  await sends(10, r0 + MIN, A);
  await reading(B, r0 + 10 * MIN, null);
  await sends(5, r0 + 11 * MIN, B);
  expect(await reading(A, r0 + 20 * MIN, null)).toBe(10);
});

test("STS failing: no base and no kept reading; rows sent meanwhile age off a kept reading with no change of account, and count only where they add after one", async () => {
  const r0 = clock;
  await reading(A, r0, 100);
  // The account unread: every account's stored sends, and no reading.
  await sends(20, r0 + MIN, null);
  expect(await counted(null, null, r0 + 2 * MIN)).toBe(20);
  // Read again, the same account, counting them: they're its own, so a day on they've aged off its reading.
  expect(await reading(A, r0 + 20 * MIN, 120)).toBe(120);
  expect(await counted(A, null, r0 + DAY_MS + 2 * MIN)).toBe(100);
});

test("STS failing while the keys move to another account: the rows sent meanwhile count for it only where they add, so its reading doesn't fall by them", async () => {
  const r0 = clock;
  await reading(A, r0, 100);
  await sends(20, r0 + MIN, null);
  // The account read again: another one. Its change is recorded now, after the 20.
  expect(await reading(B, r0 + 20 * MIN, 50)).toBe(50);
  // A day on, the 20 have aged out of B's 24 hours: B's reading doesn't fall by them (they're not known to be B's).
  expect(await counted(B, null, r0 + DAY_MS + 2 * MIN)).toBe(50);
});

test("a day after a change of account, the old account's sends age out while the new one's count lags: a kept reading doesn't fall by them", async () => {
  const r0 = clock;
  await reading(A, r0, 0);
  await sends(30, r0 + MIN, A);
  await reading(B, r0 + 60 * MIN, 10);
  await sends(3, r0 + 61 * MIN, B);
  // A day after A's sends (reads failing since): B's reading, and its sends since.
  expect(await counted(B, null, r0 + DAY_MS + 2 * MIN)).toBe(13);
});

test("the day this ships, no change of account: rows with no account age off a reading kept through failed reads, the next changelog getting the real room", async () => {
  const r0 = clock;
  // Sent by the release before: no account. Then the first reading, nothing stored before it, counting them and 30 of other mail.
  await sends(20, r0, null);
  expect(await reading(A, r0 + 60 * MIN, 50)).toBe(50);
  // A day after them, the reading kept through failed reads: they've aged out.
  expect(await counted(A, null, r0 + DAY_MS + MIN)).toBe(30);
  // Once the reading is a day old: the stored count alone.
  expect(await counted(A, null, r0 + DAY_MS + 61 * MIN)).toBe(0);
});
