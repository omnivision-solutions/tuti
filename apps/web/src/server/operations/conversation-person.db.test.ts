import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { PersonPanel, PersonSections } from "@/components/inbox/person-panel";
import { upsertProjectUser } from "@/server/project-users";
import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";

import { getConversationPerson, type Person, personPanel } from "./conversation-person";

/**
 * The panel as a page renders it, its data built by personPanel (as the Users page does; the Inbox reads it with
 * inbox.conversation): beside a conversation, its customer card and their sections.
 */
const Panel = async ({ projectId, person, besides, page, ...props }: { projectId: string; slug: string; person: Person; besides?: number; page?: boolean }) => {
  const details = await personPanel(projectId, person, { besides, all: page });
  const panel = PersonPanel({ ...props, besides, page, details });
  return page ? panel : createElement(Fragment, null, panel, PersonSections({ slug: props.slug, details }));
};

type Project = Awaited<ReturnType<typeof createProject>>;

/** conversations.person for a conversation, as the owner. */
const personOf = (project: Project, owner: { id: string }, number: number) =>
  call(getConversationPerson, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { number });

const conversation = (project: Project, number: number, data: Record<string, unknown>) =>
  prisma.conversation.create({ data: { projectId: project.id, number, subject: `Conversation ${number}`, origin: "WIDGET", ...data } });

test("conversations.person gives one of the project's users as the panel shows them: properties formatted, groups, posts, votes and other conversations", async () => {
  const owner = await signUp();
  const project = await createProject(owner);
  await prisma.project.update({ where: { id: project.id }, data: { propertyFormats: { mrr: { label: "MRR", format: "money", currency: "USD" } } } });
  // The look-alike's group isn't theirs either.
  for (const [key, plan] of [["business", "Business"], ["free", "Free"]]) {
    await prisma.readerGroup.create({ data: { projectId: project.id, key, name: `${plan} plan`, conditions: [{ property: "plan", op: "is", value: plan }] } });
  }
  const userId = await upsertProjectUser(project.id, "sam-1", { name: "Sam Lee", email: "e2e-sam@example.com", properties: { plan: "Business", mrr: 1200 } });
  const board = project.boards[0]!;
  await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: userId, number: 1, title: "Dark mode", status: "PLANNED" } });
  const theirs = await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: owner.id, number: 2, title: "Export to CSV" } });
  await prisma.vote.create({ data: { projectId: project.id, postId: theirs.id, userId } });
  await conversation(project, 1, { userId });
  const earlier = await conversation(project, 2, { userId, status: "CLOSED" });
  await prisma.conversationMessage.create({ data: { projectId: project.id, conversationId: earlier.id, author: "USER", channel: "WIDGET", body: "\nWhere is my invoice?\nThanks" } });
  await conversation(project, 3, { userId, spam: true });

  const result = await personOf(project, owner, 1);
  expect(result).toMatchObject({
    id: "sam-1",
    name: "Sam Lee",
    email: "e2e-sam@example.com",
    verified: true,
    account: true,
    blocked: false,
    maybe: null,
    // As the panel lists them: in the order they're stored (shorter names first).
    properties: [
      { key: "mrr", label: "MRR", value: 1200, text: "$1,200" },
      { key: "plan", label: "Plan", value: "Business", text: "Business" },
    ],
    groups: [{ key: "business", name: "Business plan" }],
    posts: [{ number: 1, title: "Dark mode", status: "planned" }],
    votes: [{ number: 2, title: "Export to CSV", status: "open" }],
    postCount: 1,
    voteCount: 1,
    conversations: [{ number: 2, subject: "Conversation 2", status: "closed", line: "Where is my invoice?" }],
    conversationCount: 1,
  });
  // The web's panel beside conversation #1 shows the same words.
  const html = renderToStaticMarkup(
    await Panel({ projectId: project.id, slug: project.slug, person: { userId, email: null, emailVerified: true }, besides: 1 }),
  );
  for (const text of ["Sam Lee", ">sam-1<", "MRR", "$1,200", "Business plan", "Dark mode", "Export to CSV", "Conversation 2"]) {
    expect(html).toContain(text);
  }
});

test("conversations.person gives someone known only by email: their name once verified, other emails from the address, the spam notice and who they may be, with that user's properties", async () => {
  const owner = await signUp();
  const project = await createProject(owner);
  const person = { email: "e2e-ann@example.com", emailVerified: true, name: "Ann Ash", origin: "EMAIL" };
  await conversation(project, 1, person);
  await conversation(project, 2, person);
  // Someone else's.
  await conversation(project, 3, { ...person, email: "e2e-other@example.com" });
  await prisma.emailBlock.create({ data: { projectId: project.id, email: "e2e-ann@example.com" } });
  // Their properties and groups as the hint's, so the team can tell; never as the writer's own.
  // The look-alike's group isn't theirs either.
  for (const [key, plan] of [["business", "Business"], ["free", "Free"]]) {
    await prisma.readerGroup.create({ data: { projectId: project.id, key, name: `${plan} plan`, conditions: [{ property: "plan", op: "is", value: plan }] } });
  }
  await upsertProjectUser(project.id, "ann-9", { name: "Ann from Acme", email: "e2e-ann@example.com", properties: { plan: "Business" } });

  const result = await personOf(project, owner, 1);
  expect(result).toMatchObject({
    id: null,
    name: "Ann Ash",
    email: "e2e-ann@example.com",
    verified: true,
    account: false,
    blocked: true,
    bounced: false,
    maybe: { name: "Ann from Acme", id: "ann-9", properties: [{ key: "plan", label: "Plan", value: "Business", text: "Business" }], groups: [{ key: "business", name: "Business plan" }] },
    properties: [],
    groups: [],
    posts: [],
    votes: [],
    conversations: [{ number: 2, line: null }],
    conversationCount: 1,
  });
  // A bounce for good says so, apart from a complaint.
  await prisma.emailBlock.update({ where: { projectId_email: { projectId: project.id, email: "e2e-ann@example.com" } }, data: { reason: "BOUNCE" } });
  expect(await personOf(project, owner, 1)).toMatchObject({ blocked: true, bounced: true });
});

test("conversations.person gives a signed-out visitor by the address they typed, not verified, with no name", async () => {
  const owner = await signUp();
  const project = await createProject(owner);
  const visitor = { email: "e2e-vic@example.com", emailVerified: false, visitorHash: "visitor-hash" };
  await conversation(project, 1, { ...visitor, name: "Not Vic" });
  await conversation(project, 2, visitor);

  const result = await personOf(project, owner, 1);
  expect(result).toMatchObject({ id: null, name: null, email: "e2e-vic@example.com", verified: false, account: false, blocked: false, maybe: null });
  expect(result.conversations.map((c) => c.number)).toEqual([2]);
});

test("conversations.person gives someone with neither an account nor an address (an imported contact) no other conversations, not every such one", async () => {
  const owner = await signUp();
  const project = await createProject(owner);
  await conversation(project, 1, { origin: "EMAIL" });
  await conversation(project, 2, { origin: "EMAIL" });

  const result = await personOf(project, owner, 1);
  expect(result).toMatchObject({ name: null, email: null, account: false, conversations: [], conversationCount: 0 });
  // Nor beside it in the web's panel.
  const html = renderToStaticMarkup(await Panel({ projectId: project.id, slug: project.slug, person: { userId: null, email: null, emailVerified: false }, besides: 1 }));
  expect(html).not.toContain("Conversation 2");
});

test("conversations.person gives the companies they're at as the panel shows them: the text before the project's are records, the records after", async () => {
  const owner = await signUp();
  const project = await createProject(owner);
  const userId = await upsertProjectUser(project.id, "kim-5", { name: "Kim", email: "e2e-kim@example.com", properties: { company: "Initech" } });
  // The team's app puts them at two companies since (replacing the text's), the first with its domain.
  for (const [externalId, name, domain] of [["hooli", "Hooli", "hooli.com"], ["globex", "Globex", null]] as const) {
    const company = await prisma.company.create({ data: { projectId: project.id, externalId, name, domain } });
    await prisma.companyMember.deleteMany({ where: { userId, source: "TEXT" } });
    await prisma.companyMember.create({ data: { companyId: company.id, userId, source: "API", createdAt: new Date(Date.now() + (externalId === "hooli" ? 0 : 1000)) } });
  }
  await conversation(project, 1, { userId });
  expect((await personOf(project, owner, 1)).companies).toEqual([{ name: "Initech", domain: null }]);
  await prisma.project.update({ where: { id: project.id }, data: { textCompaniesMovedAt: new Date() } });
  expect((await personOf(project, owner, 1)).companies).toEqual([
    { name: "Hooli", domain: "hooli.com" },
    { name: "Globex", domain: null },
  ]);
});

test("conversations.person gives someone writing from their Tuti account the project's user with its address: their app's id, properties and activity", async () => {
  const owner = await signUp("Test user", `e2e-own_${randomUUID()}@example.com`);
  const project = await createProject(owner);
  // Their app signed them in with the address too (the team often uses its own app): one person, two accounts.
  // Not an older one whose address only looks alike to SQL's ILIKE, where "_" matches anything.
  await upsertProjectUser(project.id, "own-0", { email: owner.email.replace("own_", "ownx"), properties: { plan: "Free" } });
  await prisma.ssoIdentity.updateMany({ where: { projectId: project.id, externalId: "own-0" }, data: { createdAt: new Date(Date.now() - 60_000) } });
  const appUserId = await upsertProjectUser(project.id, "own-1", { name: "Owner in the app", email: owner.email, properties: { plan: "Business" } });
  // Kept in capitals, as an older instance overlapping a deploy may write it.
  await prisma.ssoIdentity.update({ where: { userId: appUserId }, data: { email: owner.email.toUpperCase() } });
  // The look-alike's group isn't theirs either.
  for (const [key, plan] of [["business", "Business"], ["free", "Free"]]) {
    await prisma.readerGroup.create({ data: { projectId: project.id, key, name: `${plan} plan`, conditions: [{ property: "plan", op: "is", value: plan }] } });
  }
  // Another with the address since: as Users counts them, the oldest is them (conversationCompanyRecords); its groups
  // count too, as workflows and the portal count them (groupsOf).
  await prisma.readerGroup.create({ data: { projectId: project.id, key: "beta", name: "Beta", conditions: [{ property: "beta", op: "is", value: "yes" }] } });
  const laterId = await upsertProjectUser(project.id, "own-2", { email: owner.email, properties: { beta: "yes" } });
  await prisma.ssoIdentity.updateMany({ where: { projectId: project.id, externalId: "own-2" }, data: { createdAt: new Date(Date.now() + 60_000) } });
  // Each at a company, as records.
  await prisma.project.update({ where: { id: project.id }, data: { textCompaniesMovedAt: new Date() } });
  for (const [userId, name] of [[appUserId, "Acme"], [laterId, "Globex"]] as const) {
    const company = await prisma.company.create({ data: { projectId: project.id, externalId: name, name } });
    await prisma.companyMember.create({ data: { companyId: company.id, userId, source: "API" } });
  }
  // Emailed from that address: linked to the Tuti account (inbound.ts userWithAddress).
  await conversation(project, 1, { userId: owner.id, origin: "EMAIL" });
  await conversation(project, 2, { userId: appUserId });

  expect(await personOf(project, owner, 1)).toMatchObject({
    id: "own-1",
    email: owner.email.toUpperCase(),
    verified: true,
    maybe: null,
    properties: [{ key: "plan", label: "Plan", value: "Business", text: "Business" }],
    groups: [
      { key: "beta", name: "Beta" },
      { key: "business", name: "Business plan" },
    ],
    companies: [{ name: "Acme", domain: null }],
    conversations: [{ number: 2 }],
  });
  // And the other way: beside the one their app user started, what they did from their Tuti account (a teammate's) is theirs too.
  await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "Dark mode" } });
  // Someone else's post both their accounts voted for: one vote of theirs.
  const exports = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: (await signUp()).id, number: 2, title: "Exports" } });
  await prisma.vote.createMany({ data: [owner.id, appUserId].map((userId) => ({ projectId: project.id, postId: exports.id, userId })) });
  // So is an email from their address, verified, that no account wrote; not one whose address isn't (anyone can type it).
  await conversation(project, 3, { email: owner.email, emailVerified: true, origin: "EMAIL" });
  await conversation(project, 4, { email: owner.email, emailVerified: false, origin: "EMAIL" });
  const theirs = await personOf(project, owner, 2);
  expect(theirs).toMatchObject({ id: "own-1", posts: [{ number: 1, title: "Dark mode" }], votes: [{ number: 2, title: "Exports" }], voteCount: 1 });
  expect(theirs.votes).toHaveLength(1);
  expect(theirs.conversations.map((c) => c.number).sort()).toEqual([1, 3]);
  // Not an unverified account's address: anyone can type one.
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: false } });
  expect(await personOf(project, owner, 1)).toMatchObject({ id: null, properties: [], conversations: [] });
});
