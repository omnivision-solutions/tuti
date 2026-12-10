import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import * as jobs from "@tuti/jobs";
import { configFile } from "@tuti/testkit";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, afterEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";

import { createChangelogEntry, publishChangelogEntry } from "./operations/changelog";
import { addChangelogSubscribers } from "./operations/changelog-subscribers";

/**
 * A changelog entry's emails to subscribers as a chain of runs (@tuti/jobs CHANGELOG_RUN): what one run sends, how it
 * hands over, and the server's own limits. Who is emailed, and the project's limits: changelog-subscribers.db.test.ts.
 */

const { CHANGELOG_RUN, changelogEmailed } = jobs;
const defaults = { ...CHANGELOG_RUN };
afterEach(() => {
  Object.assign(CHANGELOG_RUN, defaults);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
// The project's own sender asks SES for its tenant.
const ses = await startSesFake();
afterAll(() => ses.close());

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

test("a list longer than one run's time goes as a chain: each run sends a batch and queues the next, which goes on with the rest", async () => {
  Object.assign(CHANGELOG_RUN, { ms: 0, batch: 2 });
  const { entryId, got, queued, dueAt, next } = await due(5);
  // As the safety net starts it, its emails late.
  await prisma.changelogEntry.update({ where: { id: entryId }, data: { subscribersEmailDueAt: new Date(Date.now() - 15 * 60_000) } });

  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 2, failed: 0, more: true });
  // The next run is queued for the chain as this one left it: due from now, so the safety net leaves a chain under way be.
  expect(queued).toHaveBeenCalledExactlyOnceWith("changelogEmailed", { entryId, at: (await dueAt())!.toISOString() });
  expect(Date.now() - (await dueAt())!.getTime()).toBeLessThan(60_000);
  expect(await jobs.handlers.resubmitChangelogEmails({}, log)).toEqual({ found: 0, queued: 0 });

  expect(await changelogEmailed(next(), log)).toEqual({ emailed: 2, failed: 0, more: true });
  expect(await changelogEmailed(next(), log)).toEqual({ emailed: 1 });
  expect(got()).toEqual([1, 1, 1, 1, 1]);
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

test("entries sending at once share the server's rate: their emails go one every 1/changelogPerSecond seconds between them", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { changelogPerSecond: 4 } }));
  const [one, two] = [await due(2), await due(2)];
  const began = performance.now();
  expect(await Promise.all([changelogEmailed({ entryId: one.entryId }, log), changelogEmailed({ entryId: two.entryId }, log)])).toEqual([{ emailed: 2 }, { emailed: 2 }]);
  // Four emails at four a second: three waits of a quarter second, whichever entry each was for (each on its own, one wait: a quarter).
  expect(performance.now() - began).toBeGreaterThanOrEqual(750);
});

test("a run queued for a chain that another run has taken over since does nothing", async () => {
  Object.assign(CHANGELOG_RUN, { ms: 0, batch: 2 });
  const { entryId, got, dueAt, next } = await due(5);
  await changelogEmailed({ entryId }, log);
  const first = next();
  // The safety net's run (its own, not the chain's) goes on, and queues its own next.
  expect(await changelogEmailed({ entryId }, log)).toMatchObject({ emailed: 2, more: true });
  expect(next().at).not.toBe(first.at);
  // The first run's next: the chain is the other's now.
  expect(await changelogEmailed(first, log)).toEqual({ skipped: true });
  expect(got().reduce((a, b) => a + b)).toBe(4);
  expect(await changelogEmailed(next(), log)).toEqual({ emailed: 1 });
  expect(got()).toEqual([1, 1, 1, 1, 1]);
  expect(await dueAt()).toBeNull();
});

test("asked to stop (the worker's shutting down), a run hands over partway through its batch", async () => {
  CHANGELOG_RUN.senders = 1;
  const { entryId, got, queued, dueAt, next } = await due(3);
  const sent = () => got().reduce((a, b) => a + b);
  expect(await changelogEmailed({ entryId }, log, () => sent() >= 1)).toEqual({ emailed: 1, failed: 0, more: true });
  expect(queued).toHaveBeenCalledExactlyOnceWith("changelogEmailed", { entryId, at: (await dueAt())!.toISOString() });
  expect(await changelogEmailed(next(), log)).toEqual({ emailed: 2 });
  expect(got()).toEqual([1, 1, 1]);
});

test("a few the mail server refuses are tried again by the next run; refused most of them, a run fails for its retry rather than going on", async () => {
  Object.assign(CHANGELOG_RUN, { ms: 0, batch: 3 });
  const some = await due(4);
  mailbox.refuseNext(some.emails[0]!);
  expect(await changelogEmailed({ entryId: some.entryId }, log)).toEqual({ emailed: 2, failed: 1, more: true });
  // From the top of those unsent: the one refused, and the one the first batch didn't reach.
  expect(await changelogEmailed(some.next(), log)).toEqual({ emailed: 2 });
  expect(some.got()).toEqual([1, 1, 1, 1]);

  Object.assign(CHANGELOG_RUN, { ms: 0, batch: 2 });
  const most = await due(3);
  mailbox.refuseNext(most.emails[0]!);
  mailbox.refuseNext(most.emails[1]!);
  await expect(changelogEmailed({ entryId: most.entryId }, log)).rejects.toThrow("2 changelog email(s)");
  // No next run: the third isn't tried while the server refuses, and the entry's still due for the retry.
  expect(most.queued).not.toHaveBeenCalled();
  expect(most.got()).toEqual([0, 0, 0]);
  expect(await changelogEmailed({ entryId: most.entryId }, log)).toEqual({ emailed: 2, failed: 0, more: true });
  expect(await changelogEmailed(most.next(), log)).toEqual({ emailed: 1 });
  expect(await most.dueAt()).toBeNull();
});

test("past the server's changelog emails for 24 hours the rest wait, due however many days the list takes, and go as there's room", async () => {
  const day = { sentAt: { gt: new Date(Date.now() - 24 * 60 * 60_000) } };
  // Room for three more, whatever this file's other tests sent.
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { changelogPerDay: (await prisma.changelogEmail.count({ where: day })) + 3 } }));
  const { entryId, got, queued, dueAt } = await due(7);
  const waiting = "the server's daily changelog emails";
  // Due nearly two days already (the safety net's look-back), as a list that takes days is.
  const old = () => prisma.changelogEntry.update({ where: { id: entryId }, data: { subscribersEmailDueAt: new Date(Date.now() - 47 * 60 * 60_000) } });
  await old();
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 3, left: 4, waiting });
  expect(got().reduce((a, b) => a + b)).toBe(3);
  expect(queued).not.toHaveBeenCalled();
  // Due from now: the safety net keeps bringing it back, never past its look-back.
  expect(Date.now() - (await dueAt())!.getTime()).toBeLessThan(60_000);
  await old();
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 0, left: 4, waiting });
  expect(Date.now() - (await dueAt())!.getTime()).toBeLessThan(60_000);

  // A day on, two of those are out of the count: two more go, and the last two still wait.
  const sent = await prisma.changelogEmail.findMany({ where: { entryId }, select: { subscriberId: true } });
  const dayOn = (subscriberIds: string[]) => prisma.changelogEmail.updateMany({ where: { entryId, subscriberId: { in: subscriberIds } }, data: { sentAt: new Date(Date.now() - 25 * 60 * 60_000) } });
  await dayOn(sent.slice(0, 2).map((email) => email.subscriberId));
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 2, left: 2, waiting });
  // Room for exactly the two left: sent, and the entry's done (not left due with the day full again).
  await dayOn((await prisma.changelogEmail.findMany({ where: { entryId, ...day }, select: { subscriberId: true }, take: 2 })).map((email) => email.subscriberId));
  expect(await changelogEmailed({ entryId }, log)).toEqual({ emailed: 2 });
  expect(got()).toEqual([1, 1, 1, 1, 1, 1, 1]);
  expect(await dueAt()).toBeNull();
});
