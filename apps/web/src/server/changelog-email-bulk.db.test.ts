import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import * as jobs from "@tuti/jobs";
import { projectEmailDkimKey } from "@tuti/shared";
import { billingFile, configFile, creditsOn } from "@tuti/testkit";
import { startPostShibaFake } from "@tuti/testkit/postshiba";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";

import { POST as events } from "@/app/api/email/events/route";
import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";

import { createChangelogEntry, publishChangelogEntry, unpublishChangelogEntry } from "./operations/changelog";
import { getChangelogEditor } from "./operations/changelog-editor-page";
import { addChangelogSubscribers, removeChangelogSubscribers } from "./operations/changelog-subscribers";

/**
 * Changelog emails through PostShiba's bulk send (docs/plan.md EP8; @tuti/jobs changelog-bulk.ts), against its fake: each
 * call sized to the sending limits' room, taken or refused whole, and every subscriber emailed exactly once whatever
 * PostShiba answers, a run dies, or an answer is lost.
 */

// Something to happen as a row's charge starts (`hook`), inside the run's one-at-a-time chain of claim writes.
const charging = vi.hoisted(() => ({ hook: null as (() => Promise<void>) | null }));
vi.mock("../../../../packages/jobs/src/email-limits", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../../packages/jobs/src/email-limits")>();
  return {
    ...real,
    chargeProjectEmail: async (...args: Parameters<typeof real.chargeProjectEmail>) => {
      await charging.hook?.();
      return real.chargeProjectEmail(...args);
    },
  };
});

// Something to happen as a call takes its room in the API's requests (`hook`), after its rows are in flight.
const requesting = vi.hoisted(() => ({ hook: null as (() => Promise<void>) | null }));
vi.mock("../../../../packages/jobs/src/send-limits", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../../packages/jobs/src/send-limits")>();
  return {
    ...real,
    takeRequestSlot: async (...args: Parameters<typeof real.takeRequestSlot>) => {
      if (args[2]) {
        await requesting.hook?.();
      }
      return real.takeRequestSlot(...args);
    },
  };
});

const { CHANGELOG_RUN, changelogEmailed, emailProvider } = jobs;
const DOMAIN = "tuti.email";
const fake = await startPostShibaFake();
afterAll(() => fake.close());

const defaults = { ...CHANGELOG_RUN };
// The sending limits' clock stands still within a test but for its waits, and jumps an hour between tests (as in
// changelog-email-chain.db.test.ts), so each test's windows start empty and PostShiba's limits are read again.
let clock = Date.now();
beforeEach(async () => {
  clock += 60 * 60_000;
  Object.assign(CHANGELOG_RUN, defaults, {
    clock: () => clock,
    wait: async (ms: number) => {
      await new Promise((resolve) => setImmediate(resolve));
      clock += ms;
    },
  });
  for (const [name, value] of Object.entries(fake.env)) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  fake.respond = undefined;
  fake.invalid.clear();
  // Each test's lookups see its own bulk calls alone, as a team's list would.
  fake.bulk.length = 0;
  fake.ignoreReference = false;
  fake.missReference = false;
  fake.cluster = { emails_per_hour: 4000, emails_per_day: 24000 };
  // Each test's tenant makes its login and adds its domain: none waits for the API's hour.
  await prisma.emailProviderHour.deleteMany();
});
afterEach(() => {
  charging.hook = null;
  requesting.hook = null;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const log = { info: () => {}, warn: () => {} };

/**
 * An entry published with Email subscribers to `count` of them, from the project's own domain at PostShiba (EP5), its
 * job not run: each test runs its runs itself. `billing`: on a server selling plans (the billing file given, or the
 * default one), the project on Pro and past its first week.
 */
async function due(count: number, { billing }: { billing?: string } = {}) {
  if (billing) {
    vi.stubEnv("BILLING_CONFIG", billing);
  }
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  if (billing) {
    await prisma.project.update({ where: { id: project.id }, data: { plan: "pro", createdAt: new Date(Date.now() - 8 * 24 * 3_600_000) } });
  }
  const own = `${project.slug}.example.com`;
  fake.findable.add(own);
  await emailProvider().domains!.add(own, project.id, { selector: "tuti", privateKey: projectEmailDkimKey()!.privateKey });
  await prisma.emailDomain.create({ data: { projectId: project.id, domain: own, address: `support@${own}`, dkimTokens: [], verifiedAt: new Date() } });
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  await call(addChangelogSubscribers, as, { emails: Array.from({ length: count }, () => `e2e-${randomUUID()}@example.com`) });
  const entry = await call(createChangelogEntry, as, { title: "Dark mode", body: "Every screen, at night. {{ not liquid }}" });
  const queued = vi.spyOn(jobs, "enqueue").mockResolvedValue(undefined);
  await call(publishChangelogEntry, as, { number: entry.number, emailSubscribers: true });
  queued.mockClear();
  const { id: entryId } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number: entry.number }, select: { id: true } });
  const subscribers = await prisma.changelogSubscriber.findMany({ where: { projectId: project.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, email: true, token: true } });
  const emails = subscribers.map((subscriber) => subscriber.email);
  return {
    project,
    entryId,
    /** The entry unpublished, as the team does it. */
    unpublish: () => call(unpublishChangelogEntry, as, { number: entry.number }),
    /** A subscriber removed, as the team does it. */
    unsubscribe: (email: string) => call(removeChangelogSubscribers, as, { emails: [email] }),
    subscribers,
    emails,
    run: () => changelogEmailed({ entryId }, log),
    /** How many copies each got. */
    got: () => emails.map((email) => fake.sent.filter((sent) => sent.to.includes(email) && sent.subject === `${project.name}: Dark mode`).length),
    copyTo: (email: string) => fake.sent.find((sent) => sent.to.includes(email))!,
    dueAt: async () => (await prisma.changelogEntry.findUniqueOrThrow({ where: { id: entryId }, select: { subscribersEmailDueAt: true } })).subscribersEmailDueAt,
    /** Due again, as publishing again leaves it. */
    dueAgain: () => prisma.changelogEntry.update({ where: { id: entryId }, data: { subscribersEmailDueAt: new Date() } }),
    /** The editor's sent count. */
    sent: async () => (await call(getChangelogEditor, as, { number: entry.number })).sent,
    rows: () => prisma.changelogEmail.findMany({ where: { entryId } }),
    /** The project's emails counted in each month: included and paid. */
    byMonth: async () =>
      (await prisma.projectEmailMonth.findMany({ where: { projectId: project.id }, orderBy: { month: "asc" } })).map((row) => ({ emails: row.emails, paid: row.paidEmails })),
    /** The project's emails counted, included and paid, over every month: the real clock's month can turn mid-test. */
    months: async () => {
      const rows = await prisma.projectEmailMonth.findMany({ where: { projectId: project.id } });
      return [{ emails: rows.reduce((sum, row) => sum + row.emails, 0), paid: rows.reduce((sum, row) => sum + row.paidEmails, 0) }];
    },
    /** Its claims made this long ago (as a run that died), past the age at which a claim is taken over or looked up. */
    age: (minutes: number) => prisma.$executeRaw`UPDATE "changelog_email" SET "claimedAt" = "claimedAt" - ${minutes} * interval '1 minute' WHERE "entryId" = ${entryId}`,
  };
}

const bulkCalls = () => fake.calls.filter((c) => c === "POST /emails/bulk").length;
const onBulk = (answer: (body: Record<string, unknown>) => ReturnType<NonNullable<typeof fake.respond>>) => {
  fake.respond = (method, path, body) => (method === "POST" && path === "/emails/bulk" ? answer(body) : undefined);
};
const recipients = (body: Record<string, unknown>) => (body.messages as { to: string }[]).map((message) => message.to);

test("through PostShiba, an entry goes out in one bulk call: each subscriber's own copy and unsubscribe link, its entry and subscriber in its unique args, sent once and counted", async () => {
  const { entryId, subscribers, got, run, dueAt, sent, rows, project, copyTo } = await due(3);
  const before = bulkCalls();
  expect(await run()).toEqual({ emailed: 3 });
  expect(bulkCalls() - before).toBe(1);
  expect(got()).toEqual([1, 1, 1]);
  for (const subscriber of subscribers) {
    const token = encodeURIComponent(subscriber.token);
    expect(copyTo(subscriber.email)).toMatchObject({
      tenant: `project-${project.id}`,
      uniqueArgs: { project: project.id, entry: entryId, subscriber: subscriber.id },
      headers: { "List-Unsubscribe": expect.stringContaining(`/changelog/subscription/unsubscribe?token=${token}>`), "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    });
    expect(copyTo(subscriber.email).html).toContain(`/changelog/subscription?token=${token}`);
    // The entry's own words are never taken for the provider's Liquid.
    expect(copyTo(subscriber.email).text).toContain("{{ not liquid }}");
  }
  expect((await rows()).every((row) => row.acceptedAt && row.reference && row.sentAt)).toBe(true);
  expect(await sent()).toBe(3);
  expect(await dueAt()).toBeNull();
});

test("a cluster whose hourly limit is under 1,000: each call sized to the hour's room left, the rest neither claimed nor charged and the entry due, then sent once the hour turns", async () => {
  // 20 an hour, less the share for other mail: 18.
  fake.cluster = { emails_per_hour: 20, emails_per_day: 24000 };
  const { got, run, dueAt, rows, months } = await due(25, { billing: billingFile() });
  expect(await run()).toMatchObject({ emailed: 18, left: 7, waiting: "the server's sending limits" });
  expect(fake.bulk.at(-1)!.total).toBe(18);
  expect(await dueAt()).not.toBeNull();
  expect((await rows()).filter((row) => !row.sentAt)).toEqual([]);
  expect(await months()).toEqual([{ emails: 18, paid: 0 }]);

  clock = (Math.floor(clock / 3_600_000) + 1) * 3_600_000;
  expect(await run()).toEqual({ emailed: 7 });
  expect(fake.bulk.slice(-2).map((send) => send.total)).toEqual([18, 7]);
  expect(got().every((n) => n === 1)).toBe(true);
  expect(await months()).toEqual([{ emails: 25, paid: 0 }]);
});

test("a batch with one address PostShiba refuses is sent again in halves until it's alone: everyone else emailed once, that one dropped and refunded, never tried again", async () => {
  const { emails, subscribers, got, run, dueAt, dueAgain, sent, rows, months } = await due(6, { billing: billingFile() });
  fake.invalid.add(emails[4]!);
  expect(await run()).toEqual({ emailed: 5 });
  expect(got()).toEqual([1, 1, 1, 1, 0, 1]);
  // Done, as the release before's reader (`sentAt`) sees it too; its charge given back.
  expect((await rows()).find((row) => row.subscriberId === subscribers[4]!.id)).toMatchObject({
    droppedAt: expect.any(Date),
    sentAt: expect.any(Date),
    chargeMonth: null,
    dropReason: expect.stringContaining("invalid (messages[0].to)"),
  });
  expect(await months()).toEqual([{ emails: 5, paid: 0 }]);
  expect(await sent()).toBe(5);
  expect(await dueAt()).toBeNull();

  await dueAgain();
  expect(await run()).toEqual({ emailed: 0 });
  expect(got()).toEqual([1, 1, 1, 1, 0, 1]);
});

test.each([
  { status: 401, error: "unauthorized" },
  { status: 403, error: "cluster_not_ready" },
  { status: 403, error: "domain_unverified" },
])("a call refused for the key or the tenant ($status $error) drops nobody, charges nothing, and everyone's emailed once PostShiba takes it", async ({ status, error }) => {
  const { got, run, rows, months, sent } = await due(3, { billing: billingFile() });
  onBulk(() => ({ status, error }));
  await expect(run()).rejects.toThrow(/3 changelog email\(s\) for entry .* failed/);
  expect(await rows()).toEqual([]);
  expect(await months()).toEqual([{ emails: 0, paid: 0 }]);
  expect(await sent()).toBe(0);

  fake.respond = undefined;
  expect(await run()).toEqual({ emailed: 3 });
  expect(got()).toEqual([1, 1, 1]);
  expect(await months()).toEqual([{ emails: 3, paid: 0 }]);
});

test("a call refused as invalid on another of a message's fields than its address drops nobody, charges nothing, and everyone's emailed once PostShiba takes it", async () => {
  const { got, run, rows, months } = await due(3, { billing: billingFile() });
  onBulk(() => ({ status: 422, error: "invalid", field: "messages[0].headers" }));
  await expect(run()).rejects.toThrow(/3 changelog email\(s\) for entry .* failed/);
  expect(await rows()).toEqual([]);
  expect(await months()).toEqual([{ emails: 0, paid: 0 }]);

  fake.respond = undefined;
  expect(await run()).toEqual({ emailed: 3 });
  expect(got()).toEqual([1, 1, 1]);
});

test("a batch refused as too large is sent whole in smaller calls, nobody dropped", async () => {
  const { got, run, rows } = await due(7);
  onBulk((body) => (recipients(body).length > 2 ? { status: 413, error: "payload_too_large" } : undefined));
  expect(await run()).toEqual({ emailed: 7 });
  expect(got()).toEqual([1, 1, 1, 1, 1, 1, 1]);
  expect((await rows()).filter((row) => row.droppedAt)).toEqual([]);
});

test("a split batch whose second half gets a 5xx emails the first half once, gives the rest back, and the next run emails them once", async () => {
  const { emails, got, run, months } = await due(8, { billing: billingFile() });
  fake.invalid.add(emails[6]!);
  onBulk((body) => (recipients(body).length === 4 && recipients(body).includes(emails[6]!) ? { status: 503, error: "inject_unavailable", retryable: true } : undefined));
  expect(await run()).toMatchObject({ emailed: 4, waiting: "the server's sending limits" });
  expect(got()).toEqual([1, 1, 1, 1, 0, 0, 0, 0]);
  expect(await months()).toEqual([{ emails: 4, paid: 0 }]);

  fake.respond = undefined;
  fake.invalid.clear();
  expect(await run()).toEqual({ emailed: 4 });
  expect(got()).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
  expect(await months()).toEqual([{ emails: 8, paid: 0 }]);
});

test("a split batch whose first half gets a 5xx: the half not sent yet is given back with it, and the next run emails everyone once", async () => {
  const { emails, got, run, months, rows } = await due(8, { billing: billingFile() });
  fake.invalid.add(emails[6]!);
  onBulk((body) => (recipients(body).length === 4 && recipients(body).includes(emails[0]!) ? { status: 503, error: "inject_unavailable", retryable: true } : undefined));
  expect(await run()).toMatchObject({ emailed: 0, waiting: "the server's sending limits" });
  expect(got()).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  expect(await rows()).toEqual([]);
  expect(await months()).toEqual([{ emails: 0, paid: 0 }]);

  fake.respond = undefined;
  fake.invalid.clear();
  expect(await run()).toEqual({ emailed: 8 });
  expect(got()).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
  expect(await months()).toEqual([{ emails: 8, paid: 0 }]);
});

test("an answer lost after PostShiba took the call: its rows stay in flight, uncounted and untaken by the release before; past the claims' age a run looks it up and keeps it, emailing nobody twice", async () => {
  const { entryId, got, run, dueAt, sent, rows, age, months } = await due(3, { billing: billingFile() });
  onBulk(() => ({ status: 504, error: "gateway_timeout", accept: true }));
  expect(await run()).toMatchObject({ emailed: 0, inFlight: 3 });
  expect(got()).toEqual([1, 1, 1]);
  expect(await sent()).toBe(0);
  expect(await dueAt()).not.toBeNull();
  fake.respond = undefined;

  await age(11);
  // The release before's claim query takes over only unsent claims this old: never a row in flight.
  expect((await prisma.changelogEmail.updateMany({ where: { entryId, sentAt: null, claimedAt: { lt: new Date(Date.now() - 10 * 60_000) } }, data: { claimedAt: new Date() } })).count).toBe(0);

  expect(await run()).toEqual({ emailed: 0 });
  expect(got()).toEqual([1, 1, 1]);
  expect((await rows()).every((row) => row.acceptedAt)).toBe(true);
  expect(await sent()).toBe(3);
  expect(await dueAt()).toBeNull();
  expect(await months()).toEqual([{ emails: 3, paid: 0 }]);
});

test.each([
  ["no messages", () => ({ messages: "garbled" })],
  ["a message id that isn't one", (body: Record<string, unknown>) => ({ messages: recipients(body).map((to, i) => ({ to, message_id: i === 1 ? 7 : `${i}@postshiba.test` })) })],
])("a call PostShiba took whose answer can't be read (%s) is looked up as a lost one: kept as sent, emailing nobody twice", async (_, answer) => {
  const { got, run, sent, age } = await due(3, { billing: billingFile() });
  onBulk((body) => ({ status: 202, accept: true, body: answer(body) }));
  expect(await run()).toMatchObject({ emailed: 0, inFlight: 3 });
  fake.respond = undefined;
  await age(11);
  expect(await run()).toEqual({ emailed: 0 });
  expect(got()).toEqual([1, 1, 1]);
  expect(await sent()).toBe(3);
});

test("a call that never reached PostShiba, its answer lost (a 504, nothing taken): past the claims' age, the next run finds it not taken and emails them once, charged once", async () => {
  const { got, run, age, months, sent } = await due(3, { billing: billingFile() });
  onBulk(() => ({ status: 504, error: "gateway_timeout" }));
  expect(await run()).toMatchObject({ emailed: 0, inFlight: 3 });
  expect(got()).toEqual([0, 0, 0]);
  fake.respond = undefined;

  await age(11);
  expect(await run()).toEqual({ emailed: 3 });
  expect(got()).toEqual([1, 1, 1]);
  expect(await sent()).toBe(3);
  expect(await months()).toEqual([{ emails: 3, paid: 0 }]);
});

test("a call that can't be looked up stays in flight, and a day after it is kept as sent, so the entry finishes", async () => {
  const { entryId, run, age, dueAt, sent } = await due(2);
  fake.respond = (method, path) =>
    method === "POST" && path === "/emails/bulk" ? { status: 504, error: "gateway_timeout" } : method === "GET" && path === "/emails/bulk" ? { status: 500, error: "internal_error" } : undefined;
  await run();
  await age(11);
  expect(await run()).toMatchObject({ emailed: 0, inFlight: 2 });
  expect(await dueAt()).not.toBeNull();

  await prisma.$executeRaw`UPDATE "changelog_email" SET "sentAt" = "sentAt" - interval '25 hours' WHERE "entryId" = ${entryId}`;
  expect(await run()).toEqual({ emailed: 0 });
  expect(await sent()).toBe(2);
  expect(await dueAt()).toBeNull();
});

/** `count` other bulk calls of the team's, made now. */
const otherCalls = (count: number) =>
  fake.bulk.push(...Array.from({ length: count }, (_, i) => ({ id: `other${i}`, reference: `other-${randomUUID()}`, tenant: "default", total: 1, failed: [], submittedAt: new Date().toISOString() })));

test("a call PostShiba took whose answer was lost, then pushed off its newest 100 bulk sends by the team's later calls: the lookup can't tell, so nobody's emailed twice, and a day after it's kept as sent", async () => {
  const { entryId, got, run, age, dueAt, sent } = await due(3);
  onBulk(() => ({ status: 504, error: "gateway_timeout", accept: true }));
  expect(await run()).toMatchObject({ emailed: 0, inFlight: 3 });
  fake.respond = undefined;
  otherCalls(100);

  await age(11);
  expect(await run()).toMatchObject({ emailed: 0, inFlight: 3 });
  expect(got()).toEqual([1, 1, 1]);
  expect(await dueAt()).not.toBeNull();

  await prisma.$executeRaw`UPDATE "changelog_email" SET "sentAt" = "sentAt" - interval '25 hours' WHERE "entryId" = ${entryId}`;
  expect(await run()).toEqual({ emailed: 0 });
  expect(got()).toEqual([1, 1, 1]);
  expect(await sent()).toBe(3);
  expect(await dueAt()).toBeNull();
});

test("a call never taken, looked up where PostShiba ignores the reference filter: the team's other calls, under 100 and none of them it, show it wasn't taken, and everyone's emailed once", async () => {
  const { got, run, age, sent } = await due(3);
  onBulk(() => ({ status: 504, error: "gateway_timeout" }));
  expect(await run()).toMatchObject({ emailed: 0, inFlight: 3 });
  fake.respond = undefined;
  fake.ignoreReference = true;
  otherCalls(5);

  await age(11);
  expect(await run()).toEqual({ emailed: 3 });
  expect(got()).toEqual([1, 1, 1]);
  expect(await sent()).toBe(3);
});

test("a run that died after writing its reference, before its call took its room in PostShiba's requests a minute: past the claims' age, the next run lets them go without asking (though the team's newest 100 calls are all newer), and emails everyone once, charged once", async () => {
  const { got, run, age, months, sent, rows } = await due(3, { billing: billingFile() });
  // The worker is killed (a deploy) with the call's rows in flight, before its call.
  requesting.hook = () => Promise.reject(new Error("the worker was killed"));
  await expect(run()).rejects.toThrow("the worker was killed");
  requesting.hook = null;
  expect((await rows()).filter((row) => row.reference && row.sentAt && !row.acceptedAt)).toHaveLength(3);
  expect(got()).toEqual([0, 0, 0]);
  otherCalls(100);

  await age(11);
  expect(await run()).toEqual({ emailed: 3 });
  expect(got()).toEqual([1, 1, 1]);
  expect(await sent()).toBe(3);
  expect(await months()).toEqual([{ emails: 3, paid: 0 }]);
});

test("a run waiting for room in PostShiba's requests a minute whose claims look abandoned meanwhile: its rows out of flight while it waits, once room comes it charges none of the claims it lost and makes no call, and the next run emails everyone once, charged once", async () => {
  const { got, run, age, months } = await due(3, { billing: billingFile() });
  // The minute's requests all taken: the call waits for room.
  await prisma.changelogEmailCall.createMany({ data: Array.from({ length: 300 }, () => ({ at: new Date(clock) })) });
  const before = bulkCalls();
  const { wait } = CHANGELOG_RUN;
  // Its renewals failing meanwhile, its claims age past a claim's age, and the safety net runs.
  CHANGELOG_RUN.wait = async (ms: number) => {
    CHANGELOG_RUN.wait = wait;
    await age(11);
    await jobs.handlers.resubmitChangelogEmails({}, log);
    clock += ms;
  };
  expect(await run()).toEqual({ emailed: 0, left: 3 });
  expect(bulkCalls() - before).toBe(0);

  expect(await run()).toEqual({ emailed: 3 });
  expect(got()).toEqual([1, 1, 1]);
  expect(await months()).toEqual([{ emails: 3, paid: 0 }]);
});

test("a call PostShiba took whose answer was lost, missed by its reference filter though its list has it: kept as sent, emailing nobody twice", async () => {
  const { got, run, age, sent } = await due(3);
  onBulk(() => ({ status: 504, error: "gateway_timeout", accept: true }));
  expect(await run()).toMatchObject({ emailed: 0, inFlight: 3 });
  fake.respond = undefined;
  fake.missReference = true;

  await age(11);
  expect(await run()).toEqual({ emailed: 0 });
  expect(got()).toEqual([1, 1, 1]);
  expect(await sent()).toBe(3);
});

test("a lookup's requests count against PostShiba's requests a minute less the share: the lookup takes the minute's last two, and the call sent again waits for the next minute, everyone emailed once", async () => {
  // 29 requests a minute (as in the test above for many small calls).
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { postshiba: { otherMailShare: 0.9 } } }));
  fake.cluster = { emails_per_hour: 400_000, emails_per_day: 2_400_000 };
  const { got, run, age } = await due(3);
  onBulk(() => ({ status: 504, error: "gateway_timeout" }));
  expect(await run()).toMatchObject({ emailed: 0, inFlight: 3 });
  const started = clock;
  // With that call, 27 of the minute's 29.
  await prisma.changelogEmailCall.createMany({ data: Array.from({ length: 26 }, () => ({ at: new Date(started) })) });
  const at: number[] = [];
  onBulk(() => {
    at.push(clock - started);
  });

  await age(11);
  expect(await run()).toEqual({ emailed: 3 });
  expect(at).toEqual([60_000]);
  expect(got()).toEqual([1, 1, 1]);
});

test("two calls in flight looked up in one pass read PostShiba's unfiltered list once: three requests, each counted in the requests a minute, and everyone emailed once", async () => {
  const { got, run, age } = await due(4);
  Object.assign(CHANGELOG_RUN, { batch: 2 });
  // Each run's call loses its answer, nothing taken: two calls in flight.
  onBulk(() => ({ status: 504, error: "gateway_timeout" }));
  expect(await run()).toMatchObject({ emailed: 0, left: 2 });
  expect(await run()).toMatchObject({ emailed: 0, inFlight: 4 });
  fake.respond = undefined;
  const started = clock;
  const lookups = () => prisma.changelogEmailCall.count({ where: { reference: null, at: { gte: new Date(started) } } });
  const gets = () => fake.calls.filter((c) => c === "GET /emails/bulk").length;
  const before = gets();

  await age(11);
  Object.assign(CHANGELOG_RUN, { batch: defaults.batch });
  expect(await run()).toEqual({ emailed: 4 });
  // Each call's filtered request, and the list once.
  expect(gets() - before).toBe(3);
  expect(await lookups()).toBe(3);
  expect(got()).toEqual([1, 1, 1, 1]);
});

/** PostShiba's `dropped` event for a copy, signed, posted to the events webhook: its event id. */
async function drop(copy: { uniqueArgs: Record<string, string>; to: string[] }, id: string = randomUUID()) {
  const at = Math.floor(Date.now() / 1000);
  const { body, headers } = fake.webhook([{ event: "dropped", email: copy.to[0], reason: "Bounced Address", sg_event_id: id, timestamp: at, unique_args: copy.uniqueArgs }], { at });
  expect((await events(new Request("http://localhost/api/email/events", { method: "POST", body, headers }))).status).toBe(200);
  return id;
}

test("a copy PostShiba drops is marked dropped by its unique args, once: arriving before the run records the call it still gives the email back, a redelivery gives nothing more, and the editor and the next run leave it out", async () => {
  const { emails, got, run, dueAgain, sent, rows, months, age, copyTo } = await due(3, { billing: billingFile() });
  // The answer lost, so the call isn't recorded as taken when the drop comes.
  onBulk(() => ({ status: 504, error: "gateway_timeout", accept: true }));
  await run();
  fake.respond = undefined;
  const event = await drop(copyTo(emails[1]!));
  expect(await months()).toEqual([{ emails: 2, paid: 0 }]);
  // The lookup, then, keeps the call as sent: the drop stands, and nothing more is given back.
  await age(11);
  await run();
  await drop(copyTo(emails[1]!), event);
  expect(await months()).toEqual([{ emails: 2, paid: 0 }]);
  expect(await sent()).toBe(2);
  expect((await rows()).filter((row) => row.droppedAt).map((row) => row.dropReason)).toEqual(["Bounced Address"]);

  await dueAgain();
  expect(await run()).toEqual({ emailed: 0 });
  expect(got()).toEqual([1, 1, 1]);
});

test("a paid copy dropped after the month turned is refunded against the month it was charged in; with two entries' copies, only that entry's is", async () => {
  const MID_MONTH = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 15, 12));
  vi.useFakeTimers({ toFake: ["Date"], now: MID_MONTH });
  vi.stubEnv("TUTI_CONFIG", creditsOn());
  // Pro includes no emails: each is paid with credits.
  const billing = billingFile((_, { free, pro }) => {
    free.limits.emailsPerMonth = 0;
    pro.limits.emailsPerMonth = 0;
  });
  const first = await due(2, { billing });
  await jobs.grantCredits(first.project.id, "TOPUP", 10, {});
  expect(await first.run()).toEqual({ emailed: 2 });
  // A second entry to the same subscribers.
  const second = await prisma.changelogEntry.create({
    data: { projectId: first.project.id, number: 99, slug: "second", title: "Second", body: "", publishedAt: new Date(), subscribersEmailedAt: new Date(), subscribersEmailDueAt: new Date() },
  });
  expect(await changelogEmailed({ entryId: second.id }, log)).toEqual({ emailed: 2 });
  const balance = async () => (await jobs.creditBalance(first.project.id)).balance;
  const charged = await balance();
  expect(await first.byMonth()).toEqual([{ emails: 0, paid: 4 }]);

  vi.setSystemTime(new Date(Date.UTC(MID_MONTH.getUTCFullYear(), MID_MONTH.getUTCMonth() + 1, 2)));
  await drop(first.copyTo(first.emails[0]!));
  expect(await first.byMonth()).toEqual([{ emails: 0, paid: 3 }]);
  expect(await balance()).toBeCloseTo(charged + 0.2);
  const rows = await prisma.changelogEmail.findMany({ where: { subscriberId: first.subscribers[0]!.id }, orderBy: { entryId: "asc" } });
  expect(rows.map((row) => [row.entryId, !!row.droppedAt])).toEqual(expect.arrayContaining([[first.entryId, true], [second.id, false]]));
});

test("a new project with 5 left of its daily cap: 5 emailed and charged, nothing claimed left over, the entry due when the cap resets", async () => {
  // One time throughout, mid-day, so the seeded day, the project's age and the charges' day can't come apart.
  const now = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 15, 12));
  vi.useFakeTimers({ toFake: ["Date"], now });
  const { project, got, run, dueAt, rows, months } = await due(10, { billing: billingFile() });
  await prisma.project.update({ where: { id: project.id }, data: { createdAt: now } });
  await prisma.projectEmailDay.create({ data: { projectId: project.id, day: new Date(now.toISOString().slice(0, 10)), claimed: jobs.NEW_PROJECT_EMAILS_PER_DAY - 5 } });
  expect(await run()).toMatchObject({ emailed: 5, waiting: expect.stringContaining("daily cap") });
  expect(got().filter((n) => n === 1)).toHaveLength(5);
  expect((await rows()).filter((row) => !row.sentAt)).toEqual([]);
  expect(await months()).toEqual([{ emails: 5, paid: 0 }]);
  expect((await dueAt())!.getTime()).toBeGreaterThan(now.getTime());
});

test("drops' refunds against a licensed project's charges, its license's month granted at once: all finish, each credit taken and given back once", async () => {
  const billing = billingFile((_, { free, pro }) => {
    free.limits.emailsPerMonth = 1;
    pro.limits.emailsPerMonth = 100;
    pro.monthlyCredits = 0;
  });
  const first = await due(10, { billing });
  const owner = await prisma.teamMember.findFirstOrThrow({ where: { projectId: first.project.id }, select: { userId: true } });
  const license = await prisma.planLicense.create({
    data: { source: "tuti", externalKey: `tuti-${first.project.id}`, plan: "pro", userId: owner.userId, projectId: first.project.id, claimedAt: new Date(), assignedAt: new Date() },
  });
  await jobs.grantLicenseCredits(license.id);
  expect(await first.run()).toEqual({ emailed: 10 });
  const second = await prisma.changelogEntry.create({
    data: { projectId: first.project.id, number: 99, slug: "second", title: "Second", body: "", publishedAt: new Date(), subscribersEmailedAt: new Date(), subscribersEmailDueAt: new Date() },
  });
  const [sent] = await Promise.all([
    changelogEmailed({ entryId: second.id }, log),
    ...first.emails.map((email) => drop(first.copyTo(email))),
    jobs.grantLicenseCredits(license.id),
  ]);
  expect(sent).toEqual({ emailed: 10 });
  expect(await jobs.emailsThisMonth(first.project.id)).toMatchObject({ emails: 10, left: 90 });
});

test("a run held longer than a claim's age before its next call renews its claims meanwhile: another run takes none of them, and each subscriber is emailed once", async () => {
  // 29 requests a minute (as below), all of this minute's just made by other entries: the call waits for the next.
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { postshiba: { otherMailShare: 0.9 } } }));
  fake.cluster = { emails_per_hour: 400_000, emails_per_day: 2_400_000 };
  const { entryId, got, run } = await due(2);
  await prisma.changelogEmailCall.createMany({ data: Array.from({ length: 29 }, () => ({ at: new Date(clock) })) });
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  let other: Awaited<ReturnType<typeof changelogEmailed>> | null = null;
  Object.assign(CHANGELOG_RUN, {
    ms: 60 * 60_000,
    // The wait lasts past a claim's age (10 minutes), and another run starts during it (the safety net's).
    wait: async (ms: number) => {
      await vi.advanceTimersByTimeAsync(11 * 60_000);
      clock += ms;
      other ??= await changelogEmailed({ entryId }, log);
    },
  });
  expect(await run()).toEqual({ emailed: 2 });
  expect(other).toMatchObject({ emailed: 0 });
  expect(got()).toEqual([1, 1]);
});

test("a list past PostShiba's requests a minute goes in one call: a bulk call is one request, its copies counted against the cluster's caps", async () => {
  // Most of every window left for other mail: 30 requests a minute, 400 copies an hour.
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { postshiba: { otherMailShare: 0.9 } } }));
  const { got, run } = await due(40);
  const before = bulkCalls();
  expect(await run()).toEqual({ emailed: 40 });
  expect(bulkCalls() - before).toBe(1);
  expect(fake.bulk.at(-1)!.total).toBe(40);
  expect(got().every((n) => n === 1)).toBe(true);
});

test("many small calls in one minute keep to PostShiba's requests a minute less the share, a call one request: those past it wait for the next minute, everyone emailed once", async () => {
  // Most of every window left for other mail: 29 requests a minute (300 × 0.1, rounded down in floating point), room
  // enough for the copies.
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { postshiba: { otherMailShare: 0.9 } } }));
  fake.cluster = { emails_per_hour: 400_000, emails_per_day: 2_400_000 };
  const entries = [];
  for (let i = 0; i < 5; i++) {
    entries.push(await due(1));
  }
  const started = clock;
  // Other entries' calls just made: 26 of the minute's 29.
  await prisma.changelogEmailCall.createMany({ data: Array.from({ length: 26 }, () => ({ at: new Date(started) })) });
  const at: number[] = [];
  onBulk(() => {
    at.push(clock - started);
  });
  for (const entry of entries) {
    expect(await entry.run()).toEqual({ emailed: 1 });
  }
  expect(at).toEqual([0, 0, 0, 60_000, 60_000]);
  expect(entries.map((entry) => entry.got())).toEqual([[1], [1], [1], [1], [1]]);
});

test("the release before's changelog emails sent one at a time in the minute count against PostShiba's requests a minute too, one request each: the calls past it wait for the next minute, everyone emailed once", async () => {
  // 29 requests a minute, as above.
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { postshiba: { otherMailShare: 0.9 } } }));
  fake.cluster = { emails_per_hour: 400_000, emails_per_day: 2_400_000 };
  const other = await due(20);
  const entries = [];
  for (let i = 0; i < 5; i++) {
    entries.push(await due(1));
  }
  const started = clock;
  // Just made: 6 bulk calls, and 20 emails the release before sent through `POST /emails` (no reference): 26 of the 29.
  await prisma.changelogEmailCall.createMany({ data: Array.from({ length: 6 }, () => ({ at: new Date(started) })) });
  await prisma.changelogEmail.createMany({ data: other.subscribers.map(({ id }) => ({ entryId: other.entryId, subscriberId: id, slotAt: new Date(started), sentAt: new Date(started) })) });
  const at: number[] = [];
  onBulk(() => {
    at.push(clock - started);
  });
  for (const entry of entries) {
    expect(await entry.run()).toEqual({ emailed: 1 });
  }
  expect(at).toEqual([0, 0, 0, 60_000, 60_000]);
  expect(entries.map((entry) => entry.got())).toEqual([[1], [1], [1], [1], [1]]);
});

test("another entry's batch slotted but not yet charged counts as no requests: a second entry's call goes out at once, everyone emailed once", async () => {
  // 29 requests a minute, as above; the first entry's 40 copies, slotted before their charges, are past it.
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { postshiba: { otherMailShare: 0.9 } } }));
  fake.cluster = { emails_per_hour: 400_000, emails_per_day: 2_400_000 };
  const first = await due(40);
  const second = await due(1);
  const started = clock;
  const at: number[] = [];
  onBulk(() => {
    at.push(clock - started);
  });
  let during: Awaited<ReturnType<typeof changelogEmailed>> | null = null;
  // As the first entry's first charge starts (its whole batch slotted, none charged), the second entry's run.
  charging.hook = async () => {
    charging.hook = null;
    during = await second.run();
  };
  expect(await first.run()).toEqual({ emailed: 40 });
  expect(during).toEqual({ emailed: 1 });
  expect(at).toEqual([0, 0]);
  expect([...first.got(), ...second.got()].every((n) => n === 1)).toBe(true);
});

test("a full requests minute whose room comes back past the run's time: no call made, the rows let go and their charges given back, the next run goes on and emails everyone once", async () => {
  // 29 requests a minute, all just taken; the run's 30 seconds end before the minute's room comes back.
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { postshiba: { otherMailShare: 0.9 } } }));
  fake.cluster = { emails_per_hour: 400_000, emails_per_day: 2_400_000 };
  const { project, got, run, dueAt, rows, months } = await due(3, { billing: billingFile() });
  await prisma.changelogEmailCall.createMany({ data: Array.from({ length: 29 }, () => ({ at: new Date(clock) })) });
  const before = bulkCalls();
  const month = await jobs.emailsThisMonth(project.id);
  Object.assign(CHANGELOG_RUN, { ms: 30_000 });
  expect(await run()).toEqual({ emailed: 0, failed: 0, more: true });
  expect(bulkCalls() - before).toBe(0);
  expect(await rows()).toEqual([]);
  expect(await jobs.emailsThisMonth(project.id)).toEqual(month);
  expect(await dueAt()).not.toBeNull();

  Object.assign(CHANGELOG_RUN, { ms: defaults.ms });
  clock += 60_000;
  expect(await run()).toEqual({ emailed: 3 });
  expect(bulkCalls() - before).toBe(1);
  expect(got()).toEqual([1, 1, 1]);
  expect(await months()).toEqual([{ emails: 3, paid: 0 }]);
});

test("a call PostShiba refuses with a short Retry-After is sent again after it: everyone emailed once and charged once", async () => {
  const { got, run, months } = await due(3, { billing: billingFile() });
  const started = clock;
  let refused = 0;
  onBulk(() => (refused++ === 0 ? { status: 429, error: "rate_limited", retryAfter: 5 } : undefined));
  expect(await run()).toEqual({ emailed: 3 });
  expect(clock - started).toBeGreaterThanOrEqual(5_000);
  expect(got()).toEqual([1, 1, 1]);
  expect(await months()).toEqual([{ emails: 3, paid: 0 }]);
});

test("a split half refused with a short Retry-After: the whole call's rows wait and go again, the refused address alone dropped, everyone else emailed once and charged once", async () => {
  const { emails, got, run, months } = await due(8, { billing: billingFile() });
  fake.invalid.add(emails[6]!);
  let refused = 0;
  // The first half, once split off, is refused once with a wait.
  onBulk((body) => (recipients(body).length === 4 && recipients(body).includes(emails[0]!) && refused++ === 0 ? { status: 429, error: "rate_limited", retryAfter: 5 } : undefined));
  expect(await run()).toEqual({ emailed: 7 });
  expect(got()).toEqual([1, 1, 1, 1, 1, 1, 0, 1]);
  expect(await months()).toEqual([{ emails: 7, paid: 0 }]);
});

test.each([
  { wait: "PostShiba's Retry-After", change: "the entry is unpublished" },
  { wait: "PostShiba's Retry-After", change: "a subscriber is removed" },
  { wait: "room in PostShiba's requests a minute", change: "the entry is unpublished" },
  { wait: "room in PostShiba's requests a minute", change: "a subscriber is removed" },
] as const)("a call waiting for $wait while $change: each row read again as it's charged after the wait, so nobody it's no longer for is emailed or charged", async ({ wait, change }) => {
  const { emails, got, run, months, dueAt, rows, unpublish, unsubscribe } = await due(3, { billing: billingFile() });
  if (wait === "PostShiba's Retry-After") {
    let refused = 0;
    onBulk(() => (refused++ === 0 ? { status: 429, error: "rate_limited", retryAfter: 5 } : undefined));
  } else {
    await prisma.changelogEmailCall.createMany({ data: Array.from({ length: 300 }, () => ({ at: new Date(clock) })) });
  }
  const waited = CHANGELOG_RUN.wait;
  CHANGELOG_RUN.wait = async (ms: number) => {
    CHANGELOG_RUN.wait = waited;
    await (change === "the entry is unpublished" ? unpublish() : unsubscribe(emails[1]!));
    await waited(ms);
  };
  if (change === "the entry is unpublished") {
    expect(await run()).toEqual({ emailed: 0, waiting: "the entry was unpublished" });
    expect(got()).toEqual([0, 0, 0]);
    expect(await months()).toEqual([{ emails: 0, paid: 0 }]);
    expect(await rows()).toEqual([]);
    // Still due, as one at a time leaves it: published again, they go.
    expect(await dueAt()).not.toBeNull();
  } else {
    expect(await run()).toEqual({ emailed: 2 });
    expect(got()).toEqual([1, 0, 1]);
    expect(await months()).toEqual([{ emails: 2, paid: 0 }]);
    expect(await dueAt()).toBeNull();
  }
});

test("an entry unpublished while its batch is charged, after the first row's charge: no call made, nobody emailed or charged, and the entry still due", async () => {
  const { got, run, months, dueAt, rows, unpublish } = await due(3, { billing: billingFile() });
  const before = bulkCalls();
  let charges = 0;
  // As the second row's charge starts, the first's done.
  charging.hook = async () => {
    if (++charges === 2) {
      charging.hook = null;
      await unpublish();
    }
  };
  expect(await run()).toEqual({ emailed: 0, waiting: "the entry was unpublished" });
  expect(bulkCalls() - before).toBe(0);
  expect(got()).toEqual([0, 0, 0]);
  expect(await months()).toEqual([{ emails: 0, paid: 0 }]);
  expect(await rows()).toEqual([]);
  // Still due, as one at a time leaves it: published again, they go.
  expect(await dueAt()).not.toBeNull();
});

test("a run whose call's rows the safety net takes back as it takes its room in PostShiba's requests a minute (its claims looked abandoned): it makes no call, and the next run emails everyone once, charged once", async () => {
  const { got, run, age, months } = await due(3, { billing: billingFile() });
  const before = bulkCalls();
  // Its rows charged and in flight, its renewals failing meanwhile: its claims age past a claim's age, and the safety
  // net's lookup finds the call never made and moves its rows off its reference.
  requesting.hook = async () => {
    requesting.hook = null;
    await age(11);
    await jobs.handlers.resubmitChangelogEmails({}, log);
  };
  expect(await run()).toMatchObject({ emailed: 0 });
  expect(bulkCalls() - before).toBe(0);
  expect(got()).toEqual([0, 0, 0]);

  expect(await run()).toEqual({ emailed: 3 });
  expect(got()).toEqual([1, 1, 1]);
  expect(await months()).toEqual([{ emails: 3, paid: 0 }]);
});

test("a call left in flight whose entry isn't due any more (a resume cleared it) is looked up by the safety net: not taken, its rows let go and their charges given back, and the entry left as the resume left it", async () => {
  const { project, entryId, run, age, rows, months, dueAt } = await due(3, { billing: billingFile() });
  onBulk(() => ({ status: 504, error: "gateway_timeout" }));
  expect(await run()).toMatchObject({ inFlight: 3 });
  fake.respond = undefined;
  // As a resume leaves it (email-pause.ts): what the pause held is dropped.
  await prisma.project.update({ where: { id: project.id }, data: { emailResumedAt: new Date() } });
  await prisma.changelogEntry.update({ where: { id: entryId }, data: { subscribersEmailDueAt: null } });
  await age(11);
  await jobs.handlers.resubmitChangelogEmails({}, log);
  expect(await rows()).toEqual([]);
  expect(await months()).toEqual([{ emails: 0, paid: 0 }]);
  expect(await dueAt()).toBeNull();
});

test("a call never taken whose entry the release before finished meanwhile (it counts rows in flight as sent): the safety net's lookup makes it due again, and the next run emails everyone once", async () => {
  const { entryId, run, age, got, dueAt, months } = await due(3, { billing: billingFile() });
  onBulk(() => ({ status: 504, error: "gateway_timeout" }));
  expect(await run()).toMatchObject({ inFlight: 3 });
  expect(got()).toEqual([0, 0, 0]);
  fake.respond = undefined;
  // The release before's run: every row has its sentAt, so nobody's left and it clears the due time.
  await prisma.changelogEntry.update({ where: { id: entryId }, data: { subscribersEmailDueAt: null } });
  await age(11);
  await jobs.handlers.resubmitChangelogEmails({}, log);
  expect(await dueAt()).not.toBeNull();
  expect(await run()).toEqual({ emailed: 3 });
  expect(got()).toEqual([1, 1, 1]);
  expect(await months()).toEqual([{ emails: 3, paid: 0 }]);
});

test("a subscriber another run takes over between this run's slots and their charge (its renewal finds the claim gone) is neither charged nor emailed by this run", async () => {
  const { entryId, subscribers, got, run, rows, months } = await due(2, { billing: billingFile() });
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const [, taken] = subscribers;
  const takenAt = new Date(Date.now() - 60_000);
  // As the first row's charge starts: the release before takes over the second's claim, and the run's renewal comes
  // due (it runs once this charge is done, before the next).
  charging.hook = async () => {
    charging.hook = null;
    await prisma.changelogEmail.update({ where: { entryId_subscriberId: { entryId, subscriberId: taken!.id } }, data: { claimedAt: takenAt } });
    await vi.advanceTimersByTimeAsync(60_000);
  };
  expect(await run()).toMatchObject({ emailed: 1 });
  expect(got()).toEqual([1, 0]);
  expect((await rows()).find((row) => row.subscriberId === taken!.id)).toMatchObject({ claimedAt: takenAt, reference: null, sentAt: null, chargeMonth: null });
  expect(await months()).toEqual([{ emails: 1, paid: 0 }]);
});
