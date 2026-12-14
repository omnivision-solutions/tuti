import { prisma } from "@tuti/db";
import { expect, test } from "vitest";

import { createProject, signUp } from "@/test/helpers";

import { conversationCompanies, conversationCompanyRecords } from "./inbox-companies";
import { upsertProjectUser } from "./project-users";

test("an Inbox row's company: a user's own; one with their address verified (the oldest user's when several share it); none unverified, nor for the team", async () => {
  const owner = await signUp("Owner");
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: true } });
  const project = await createProject(owner);
  const projectId = project.id;
  // Two users share an address, the older at Acme; one more at Globex; and one with the team owner's address.
  // (The newer one stored first: the older wins by when it came, not by the order rows come back in.)
  await upsertProjectUser(projectId, "ada-later", { name: "Ada", email: "e2e-shared@example.com", properties: { company: "Initech" } });
  const ada = await upsertProjectUser(projectId, "ada", { name: "Ada", email: "e2e-shared@example.com", properties: { company: "Acme" } });
  await prisma.ssoIdentity.updateMany({ where: { projectId, externalId: "ada-later" }, data: { createdAt: new Date(Date.now() + 60_000) } });
  await upsertProjectUser(projectId, "cy", { name: "Cy", email: "e2e-cy@example.com", properties: { company: "Globex" } });
  await upsertProjectUser(projectId, "team-twin", { name: "Twin", email: owner.email, properties: { company: "Hooli" } });

  const sso = await prisma.user.findUniqueOrThrow({ where: { id: ada }, select: { email: true, emailVerified: true, ssoIdentity: { select: { properties: true } } } });
  const row = (id: string, fields: Partial<Parameters<typeof conversationCompanies>[1][number]>) => ({ id, userId: null, email: null, emailVerified: false, user: null, ...fields });
  const companies = await conversationCompanies(projectId, [
    // A user of the project: their own.
    row("own", { userId: ada, user: sso }),
    // Only an address, verified, that two users share: the older one's.
    row("shared", { email: "e2e-shared@example.com", emailVerified: true }),
    // The same, unverified: none.
    row("unverified", { email: "e2e-cy@example.com", emailVerified: false }),
    // The team's own account, whose address a user also has: that user's, as for anyone.
    row("team", { userId: owner.id, user: { email: owner.email, emailVerified: true, ssoIdentity: null } }),
  ]);
  expect(Object.fromEntries(companies)).toEqual({ own: "Acme", shared: "Acme", team: "Hooli" });
});

test("once the project's text companies are moved, an Inbox row's companies come from the records: each once, in the order they joined", async () => {
  const owner = await signUp("Owner");
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: true } });
  const { id: projectId } = await createProject(owner);
  const ada = await upsertProjectUser(projectId, "ada", { name: "Ada", email: "e2e-ada@example.com", properties: { company: "Acme" } });
  // At Globex first (the API's, with a domain), and at a later "ACME" (another external id): one Acme, as Users groups them.
  const globex = await prisma.company.create({ data: { projectId, externalId: "globex", name: "Globex", domain: "globex.com" } });
  const acme2 = await prisma.company.create({ data: { projectId, externalId: "acme-2", name: "ACME" } });
  await prisma.companyMember.createMany({ data: [{ companyId: globex.id, userId: ada, source: "API", createdAt: new Date(Date.now() - 60_000) }, { companyId: acme2.id, userId: ada, source: "API" }] });
  // Their text says otherwise now (written alone, as a release before CO1 did): the records win.
  await prisma.ssoIdentity.updateMany({ where: { projectId, externalId: "ada" }, data: { properties: { company: "Initech" } } });
  // One a release before CO1 deleted, keeping their membership; one with the team owner's address (the owner's, as for anyone).
  const gone = await upsertProjectUser(projectId, "gone", { name: "Gone", email: "e2e-gone@example.com", properties: { company: "Acme" } });
  await prisma.user.update({ where: { id: gone }, data: { deletedAt: new Date() } });
  await upsertProjectUser(projectId, "team-twin", { name: "Twin", email: owner.email, properties: { company: "Hooli" } });

  const row = (id: string, fields: Partial<Parameters<typeof conversationCompanies>[1][number]>) => ({ id, userId: null, email: null, emailVerified: false, user: null, ...fields });
  const sso = async (userId: string) => ({ userId, user: await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, emailVerified: true, ssoIdentity: { select: { properties: true } } } }) });
  const rows = [
    row("own", await sso(ada)),
    // Only their address, verified: theirs.
    row("address", { email: "e2e-ada@example.com", emailVerified: true }),
    row("deleted", await sso(gone)),
    row("team", { userId: owner.id, user: { email: owner.email, emailVerified: true, ssoIdentity: null } }),
  ];
  // Not moved yet: the text.
  expect(Object.fromEntries(await conversationCompanies(projectId, rows))).toEqual({ own: "Initech", address: "Initech", deleted: "Acme", team: "Hooli" });

  await prisma.project.update({ where: { id: projectId }, data: { textCompaniesMovedAt: new Date() } });
  const theirs = [
    { name: "Globex", domain: "globex.com" },
    { name: "Acme", domain: null },
  ];
  expect(Object.fromEntries(await conversationCompanyRecords(projectId, rows))).toEqual({ own: theirs, address: theirs, team: [{ name: "Hooli", domain: null }] });
  expect(Object.fromEntries(await conversationCompanies(projectId, rows))).toEqual({ own: "Globex, Acme", address: "Globex, Acme", team: "Hooli" });
});

test("a company's domain is the project's oldest record of its name that has one, as companies.list gives it, though not the person's own record", async () => {
  const owner = await signUp("Owner");
  const { id: projectId } = await createProject(owner);
  const ada = await upsertProjectUser(projectId, "ada", { name: "Ada" });
  const bob = await upsertProjectUser(projectId, "bob", { name: "Bob" });
  // Bob at acme-us, with a domain; Ada at a newer "ACME" without one.
  const acmeUs = await prisma.company.create({ data: { projectId, externalId: "acme-us", name: "Acme", domain: "acme.com", createdAt: new Date("2026-01-01") } });
  const acme = await prisma.company.create({ data: { projectId, externalId: "acme-eu", name: "ACME", createdAt: new Date("2026-02-01") } });
  await prisma.companyMember.createMany({ data: [{ companyId: acmeUs.id, userId: bob, source: "API" }, { companyId: acme.id, userId: ada, source: "API" }] });
  await prisma.project.update({ where: { id: projectId }, data: { textCompaniesMovedAt: new Date() } });
  const user = await prisma.user.findUniqueOrThrow({ where: { id: ada }, select: { email: true, emailVerified: true, ssoIdentity: { select: { properties: true } } } });
  const companies = await conversationCompanyRecords(projectId, [{ id: "ada", userId: ada, email: null, emailVerified: false, user }]);
  expect(companies.get("ada")).toEqual([{ name: "Acme", domain: "acme.com" }]);
});
