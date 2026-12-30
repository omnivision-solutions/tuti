import { prisma } from "@tuti/db";
import { moveProjectTextCompanies } from "@tuti/jobs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { generateMetadata } from "@/app/app/(workspace)/[project]/p/[number]/page";
import { FeedbackPane } from "@/components/feedback-pane";
import { call } from "@/test/call";
import { actAs, callerNow, createProject, signUp } from "@/test/helpers";

import { updateProject } from "./more";
import { getTeamPost } from "./team-post";
import { deleteUser, syncUsersOperation } from "./users";

/** A post's page (posts.team) and Feedback's pane beside the list (posts.pane), as they read through the router. */

async function setUp() {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "Dark mode", body: "Please." } });
  actAs(owner);
  return { owner, project };
}

test("Feedback's pane with a number no post has says so beside the list, not a page that isn't there", async () => {
  const { project } = await setUp();
  const pane = async (number: number) => renderToStaticMarkup(await FeedbackPane({ projectSlug: project.slug, number, close: "/back" }));
  // A post there: its read has it (rendering it needs the app's router, for its controls).
  expect((await (await callerNow()).posts.pane({ project: project.slug, number: 1 })).post).toMatchObject({ number: 1, title: "Dark mode" });
  expect(await pane(7)).toContain("There&#x27;s no post #7 here.");
});

test("a post's Merge into… offers the posts like it first, then the rest by votes", async () => {
  const { owner, project } = await setUp();
  const post = (number: number, title: string, voteCount: number) =>
    prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number, title, voteCount } });
  await post(2, "Exports", 5);
  await post(3, "Dark mode in the editor", 0);
  const page = await (await callerNow()).posts.team({ project: project.slug, number: 1 });
  expect(page.like.map((p) => p.title)).toEqual(["Dark mode in the editor"]);
  expect(page.candidates.map((p) => p.title)).toEqual(["Dark mode in the editor", "Exports"]);
});

test("a post's page is titled with the post for the team; an address with no post is no title, not an error", async () => {
  const { project } = await setUp();
  const title = (number: string) => generateMetadata({ params: Promise.resolve({ project: project.slug, number }) } as never).then((metadata) => metadata.title);
  expect(await title("1")).toMatch(/^Dark mode/);
  expect(await title("x")).toBe("Feedback");
  expect(await title(String(2 ** 31))).toBe("Feedback");
  // Someone off the team, though they may post here (a public post): not its title, a page that isn't there.
  actAs(await signUp("Outsider"));
  await expect(title("1")).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
});

test.each([
  { from: "the text", moved: false },
  { from: "the records", moved: true },
])("a post's voters by company, from $from: each person once, names as one whatever their case and spaces, with Who's asking's total; the deleted left out", async ({ moved }) => {
  const { owner, project } = await setUp();
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  // Ada also signs in to the portal with her own account, at the address the app gave her (verified): one person.
  const portalAda = await signUp("Ada");
  await prisma.user.update({ where: { id: portalAda.id }, data: { emailVerified: true } });
  await call(syncUsersOperation, team, {
    users: [
      { id: "a", name: "Ada", email: portalAda.email, properties: { company: "Acme", mrr: 100 } },
      // Spelled otherwise: the same company, named as most of the project's users spell it (Fay doesn't vote).
      { id: "b", name: "Bea", properties: { company: " acme ", mrr: 50 } },
      { id: "f", name: "Fay", properties: { company: "Acme" } },
      { id: "c", name: "Cy", properties: { company: "Globex", mrr: 10 } },
      { id: "d", name: "Dee", properties: { company: "Initech" } },
      { id: "e", name: "Eve" },
    ],
  });
  // An older release's people: their text alone. Until it's moved, read from the text; then from the records the job made.
  await prisma.companyMember.deleteMany({ where: { company: { projectId: project.id } } });
  if (moved) {
    await moveProjectTextCompanies(project.id);
  }
  const post = await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: 1 } });
  const identities = await prisma.ssoIdentity.findMany({ where: { projectId: project.id } });
  await prisma.vote.createMany({
    data: [...identities.filter((identity) => identity.externalId !== "f").map((identity) => identity.userId), portalAda.id].map((userId) => ({ projectId: project.id, postId: post.id, userId })),
  });
  const companies = async () => (await call(getTeamPost, team, { number: 1 })).companies;
  expect(await companies()).toEqual({
    count: 3,
    top: [
      { name: "Acme", voters: 2, total: null },
      { name: "Globex", voters: 1, total: null },
      { name: "Initech", voters: 1, total: null },
    ],
  });
  await call(updateProject, team, { askingProperty: "mrr" });
  await call(deleteUser, team, { user: "c" });
  expect(await companies()).toEqual({
    count: 2,
    top: [
      { name: "Acme", voters: 2, total: 150 },
      { name: "Initech", voters: 1, total: null },
    ],
  });
});

test("a post's page lists the first few of its voters' companies, the most voters first, and how many there are", async () => {
  const { owner, project } = await setUp();
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const names = ["Acme", "Acme", "Globex", "Hooli", "Initech", "Stark", "Umbrella", "Wayne"];
  await call(syncUsersOperation, team, { users: names.map((company, i) => ({ id: `u${i}`, name: `Person ${i}`, properties: { company } })) });
  const post = await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: 1 } });
  const identities = await prisma.ssoIdentity.findMany({ where: { projectId: project.id } });
  await prisma.vote.createMany({ data: identities.map(({ userId }) => ({ projectId: project.id, postId: post.id, userId })) });
  const { companies } = await call(getTeamPost, team, { number: 1 });
  expect(companies.count).toBe(7);
  expect(companies.top.map((company) => [company.name, company.voters])).toEqual([
    ["Acme", 2],
    ["Globex", 1],
    ["Hooli", 1],
    ["Initech", 1],
    ["Stark", 1],
  ]);
});

test("a post's page counts all the conversations linked to it, past the few it lists, without spam or another post's", async () => {
  const { owner, project } = await setUp();
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const other = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 2, title: "Exports" } });
  await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 3, title: "Imports" } });
  const post = await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: 1 } });
  const link = (number: number, postId: string, spam = false) =>
    prisma.conversation.create({ data: { projectId: project.id, number, subject: `Conversation ${number}`, origin: "API", spam, posts: { create: { postId } } } });
  for (let number = 1; number <= 12; number++) {
    await link(number, post.id, number === 12);
  }
  await link(13, other.id);
  const counts = await Promise.all([1, 2, 3].map(async (number) => (await call(getTeamPost, team, { number })).post.conversationCount));
  expect(counts).toEqual([11, 1, 0]);
});
