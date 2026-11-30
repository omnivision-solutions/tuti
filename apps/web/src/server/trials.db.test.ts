import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { prisma } from "@tuti/db";
import { creditBalance, projectWith } from "@tuti/jobs";
import { billingFile, creditsOn, type FakeStripeEvent, startStripeFake, type StripeFake, withAppsumoPlans } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { POST as webhook } from "@/app/api/stripe/webhook/route";
import { acceptInvitation } from "@/test/joining";
import { createInvitation } from "@/test/team";
import { getPlan, requirePlan, subscribePlan } from "@/server/operations/plan";
import { call } from "@/server/operations/run";
import { createProject } from "@/test/projects";
import { actAs, addMember, callerNow, createBoard, createProject as projectOf, redirectTarget, setBoardOff, signUp, type TestUser } from "@/test/helpers";

/** Free trials (docs/plan.md, Plans): an account's first project is on the trial's plan until it ends, then on the default plan unless it bought one. */

let stripe: StripeFake;
let owner: TestUser;

beforeAll(async () => {
  stripe = await startStripeFake();
});
afterAll(() => stripe.close());
beforeEach(async () => {
  const billing = billingFile((config) => {
    withAppsumoPlans(config);
    config.trial = { plan: "pro", days: 7, credits: 500, emails: 1000 };
  });
  for (const [name, value] of Object.entries({ ...stripe.env, BILLING_CONFIG: billing, TUTI_CONFIG: creditsOn(), APP_URL: "https://app.tuti.example" })) {
    vi.stubEnv(name, value);
  }
  owner = await signUp("Owner");
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: true } });
  actAs(owner);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** A project `owner` makes in the app, as Create project does. */
async function newProject() {
  const slug = `p-${randomUUID().slice(0, 8)}`;
  const form = new FormData();
  form.set("name", `Project ${slug}`);
  form.set("slug", slug);
  expect(await redirectTarget(createProject(null as never, form))).toBe(`/app/${slug}/setup`);
  return prisma.project.findUniqueOrThrow({ where: { slug }, select: { id: true, slug: true, trialEndsAt: true } });
}

const as = (projectId: string) => ({ actor: { kind: "user" as const, userId: owner.id }, projectId });
const addBoard = (slug: string) => {
  const form = new FormData();
  form.set("name", `Board ${randomUUID().slice(0, 4)}`);
  form.set("slug", `b-${randomUUID().slice(0, 8)}`);
  return createBoard(slug, null as never, form);
};
// Long past: its days are over, whatever the clock says.
const endTrial = (id: string) => prisma.project.update({ where: { id }, data: { trialEndsAt: new Date("2020-01-01T00:00:00Z") } });
const tokenOf = (url: string) => url.split("/invite/")[1]!;
const newEmail = () => `e2e-${randomUUID()}@example.com`;
const deliver = async (...events: FakeStripeEvent[]) => {
  for (const { body, headers } of events) {
    expect((await webhook(new Request("https://app.tuti.example/api/stripe/webhook", { method: "POST", body, headers }))).status).toBe(200);
  }
};

test("a project made with a license on the account that's on no project gets that license, not a trial", async () => {
  // AppSumo's buyer redeems before they have a project, then follows Licenses' "Create a project".
  const held = await prisma.planLicense.create({ data: { source: "appsumo", externalKey: randomUUID(), plan: "appsumo-1", userId: owner.id, claimedAt: new Date() } });
  const first = await newProject();
  expect(first.trialEndsAt).toBeNull();
  expect(await call(getPlan, as(first.id), {})).toMatchObject({ plan: "appsumo-1", trial: null });
  expect(await prisma.planLicense.findUniqueOrThrow({ where: { id: held.id } })).toMatchObject({ projectId: first.id, assignedAt: expect.any(Date) });
  const { grants } = await creditBalance(first.id);
  expect(grants.filter(({ source }) => source === "PLAN")).toMatchObject([{ credits: 400 }]);
  // The license is taken: the next project is on its own.
  const second = await newProject();
  expect(await prisma.planLicense.count({ where: { projectId: second.id } })).toBe(0);
  // One left unassigned while there's a project it could go on (second) stays put: Licenses offers that project.
  const spare = await prisma.planLicense.create({ data: { source: "appsumo", externalKey: randomUUID(), plan: "appsumo-2", userId: owner.id, claimedAt: new Date() } });
  const third = await newProject();
  expect(await prisma.planLicense.findUniqueOrThrow({ where: { id: spare.id } })).toMatchObject({ projectId: null });
  expect(await prisma.planLicense.count({ where: { projectId: third.id } })).toBe(0);
});

test("an account's first project starts a trial of the trial's plan, with its credits until it ends; its next project doesn't", async () => {
  const first = await newProject();
  const { trialStartedAt } = await prisma.user.findUniqueOrThrow({ where: { id: owner.id }, select: { trialStartedAt: true } });
  expect(first.trialEndsAt!.getTime() - trialStartedAt!.getTime()).toBe(7 * 86_400_000);
  expect(await call(getPlan, as(first.id), {})).toMatchObject({ plan: "pro", trial: { endsAt: first.trialEndsAt, ended: false } });
  const { grants } = await creditBalance(first.id);
  expect(grants.filter(({ source }) => source === "PLAN")).toMatchObject([{ credits: 500, remaining: 500, expiresAt: first.trialEndsAt }]);

  const second = await newProject();
  expect(second.trialEndsAt).toBeNull();
  expect(await call(getPlan, as(second.id), {})).toMatchObject({ plan: "free", trial: null });
  expect((await creditBalance(second.id)).grants.filter(({ source }) => source === "PLAN")).toEqual([]);
});

test("during the trial the project has the trial plan's features and limits, read anywhere; after it, the default plan's", async () => {
  const project = await newProject();
  // Free has 2 boards, Pro 5: the project has one.
  expect(await addBoard(project.slug)).toEqual({});
  expect(await addBoard(project.slug)).toEqual({});
  await expect(requirePlan(project.id, "customDomain")).resolves.toBe("pro");
  // Through a relation too, and without the field it reads to know.
  const board = await prisma.board.findFirstOrThrow({ where: { projectId: project.id }, select: { project: { select: { plan: true } } } });
  expect(board.project).toEqual({ plan: "pro" });
  expect(await prisma.project.count({ where: { id: project.id, ...projectWith("customDomain") } })).toBe(1);

  await endTrial(project.id);
  expect(await addBoard(project.slug)).toMatchObject({ error: expect.stringMatching(/boards/) });
  await expect(requirePlan(project.id, "customDomain")).rejects.toThrow(/needs the Pro plan/);
  expect(await call(getPlan, as(project.id), {})).toMatchObject({ plan: "free", trial: { ended: true } });
  expect(await prisma.project.count({ where: { id: project.id, ...projectWith("customDomain") } })).toBe(0);
});

test("an ended trial never gives its plan, though nothing ran when it ended", async () => {
  const project = await newProject();
  await endTrial(project.id);
  const read = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
  expect([read.plan, (await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { plan: true } })).plan]).toEqual([null, null]);
  // Two boards already (the first, and one more): Free's limit.
  expect(await addBoard(project.slug)).toEqual({});
  expect(await addBoard(project.slug)).toMatchObject({ error: expect.stringMatching(/boards/) });
});

test("a plan bought during the trial ends it: the paid plan holds, and once it ends the trial doesn't come back", async () => {
  const project = await newProject();
  await call(subscribePlan, as(project.id), { plan: "business", interval: "month" });
  const session = stripe.sessions.at(-1)!;
  await deliver(...stripe.pay(session.id));
  expect(await call(getPlan, as(project.id), {})).toMatchObject({ plan: "business", status: "active", trial: null });
  expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { trialEndsAt: true } })).trialEndsAt).toBeNull();

  await deliver(stripe.update(session.subscription!, { status: "canceled" }));
  expect(await call(getPlan, as(project.id), {})).toMatchObject({ plan: "free", status: null, trial: null });
});

test("during the trial its team and boards have the trial plan's room, under the locks that count them; after it, the default plan's", async () => {
  const project = await newProject();
  // Team & roles says the room the save counts: the trial's plan's (Pro, no limit) while it runs, then Free's 3.
  const room = async () => (await (await callerNow()).settings.team({ project: project.slug })).limit;
  expect(await room()).toBeNull();
  // Free has 3 team members, Pro no limit: the owner and three invites.
  const invites = [newEmail(), newEmail(), newEmail()];
  const urls: string[] = [];
  for (const email of invites) {
    const result = await createInvitation(project.slug, email, "MEMBER");
    expect(result).toMatchObject({ url: expect.any(String) });
    urls.push(result.url!);
  }
  for (const index of [0, 1]) {
    actAs(await signUp("Invitee", invites[index]));
    expect(await redirectTarget(acceptInvitation(tokenOf(urls[index]!)))).toBe(`/app/${project.slug}`);
  }
  actAs(owner);
  // Three boards on, one off: Free has 2.
  expect(await addBoard(project.slug)).toEqual({});
  expect(await addBoard(project.slug)).toEqual({});
  const board = await prisma.board.findFirstOrThrow({ where: { projectId: project.id }, select: { id: true } });
  expect(await setBoardOff(project.slug, board.id, true)).toEqual({});
  expect(await addBoard(project.slug)).toEqual({});
  expect(await setBoardOff(project.slug, board.id, false)).toEqual({});
  expect(await setBoardOff(project.slug, board.id, true)).toEqual({});

  await endTrial(project.id);
  expect(await room()).toBe(3);
  expect(await setBoardOff(project.slug, board.id, false)).toMatchObject({ error: expect.stringMatching(/to turn it on/) });
  expect(await createInvitation(project.slug, newEmail(), "MEMBER")).toMatchObject({ error: expect.stringMatching(/team members/) });
  actAs(await signUp("Invitee", invites[2]));
  expect(await acceptInvitation(tokenOf(urls[2]!))).toEqual({ error: "This project's team is full on its plan. Ask one of its owners to upgrade it, then try again." });
  expect(await prisma.teamMember.count({ where: { projectId: project.id } })).toBe(3);
});

test("the migration counts an account that already owns a project as having had its first: its next project starts on the default plan", async () => {
  const older = await projectOf(owner);
  await projectOf(owner);
  await prisma.project.update({ where: { id: older.id }, data: { createdAt: new Date("2026-01-02T03:04:05Z") } });
  const member = await addMember(older.id, "ADMIN");
  const loner = await signUp("Loner");
  // Invited as an owner of a project someone else made: not its maker, so not marked.
  const invited = await signUp("Invited owner");
  await prisma.teamMember.create({ data: { projectId: older.id, userId: invited.id, role: "OWNER" } });
  const sql = readFileSync(new URL("../../../../packages/db/prisma/migrations/20261113200000_trials/migration.sql", import.meta.url), "utf8");
  // Back to before it (this file's database is its own).
  await prisma.$executeRawUnsafe(`ALTER TABLE "project" DROP COLUMN "trialEndsAt"; ALTER TABLE "user" DROP COLUMN "trialStartedAt";`);
  await prisma.$executeRawUnsafe(sql);

  const started = await prisma.$queryRaw<{ id: string; trialStartedAt: Date | null }[]>`SELECT id, "trialStartedAt" FROM "user" WHERE id = ANY(${[owner.id, member.id, loner.id, invited.id]})`;
  expect(Object.fromEntries(started.map(({ id, trialStartedAt }) => [id, trialStartedAt]))).toEqual({
    [owner.id]: new Date("2026-01-02T03:04:05Z"),
    [member.id]: null,
    [loner.id]: null,
    [invited.id]: null,
  });
  expect((await newProject()).trialEndsAt).toBeNull();
});

test("an account whose first project was made without a trial on offer gets none on its next once trials are", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  const first = await newProject();
  expect(first.trialEndsAt).toBeNull();
  vi.stubEnv("BILLING_CONFIG", billingFile((config) => { config.trial = { plan: "pro", days: 7, credits: 500, emails: 1000 }; }));
  const second = await newProject();
  expect(second.trialEndsAt).toBeNull();
  expect((await creditBalance(second.id)).grants.filter(({ source }) => source === "PLAN")).toEqual([]);
  // And it's counted as had: a later project doesn't start one either.
  expect((await prisma.user.findUniqueOrThrow({ where: { id: owner.id }, select: { trialStartedAt: true } })).trialStartedAt).not.toBeNull();
});

test("an owner of someone else's project (invited) still gets a trial on the first project they make", async () => {
  const other = await signUp("Other owner");
  const theirs = await projectOf(other);
  await prisma.teamMember.create({ data: { projectId: theirs.id, userId: owner.id, role: "OWNER" } });
  const mine = await newProject();
  expect(mine.trialEndsAt).not.toBeNull();
});

test("a first project made without claiming the trial (the previous release, mid-deploy) still counts: the next one gets none", async () => {
  // As the release before trials made it: no trial, the marker left unset.
  await projectOf(owner);
  await prisma.user.update({ where: { id: owner.id }, data: { trialStartedAt: null } });
  const next = await newProject();
  expect(next.trialEndsAt).toBeNull();
  expect((await creditBalance(next.id)).grants.filter(({ source }) => source === "PLAN")).toEqual([]);
});
