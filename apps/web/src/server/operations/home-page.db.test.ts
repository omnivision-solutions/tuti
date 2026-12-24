import { type Product, prisma } from "@tuti/db";
import { answersEnabled } from "@tuti/shared";
import { billingFile } from "@tuti/testkit";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { HomeOverview } from "@/server/home";
import { call } from "@/test/call";
import { actAs, addMember, callerAs, createProject, landArticleEdit, signUp, type TestUser } from "@/test/helpers";

import { createPost } from "./create";
import { createArticle, publishArticle } from "./docs";
import type { HomeNumbers } from "./home";

/** A project's Home (home.page): an import's progress is the owners' and admins' only, as imports.get is. */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
  // One that ended: Home shows its result for a few days after.
  await prisma.dataImport.create({ data: { projectId: project.id, source: "FEATUREBASE", startedById: owner.id, parts: ["contacts"], step: "contacts", state: "FAILED" } });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const home = async (who: TestUser) => (await callerAs(who)).home.page({ project: project.slug });

test("an owner's Home has the latest import; a member's has none", async () => {
  expect(await home(owner)).toMatchObject({ admin: true, imported: expect.objectContaining({ state: "failed" }) });
  expect(await home(await addMember(project.id, "MEMBER"))).toMatchObject({ admin: false, imported: null });
});

/** Home's numbers: the last 30 days against the 30 before, the first four tiles for products that are on and the server can do. */
const numbers = async () => (await home(owner)).numbers as HomeNumbers | null;
const switchOff = (products: Product[]) => prisma.project.update({ where: { id: project.id }, data: { productsOff: products } });

test("a team using everything: conversations, the AI's share, first reply and searches that found nothing; article views where the AI can't answer", async () => {
  // Every product on, though only Feedback was picked: the picks steer sample content, not Home (ST42).
  await prisma.project.update({ where: { id: project.id }, data: { uses: ["feedback"] } });
  vi.stubEnv("OPENAI_API_KEY", "sk-or-v1-test");
  expect(answersEnabled()).toBe(true);
  await prisma.conversation.create({ data: { projectId: project.id, number: 1, subject: "Can't log in", status: "OPEN", origin: "API", lastMessageAt: new Date() } });
  const read = (await numbers())!;
  expect(read).toMatchObject({ tiles: ["conversations", "answered", "firstReply", "searches"], sample: false, range: { key: "30d" } });
  expect(read.inbox!.totals.conversations).toBe(1);
  expect(read.feedback).toBeNull();

  vi.stubEnv("OPENAI_API_KEY", "");
  expect(answersEnabled()).toBe(false);
  expect(await numbers()).toMatchObject({ tiles: ["conversations", "firstReply", "searches", "views"], ai: null });
});

test("a team with only Feedback on: new posts and votes, counted by day with the 30 days before", async () => {
  await switchOff(["INBOX", "HELP_CENTER", "CHANGELOG"]);
  const post = await prisma.post.create({ data: { projectId: project.id, boardId: (await prisma.board.findFirstOrThrow({ where: { projectId: project.id } })).id, number: 100, title: "Dark mode", authorId: owner.id } });
  await prisma.vote.create({ data: { projectId: project.id, postId: post.id, userId: owner.id } });
  // One from 40 days ago: the days before's.
  await prisma.post.create({ data: { projectId: project.id, boardId: post.boardId, number: 101, title: "Exports", authorId: owner.id, createdAt: new Date(Date.now() - 40 * 86_400_000) } });
  // One from this month merged into Dark mode: Dark mode's, not a new post of its own.
  await prisma.post.create({ data: { projectId: project.id, boardId: post.boardId, number: 102, title: "Night theme", authorId: owner.id, duplicateOfId: post.id } });
  const read = (await numbers())!;
  expect(read.tiles).toEqual(["posts", "votes"]);
  expect([read.feedback!.daily.posts.reduce((a, b) => a + b), read.feedback!.daily.votes.reduce((a, b) => a + b)]).toEqual([1, 1]);
  expect(read.feedback!.before).toEqual({ posts: 1, votes: 0 });
});

test("a team with only Changelog on has no numbers", async () => {
  await switchOff(["FEEDBACK", "INBOX", "HELP_CENTER"]);
  expect(await numbers()).toBeNull();
});

test("a plan without Reporting, or with under 30 days of it: made-up numbers (for the upgrade card)", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  await prisma.project.update({ where: { id: project.id }, data: { plan: "free" } });
  const read = (await numbers())!;
  expect(read).toMatchObject({ sample: true, hint: null });
  expect(read.inbox!.totals.conversations).toBeGreaterThan(0);
  // Reporting with fewer days than Home's 30: the same.
  vi.stubEnv("BILLING_CONFIG", billingFile((_, { pro }) => { pro.limits.reportingDays = 14; }));
  await prisma.project.update({ where: { id: project.id }, data: { plan: "pro" } });
  // Its card says what longer ranges need, not that Reporting does.
  expect(await numbers()).toMatchObject({ sample: true, hint: "Longer ranges need the Business plan." });
});

test("a product switched off: its setup steps, numbers, what waits on the team and trending feedback go from Home; the rest stay", async () => {
  // A server whose AI answers and that can connect GitHub, so every step and tile is one Home can show.
  vi.stubEnv("OPENAI_API_KEY", "sk-or-v1-test");
  for (const name of ["GITHUB_APP_SLUG", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_WEBHOOK_SECRET", "GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY"]) {
    vi.stubEnv(name, "test");
  }
  actAs(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  // Something of each product's waiting: a conversation to reply to, two posts to triage that may be the same (trending
  // with their authors' votes), one held for approval, a search that found nothing, and Autopilot's updates to a post and an article.
  await prisma.conversation.create({ data: { projectId: project.id, number: 1, subject: "Can't log in", status: "OPEN", origin: "API", lastMessageAt: new Date(), waitingSince: new Date() } });
  const { number } = await call(createPost, team, { board: "feature-requests", title: "Dark mode" });
  const post = await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number } });
  const same = await call(createPost, team, { board: "feature-requests", title: "Night theme" });
  const { id: sameId } = await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: same.number } });
  await prisma.duplicateSuggestion.create({ data: { projectId: project.id, postId: sameId, originalId: post.id, similarity: 0.9 } });
  const held = await call(createPost, team, { board: "feature-requests", title: "Free plan" });
  await prisma.post.updateMany({ where: { projectId: project.id, number: held.number }, data: { heldAt: new Date() } });
  await prisma.docsFailedSearchDay.create({ data: { projectId: project.id, day: new Date(), query: "refund", count: 1 } });
  const article = await call(createArticle, team, { title: "Change the theme", body: "Pick Light in Settings." });
  await call(publishArticle, team, { slug: article.slug });
  const { id: articleId } = await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug: article.slug } });
  const { codeChangeId } = await landArticleEdit(project.id, articleId, 7, (doc) => ({ ...doc, content: [...(doc.content ?? []), { type: "paragraph", content: [{ type: "text", text: "Dark too." }] }] }));
  await prisma.codeChangeAction.create({ data: { codeChangeId, kind: "RESOLVES", probability: 0.9, status: "PENDING", postId: post.id } });

  const read = async (off: Product[]) => {
    await prisma.project.update({ where: { id: project.id }, data: { productsOff: off } });
    const page = await home(owner);
    const overview = page.overview as HomeOverview;
    return {
      steps: overview.setup!.map((step) => step.key),
      tiles: (page.numbers as HomeNumbers | null)?.tiles ?? null,
      waiting: [...(overview.replies ? [`replies ${overview.replies.total}`] : []), ...[...overview.next, ...overview.later].map((row) => `${row.key} ${row.count}`)],
      // Where its lanes lead.
      links: [...new Set([overview.replies?.href, ...[...overview.next, ...overview.later].map((row) => row.href)].flatMap((href) => (href ? [href.split(/[/?]/)[3]] : [])))].toSorted(),
      trending: overview.trending.length,
    };
  };
  expect(await read([])).toEqual({
    steps: ["import", "brand", "article", "ask", "github", "changelog", "widget", "support", "sso", "team"],
    tiles: ["conversations", "answered", "firstReply", "searches"],
    waiting: ["replies 1", "held 1", "triage 2", "review 2", "duplicates 1", "docs 1"],
    links: ["code-changes", "feedback", "inbox", "reporting"],
    trending: 2,
  });
  // Feedback has no step of its own (SSO and GitHub are other products' too) nor a number among the first four.
  expect(await read(["FEEDBACK"])).toEqual({
    steps: ["import", "brand", "article", "ask", "github", "changelog", "widget", "support", "sso", "team"],
    tiles: ["conversations", "answered", "firstReply", "searches"],
    waiting: ["replies 1", "review 1", "docs 1"],
    links: ["code-changes", "inbox", "reporting"],
    trending: 0,
  });
  expect(await read(["INBOX"])).toEqual({
    steps: ["import", "brand", "article", "ask", "github", "changelog", "widget", "sso", "team"],
    tiles: ["answered", "searches", "views", "posts"],
    waiting: ["held 1", "triage 2", "review 2", "duplicates 1", "docs 1"],
    links: ["code-changes", "feedback", "reporting"],
    trending: 2,
  });
  // Asking the AI is on the portal's help center, so it goes with it, though the Inbox's AI still answers.
  expect(await read(["HELP_CENTER"])).toEqual({
    steps: ["import", "brand", "github", "changelog", "widget", "support", "sso", "team"],
    tiles: ["conversations", "answered", "firstReply", "posts"],
    waiting: ["replies 1", "held 1", "triage 2", "review 1", "duplicates 1"],
    links: ["code-changes", "feedback", "inbox"],
    trending: 2,
  });
  expect(await read(["CHANGELOG"])).toMatchObject({ steps: ["import", "brand", "article", "ask", "github", "widget", "support", "sso", "team"], waiting: ["replies 1", "held 1", "triage 2", "review 2", "duplicates 1", "docs 1"] });
  // Every product off: what's every project's, and no numbers.
  expect(await read(["FEEDBACK", "INBOX", "HELP_CENTER", "CHANGELOG"])).toEqual({ steps: ["import", "brand", "widget", "team"], tiles: null, waiting: [], links: [], trending: 0 });
});

test("with every step left done, a product switched off ends Get set up", async () => {
  await prisma.project.update({ where: { id: project.id }, data: { setupSkipped: ["import", "brand", "article", "ask", "github", "widget", "support", "sso", "team"] } });
  expect(((await home(owner)).overview as HomeOverview).setup?.map((step) => step.key)).toContain("changelog");
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["CHANGELOG"] } });
  expect(((await home(owner)).overview as HomeOverview).setup).toBeNull();
});
