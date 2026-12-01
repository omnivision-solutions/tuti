import { prisma } from "@tuti/db";
import { answersEnabled } from "@tuti/shared";
import { billingFile } from "@tuti/testkit";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { addMember, callerAs, createProject, signUp, type TestUser } from "@/test/helpers";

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

/** Home's numbers: the last 30 days against the 30 before, the first four tiles that apply to what the team uses and the server can do. */
const numbers = async () => (await home(owner)).numbers as HomeNumbers | null;
const uses = (picked: string[]) => prisma.project.update({ where: { id: project.id }, data: { uses: picked } });

test("a team using everything: conversations, the AI's share, first reply and searches that found nothing; article views where the AI can't answer", async () => {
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

test("a team using only Feedback: new posts and votes, counted by day with the 30 days before", async () => {
  await uses(["feedback"]);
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

test("a team using only Changelog has no numbers", async () => {
  await uses(["changelog"]);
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
