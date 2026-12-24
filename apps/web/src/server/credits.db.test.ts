import { prisma } from "@tuti/db";
import { aiFor, aiPausedRead, creditBalance, emailIfCreditsLow, grantCredits, OutOfCredits } from "@tuti/jobs";
import { type AiUsage, log } from "@tuti/shared";
import { configFile, creditsOn } from "@tuti/testkit";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { getCredits } from "@/server/operations/credits";
import { getUsage } from "@/server/operations/usage";
import { call } from "@/test/call";
import { addMember, createProject, signUp, type TestUser } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";

/** Credits (docs/plan.md, AI usage per project): what each answered request is charged, from which grants, and the balance. */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  vi.stubEnv("TUTI_CONFIG", creditsOn());
  owner = await signUp("Owner");
  project = await createProject(owner);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const as = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const chat = (cost: number | null): AiUsage => ({ kind: "chat", model: "acme/writer", inputTokens: 100, outputTokens: 10, cost });
/** A request the provider answered, for `projectId`'s AI answers, as a feature's meter records it. */
const answered = async (cost: number | null, projectId = project.id) => (await aiFor(projectId, "answers")).meter(chat(cost));
const balance = async () => (await creditBalance(project.id)).balance;
// Longest-lasting first: with Date faked, grants made one after another share a createdAt.
const left = async () =>
  (await prisma.creditGrant.findMany({ where: { projectId: project.id }, orderBy: { expiresAt: { sort: "desc", nulls: "first" } }, select: { note: true, remaining: true } })).map(
    (grant) => `${grant.note} ${grant.remaining.toNumber()}`,
  );

test("off unless credits.enabled: requests are recorded without credits, and usage is in dollars", async () => {
  // Usage is by the calendar month: asked for in the month of the request, whenever this runs.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-20T10:00:00Z") });
  vi.stubEnv("TUTI_CONFIG", configFile({ credits: { free: 100 } }));
  await answered(0.01);
  expect(await prisma.aiUsage.findMany({ where: { projectId: project.id }, select: { credits: true } })).toEqual([{ credits: null }]);
  expect(await call(getCredits, as(), {})).toEqual({ enabled: false, balance: 0, grants: [] });
  expect(await prisma.creditGrant.count({ where: { projectId: project.id } })).toBe(0);
  const [month] = (await call(getUsage, as(), { months: 1 })).months;
  expect(month).toMatchObject({ cost: 0.01 });
  expect(month).not.toHaveProperty("credits");
});

test("each request is charged its cost at the usage rate; the team's usage is in credits, not dollars", async () => {
  // Both requests in one calendar month, as above.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-20T10:00:00Z") });
  await grantCredits(project.id, "MANUAL", 10, { days: null });
  await answered(0.01);
  // The default: 100 credits per dollar.
  expect(await balance()).toBeCloseTo(9, 6);
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perUsageDollar: 200 }));
  vi.setSystemTime(Date.now() + 1000);
  await answered(0.01);
  expect(await balance()).toBeCloseTo(7, 6);
  // Charged at the rate of the time: changing it later doesn't rewrite what was charged.
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perUsageDollar: 50 }));
  const charged = await prisma.aiUsage.findMany({ where: { projectId: project.id }, orderBy: { createdAt: "asc" }, select: { credits: true } });
  expect(charged.map((row) => row.credits?.toNumber())).toEqual([1, 2]);
  const [month] = (await call(getUsage, as(), { months: 1 })).months;
  expect(month).toMatchObject({ requests: 2, credits: 3, features: [{ feature: "answers", credits: 3 }] });
  expect(month).not.toHaveProperty("cost");
  expect(month!.features[0]).not.toHaveProperty("cost");
});

test("a request with no price is charged nothing, and stays flagged by its missing cost with its model", async () => {
  await grantCredits(project.id, "MANUAL", 10, { days: null });
  await answered(null);
  expect(await balance()).toBe(10);
  expect(await prisma.aiUsage.findFirst({ where: { projectId: project.id }, select: { cost: true, model: true } })).toEqual({ cost: null, model: "acme/writer" });
});

test("credits that expire soonest are spent first, those for good last; expired ones don't count", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await grantCredits(project.id, "MANUAL", 5, { days: null, note: "for good" });
  await grantCredits(project.id, "TOPUP", 5, { days: 365, note: "a year" });
  await grantCredits(project.id, "PLAN", 5, { days: 30, note: "a month" });
  await grantCredits(project.id, "MANUAL", 5, { days: 1, note: "a day" });
  // 7 credits: the day's 5, then 2 of the month's.
  await answered(0.07);
  expect(await left()).toEqual(["for good 5", "a year 5", "a month 3", "a day 0"]);
  // After a month the month's 3 are gone; the year's go next.
  vi.setSystemTime(Date.now() + 31 * 86_400_000);
  expect(await balance()).toBe(10);
  await answered(0.06);
  expect(await left()).toEqual(["for good 4", "a year 0", "a month 3", "a day 0"]);
  expect((await call(getCredits, as(), {})).grants).toEqual([expect.objectContaining({ source: "MANUAL", credits: 5, remaining: 4, expiresAt: null })]);
});

test("a request past the last credit leaves a debt, which the next credits pay first", async () => {
  await grantCredits(project.id, "MANUAL", 1, { days: null, note: "first" });
  await answered(0.03);
  expect(await balance()).toBe(-2);
  await grantCredits(project.id, "TOPUP", 10, { days: 365, note: "top-up" });
  expect(await balance()).toBe(8);
  await answered(0.01);
  expect(await left()).toEqual(["first 0", "top-up 7"]);
  expect(await balance()).toBe(7);
});

test("a charge that fails doesn't fail the feature, and the error log has what to charge by hand", async () => {
  await grantCredits(project.id, "MANUAL", 10, { days: null });
  vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("database blip"));
  const logged = vi.spyOn(log, "error").mockImplementation(() => {});
  await expect(answered(0.01)).resolves.toBeUndefined();
  expect(logged).toHaveBeenCalledWith(
    "Recording AI usage failed",
    expect.objectContaining({ projectId: project.id, feature: "answers", model: "acme/writer", inputTokens: 100, outputTokens: 10, cost: 0.01, credits: 1 }),
  );
  vi.restoreAllMocks();
  expect(await balance()).toBe(10);
});

test("requests charged at once all count", async () => {
  await grantCredits(project.id, "MANUAL", 100, { days: null });
  await Promise.all(Array.from({ length: 20 }, () => answered(0.01)));
  expect(await balance()).toBeCloseTo(80, 6);
});

/** Who got the project's email with `subject`, once per email sent. */
const emailed = (subject: string) =>
  mailbox.emails
    .filter((email) => email.subject === `${project.name} ${subject}`)
    .flatMap((email) => email.to)
    .sort();

test("credits of another kind (email) aren't AI credits: not in the balance, not spent by AI, and no new low-credits email", async () => {
  await grantCredits(project.id, "MANUAL", 1, { days: null, note: "ai" });
  await prisma.project.update({ where: { id: project.id }, data: { aiCreditsOutEmailedAt: new Date() } });
  await prisma.creditGrant.create({ data: { projectId: project.id, kind: "EMAIL", source: "MANUAL", credits: 50, remaining: 50, note: "email" } });
  expect(await balance()).toBe(1);
  await answered(0.03);
  expect(await balance()).toBe(-2);
  expect((await left()).sort()).toEqual(["ai 0", "email 50"]);
  expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { aiCreditsOutEmailedAt: true } })).aiCreditsOutEmailedAt).not.toBeNull();
});

test("owners and admins with verified addresses are emailed once when credits run low, once when they're out, and again after a grant", async () => {
  vi.stubEnv("TUTI_CONFIG", creditsOn({ low: 50 }));
  const [admin, member, unverified] = await Promise.all([addMember(project.id, "ADMIN"), addMember(project.id, "MEMBER"), addMember(project.id, "ADMIN")]);
  await prisma.user.updateMany({ where: { id: { in: [owner.id, admin.id, member.id] } }, data: { emailVerified: true } });
  await prisma.user.update({ where: { id: unverified.id }, data: { emailVerified: false } });
  const told = [owner.email, admin.email].sort();
  await grantCredits(project.id, "MANUAL", 100, { days: null });

  await answered(0.4);
  expect(emailed("is running low on credits")).toEqual([]);
  await answered(0.2);
  expect(emailed("is running low on credits")).toEqual(told);
  const email = mailbox.emails.find((sent) => sent.to.includes(owner.email) && sent.subject.endsWith("is running low on credits"))!;
  expect(email.text).toContain(`${project.name} has 40 credits left.`);
  expect(email.text).toContain(`http://tuti.localhost:3100/app/${project.slug}/settings/billing`);
  await answered(0.1);
  expect(emailed("is running low on credits")).toEqual(told);

  // Two charges at once take it past 0: one email each.
  await Promise.all([answered(0.2), answered(0.2)]);
  expect(emailed("is out of credits")).toEqual(told);
  await expect(aiFor(project.id, "answers")).rejects.toThrow(OutOfCredits);
  expect(emailed("is out of credits")).toEqual(told);
  // Not members, nor an admin whose address isn't verified.
  expect(mailbox.emails.some((sent) => sent.subject.startsWith(project.name) && (sent.to.includes(member.email) || sent.to.includes(unverified.email)))).toBe(false);

  // More credits, still under 50 once the debt is paid: they hear again.
  await grantCredits(project.id, "MANUAL", 30, { days: null });
  await answered(0.01);
  expect(emailed("is running low on credits")).toEqual([...told, ...told].sort());
});

test("credits that expire stop the AI with an email, though nothing was charged", async () => {
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: true } });
  vi.useFakeTimers({ toFake: ["Date"] });
  await grantCredits(project.id, "MANUAL", 500, { days: 1 });
  await answered(0.01);
  expect(emailed("is out of credits")).toEqual([]);
  vi.setSystemTime(Date.now() + 2 * 86_400_000);
  await expect(aiFor(project.id, "answers")).rejects.toThrow(OutOfCredits);
  expect(emailed("is out of credits")).toEqual([owner.email]);
});

test("a grant made while the email is claimed counts: no email about the old balance, and the new credits running low still email", async () => {
  vi.stubEnv("TUTI_CONFIG", creditsOn({ low: 50 }));
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: true } });
  await grantCredits(project.id, "MANUAL", 10, { days: null });
  // A grant, not yet committed (its trigger holds the project's row), while the email is being claimed.
  let commit = () => {};
  let granted = () => {};
  const inserted = new Promise<void>((resolve) => (granted = resolve));
  const granting = prisma.$transaction(
    async (tx) => {
      await grantCredits(project.id, "MANUAL", 1000, { days: null }, tx);
      granted();
      await new Promise<void>((resolve) => (commit = resolve));
    },
    { timeout: 20_000 },
  );
  await inserted;
  const emailing = emailIfCreditsLow(project.id);
  // Only once it waits for the project's lock, so the grant really lands in between.
  await vi.waitFor(
    async () => {
      const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%FROM project%FOR UPDATE%'`;
      expect(waiting).toBeGreaterThan(0);
    },
    { timeout: 10_000, interval: 25 },
  );
  commit();
  await Promise.all([granting, emailing]);
  expect(emailed("is running low on credits")).toEqual([]);

  await answered(9.7);
  expect(emailed("is running low on credits")).toEqual([owner.email]);
});

test("credits.low 0: a balance of exactly 0 is out", async () => {
  vi.stubEnv("TUTI_CONFIG", creditsOn({ low: 0 }));
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: true } });
  await grantCredits(project.id, "MANUAL", 10, { days: null });
  await answered(0.1);
  expect(await balance()).toBe(0);
  expect(emailed("is out of credits")).toEqual([owner.email]);
});

test("with nobody to email (no verified owner or admin yet), nothing is claimed: once someone is, the next charge emails them", async () => {
  vi.stubEnv("TUTI_CONFIG", creditsOn({ low: 50 }));
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: false } });
  await grantCredits(project.id, "MANUAL", 40, { days: null });
  await answered(0.01);
  expect(await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { aiCreditsLowEmailedAt: true } })).toEqual({ aiCreditsLowEmailedAt: null });
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: true } });
  await answered(0.01);
  expect(emailed("is running low on credits")).toEqual([owner.email]);
});

test("credits.low 0 emails only once credits are out", async () => {
  vi.stubEnv("TUTI_CONFIG", creditsOn({ low: 0 }));
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: true } });
  await grantCredits(project.id, "MANUAL", 10, { days: null });
  await answered(0.09);
  expect(emailed("is running low on credits")).toEqual([]);
  await answered(0.01);
  expect(emailed("is out of credits")).toEqual([owner.email]);
});

test("every project gets credits.free once, lasting like a top-up, however many look at once", async () => {
  vi.stubEnv("TUTI_CONFIG", creditsOn({ free: 50, topupExpiryDays: 30 }));
  const results = await Promise.all([creditBalance(project.id), creditBalance(project.id), call(getCredits, as(), {})]);
  expect(results.map((result) => result.balance)).toEqual([50, 50, 50]);
  const grants = await prisma.creditGrant.findMany({ where: { projectId: project.id } });
  expect(grants).toHaveLength(1);
  expect(grants[0]).toMatchObject({ source: "FREE" });
  expect(grants[0]!.expiresAt!.getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000);
  // Spent, they're not given again.
  await answered(0.5);
  expect(await balance()).toBe(0);
  // Another project gets its own.
  const other = await createProject(owner);
  expect((await creditBalance(other.id)).balance).toBe(50);
});

test("a read gives no free credits, and a project not given them yet isn't paused", async () => {
  vi.stubEnv("TUTI_CONFIG", creditsOn({ free: 50 }));
  expect(await aiPausedRead(project.id)).toBe(false);
  expect(await prisma.creditGrant.count({ where: { projectId: project.id } })).toBe(0);
  // Given and spent: paused.
  await creditBalance(project.id);
  await answered(0.5);
  expect(await aiPausedRead(project.id)).toBe(true);
});

test("a project's credits go with it", async () => {
  await grantCredits(project.id, "MANUAL", 10, { days: null });
  await prisma.project.delete({ where: { id: project.id } });
  expect(await prisma.creditGrant.count({ where: { projectId: project.id } })).toBe(0);
});
