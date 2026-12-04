import { prisma } from "@tuti/db";
import { beforeEach, expect, test } from "vitest";

import { upsertProjectUser } from "@/server/project-users";
import { callerAs, createProject, signUp, type TestUser } from "@/test/helpers";

/** A company's page (companies.page): every record of its name, its people once, their votes and conversations. */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
});

const page = async (name: string, p = project, who = owner) => (await callerAs(who)).companies.page({ project: p.slug, name });

let numbers = 0;
const post = (p: typeof project, authorId: string, title: string) =>
  prisma.post.create({ data: { projectId: p.id, boardId: p.boards[0]!.id, authorId, number: ++numbers, title } });
const vote = (p: typeof project, postId: string, userId: string, day: number) =>
  prisma.vote.create({ data: { projectId: p.id, postId, userId, createdAt: new Date(Date.UTC(2026, 10, day)) } });
const conversation = (p: typeof project, number: number, subject: string, data: { userId?: string; email?: string; spam?: boolean; day: number }) =>
  prisma.conversation.create({
    data: {
      projectId: p.id,
      number,
      subject,
      status: "OPEN",
      origin: data.email ? "EMAIL" : "WIDGET",
      userId: data.userId,
      email: data.email,
      emailVerified: !!data.email,
      spam: data.spam ?? false,
      lastMessageAt: new Date(Date.UTC(2026, 10, data.day)),
    },
  });

test("records whose names differ in case are one page: each record's facts, their people once, votes per post once, conversations; nobody deleted, nothing of another project's", async () => {
  await prisma.project.update({ where: { id: project.id }, data: { textCompaniesMovedAt: new Date() } });
  const [ada, bob, dee] = await Promise.all([
    upsertProjectUser(project.id, "ada", { name: "Ada", email: "e2e-ada@example.com" }),
    upsertProjectUser(project.id, "bob", { name: "Bob", email: "e2e-bob@example.com" }),
    upsertProjectUser(project.id, "dee", { name: "Dee", email: "e2e-dee@example.com" }),
  ]);
  const us = await prisma.company.create({ data: { projectId: project.id, externalId: "acme-us", name: "Acme", domain: "acme.com", properties: { plan: "enterprise" } } });
  const eu = await prisma.company.create({ data: { projectId: project.id, externalId: "acme-eu", name: "ACME ", properties: { mrr: 4800 } } });
  // Ada at both (and twice at one), Bob at one; Dee deleted, her membership left behind as a release before CO1 did.
  await prisma.companyMember.createMany({
    data: [
      { companyId: us.id, userId: ada, source: "API" },
      { companyId: us.id, userId: ada, source: "SSO" },
      { companyId: eu.id, userId: ada, source: "API" },
      { companyId: eu.id, userId: bob, source: "IDENTIFY" },
      { companyId: us.id, userId: dee, source: "API" },
    ],
  });
  await prisma.user.update({ where: { id: dee }, data: { deletedAt: new Date() } });

  const [export_, darkMode, bobs] = await Promise.all([post(project, owner.id, "CSV export"), post(project, owner.id, "Dark mode"), post(project, bob, "Bob's own idea")]);
  // Another project's Acme, its people, votes and conversations: never on this one's page.
  const otherOwner = await signUp();
  const other = await createProject(otherOwner);
  const [eve, theirs, theirPost] = await Promise.all([
    upsertProjectUser(other.id, "eve", { name: "Eve" }),
    prisma.company.create({ data: { projectId: other.id, name: "acme" } }),
    post(other, owner.id, "Their post"),
    prisma.project.update({ where: { id: other.id }, data: { textCompaniesMovedAt: new Date() } }),
  ]);
  await Promise.all([
    vote(project, export_.id, ada, 1),
    vote(project, export_.id, bob, 2),
    vote(project, darkMode.id, ada, 3),
    vote(project, darkMode.id, dee, 4),
    // Everyone votes for their own: not counted.
    vote(project, bobs.id, bob, 5),
    conversation(project, 1, "Invoices", { userId: ada, day: 1 }),
    // From Bob's address, verified, signed out.
    conversation(project, 2, "Seats", { email: "e2e-bob@example.com", day: 2 }),
    conversation(project, 3, "Cheap pills", { userId: ada, spam: true, day: 3 }),
    conversation(project, 4, "Dee's question", { userId: dee, day: 4 }),
    prisma.companyMember.create({ data: { companyId: theirs.id, userId: eve, source: "API" } }),
    vote(other, theirPost.id, eve, 6),
    conversation(other, 1, "Their conversation", { userId: eve, day: 6 }),
  ]);

  const { company } = await page("acme");
  expect(company).toEqual({
    name: "Acme",
    records: [
      { id: us.id, externalId: "acme-us", domain: "acme.com", properties: [{ key: "plan", label: "Plan", text: "enterprise" }] },
      { id: eu.id, externalId: "acme-eu", domain: null, properties: [{ key: "mrr", label: "MRR", text: "4,800" }] },
    ],
    people: {
      items: [
        { id: "ada", name: "Ada", email: "e2e-ada@example.com", image: null },
        { id: "bob", name: "Bob", email: "e2e-bob@example.com", image: null },
      ],
      total: 2,
    },
    votes: {
      items: [
        { number: darkMode.number, title: "Dark mode", status: "OPEN", votes: 1 },
        { number: export_.number, title: "CSV export", status: "OPEN", votes: 2 },
      ],
      total: 2,
    },
    conversations: {
      items: [
        { number: 2, subject: "Seats", status: "OPEN", lastMessageAt: new Date(Date.UTC(2026, 10, 2)), who: "Bob" },
        { number: 1, subject: "Invoices", status: "OPEN", lastMessageAt: new Date(Date.UTC(2026, 10, 1)), who: "Ada" },
      ],
      total: 2,
    },
  });
  expect((await page("ACME", other, otherOwner)).company).toMatchObject({ name: "acme", records: [{ id: theirs.id }], people: { total: 1 }, votes: { total: 1 }, conversations: { total: 1 } });
  expect((await page("Globex")).company).toBeNull();
});

test("before the project's text companies are moved, its people are those whose text matches trimmed and lowercase", async () => {
  await upsertProjectUser(project.id, "ann", { name: "Ann", properties: { company: "Initech" } });
  await upsertProjectUser(project.id, "cal", { name: "Cal", properties: { company: " INITECH" } });
  await upsertProjectUser(project.id, "dan", { name: "Dan", properties: { company: "Initrode" } });
  // None at the record: only the text says who's there.
  await prisma.companyMember.deleteMany({ where: { company: { projectId: project.id } } });

  const { company } = await page("initech ");
  expect(company?.people.items.map((person) => person.id)).toEqual(["ann", "cal"]);
});

test("each part pages by its own offset, 25 at a time; a merged post's votes aren't listed, a held one's are", async () => {
  const people = Array.from({ length: 26 }, (_, i) => ({ id: `p-${String(i).padStart(2, "0")}`, name: `Person ${String(i).padStart(2, "0")}`, properties: { company: "Hooli" } }));
  await (await callerAs(owner)).users.sync({ project: project.slug, users: people });
  const first = (await prisma.ssoIdentity.findUniqueOrThrow({ where: { projectId_externalId: { projectId: project.id, externalId: "p-00" } } })).userId;
  // 26 posts they voted on and 26 conversations, the oldest first.
  await Promise.all(
    Array.from({ length: 26 }, async (_, i) => {
      const day = i + 1;
      await vote(project, (await post(project, owner.id, `Post ${day}`)).id, first, day);
      await conversation(project, day, `Conversation ${day}`, { userId: first, day });
    }),
  );
  const kept = await prisma.post.findFirstOrThrow({ where: { projectId: project.id, title: "Post 26" } });
  const merged = await post(project, owner.id, "Merged");
  await prisma.post.update({ where: { id: merged.id }, data: { duplicateOfId: kept.id } });
  await vote(project, merged.id, first, 27);
  // A held one is the team's to see, as their other pages show it.
  const held = await post(project, owner.id, "Held");
  await prisma.post.update({ where: { id: held.id }, data: { heldAt: new Date() } });
  await vote(project, held.id, first, 28);

  const { company } = await (await callerAs(owner)).companies.page({ project: project.slug, name: "hooli", people: 25, votes: 25, conversations: 25 });
  expect(company?.people).toEqual({ items: [expect.objectContaining({ id: "p-25" })], total: 26 });
  expect(company?.votes).toEqual({ items: [expect.objectContaining({ title: "Post 2", votes: 1 }), expect.objectContaining({ title: "Post 1" })], total: 27 });
  expect(company?.conversations).toEqual({ items: [expect.objectContaining({ subject: "Conversation 1" })], total: 26 });
  const firstPage = (await (await callerAs(owner)).companies.page({ project: project.slug, name: "hooli" })).company;
  expect(firstPage?.votes.items.map((p) => p.title)).toEqual(["Held", ...Array.from({ length: 24 }, (_, i) => `Post ${26 - i}`)]);
});

test("a post's count is of people: one voting from their app's account and a portal account with their address verified counts once", async () => {
  await prisma.project.update({ where: { id: project.id }, data: { textCompaniesMovedAt: new Date() } });
  const ada = await upsertProjectUser(project.id, "ada", { name: "Ada", email: "e2e-ada@example.com" });
  const portal = await prisma.user.create({ data: { id: crypto.randomUUID(), name: "Ada", email: "e2e-ada@example.com", emailVerified: true } });
  const acme = await prisma.company.create({ data: { projectId: project.id, name: "Acme" } });
  await prisma.companyMember.create({ data: { companyId: acme.id, userId: ada, source: "API" } });
  const darkMode = await post(project, owner.id, "Dark mode");
  await Promise.all([vote(project, darkMode.id, ada, 1), vote(project, darkMode.id, portal.id, 2)]);

  expect((await page("acme")).company?.votes).toEqual({ items: [expect.objectContaining({ title: "Dark mode", votes: 1 })], total: 1 });
});
