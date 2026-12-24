import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import * as jobs from "@tuti/jobs";
import { configFile } from "@tuti/testkit";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";

import { createChangelogEntry, publishChangelogEntry } from "./operations/changelog";
import { addChangelogSubscribers } from "./operations/changelog-subscribers";

/**
 * A changelog entry's emails to subscribers as a chain of runs (@tuti/jobs CHANGELOG_RUN): what one run sends, how it
 * hands over, and the server's own limits. Who is emailed, and the project's limits: changelog-subscribers.db.test.ts.
 */

// Something to happen as an email goes out (`hook`, to hold one send while another goes on), and once it's out (`sent`).
const sending = vi.hoisted(() => ({ hook: null as ((to: string) => Promise<void>) | null, sent: null as (() => void) | null }));
vi.mock("@tuti/email", async (importOriginal) => {
  const real = await importOriginal<typeof import("@tuti/email")>();
  return {
    ...real,
    sendEmail: async (...args: Parameters<typeof real.sendEmail>) => {
      await sending.hook?.(args[0].to);
      const answer = await real.sendEmail(...args);
      sending.sent?.();
      return answer;
    },
  };
});

const { CHANGELOG_RUN, changelogEmailed } = jobs;
const defaults = { ...CHANGELOG_RUN };
// No test here takes real time for the sending limits: their clock stands still within a test but for their waits, which
// move it on at once, and it jumps an hour ahead between tests (so the windows a test starts with hold none of the test
// before's emails but the 24 hours', and a provider's limits are read again).
let clock = Date.now();
const paced = {
  clock: () => clock,
  // Waits asked for at once (from the same clock) end at once: the clock moves to the furthest, not by their sum.
  wait: async (ms: number) => {
    const to = clock + ms;
    await new Promise((resolve) => setImmediate(resolve));
    clock = Math.max(clock, to);
  },
};
beforeEach(() => {
  clock += 60 * 60_000;
  Object.assign(CHANGELOG_RUN, defaults, paced);
});
afterEach(() => {
  sending.hook = null;
  sending.sent = null;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
// The project's own sender asks SES for its tenant.
const ses = await startSesFake();
afterAll(() => ses.close());
const asProvider = () => Object.entries(ses.env).forEach(([name, value]) => vi.stubEnv(name, value));
afterEach(() => {
  ses.failing.clear();
  ses.quota = { MaxSendRate: 14, Max24HourSend: 50000 };
  ses.sentLast24Hours = 0;
});

const log = { info: () => {}, warn: () => {} };

/** An entry published with Email subscribers to `count` of them, its job not run: each test runs its runs itself. */
async function due(count: number) {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  await call(addChangelogSubscribers, as, { emails: Array.from({ length: count }, () => `e2e-${randomUUID()}@example.com`) });
  const entry = await call(createChangelogEntry, as, { title: "Dark mode", body: "Every screen, at night." });
  const queued = vi.spyOn(jobs, "enqueue").mockResolvedValue(undefined);
  await call(publishChangelogEntry, as, { number: entry.number, emailSubscribers: true });
  queued.mockClear();
  const { id: entryId } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id }, select: { id: true } });
  // In the order they're emailed.
  const subscribers = await prisma.changelogSubscriber.findMany({ where: { projectId: project.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { email: true } });
  const emails = subscribers.map((subscriber) => subscriber.email);
  return {
    entryId,
    emails,
    queued,
    /** How many times each got the entry. */
    got: () => emails.map((email) => mailbox.emails.filter((sent) => sent.to.includes(email) && sent.subject === `${project.name}: Dark mode`).length),
    dueAt: async () => (await prisma.changelogEntry.findUniqueOrThrow({ where: { id: entryId }, select: { subscribersEmailDueAt: true } })).subscribersEmailDueAt,
    /** The run the last one queued. */
    next: () => queued.mock.lastCall![1] as { entryId: string; at: string },
  };
}

const sum = (counts: number[]) => counts.reduce((a, b) => a + b, 0);

test("a list longer than one run's time goes as a chain: each run sends for its time and queues the next, which goes on with the rest", async () => {
  // No time at all: a run still sends one, then hands over partway through its batch.
  Object.assign(CHANGELOG_RUN, { ms: 0, batch: 2 });
  const { entryId, got, queued, dueAt, next } = await due(3);
  // As the safety net starts it, its emails late.
  await prisma.changelogEntry.update({ where: { id: entryId }, data: { subscribersEmailDueAt: new Date(Date.now() - 15 * 60_000) } });

  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 1, failed: 0, more: true });
  // The next run is queued for the chain as this one left it: due from now, so the safety net leaves a chain under way be.
  expect(queued).toHaveBeenCalledExactlyOnceWith("changelogEmailed", { entryId, at: (await dueAt())!.toISOString() });
  expect(Date.now() - (await dueAt())!.getTime()).toBeLessThan(60_000);
  expect(await jobs.handlers.resubmitChangelogEmails({}, log)).toEqual({ found: 0, queued: 0 });

  expect(await changelogEmailed(next(), log)).toEqual({ emailed: 1, failed: 0, more: true });
  expect(await changelogEmailed(next(), log)).toEqual({ emailed: 1 });
  expect(got()).toEqual([1, 1, 1]);
  expect(await dueAt()).toBeNull();
});

test("within its time a run goes through the list batch after batch, past anyone it can't take, and they keep the entry due", async () => {
  CHANGELOG_RUN.batch = 2;
  const { entryId, emails, got, queued, dueAt } = await due(5);
  // Another run has the first of them (its claim fresh).
  const { id: subscriberId } = await prisma.changelogSubscriber.findFirstOrThrow({ where: { email: emails[0]! }, select: { id: true } });
  await prisma.changelogEmail.create({ data: { entryId, subscriberId } });
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 4, left: 1 });
  expect(got()).toEqual([0, 1, 1, 1, 1]);
  expect(queued).not.toHaveBeenCalled();
  // That run let them go: the safety net's sends theirs.
  await prisma.changelogEmail.deleteMany({ where: { entryId, subscriberId } });
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 1 });
  expect(await dueAt()).toBeNull();
});

/** The emails' slots (the sending limits' times, in the clock's milliseconds) in `ms` from `from` on. */
const slots = async (from: number, ms = 60 * 60_000) =>
  (await prisma.changelogEmail.findMany({ where: { slotAt: { gte: new Date(from), lt: new Date(from + ms) } }, select: { slotAt: true } })).map((row) => row.slotAt!.getTime());

/** The most of `times` in any rolling `ms`. */
const busiest = (times: number[], ms: number) => Math.max(...times.map((t) => times.filter((other) => other > t - ms && other <= t).length));

test("two runs sending at once never pass a window between them: the limiter is shared through the database", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { smtp: { perSecond: 4, otherMailShare: 0 } } }));
  const [one, two] = [await due(10), await due(10)];
  const from = clock;
  expect(await Promise.all([changelogEmailed({ entryId: one.entryId }, log), changelogEmailed({ entryId: two.entryId }, log)])).toEqual([{ emailed: 10 }, { emailed: 10 }]);
  expect([...one.got(), ...two.got()]).toEqual(Array(20).fill(1));
  const times = await slots(from);
  expect(times).toHaveLength(20);
  // Four a second between them, and the first second full.
  expect(busiest(times, 1000)).toBe(4);
  expect(times.filter((t) => t === from)).toHaveLength(4);
});

test("with no config file, changelog emails keep within the plain SMTP defaults less the share for other mail: 9 a second", async () => {
  const { entryId, got } = await due(12);
  const from = clock;
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 12 });
  expect(got()).toEqual(Array(12).fill(1));
  const times = await slots(from);
  expect(times.filter((t) => t === from)).toHaveLength(9);
  expect(busiest(times, 1000)).toBe(9);
});

test("a run waits only for room that comes back within its time; past it, the one waiting is let go for the next run", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { smtp: { perSecond: 1, otherMailShare: 0 } } }));
  // Half a second of real time: the second email's room comes back a second on.
  CHANGELOG_RUN.ms = 500;
  const { entryId, got, next } = await due(2);
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 1, failed: 0, more: true });
  // Its claim let go, not held while nobody sends.
  expect(await prisma.changelogEmail.count({ where: { entryId } })).toBe(1);
  expect(sum(got())).toBe(1);
  clock += 1000;
  expect(await changelogEmailed(next(), log)).toEqual({ emailed: 1 });
  expect(got()).toEqual([1, 1]);
});

test("asked to stop while it waits for room, a run sends nothing more: the one waiting is let go for the next run", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { smtp: { perSecond: 1, otherMailShare: 0 } } }));
  const { entryId, got } = await due(2);
  // One a second: the first goes, and the second waits for its room, the worker stopping meanwhile.
  let stopping = false;
  CHANGELOG_RUN.wait = async (ms: number) => {
    stopping = true;
    clock += ms;
  };
  expect(await changelogEmailed({ entryId }, log, () => stopping)).toMatchObject({ emailed: 1 });
  expect(sum(got())).toBe(1);
  // The second's claim let go, not kept by a run that's ending.
  expect(await prisma.changelogEmail.count({ where: { entryId } })).toBe(1);
});

test("someone who unsubscribes while their email waits for room isn't emailed: no claim is held across a wait, and their consent is read again after it", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { smtp: { perSecond: 1, otherMailShare: 0 } } }));
  const { entryId, got } = await due(2);
  // One a second: one goes, and the other waits for its room (whichever it is), unsubscribing meanwhile (as
  // changelog-subscription.ts's unsubscribe leaves them: no longer confirmed).
  CHANGELOG_RUN.wait = async (ms: number) => {
    await prisma.changelogSubscriber.updateMany({ where: { projectId: (await prisma.changelogEntry.findUniqueOrThrow({ where: { id: entryId } })).projectId, emails: { none: { entryId, sentAt: { not: null } } } }, data: { unsubscribedAt: new Date(), confirmedAt: null } });
    clock += ms;
  };
  await changelogEmailed({ entryId }, log);
  expect(sum(got())).toBe(1);
});

test("a run queued for a chain that another run has taken over since does nothing", async () => {
  Object.assign(CHANGELOG_RUN, { ms: 0, batch: 2 });
  const { entryId, got, dueAt, next } = await due(3);
  await changelogEmailed({ entryId }, log);
  const first = next();
  // The safety net's run (its own, not the chain's) goes on, and queues its own next.
  expect(await changelogEmailed({ entryId }, log)).toMatchObject({ emailed: 1, more: true });
  expect(next().at).not.toBe(first.at);
  // The first run's next: the chain is the other's now.
  expect(await changelogEmailed(first, log)).toEqual({ skipped: true });
  expect(sum(got())).toBe(2);
  expect(await changelogEmailed(next(), log)).toEqual({ emailed: 1 });
  expect(got()).toEqual([1, 1, 1]);
  expect(await dueAt()).toBeNull();
});

test("asked to stop (the worker's shutting down), a run hands over at once: those waiting their turn are left for the next run", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { smtp: { perSecond: 1, otherMailShare: 0 } } }));
  const { entryId, got, queued, dueAt, next } = await due(3);
  // One a second: the first goes, and the next one's room comes once it's out, the worker stopping by then.
  let stopping = false;
  let out = () => {};
  const firstOut = new Promise<void>((resolve) => (out = resolve));
  sending.sent = () => {
    stopping = true;
    out();
  };
  CHANGELOG_RUN.wait = () => firstOut;
  expect(await changelogEmailed({ entryId }, log, () => stopping)).toEqual({ emailed: 1, failed: 0, more: true });
  // Neither sent nor claimed.
  expect(sum(got())).toBe(1);
  expect(await prisma.changelogEmail.count({ where: { entryId } })).toBe(1);
  expect(queued).toHaveBeenCalledExactlyOnceWith("changelogEmailed", { entryId, at: (await dueAt())!.toISOString() });
  Object.assign(CHANGELOG_RUN, paced);
  expect(await changelogEmailed(next(), log)).toEqual({ emailed: 2 });
  expect(got()).toEqual([1, 1, 1]);
});

test("a send that throws (the database away) ends the run only once the sends under way have ended, and nobody else is taken on", async () => {
  const { entryId, emails, got, dueAt } = await due(3);
  // Two sends at once, of three people.
  CHANGELOG_RUN.senders = 2;
  // The first one's claim fails, but not before the second's email is on its way; that email is then held.
  let onItsWay = () => {};
  const second = new Promise<void>((resolve) => (onItsWay = resolve));
  let letGo = () => {};
  const held = new Promise<void>((resolve) => (letGo = resolve));
  sending.hook = async () => {
    sending.hook = null;
    onItsWay();
    await held;
  };
  const transaction = vi.spyOn(prisma, "$transaction").mockImplementationOnce(async () => {
    await second;
    throw new Error("The database went away");
  });
  let ended = false;
  const run = changelogEmailed({ entryId }, log).finally(() => (ended = true));
  run.catch(() => {});
  await second;
  // The failed claim has thrown by now (it only waited for this), and the run goes on waiting for the email under way.
  await new Promise((resolve) => setImmediate(resolve));
  expect(ended).toBe(false);
  letGo();
  await expect(run).rejects.toThrow("The database went away");
  transaction.mockRestore();
  // The one under way was sent and marked so; the third was never taken on.
  expect(sum(got())).toBe(1);
  expect(await prisma.changelogEmail.findMany({ where: { entryId }, select: { sentAt: true } })).toEqual([{ sentAt: expect.any(Date) }]);
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 2 });
  expect(got()).toEqual(emails.map(() => 1));
  expect(await dueAt()).toBeNull();
});

test("a few the mail server refuses are tried again by the next run; refused most of a batch, a run fails for its retry rather than going on", async () => {
  CHANGELOG_RUN.senders = 1;
  const some = await due(4);
  mailbox.refuseNext(some.emails[0]!);
  // Stopped after the third: one refused, two sent.
  expect(await changelogEmailed({ entryId: some.entryId }, log, () => sum(some.got()) >= 2)).toEqual({ emailed: 2, failed: 1, more: true });
  // From the top of those unsent: the one refused, and the one the run didn't reach.
  expect(await changelogEmailed(some.next(), log)).toEqual({ emailed: 2 });
  expect(some.got()).toEqual([1, 1, 1, 1]);

  CHANGELOG_RUN.batch = 2;
  const most = await due(3);
  mailbox.refuseNext(most.emails[0]!);
  mailbox.refuseNext(most.emails[1]!);
  await expect(changelogEmailed({ entryId: most.entryId }, log)).rejects.toThrow("2 changelog email(s)");
  // No next run, and the third isn't tried while the server refuses; the entry's still due for the retry.
  expect(most.queued).not.toHaveBeenCalled();
  expect(most.got()).toEqual([0, 0, 0]);
  expect(await changelogEmailed({ entryId: most.entryId }, log)).toEqual({ emailed: 3 });
  expect(await most.dueAt()).toBeNull();
});

/** Changelog emails in the 24 hours before the clock, as the sending limits count them. */
const inDay = async () =>
  (
    await prisma.$queryRaw<[{ count: number }]>`
      SELECT count(*)::int AS "count" FROM "changelog_email" WHERE coalesce("slotAt", "sentAt") > ${new Date(clock - 24 * 60 * 60_000)}`
  )[0].count;
/** inDay's, as SES's day counts them: not those plain SMTP sent (their account its own), only SES's and those with none. */
const inSesDay = async () =>
  (
    await prisma.$queryRaw<[{ count: number }]>`
      SELECT count(*)::int AS "count" FROM "changelog_email" WHERE coalesce("slotAt", "sentAt") > ${new Date(clock - 24 * 60 * 60_000)}
        AND ("account" IS NULL OR "account" LIKE 'ses/%')`
  )[0].count;

test("past a window longer than a wait the rest wait, due however many days the list takes, and go as there's room", async () => {
  // Room for three more, whatever this file's other tests sent.
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { smtp: { perDay: (await inDay()) + 3, otherMailShare: 0 } } }));
  const { entryId, got, queued, dueAt } = await due(7);
  const waiting = "the server's sending limits";
  // Due nearly two days already (the safety net's look-back), as a list that takes days is.
  const old = () => prisma.changelogEntry.update({ where: { id: entryId }, data: { subscribersEmailDueAt: new Date(Date.now() - 47 * 60 * 60_000) } });
  await old();
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 3, left: 4, waiting });
  expect(sum(got())).toBe(3);
  expect(queued).not.toHaveBeenCalled();
  // No claim held while it waits.
  expect(await prisma.changelogEmail.count({ where: { entryId, sentAt: null } })).toBe(0);
  // Due from now: the safety net keeps bringing it back, never past its look-back.
  expect(Date.now() - (await dueAt())!.getTime()).toBeLessThan(60_000);
  await old();
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 0, left: 4, waiting });
  expect(Date.now() - (await dueAt())!.getTime()).toBeLessThan(60_000);

  // A day on, two of those are out of the count: two more go, and the last two still wait.
  const sent = await prisma.changelogEmail.findMany({ where: { entryId }, select: { subscriberId: true } });
  const dayOld = new Date(clock - 25 * 60 * 60_000);
  const dayOn = (subscriberIds: string[]) => prisma.changelogEmail.updateMany({ where: { entryId, subscriberId: { in: subscriberIds } }, data: { slotAt: dayOld, sentAt: dayOld } });
  await dayOn(sent.slice(0, 2).map((email) => email.subscriberId));
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 2, left: 2, waiting });
  // Room for exactly the two left: sent, and the entry's done (not left due with the day full again).
  await dayOn((await prisma.changelogEmail.findMany({ where: { entryId, slotAt: { gt: dayOld } }, select: { subscriberId: true }, take: 2 })).map((email) => email.subscriberId));
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 2 });
  expect(got()).toEqual([1, 1, 1, 1, 1, 1, 1]);
  expect(await dueAt()).toBeNull();
});

/** Marks the first `count` of an entry's subscribers sent `ago` milliseconds before the clock, as a release before the limiter did: no slot. */
async function sentBefore(entryId: string, emails: string[], count: number, ago: number) {
  const subscribers = await prisma.changelogSubscriber.findMany({ where: { email: { in: emails.slice(0, count) } }, select: { id: true } });
  const at = new Date(clock - ago);
  await prisma.changelogEmail.createMany({ data: subscribers.map(({ id }) => ({ entryId, subscriberId: id, claimedAt: at, sentAt: at })) });
}

/**
 * SES from here on, for an entry `due` published: and its project's own verified domain, which is what sends a changelog
 * where a provider is set (EP5). After publishing, since a project without one isn't emailed on publish.
 */
async function onSes(entryId: string) {
  asProvider();
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email");
  const { projectId } = await prisma.changelogEntry.findUniqueOrThrow({ where: { id: entryId } });
  const domain = `${randomUUID()}.example.com`;
  await prisma.emailDomain.create({ data: { projectId, domain, address: `support@${domain}`, dkimTokens: [], verifiedAt: new Date() } });
  ses.identities.set(domain, { tags: { "tuti-project": projectId }, tokens: [], configurationSet: ses.env.SES_CONFIGURATION_SET, verified: true });
}

test("on SES, its quota read from its API less the share for other mail, and emails a release before sent count: a new changelog sends only what's left", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { ses: { otherMailShare: 0.5 } } }));
  const { entryId, emails, got } = await due(14);
  await onSes(entryId);
  // Ten sent an hour ago, with no slot; room for two after them, past the half left for other mail.
  await sentBefore(entryId, emails, 10, 60 * 60_000);
  ses.quota = { MaxSendRate: 14, Max24HourSend: 2 * ((await inSesDay()) + 2) };
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 2, left: 2, waiting: "the server's sending limits" });
  expect(sum(got())).toBe(2);
  expect(sum(got().slice(0, 10))).toBe(0);
  expect(ses.calls.filter((c) => c === "GET /v2/email/account")).not.toHaveLength(0);
});

test("on SES, its own count of the last 24 hours, other mail the stored sends can't see, is counted where it's more; each email records the account it went through", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { ses: { otherMailShare: 0.5 } } }));
  const { entryId, got } = await due(40);
  await onSes(entryId);
  // SES's count: the changelog emails this file's tests stored, and 60 of other mail. Its day less the half left for
  // other mail has room for 30 more.
  const stored = await inDay();
  ses.quota = { MaxSendRate: 14, Max24HourSend: 2 * (stored + 60 + 30) };
  ses.sentLast24Hours = stored + 60;
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 30, left: 10, waiting: "the server's sending limits" });
  expect(sum(got())).toBe(30);
  const accounts = await prisma.changelogEmail.findMany({ where: { entryId }, select: { account: true }, distinct: ["account"] });
  expect(accounts).toEqual([{ account: "ses/000000000000/us-east-1" }]);
  expect(ses.calls).toContain("POST /sts/");
});

test("through plain SMTP, each email records it as its account, so after a switch to SES its sends are never taken for SES's own", async () => {
  const { entryId } = await due(2);
  expect(await changelogEmailed({ entryId }, log)).toMatchObject({ emailed: 2 });
  expect(await prisma.changelogEmail.findMany({ where: { entryId }, select: { account: true }, distinct: ["account"] })).toEqual([{ account: "smtp" }]);
});

test("on SES with the old email.changelogPerDay and no section, it stays a cap on changelog emails: SES's count of other mail doesn't fill it", async () => {
  const { entryId, got } = await due(5);
  await onSes(entryId);
  // Room for three changelog emails under the old cap; SES's own day has plenty, though its count is far past the cap.
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { changelogPerDay: (await inDay()) + 3 } }));
  ses.quota = { MaxSendRate: 14, Max24HourSend: 100000 };
  ses.sentLast24Hours = 40000;
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 3, left: 2, waiting: "the server's sending limits" });
  expect(sum(got())).toBe(3);
});

test("email.changelogPerDay: 0, where the sender's section isn't set, clears the default day: a server sends past 40,000 in 24 hours", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { changelogPerDay: 0 } }));
  const { entryId, got } = await due(1);
  const { projectId } = await prisma.changelogEntry.findUniqueOrThrow({ where: { id: entryId }, select: { projectId: true } });
  const at = new Date(clock - 60 * 60_000);
  // 40,000 sent an hour ago: 200 entries of their own, each to the same 200 subscribers (a row each in one statement,
  // so 400 rows to make them from, not 40,000).
  const old = await prisma.changelogEntry.createManyAndReturn({ data: Array.from({ length: 200 }, (_, n) => ({ projectId, number: 1000 + n, title: "Old news" })), select: { id: true } });
  const readers = await prisma.changelogSubscriber.createManyAndReturn({ data: Array.from({ length: 200 }, (_, n) => ({ projectId, email: `e2e-old-${n}@example.com` })), select: { id: true } });
  // Without checking each row's foreign keys, which is most of the statement's time.
  await prisma.$transaction([
    prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
    prisma.$executeRaw`
      INSERT INTO "changelog_email" ("entryId", "subscriberId", "claimedAt", "slotAt", "sentAt")
      SELECT e, s, ${at}, ${at}, ${at} FROM unnest(${old.map((entry) => entry.id)}::text[]) e, unnest(${readers.map((reader) => reader.id)}::text[]) s`,
  ]);
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 1 });
  expect(got()).toEqual([1]);
  // Out of the next tests' 24 hours.
  await prisma.changelogEmail.deleteMany({ where: { entryId: { in: old.map((entry) => entry.id) } } });
});
