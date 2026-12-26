import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { companyWithId, handlers, moveProjectTextCompanies, saveCompany, syncUsersIn } from "@tuti/jobs";
import { SignJWT } from "jose";
import { beforeEach, expect, test } from "vitest";
import type { z } from "zod";

import { GET as widgetSeen } from "@/app/api/widget/seen/route";
import { GET as portalSso } from "@/app/portal/[project]/(site)/sso/route";
import { generateSsoSecret, verifySsoToken } from "@/server/auth/sso";
import { call } from "@/test/call";
import { widgetSignIn } from "@/test/widget-panel";
import { createProject, signUp, type TestUser, untilWaitingOnLock } from "@/test/helpers";

import { getCompany, setCompanyMembers, upsertCompany } from "./companies";
import { deleteUser, listCompanies, syncUsersOperation } from "./users";

/** Companies as records (docs/plan.md, "Companies as records"): who sets them, and who's at them. */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
let secret: string;

beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
  secret = generateSsoSecret();
  await prisma.project.update({ where: { id: project.id }, data: { ssoSecret: secret } });
});

const team = (projectId = project.id) => ({ actor: { kind: "user" as const, userId: owner.id }, projectId });
const sync = (users: z.input<typeof syncUsersOperation.input>["users"]) => call(syncUsersOperation, team(), { users });
const upsert = (input: z.input<typeof upsertCompany.input>) => call(upsertCompany, team(), input);
const setMembers = (company: string, users: string[]) => call(setCompanyMembers, team(), { company, users });

/** A sign-in token from the project's app for `sub`, carrying `claims`. */
async function ssoToken(sub: string, claims: Record<string, unknown>) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ sub, jti: randomUUID(), ...claims }).setProtectedHeader({ alg: "HS256" }).setIssuedAt(now).setExpirationTime(now + 60).sign(new TextEncoder().encode(secret));
}

/** Signs in `sub` with a token carrying `claims`, as the portal's SSO or the widget's `identify` does. */
async function signIn(sub: string, claims: Record<string, unknown>, source: "SSO" | "IDENTIFY" = "SSO") {
  const signedIn = await verifySsoToken({ id: project.id, ssoSecret: secret }, await ssoToken(sub, claims), source);
  expect(signedIn).not.toHaveProperty("error");
}

/** Who's at which company, and what put them there: "user → company (its id, or name alone) by source". */
async function memberships() {
  const rows = await prisma.companyMember.findMany({
    where: { company: { projectId: project.id } },
    select: { source: true, company: { select: { name: true, externalId: true } }, user: { select: { ssoIdentity: { select: { externalId: true } } } } },
  });
  return rows.map((row) => `${row.user.ssoIdentity?.externalId} → ${row.company.externalId ?? row.company.name} by ${row.source}`).sort();
}

const companies = () => prisma.company.findMany({ where: { projectId: project.id }, select: { externalId: true, name: true }, orderBy: { createdAt: "asc" } });

test("the text `company` property sets the person's membership from it, matched lowercase, until it changes or goes", async () => {
  await sync([{ id: "ada", properties: { company: "Acme" } }, { id: "bea", properties: { company: "ACME" } }]);
  // A sign-in with only the text, as tokens before companies were records do.
  await signIn("cy", { properties: { company: "acme" } });
  expect(await companies()).toEqual([{ externalId: null, name: "Acme" }]);
  expect(await memberships()).toEqual(["ada → Acme by TEXT", "bea → Acme by TEXT", "cy → Acme by TEXT"]);
  await sync([{ id: "ada", properties: { company: "Globex" } }, { id: "bea", properties: { company: null } }]);
  // A write that leaves the text alone leaves the membership.
  await sync([{ id: "cy", properties: { plan: "pro" } }]);
  expect(await memberships()).toEqual(["ada → Globex by TEXT", "cy → Acme by TEXT"]);
});

test("names in one sync that only Postgres lowers alike (a capital Greek sigma) make one company", async () => {
  await sync([{ id: "ada", properties: { company: "ΣΊΣΥΦΟΣ" } }, { id: "bea", properties: { company: "σίσυφοσ" } }, { id: "cy", properties: { company: "Acme" } }]);
  expect((await companies()).map((company) => company.name).sort()).toEqual(["Acme", "ΣΊΣΥΦΟΣ"]);
  expect(await memberships()).toEqual(["ada → ΣΊΣΥΦΟΣ by TEXT", "bea → ΣΊΣΥΦΟΣ by TEXT", "cy → Acme by TEXT"]);
});

test("a name matches a company with an external id first, then the oldest", async () => {
  await prisma.company.create({ data: { projectId: project.id, name: "Acme", createdAt: new Date("2026-01-01") } });
  await prisma.company.create({ data: { projectId: project.id, externalId: "acme-2", name: "ACME", createdAt: new Date("2026-02-01") } });
  await prisma.company.create({ data: { projectId: project.id, externalId: "acme-1", name: "acme", createdAt: new Date("2026-01-15") } });
  await sync([{ id: "ada", properties: { company: "Acme" } }]);
  expect(await memberships()).toEqual(["ada → acme-1 by TEXT"]);
});

test("companies.upsert by external id sets it, and by name finds the company as the text does", async () => {
  const made = await upsert({ externalId: "acme", name: "Acme", domain: "Acme.com", properties: { plan: "pro", mrr: 400 } });
  expect(made).toMatchObject({ externalId: "acme", name: "Acme", domain: "acme.com", properties: { plan: "pro", mrr: 400 }, users: 0 });
  // Only what's given changes: a new name, a property removed.
  expect(await upsert({ externalId: "acme", name: "Acme Inc", properties: { plan: null } })).toMatchObject({ id: made.id, name: "Acme Inc", domain: "acme.com", properties: { mrr: 400 } });
  // By name, lowercase: the same company, its name as it was.
  expect(await upsert({ name: "acme inc", domain: null })).toMatchObject({ id: made.id, name: "Acme Inc", domain: null });
  expect(await upsert({ name: "Globex" })).toMatchObject({ externalId: null, name: "Globex" });
  expect(await companies()).toHaveLength(2);
  // A company's properties follow users': up to 50.
  const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`p${i}`, i]));
  await expect(upsert({ externalId: "acme", name: "Acme Inc", properties: many })).rejects.toMatchObject({ status: 400 });
  expect((await call(getCompany, team(), { company: made.id })).properties).toEqual({ mrr: 400 });
  // Another project's company isn't found by its id.
  const other = await createProject(owner);
  await expect(call(getCompany, team(other.id), { company: made.id })).rejects.toMatchObject({ status: 404 });
});

test("a text company upserted later by external id stays one company with all its people", async () => {
  await sync([{ id: "ada", properties: { company: "Acme" } }, { id: "bea", properties: { company: "acme" } }]);
  const acme = await upsert({ externalId: "acme", name: "ACME" });
  expect(acme).toMatchObject({ name: "ACME", users: 2 });
  expect(await companies()).toEqual([{ externalId: "acme", name: "ACME" }]);
  // The text still finds it.
  await sync([{ id: "cy", properties: { company: "Acme" } }]);
  expect(await memberships()).toEqual(["ada → acme by TEXT", "bea → acme by TEXT", "cy → acme by TEXT"]);
});

test("a token's companies replace only those its own source set, and the text one; the API's stay", async () => {
  await sync([{ id: "ada", properties: { company: "Text Co" } }]);
  const api = await upsert({ externalId: "api-co", name: "API Co" });
  await setMembers(api.id, ["ada"]);
  await signIn("ada", { companies: [{ id: "acme", name: "Acme", domain: "acme.com", properties: { plan: "pro" } }, { name: "Globex" }] });
  await signIn("ada", { company: { id: "initech", name: "Initech" } }, "IDENTIFY");
  expect(await memberships()).toEqual(["ada → Globex by SSO", "ada → acme by SSO", "ada → api-co by API", "ada → initech by IDENTIFY"]);
  expect(await prisma.company.findFirst({ where: { projectId: project.id, externalId: "acme" }, select: { domain: true, properties: true } })).toEqual({ domain: "acme.com", properties: { plan: "pro" } });
  // A second sign-in moves those SSO set; identify's and the API's stay. An empty list leaves identify in none.
  await signIn("ada", { company: { id: "umbrella", name: "Umbrella" } });
  await signIn("ada", { companies: [] }, "IDENTIFY");
  expect(await memberships()).toEqual(["ada → api-co by API", "ada → umbrella by SSO"]);
  // A token naming none (or a company that doesn't read: no name) changes nothing, and signs them in all the same.
  await signIn("ada", { company: { id: "nameless" } });
  await signIn("ada", { company: "Text claim" });
  expect(await memberships()).toEqual(["ada → api-co by API", "ada → umbrella by SSO"]);
});

test("the portal's sign-in sets companies as SSO, the widget's and its seen call as identify", async () => {
  const response = await portalSso(new Request(`http://${project.slug}.localhost:3100/sso?token=${await ssoToken("ada", { company: { name: "Portal Co" } })}`, { headers: { host: `${project.slug}.localhost:3100` } }));
  expect(response.headers.get("location")).not.toContain("/sso/error");
  expect(await widgetSignIn(project.slug, await ssoToken("bea", { company: { name: "Widget Co" } }))).not.toHaveProperty("error");
  const seen = await widgetSeen(new Request(`http://x/api/widget/seen?project=${project.slug}`, { headers: { authorization: `Bearer ${await ssoToken("cy", { company: { name: "Seen Co" } })}` } }));
  expect(seen.status).toBe(200);
  expect(await memberships()).toEqual(["ada → Portal Co by SSO", "bea → Widget Co by IDENTIFY", "cy → Seen Co by IDENTIFY"]);
});

test("a token's `companies` wins over its `company`, up to 20, leaving out one that doesn't read", async () => {
  await signIn("ada", { company: { name: "Single" }, companies: [{ name: "Listed" }, { name: "Bad domain", domain: "not a domain" }] });
  expect(await memberships()).toEqual(["ada → Listed by SSO"]);
  await signIn("ada", { companies: Array.from({ length: 21 }, (_, i) => ({ id: `c${String(i).padStart(2, "0")}`, name: `Company ${i}` })) });
  expect(await memberships()).toEqual(Array.from({ length: 20 }, (_, i) => `ada → c${String(i).padStart(2, "0")} by SSO`));
  // An id given as a number, as apps' own ids often are; a null domain removes it, as companies.upsert's does.
  await signIn("ada", { company: { id: 42, name: "Answer", domain: "answer.com" } });
  await signIn("ada", { company: { id: 42, name: "Answer", domain: null } });
  expect(await memberships()).toEqual(["ada → 42 by SSO"]);
  expect(await prisma.company.findFirst({ where: { projectId: project.id, externalId: "42" }, select: { domain: true } })).toEqual({ domain: null });
});

test("a sign-in, sync or delete here leaves the same account's memberships in another project's companies", async () => {
  await signIn("ada", { company: { name: "Here" } });
  const ada = await prisma.ssoIdentity.findFirstOrThrow({ where: { projectId: project.id, externalId: "ada" } });
  // The same account at another project's company, through each source a sign-in or sync here replaces.
  const other = await createProject(owner);
  const elsewhere = await prisma.company.create({ data: { projectId: other.id, name: "Elsewhere" } });
  await prisma.companyMember.createMany({ data: (["SSO", "IDENTIFY", "TEXT"] as const).map((source) => ({ companyId: elsewhere.id, userId: ada.userId, source })) });
  await signIn("ada", { companies: [] });
  await signIn("ada", { companies: [] }, "IDENTIFY");
  await sync([{ id: "ada", properties: { company: null } }]);
  await call(deleteUser, team(), { user: "ada" });
  expect((await prisma.companyMember.findMany({ where: { companyId: elsewhere.id }, select: { source: true }, orderBy: { source: "asc" } })).map((row) => row.source)).toEqual(["SSO", "IDENTIFY", "TEXT"]);
});

test("a company a token names alone, without properties or a domain, is left as it is", async () => {
  await signIn("ada", { company: { name: "Acme" } });
  const before = await prisma.company.findFirstOrThrow({ where: { projectId: project.id, name: "Acme" }, select: { updatedAt: true } });
  await signIn("bea", { company: { name: "acme" } });
  expect(await prisma.company.findFirstOrThrow({ where: { projectId: project.id, name: "Acme" }, select: { updatedAt: true } })).toEqual(before);
  expect(await memberships()).toEqual(["ada → Acme by SSO", "bea → Acme by SSO"]);
});

test("a sign-in with both `companies` and a text `company` ends up in exactly the companies it names", async () => {
  await signIn("ada", { companies: [{ id: "acme", name: "Acme" }], properties: { company: "Globex" } });
  expect(await memberships()).toEqual(["ada → acme by SSO"]);
  // The text stays a property.
  expect((await prisma.ssoIdentity.findFirstOrThrow({ where: { projectId: project.id, externalId: "ada" } })).properties).toEqual({ company: "Globex" });
});

test("companies.setMembers replaces those the API put at the company, and the named people's text one", async () => {
  await sync([{ id: "ada", properties: { company: "Text Co" } }, { id: "bea" }, { id: "cy", properties: { company: "Text Co" } }]);
  const acme = await upsert({ externalId: "acme", name: "Acme" });
  await signIn("cy", { company: { id: "acme", name: "Acme" } });
  expect(await setMembers(acme.id, ["ada", "bea"])).toMatchObject({ users: 3 });
  expect(await setMembers(acme.id, ["bea"])).toMatchObject({ users: 2 });
  expect(await memberships()).toEqual(["bea → acme by API", "cy → acme by SSO"]);
  await expect(setMembers(acme.id, ["bea", "nobody"])).rejects.toMatchObject({ status: 404 });
  await expect(setMembers("no-such-company", [])).rejects.toMatchObject({ status: 404 });
  // A membership in another project's company stays: setMembers changes only its own project's.
  const other = await createProject(owner);
  const elsewhere = await prisma.company.create({ data: { projectId: other.id, name: "Elsewhere" } });
  const bea = await prisma.ssoIdentity.findFirstOrThrow({ where: { projectId: project.id, externalId: "bea" } });
  await prisma.companyMember.create({ data: { companyId: elsewhere.id, userId: bea.userId, source: "TEXT" } });
  await setMembers(acme.id, ["bea"]);
  expect(await prisma.companyMember.count({ where: { companyId: elsewhere.id } })).toBe(1);
  expect(await memberships()).toEqual(["bea → acme by API", "cy → acme by SSO"]);
});

test("a deleted user leaves their companies; the companies stay", async () => {
  await sync([{ id: "ada", properties: { company: "Acme" } }]);
  await call(deleteUser, team(), { user: "ada" });
  expect(await memberships()).toEqual([]);
  expect(await companies()).toEqual([{ externalId: null, name: "Acme" }]);
  // One a release before this one deleted kept theirs: not counted.
  await sync([{ id: "bea", properties: { company: "Acme" } }]);
  const acme = await upsert({ name: "Acme" });
  expect(acme.users).toBe(1);
  const bea = await prisma.ssoIdentity.findFirstOrThrow({ where: { projectId: project.id, externalId: "bea" } });
  await prisma.user.update({ where: { id: bea.userId }, data: { deletedAt: new Date() } });
  expect((await call(getCompany, team(), { company: acme.id })).users).toBe(0);
});

/** Sets someone's text `company` alone, as a release before CO1 wrote it (no membership). */
async function writeTextAlone(id: string, company: string | undefined, projectId = project.id) {
  const identity = await prisma.ssoIdentity.findUniqueOrThrow({ where: { projectId_externalId: { projectId, externalId: id } } });
  await prisma.ssoIdentity.update({ where: { id: identity.id }, data: { properties: company === undefined ? {} : { company } } });
}

test("the job sets each person's text membership from their company now, skipping anyone SSO, identify or the API set; again, it changes nothing", async () => {
  await sync([
    { id: "ada", properties: { company: "Acme" } },
    { id: "bea", properties: { company: "Acme" } },
    { id: "cy", properties: { company: "Globex" } },
    { id: "eve", properties: { company: "Acme" } },
    { id: "fay", properties: { company: "Acme" } },
  ]);
  await signIn("dee", { company: { name: "Hooli" } });
  await signIn("gus", { company: { id: "umbrella", name: "Umbrella" } }, "IDENTIFY");
  await setMembers((await upsert({ externalId: "pied", name: "Pied" })).id, ["fay"]);
  // What an older release left: a changed text, a cleared one, one with no membership, and texts beside other sources'.
  await writeTextAlone("ada", "Initech");
  await writeTextAlone("bea", undefined);
  await prisma.companyMember.deleteMany({ where: { user: { ssoIdentity: { externalId: "eve" } }, company: { projectId: project.id } } });
  await writeTextAlone("eve", "acme");
  for (const id of ["dee", "fay", "gus"]) {
    await writeTextAlone(id, "Acme");
  }
  // Another project's person, left by an older release too.
  const other = await createProject(owner);
  await call(syncUsersOperation, team(other.id), { users: [{ id: "ada", properties: { company: "Acme" } }] });
  await prisma.companyMember.deleteMany({ where: { company: { projectId: other.id } } });

  // Two at a time: seven people in four batches.
  expect(await moveProjectTextCompanies(project.id, 2)).toBe(4);
  const moved = ["ada → Initech by TEXT", "cy → Globex by TEXT", "dee → Hooli by SSO", "eve → Acme by TEXT", "fay → pied by API", "gus → umbrella by IDENTIFY"];
  expect(await memberships()).toEqual(moved);
  expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).textCompaniesMovedAt).not.toBeNull();
  expect(await prisma.companyMember.count({ where: { company: { projectId: other.id } } })).toBe(0);
  expect((await prisma.project.findUniqueOrThrow({ where: { id: other.id } })).textCompaniesMovedAt).toBeNull();
  const before = await prisma.companyMember.findMany({ where: { company: { projectId: project.id } }, orderBy: [{ userId: "asc" }, { source: "asc" }] });
  expect(await moveProjectTextCompanies(project.id, 2)).toBe(0);
  expect(await prisma.companyMember.findMany({ where: { company: { projectId: project.id } }, orderBy: [{ userId: "asc" }, { source: "asc" }] })).toEqual(before);
  // The job moves the projects not moved yet, and leaves a moved one be.
  await writeTextAlone("ada", "Zeta");
  await handlers.moveTextCompanies({}, { info: () => {}, warn: () => {} });
  expect(await memberships()).toEqual(moved);
  expect(await prisma.companyMember.findMany({ where: { company: { projectId: other.id } }, select: { source: true, company: { select: { name: true } } } })).toEqual([
    { source: "TEXT", company: { name: "Acme" } },
  ]);
  expect((await prisma.project.findUniqueOrThrow({ where: { id: other.id } })).textCompaniesMovedAt).not.toBeNull();
});

/** Holds a transaction open after `work` (its locks held) until the returned `release` is called. */
async function heldOpen(work: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<unknown>) {
  let done!: () => void;
  let release!: () => void;
  const worked = new Promise<void>((resolve) => (done = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const transaction = prisma.$transaction(
    async (tx) => {
      await work(tx);
      done();
      await released;
    },
    { timeout: 20_000 },
  );
  await worked;
  return { release, transaction };
}

test("the job leaves people at a text company the API took over and renamed", async () => {
  await sync([
    { id: "ada", properties: { company: "Acme" } },
    { id: "bea", properties: { company: "acme" } },
  ]);
  await upsert({ externalId: "acme-1", name: "Acme" });
  await upsert({ externalId: "acme-1", name: "Acme Corporation" });
  await moveProjectTextCompanies(project.id);
  expect(await memberships()).toEqual(["ada → acme-1 by TEXT", "bea → acme-1 by TEXT"]);
  expect(await companies()).toEqual([{ externalId: "acme-1", name: "Acme Corporation" }]);
  expect((await call(listCompanies, team(), {})).companies).toEqual([{ name: "Acme Corporation", domain: null, users: 2, votes: 0, total: null }]);
});

test("the job moves the projects with the fewest people first, so a big one holds up no other", async () => {
  const big = await createProject(owner);
  await call(syncUsersOperation, team(big.id), { users: [{ id: "ada", properties: { company: "Acme" } }, { id: "bea", properties: { company: "Acme" } }] });
  const small = await createProject(owner);
  await call(syncUsersOperation, team(small.id), { users: [{ id: "cy", properties: { company: "Acme" } }] });
  // Every other project in this file moved, so these two are the job's.
  await prisma.project.updateMany({ where: { id: { notIn: [big.id, small.id] } }, data: { textCompaniesMovedAt: new Date() } });
  const held = await heldOpen((tx) => tx.$queryRaw`SELECT id FROM sso_identity WHERE "projectId" = ${big.id} FOR UPDATE`);
  const run = handlers.moveTextCompanies({}, { info: () => {}, warn: () => {} });
  await untilWaitingOnLock();
  const movedAt = async (id: string) => (await prisma.project.findUniqueOrThrow({ where: { id } })).textCompaniesMovedAt;
  expect(await movedAt(small.id)).not.toBeNull();
  expect(await movedAt(big.id)).toBeNull();
  held.release();
  await held.transaction;
  expect(await run).toEqual({ projects: 2, changed: 0 });
  expect(await movedAt(big.id)).not.toBeNull();
});

test("the job's batch, aborted for a deadlock with a sync making the same company, is run again", async () => {
  await sync([{ id: "ada" }]);
  await writeTextAlone("ada", "Zed");
  // Another writer makes Zed (uncommitted), the job waits on it while holding Ada, then the writer wants Ada.
  let made!: () => void;
  const making = new Promise<void>((resolve) => (made = resolve));
  const writer = prisma
    .$transaction(
      async (tx) => {
        await tx.$executeRaw`INSERT INTO company (id, "projectId", name, "updatedAt") VALUES (${randomUUID()}, ${project.id}, 'Zed', now())`;
        made();
        await untilWaitingOnLock();
        await tx.$queryRaw`SELECT id FROM sso_identity WHERE "projectId" = ${project.id} AND "externalId" = 'ada' FOR UPDATE`;
      },
      { timeout: 20_000 },
    )
    .catch(() => {});
  await making;
  await moveProjectTextCompanies(project.id);
  await writer;
  expect(await memberships()).toEqual(["ada → Zed by TEXT"]);
});

test("a second call while the job runs joins that run", async () => {
  const [first, second] = await Promise.all([handlers.moveTextCompanies({}, { info: () => {}, warn: () => {} }), handlers.moveTextCompanies({}, { info: () => {}, warn: () => {} })]);
  expect(second).toBe(first);
});

test("two first sign-ins at once naming the same company make one company with both people", async () => {
  const first = await heldOpen((tx) => syncUsersIn(tx, project.id, [{ externalId: "ada", companies: { source: "SSO", companies: [{ name: "Acme" }] } }]));
  const second = signIn("bea", { company: { name: "acme" } });
  await untilWaitingOnLock();
  first.release();
  await Promise.all([first.transaction, second]);
  expect(await companies()).toEqual([{ externalId: null, name: "Acme" }]);
  expect(await memberships()).toEqual(["ada → Acme by SSO", "bea → Acme by SSO"]);
});

test("someone joins a company while another write holds it, and setMembers runs while someone joins, neither waiting", async () => {
  const acme = await upsert({ externalId: "acme", name: "Acme" });
  await sync([{ id: "ada" }]);
  // A merge of its properties, as companies.upsert and sign-ins make, holding the company until it commits.
  const merging = await heldOpen((tx) => saveCompany(tx, project.id, { id: "acme", name: "Acme", properties: { plan: "pro" } }));
  await sync([{ id: "bea", properties: { company: "Acme" } }]);
  merging.release();
  await merging.transaction;
  // Someone joining it, not yet committed.
  const joining = await heldOpen((tx) => syncUsersIn(tx, project.id, [{ externalId: "cy", properties: { company: "Acme" } }]));
  await setMembers(acme.id, ["ada"]);
  joining.release();
  await joining.transaction;
  expect(await memberships()).toEqual(["ada → acme by API", "bea → acme by TEXT", "cy → acme by TEXT"]);
});

test("setMembers waits for a delete of someone it names, then refuses them, never putting them back", async () => {
  const acme = await upsert({ externalId: "acme", name: "Acme" });
  await sync([{ id: "ada" }]);
  // A delete under way: their identity gone, not yet committed.
  const deleting = await heldOpen((tx) => tx.ssoIdentity.delete({ where: { projectId_externalId: { projectId: project.id, externalId: "ada" } } }));
  const setting = setMembers(acme.id, ["ada"]);
  await untilWaitingOnLock();
  deleting.release();
  await deleting.transaction;
  await expect(setting).rejects.toMatchObject({ status: 404 });
  expect(await memberships()).toEqual([]);
});

test("two sign-ins at once naming the same companies, one by id and one by name, both land", async () => {
  for (const [id, externalId, name] of [["c1", "alpha", "Alpha"], ["c2", "mid", "Mid"], ["c3", "zeta", "Zeta"]]) {
    await prisma.company.create({ data: { id: `${project.id}-${id}`, projectId: project.id, externalId, name: name! } });
  }
  // A third, changing "Mid", holds the first sign-in between "Alpha" and "Zeta", so the second runs in between.
  const mid = await heldOpen((tx) => saveCompany(tx, project.id, { id: "mid", name: "Mid", properties: { plan: "pro" } }));
  const first = signIn("ada", { companies: [{ id: "alpha", name: "Alpha" }, { name: "Mid", domain: "mid.com" }, { name: "Zeta", domain: "zeta.com" }] });
  await untilWaitingOnLock();
  const second = signIn("bea", { companies: [{ id: "zeta", name: "Zeta" }, { name: "Alpha", domain: "alpha.com" }] });
  await untilWaitingOnLock(2);
  mid.release();
  await mid.transaction;
  expect((await Promise.allSettled([first, second])).map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
  expect(await memberships()).toEqual(["ada → alpha by SSO", "ada → mid by SSO", "ada → zeta by SSO", "bea → alpha by SSO", "bea → zeta by SSO"]);
});

test("two syncs at once making the same new text companies in different orders both land", async () => {
  // A third, making "Mid", holds the first sync between "Alpha" and "Zeta", so the second runs in between.
  const mid = await heldOpen((tx) => syncUsersIn(tx, project.id, [{ externalId: "c1", properties: { company: "Mid" } }]));
  const first = sync([{ id: "a1", properties: { company: "Alpha" } }, { id: "a2", properties: { company: "Mid" } }, { id: "a3", properties: { company: "Zeta" } }]);
  await untilWaitingOnLock();
  const second = sync([{ id: "b1", properties: { company: "Zeta" } }, { id: "b2", properties: { company: "Alpha" } }]);
  await untilWaitingOnLock(2);
  mid.release();
  await mid.transaction;
  expect((await Promise.allSettled([first, second])).map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
  expect((await companies()).map((company) => company.name).sort()).toEqual(["Alpha", "Mid", "Zeta"]);
});

test("two upserts at once with the same external id end in one company, taking over the named one", async () => {
  await sync([{ id: "ada", properties: { company: "Acme" } }]);
  const first = await heldOpen((tx) => companyWithId(tx, project.id, "acme", "Acme"));
  const second = upsert({ externalId: "acme", name: "Acme" });
  await untilWaitingOnLock();
  first.release();
  await first.transaction;
  expect(await second).toMatchObject({ externalId: "acme", users: 1 });
  expect(await companies()).toEqual([{ externalId: "acme", name: "Acme" }]);
});

test("two upserts at once with the same external id and different names take over one company, not one each", async () => {
  await sync([{ id: "ada", properties: { company: "Acme" } }, { id: "bea", properties: { company: "Acme Inc" } }]);
  const first = await heldOpen((tx) => companyWithId(tx, project.id, "acme", "Acme"));
  const second = upsert({ externalId: "acme", name: "Acme Inc" });
  await untilWaitingOnLock();
  first.release();
  await first.transaction;
  // The one the first took over, renamed by the second; "Acme Inc" stays without an id.
  expect(await second).toMatchObject({ externalId: "acme", name: "Acme Inc", users: 1 });
  expect(await memberships()).toEqual(["ada → acme by TEXT", "bea → Acme Inc by TEXT"]);
});

test("a sign-in taking a company over while another sign-in joins it, each then naming one the other holds, both land", async () => {
  // Tuti's ids in the order the sign-ins lock them: M, then B, then Acme (named only, to be taken over).
  await prisma.company.create({ data: { id: `${project.id}-0`, projectId: project.id, externalId: "m", name: "M" } });
  await prisma.company.create({ data: { id: `${project.id}-1`, projectId: project.id, externalId: "b", name: "B" } });
  await prisma.company.create({ data: { id: `${project.id}-2`, projectId: project.id, name: "Acme" } });
  // A third, changing M, holds the first sign-in once it has taken Acme over, so the second runs in between.
  const m = await heldOpen((tx) => saveCompany(tx, project.id, { id: "m", name: "M", properties: { plan: "pro" } }));
  const first = signIn("ada", { companies: [{ id: "acme", name: "Acme" }, { id: "b", name: "B" }, { id: "m", name: "M" }] });
  await untilWaitingOnLock();
  const second = signIn("bea", { companies: [{ name: "B", domain: "b.com" }, { name: "Acme" }] });
  await untilWaitingOnLock(2);
  m.release();
  await m.transaction;
  expect((await Promise.allSettled([first, second])).map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
  expect(await memberships()).toEqual(["ada → acme by SSO", "ada → b by SSO", "ada → m by SSO", "bea → acme by SSO", "bea → b by SSO"]);
});

test("an upsert taking over the company a sign-in is taking over, each then waiting on the other's id, both land", async () => {
  await sync([{ id: "bea", properties: { company: "Acme" } }]);
  const acme = await prisma.company.findFirstOrThrow({ where: { projectId: project.id, name: "Acme" } });
  // A third, upserting "a5", holds the sign-in once it has taken Acme over as "a1", so the upsert of "b1" runs in between.
  const mid = await heldOpen((tx) => companyWithId(tx, project.id, "a5", "Mid"));
  const signingIn = signIn("ada", { companies: [{ id: "a1", name: "Acme" }, { id: "a5", name: "Mid" }, { id: "b1", name: "Beta" }] });
  await untilWaitingOnLock();
  const upserting = upsert({ externalId: "b1", name: "Acme" });
  await untilWaitingOnLock(2);
  mid.release();
  await mid.transaction;
  expect((await Promise.allSettled([signingIn, upserting])).map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
  // Whichever Postgres aborts and retries: the retried one finds the other's takeover done, so Acme ends as "a1" (the
  // upsert's "b1" then renames the sign-in's Beta) or as "b1" (the sign-in then makes another "a1").
  expect((await memberships()).filter((row) => row.startsWith("ada"))).toEqual(["ada → a1 by SSO", "ada → a5 by SSO", "ada → b1 by SSO"]);
  expect(await prisma.companyMember.findMany({ where: { company: { projectId: project.id }, source: "TEXT" }, select: { companyId: true } })).toEqual([{ companyId: acme.id }]);
});

test("two upserts at once with different external ids: one takes over the named company, the other makes its own", async () => {
  await sync([{ id: "ada", properties: { company: "Acme" } }]);
  const first = await heldOpen((tx) => companyWithId(tx, project.id, "acme-1", "Acme"));
  const second = upsert({ externalId: "acme-2", name: "Acme" });
  await untilWaitingOnLock();
  first.release();
  await first.transaction;
  expect(await second).toMatchObject({ externalId: "acme-2", users: 0 });
  expect(await companies()).toEqual([
    { externalId: "acme-1", name: "Acme" },
    { externalId: "acme-2", name: "Acme" },
  ]);
  expect(await memberships()).toEqual(["ada → acme-1 by TEXT"]);
});
