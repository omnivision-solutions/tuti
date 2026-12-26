import { prisma } from "@tuti/db";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { deleteUser, userAccounts } from "@/server/operations/users";
import { upsertProjectUser } from "@/server/project-users";
import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";

import { createElement, Fragment } from "react";

import { PersonPanel, PersonSections } from "./person-panel";
import { type Person, personPanel } from "@/server/operations/conversation-person";

/**
 * The panel as a page renders it, its data built by personPanel (as the Users page does; the Inbox reads it with
 * inbox.conversation): beside a conversation, its customer card and their sections.
 */
const Panel = async ({ projectId, person, besides, page, ...props }: { projectId: string; slug: string; person: Person; besides?: number; page?: boolean }) => {
  const details = await personPanel(projectId, person, { besides, all: page });
  const panel = PersonPanel({ ...props, besides, page, details });
  return page ? panel : createElement(Fragment, null, panel, PersonSections({ slug: props.slug, details }));
};

test("the hint finds the project's user whatever the capitals in their saved address, and only in that project", async () => {
  const project = await createProject(await signUp());
  const userId = await upsertProjectUser(project.id, "kim-1", { name: "Kim Lee" });
  // As an older instance may have saved it.
  await prisma.ssoIdentity.update({ where: { userId }, data: { email: "E2E-Kim@Example.com" } });
  // Beside a conversation from someone who typed the address signed out.
  const maybe = async (projectId: string, email = "e2e-kim@example.com") => (await personPanel(projectId, { userId: null, email, emailVerified: false })).maybe;
  expect(await maybe(project.id)).toMatchObject({ name: "Kim Lee", id: "kim-1" });
  // Nor for an address theirs only looks like to SQL's LIKE, where "_" matches anything; an account that posted here neither.
  expect(await maybe(project.id, "e2e-k_m@example.com")).toBeNull();
  const account = await prisma.user.create({ data: { id: crypto.randomUUID(), name: "Lee", email: "E2E-Lee@example.com", emailVerified: true } });
  await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: account.id, number: 1, title: "Dark mode" } });
  expect(await maybe(project.id, "e2e-lee@example.com")).toMatchObject({ name: "Lee", id: null });
  expect(await maybe(project.id, "e2e-l_e@example.com")).toBeNull();
  const other = await createProject(await signUp());
  expect(await maybe(other.id)).toBeNull();
});

test("beside a conversation, someone writing without an account shows as the user with their address, with that user's id, groups and properties, and a pill that they aren't signed in", async () => {
  const project = await createProject(await signUp());
  await upsertProjectUser(project.id, "kim-1", { name: "Kim Lee", email: "e2e-kim@example.com", properties: { plan: "Business", company: "Acme" } });
  await prisma.readerGroup.create({ data: { projectId: project.id, key: "business", name: "Business plan", conditions: [{ property: "plan", op: "is", value: "Business" }] } });
  const card = async (person: Person) =>
    renderToStaticMarkup(await Panel({ projectId: project.id, slug: project.slug, person, besides: 1 })).match(/<aside aria-label="About them"[\s\S]*?<\/aside>/)![0];
  const text = (html: string) => html.replace(/<[^>]+>/g, "|");
  // A visitor who typed the address: named as the user, with the pill, the address to copy and the user's id to copy.
  const typed = await card({ userId: null, email: "e2e-kim@example.com", emailVerified: false });
  expect(text(typed)).toMatch(/\|Kim Lee\|+Not signed in\|/);
  // A state pill as every other: its dot, then its words (design.md, Status).
  expect(typed).toMatch(/<span aria-hidden="true" class="[^"]*rounded-full bg-status-under-review"><\/span>Not signed in/);
  expect(typed).toMatch(/<button[^>]*title="e2e-kim@example.com"[^>]*>e2e-kim@example.com<\/button>/);
  expect(typed).toMatch(/<button[^>]*title="kim-1"[^>]*>kim-1<\/button>/);
  expect(typed).not.toContain("Not verified");
  expect(typed).toMatch(/<dl aria-label="Kim Lee&#x27;s properties"[^>]*>.*Business/);
  expect(typed).toContain(">Business plan<");
  // The address isn't verified, so the company isn't on a line of its own: it stays a property.
  expect(typed).toContain(">Company</dt>");
  // An email from the address: still not signed in; its company on the company line, not again as a property.
  const emailed = await card({ userId: null, email: "e2e-kim@example.com", emailVerified: true, name: "Kim" });
  expect(emailed).toContain("Not signed in");
  expect(emailed).toContain("/users/companies/Acme\"");
  expect(emailed).not.toContain(">Company</dt>");
  // An address nobody verified, and no user with it: named by the address, said not verified.
  const stranger = await card({ userId: null, email: "e2e-nobody@example.com", emailVerified: false });
  expect(text(stranger)).toMatch(/\|e2e-nobody@example.com\|+Not verified\|/);
  expect(stranger).not.toContain("<button");
  // Neither an address nor a name (an imported contact): no pill.
  expect(await card({ userId: null, email: null, emailVerified: false })).not.toMatch(/Not verified|Not signed in/);
});

test("a user's page lists what they did with every account that is them, as Users counts it; not spam", async () => {
  const project = await createProject(await signUp());
  const userId = await upsertProjectUser(project.id, "bea-2", { name: "Bea Byte", email: "e2e-bea@example.com" });
  // Signed in to the portal another way, with the address verified (in capitals, as older accounts kept it).
  const portal = await prisma.user.create({ data: { id: crypto.randomUUID(), name: "Bea", email: "E2E-Bea@example.com", emailVerified: true } });
  const board = project.boards[0]!;
  const post = await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: (await signUp()).id, number: 1, title: "Dark mode" } });
  await prisma.vote.create({ data: { projectId: project.id, postId: post.id, userId: portal.id } });
  // An email from the address, and one marked as spam.
  for (const [number, spam] of [[1, false], [2, true]] as const) {
    await prisma.conversation.create({
      data: { projectId: project.id, number, subject: spam ? "Cheap pills" : "Invoices", origin: "EMAIL", email: "e2e-bea@example.com", emailVerified: true, spam },
    });
  }
  // Not an account whose address only looks alike to SQL's ILIKE, where "_" matches anything.
  const underscored = await upsertProjectUser(project.id, "bea-3", { email: "e2e-b_a@example.com" });
  await prisma.user.create({ data: { id: crypto.randomUUID(), name: "Bea's twin", email: "e2e-bxa@example.com", emailVerified: true } });
  expect(await userAccounts({ userId: underscored, email: "e2e-b_a@example.com" })).toEqual([underscored]);
  const accounts = await userAccounts({ userId, email: "e2e-bea@example.com" });
  expect(accounts.sort()).toEqual([userId, portal.id].sort());
  const html = renderToStaticMarkup(
    await Panel({ projectId: project.id, slug: project.slug, person: { userId, email: "e2e-bea@example.com", emailVerified: true, accounts } }),
  );
  expect(html).toContain("Dark mode");
  expect(html).toContain("Invoices");
  expect(html).not.toContain("Cheap pills");
});

test("someone who marked the project's email as spam says so: replies aren't emailed to them any more", async () => {
  const project = await createProject(await signUp());
  const other = await createProject(await signUp());
  const ids = await Promise.all([project, other].map((p) => upsertProjectUser(p.id, "ann-3", { name: "Ann Ash", email: "E2E-Ann@example.com" })));
  // Their page in Users, and beside a conversation in the Inbox.
  const panel = async (p: typeof project, userId: string, page: boolean) =>
    renderToStaticMarkup(await Panel({ projectId: p.id, slug: p.slug, person: { userId, email: null, emailVerified: true }, page }));
  const notice = "Marked your email as spam, so replies aren&#x27;t emailed to them any more.";
  expect(await panel(project, ids[0]!, true)).not.toContain(notice);
  // As SES's complaint saves it: lowercase.
  await prisma.emailBlock.create({ data: { projectId: project.id, email: "e2e-ann@example.com" } });
  expect(await panel(project, ids[0]!, true)).toContain(notice);
  expect(await panel(project, ids[0]!, false)).toContain(notice);
  // Only that project's.
  expect(await panel(other, ids[1]!, true)).not.toContain(notice);
  // An address that bounced for good (mistyped, say) isn't shown as one that complained.
  await prisma.emailBlock.create({ data: { projectId: other.id, email: "e2e-ann@example.com", reason: "BOUNCE" } });
  const bounced = await panel(other, ids[1]!, false);
  expect(bounced).toContain("Their address doesn&#x27;t take email, so replies aren&#x27;t emailed to it any more.");
  expect(bounced).not.toContain(notice);
});

test("Inbox shows every property in its customer card, with no Company section, while Users shows them all", async () => {
  const project = await createProject(await signUp());
  const panel = async (externalId: string, properties: Record<string, string | number>) => {
    const userId = await upsertProjectUser(project.id, externalId, { name: externalId, properties });
    const props = { projectId: project.id, slug: project.slug, person: { userId, email: null, emailVerified: true }, besides: 1 };
    const html = renderToStaticMarkup(await Panel(props));
    const card = html.match(/<aside aria-label="About them"[\s\S]*?<\/aside>/)![0];
    const values = (body: string) => [...body.matchAll(/<dd[^>]*>([^<]*)<\/dd>/g)].map((m) => m[1]);
    const page = renderToStaticMarkup(await Panel({ ...props, page: true }));
    expect(values(page).sort()).toEqual(Object.values(properties).map(String).sort());
    return values(card);
  };
  // Company, plan and seats are properties like any other, in the order they're stored.
  expect((await panel("lee-1", { role: "admin", seats: 40, Company: "Initech", plan: "Business", region: "EU" })).sort()).toEqual(["40", "Business", "EU", "Initech", "admin"]);
});

test("a user the project's app deleted shows as Deleted user, with no address (their account's is a placeholder)", async () => {
  const owner = await signUp();
  const project = await createProject(owner);
  const userId = await upsertProjectUser(project.id, "dee-4", { name: "Dee Dot", email: "e2e-dee@example.com" });
  await call(deleteUser, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { user: "dee-4" });
  // Beside a conversation, where the panel names them.
  const html = renderToStaticMarkup(await Panel({ projectId: project.id, slug: project.slug, person: { userId, email: null, emailVerified: true } }));
  expect(html).toContain("Deleted user");
  expect(html).not.toContain(".invalid");
  expect(html).not.toContain("e2e-dee");
});

test("before the project's text companies are records, beside a conversation their `company` property is their company, by their account or their verified address", async () => {
  const project = await createProject(await signUp());
  const userId = await upsertProjectUser(project.id, "dee-4", { name: "Dee", email: "e2e-dee@example.com", properties: { company: "Acme" } });
  const companies = async (person: Person) => (await personPanel(project.id, person)).companies;
  expect(await companies({ userId, email: null, emailVerified: true })).toEqual([{ name: "Acme", domain: null }]);
  expect(await companies({ userId: null, email: "e2e-dee@example.com", emailVerified: true })).toEqual([{ name: "Acme", domain: null }]);
  expect(await companies({ userId: null, email: "e2e-dee@example.com", emailVerified: false })).toEqual([]);
});

test("beside a conversation, the `company` property isn't listed again when the companies line names it, and stays when it names another", async () => {
  const project = await createProject(await signUp());
  const ada = await upsertProjectUser(project.id, "ada-5", { name: "Ada", properties: { company: " acme" } });
  const bea = await upsertProjectUser(project.id, "bea-5", { name: "Bea", properties: { company: "Initech" } });
  // Bea's company since, set by the team's app (which replaces her text one).
  const hooli = await prisma.company.create({ data: { projectId: project.id, externalId: "hooli", name: "Hooli" } });
  await prisma.companyMember.deleteMany({ where: { userId: bea } });
  await prisma.companyMember.create({ data: { companyId: hooli.id, userId: bea, source: "API" } });
  await prisma.project.update({ where: { id: project.id }, data: { textCompaniesMovedAt: new Date() } });
  const panel = async (userId: string) =>
    renderToStaticMarkup(await Panel({ projectId: project.id, slug: project.slug, person: { userId, email: null, emailVerified: true }, besides: 1 }));
  const adaPanel = await panel(ada);
  expect(adaPanel).toContain("/users/companies/acme\"");
  // Her only property is that company: no Properties beside the conversation, not even an empty one…
  expect(adaPanel).not.toContain("<dt");
  expect(adaPanel).not.toContain(">Properties<");
  // …while her own page in Users (no companies line there) keeps it in its card.
  const adaPage = renderToStaticMarkup(await Panel({ projectId: project.id, slug: project.slug, person: { userId: ada, email: null, emailVerified: true }, page: true }));
  expect(adaPage).toMatch(/<dt[^>]*>Company<\/dt><dd[^>]*> ?acme<\/dd>/);
  const beaPanel = await panel(bea);
  expect(beaPanel).toContain("/users/companies/Hooli");
  expect(beaPanel).toMatch(/<dt[^>]*>Company<\/dt><dd[^>]*>Initech<\/dd>/);
});

test("beside a conversation in the Inbox, up to 20 of their posts, votes and other conversations; conversations.person's 5", async () => {
  const owner = await signUp();
  const project = await createProject(owner);
  const userId = await upsertProjectUser(project.id, "pat-6", { name: "Pat" });
  const author = (await signUp()).id;
  for (let number = 1; number <= 24; number++) {
    await prisma.conversation.create({ data: { projectId: project.id, number, subject: `Question ${number}`, origin: "WIDGET", userId } });
    const mine = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: userId, number, title: `Mine ${number}` } });
    const theirs = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: author, number: 100 + number, title: `Theirs ${number}` } });
    await prisma.vote.createMany({ data: [mine, theirs].map((post) => ({ projectId: project.id, postId: post.id, userId })) });
  }
  const person = { userId, email: null, emailVerified: true };
  const beside = await personPanel(project.id, person, { besides: 1, inbox: { userId: owner.id, view: "open", q: "" } });
  expect([beside.conversations.length, beside.posts.length, beside.votes.length]).toEqual([20, 20, 20]);
  expect([beside.conversationCount, beside.postCount, beside.voteCount]).toEqual([23, 24, 24]);
  // Feedback lists all 20 of their posts and all 20 votes, not 20 between them.
  const feedback = renderToStaticMarkup(PersonSections({ slug: project.slug, details: beside })).match(/<section aria-label="Feedback"[\s\S]*?<\/section>/)![0];
  expect(feedback.match(/href="[^"]*\/p\/\d+"/g)).toHaveLength(40);
  const api = await personPanel(project.id, person, { besides: 1 });
  expect([api.conversations.length, api.posts.length, api.votes.length]).toEqual([5, 5, 5]);
});
