import { prisma } from "@tuti/db";
import { handlers, postReach, postsReach } from "@tuti/jobs";
import { startWebhookReceiver, type WebhookReceiver } from "@tuti/testkit";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { parsePostFilters } from "@/lib/post-filters";
import { reportRange } from "@/lib/report-range";
import { call } from "@/test/call";
import { actAs, createProject, signUp, type TestUser } from "@/test/helpers";

import { homeOverview } from "./home";
import { createComment } from "./operations/create";
import type { Actor } from "./operations/define";
import { mergePost, pinComment, updatePost } from "./operations/manage";
import { likeComment } from "./operations/more";
import { getPortalPost } from "./operations/portal-post";
import { getTeamPost } from "./operations/team-post";
import { getPost, listBoards, listComments, listPosts } from "./operations/read";
import { getChangelogEntry, listChangelog, publishChangelogEntry, updateChangelogEntry } from "./operations/changelog";
import { getPortalRoadmap } from "./operations/portal-roadmap";
import { cardFile } from "./portal-files/card";
import { addSampleContent, removeSampleContent } from "./sample-content";
import { emailedOnCompletion } from "./operations/code-changes";
import { publishedEntries } from "./changelog-queries";
import { postFile } from "./portal-files/post-md";
import { listCompanies, listUsers } from "./operations/users";
import { feedbackReport } from "./operations/reports";
import { listMyProjects } from "./membership";
import { accountPosts, boardPosts, boardStatusCounts, boardsWithCounts, postsLike, teamPostCounts, votersToEmail } from "./post-lists";
import { postViewer, type PostViewer } from "./post-visibility";
import { GET as sitemap } from "@/app/portal/[project]/(site)/sitemap.xml/route";

/**
 * Held posts and comments (docs/plan.md, Moderation; GM2): a held one (heldAt) is seen only by its author and the team,
 * and nobody is emailed or sent a webhook about it, and it isn't counted. Nothing holds any yet (GM3 does): heldAt is set
 * here directly.
 */

// The project's webhooks, on this machine: what they'd be told arrives here.
let receiver: WebhookReceiver;
beforeAll(async () => {
  receiver = await startWebhookReceiver();
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true");
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await receiver.close();
});
/** What the receiver got about this project. */
const told = (f: { project: { slug: string } }) => receiver.received.filter((request) => request.body.includes(f.project.slug)).map((request) => JSON.parse(request.body) as { type: string; data: unknown });
const hook = (f: { project: { id: string }; owner: { id: string } }, events: string[]) =>
  prisma.webhook.create({ data: { projectId: f.project.id, url: receiver.url, secret: "whsec_x", events, createdById: f.owner.id } });

/**
 * Carol's public idea (#1, she voted for it) with the team's reply; Bob's held idea (#2, Carol's vote on it) and Bob's held
 * comment on Carol's idea. Everyone's address verified, Carol and Bob the project's users at Acme.
 */
async function fixture() {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const projectId = project.id;
  const [carol, bob] = await Promise.all([signUp("Carol"), signUp("Bob")]);
  const board = project.boards[0]!;
  const now = new Date();
  const open = await prisma.post.create({
    data: { projectId, boardId: board.id, authorId: carol.id, number: 1, title: "Dark mode for the editor", voteCount: 1, commentCount: 2, votes: { create: { userId: carol.id, projectId } } },
  });
  const held = await prisma.post.create({
    data: { projectId, boardId: board.id, authorId: bob.id, number: 2, title: "Dark mode editor held", heldAt: now, voteCount: 2, votes: { create: [{ userId: bob.id, projectId }, { userId: carol.id, projectId }] } },
  });
  await prisma.project.update({ where: { id: projectId }, data: { postCount: 2 } });
  const reply = await prisma.comment.create({ data: { projectId, postId: open.id, authorId: owner.id, body: "On our list" } });
  const remark = await prisma.comment.create({ data: { projectId, postId: open.id, authorId: bob.id, body: "Held remark", heldAt: now } });
  for (const [user, externalId] of [[carol, "carol"], [bob, "bob"]] as const) {
    await prisma.ssoIdentity.create({ data: { projectId, userId: user.id, externalId, email: user.email, properties: { company: "Acme" } } });
  }
  const as = (user: TestUser) => ({ actor: { kind: "user", userId: user.id } as Actor, projectId });
  const key = { actor: { kind: "apiKey", keyId: "key", projectId, scope: "write", createdById: owner.id } as Actor, projectId };
  return { owner, carol, bob, project, board, open, held, reply, remark, as, key };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
/** Who looks: someone else (Carol), signed out, Bob (who wrote the held ones) and the team. */
type Who = "reader" | "signed out" | "author" | "team";
const user = (f: Fixture, who: Who) => (who === "reader" ? f.carol : who === "author" ? f.bob : who === "team" ? f.owner : null);
const viewerOf = (f: Fixture, who: Who): Promise<PostViewer> => postViewer(f.project.id, user(f, who)?.id);
const titles = (posts: { title: string }[]) => posts.map((post) => post.title);

describe("a held post and a held comment: only their author and the team see them", () => {
  const readers: [string, (f: Fixture, who: Who) => Promise<string[]>][] = [
    ["the API's posts", async (f, who) => titles((await call(listPosts, who === "team" ? f.key : f.as(user(f, who) ?? f.carol), {})).posts)],
    ["the API's post", async (f, who) => [(await call(getPost, who === "team" ? f.key : f.as(user(f, who) ?? f.carol), { number: 2 }).catch(() => null))?.title ?? ""]],
    ["the API's comments", async (f, who) => (await call(listComments, who === "team" ? f.key : f.as(user(f, who) ?? f.carol), { number: 1 })).comments.map((c) => c.body)],
    ["the portal's board", async (f, who) => titles((await boardPosts({ projectId: f.project.id, slug: f.board.slug }, parsePostFilters({}), await viewerOf(f, who))).posts)],
    [
      "the portal's post page",
      async (f, who) => {
        actAs(user(f, who));
        const page = await call(getPortalPost, f.as(f.owner), { number: 1 });
        const held = await call(getPortalPost, f.as(f.owner), { number: 2 });
        return [...page.comments.map((c) => c.body), held.post?.title ?? ""];
      },
    ],
    ["similar ideas", async (f, who) => titles(await postsLike(f.project.id, f.open, await viewerOf(f, who), { open: true }))],
    ["the portal's Account", async (f, who) => titles((await accountPosts(f.project.id, f.bob.id, await viewerOf(f, who))).posts)],
  ];
  it.each(readers)("%s", async (_, read) => {
    const f = await fixture();
    const sees = async (who: Who) => (await read(f, who)).some((text) => text === "Dark mode editor held" || text === "Held remark");
    expect(await sees("reader")).toBe(false);
    expect(await sees("signed out")).toBe(false);
    expect(await sees("author")).toBe(true);
    expect(await sees("team")).toBe(true);
  });
});

describe("held posts and comments aren't counted", () => {
  const counts: [string, (f: Fixture) => Promise<unknown>, unknown][] = [
    ["the API's boards", async (f) => (await call(listBoards, f.key, {})).boards[0]!.posts, 1],
    ["the portal's boards, for the author too", async (f) => (await boardsWithCounts(f.project.id, await viewerOf(f, "author")))[0]!._count.posts, 1],
    ["a board's status menu, for the author too", async (f) => boardStatusCounts(f.board.id, await viewerOf(f, "author")), { OPEN: 1 }],
    ["the sidebar's posts to triage", async (f) => (await listMyProjects(f.owner.id))[0]!.toTriage, 1],
    ["Feedback's tabs", async (f) => (await teamPostCounts(f.project.id, {})).all, 1],
    ["Home's posts to triage", async (f) => (await homeOverview(f.project.id, f.project.slug, "triage")).kinds.find((kind) => kind.key === "triage")?.total, 1],
    // This week's votes: Carol's on her idea; Bob's and Carol's on the held one don't make it trend.
    ["Home's trending", async (f) => (await homeOverview(f.project.id, f.project.slug)).trending.map((post) => post.number), [1]],
    [
      "Home's possible duplicates",
      async (f) => {
        await prisma.duplicateSuggestion.create({ data: { projectId: f.project.id, postId: f.held.id, originalId: f.open.id, similarity: 0.9 } });
        return (await homeOverview(f.project.id, f.project.slug, "duplicates")).kinds.find((kind) => kind.key === "duplicates")?.total ?? 0;
      },
      0,
    ],
    [
      "the portal roadmap's board counts, for the author too",
      async (f) => {
        await prisma.post.updateMany({ where: { projectId: f.project.id }, data: { status: "PLANNED" } });
        actAs(f.bob);
        return (await call(getPortalRoadmap, f.as(f.bob), {})).counts.boards;
      },
      { "feature-requests": 1 },
    ],
    [
      "share cards' counts, for the author too",
      async (f) => {
        await prisma.post.updateMany({ where: { projectId: f.project.id }, data: { status: "PLANNED" } });
        actAs(f.bob);
        const facts = async (...path: string[]) => (await cardFile(f.project.slug, path))?.card.facts;
        return [await facts("feedback", f.board.slug), await facts("feedback", f.board.slug, "dark-mode-for-the-editor-1"), await facts("roadmap")];
      },
      [["1 idea"], ["Planned", "1 vote", "1 comment"], ["1 planned"]],
    ],
    [
      "removing sample content counts the comments it touched again",
      async (f) => {
        await addSampleContent(f.project.id, f.owner.id);
        const person = await prisma.user.findFirstOrThrow({ where: { sampleProjectId: f.project.id }, select: { id: true } });
        await prisma.vote.create({ data: { postId: f.open.id, userId: person.id, projectId: f.project.id } });
        await removeSampleContent(f.project.id);
        return (await prisma.post.findUniqueOrThrow({ where: { id: f.open.id }, select: { commentCount: true } })).commentCount;
      },
      // The team's reply, not Bob's held remark.
      1,
    ],
    [
      "Home's feedback tiles",
      async (f) => {
        const { daily } = await feedbackReport(f.project.id, reportRange("30d"));
        return [daily.posts.reduce((a, b) => a + b, 0), daily.votes.reduce((a, b) => a + b, 0)];
      },
      // Carol's idea and her vote on it.
      [1, 1],
    ],
    ["users' posts and votes", async (f) => (await call(listUsers, f.key, {})).users.map((u) => [u.id, u.activity.posts, u.activity.votes]).sort(), [["bob", 0, 0], ["carol", 1, 0]]],
    ["companies' votes", async (f) => (await call(listCompanies, f.key, {})).companies.map((c) => c.votes), [0]],
    [
      "a merge's comment count",
      async (f) => {
        await prisma.post.create({ data: { projectId: f.project.id, boardId: f.board.id, authorId: f.carol.id, number: 3, title: "Night theme" } });
        await call(mergePost, f.key, { number: 3, into: 1 });
        return (await prisma.post.findUniqueOrThrow({ where: { id: f.open.id }, select: { commentCount: true } })).commentCount;
      },
      // The team's reply, not Bob's held remark.
      1,
    ],
    // Carol (her idea, her vote) and the team's reply: not Bob, whose remark is held.
    ["Autopilot's reach", (f) => postReach(f.open.id), 2],
    ["Autopilot's list's reach", async (f) => (await postsReach([f.open.id])).get(f.open.id), 2],
    // Carol only: the team isn't emailed, and Bob's remark is held.
    ["who completing an idea emails", async (f) => (await emailedOnCompletion(f.project.id, [f.open.id])).get(f.open.id), 1],
  ];
  it.each(counts)("%s", async (_, count, expected) => {
    expect(await count(await fixture())).toEqual(expected);
  });
});

const log = { info: () => {}, warn: () => {} };

describe("nobody is emailed or sent a webhook about a held post or comment", () => {
  const sends: [string, (f: Fixture) => Promise<void>][] = [
    [
      "the team's reply to voters, held",
      async (f) => {
        await prisma.comment.update({ where: { id: f.remark.id }, data: { votersEmailDueAt: new Date() } });
        await handlers.replyEmailed({ commentId: f.remark.id }, log);
      },
    ],
    [
      "a held comment, to the post's author",
      async (f) => {
        await prisma.comment.update({ where: { id: f.remark.id }, data: { authorEmailDueAt: new Date(Date.now() - 60_000) } });
        await handlers.commentsEmailed({ postId: f.open.id }, log);
      },
    ],
    ["a held post's status", async (f) => void (await call(updatePost, f.key, { number: 2, status: "completed" }))],
    ["a comment on a held post", async (f) => void (await call(createComment, f.key, { number: 2, body: "Shipped", emailVoters: true }))],
    [
      "a changelog entry completing a held post",
      async (f) => {
        await prisma.changelogEntry.create({ data: { projectId: f.project.id, number: 1, title: "Dark mode", posts: { create: { postId: f.held.id } } } });
        await call(publishChangelogEntry, f.key, { number: 1 });
      },
    ],
  ];
  it.each(sends)("%s", async (_, send) => {
    const f = await fixture();
    await hook(f, ["post.status_changed", "comment.created"]);
    await send(f);
    expect(told(f)).toEqual([]);
    expect(await prisma.replyEmail.count()).toBe(0);
    expect(await prisma.shippedEmail.count()).toBe(0);
    expect(await prisma.webhookDelivery.count({ where: { webhook: { projectId: f.project.id } } })).toBe(0);
    expect(await prisma.post.count({ where: { projectId: f.project.id, shippedEmailsDueAt: { not: null } } })).toBe(0);
  });

  test("Carol's idea ships: Bob, whose remark on it is held, isn't told", async () => {
    const f = await fixture();
    await prisma.post.update({ where: { id: f.open.id }, data: { status: "COMPLETED", shippedEmailsDueAt: new Date() } });
    await handlers.postShipped({ postId: f.open.id }, log);
    expect((await prisma.shippedEmail.findMany({ where: { postId: f.open.id }, select: { userId: true } })).map((row) => row.userId)).toEqual([f.carol.id]);
  });

  test("the crons that bring back due comment emails leave a held one alone", async () => {
    const f = await fixture();
    await prisma.comment.update({ where: { id: f.remark.id }, data: { votersEmailDueAt: new Date(Date.now() - 3_600_000), authorEmailDueAt: new Date(Date.now() - 3_600_000) } });
    expect(await handlers.resubmitReplyEmails({}, log)).toMatchObject({ found: 0 });
    expect(await handlers.commentEmailsDue({}, log)).toMatchObject({ found: 0 });
  });

  test("Email voters on a held post counts nobody", async () => {
    const f = await fixture();
    expect(await votersToEmail(f.project.id, f.held.id)).toBe(0);
  });
});

test("a held post keeps its own visibility where it's shown: only its emails treat it as the team's", async () => {
  const f = await fixture();
  expect(await call(getPost, f.key, { number: 2 })).toMatchObject({ visibility: "public" });
  expect(await call(getPost, f.as(f.bob), { number: 2 })).toMatchObject({ visibility: "public" });
});

test("a held comment is never pinned, liked or replied to by anyone else", async () => {
  const f = await fixture();
  await expect(call(pinComment, f.key, { number: 1, comment: f.remark.id })).rejects.toMatchObject({ status: 409, code: "held" });
  // Pinned before it was held: never shown pinned, to the team either.
  await prisma.post.update({ where: { id: f.open.id }, data: { pinnedCommentId: f.remark.id } });
  expect((await call(listComments, f.key, { number: 1 })).comments.find((c) => c.body === "Held remark")).not.toHaveProperty("pinned");
  expect((await call(getTeamPost, f.as(f.owner), { number: 1 })).post.comments.find((c) => c.body === "Held remark")).toMatchObject({ pinned: false });
  actAs(f.bob);
  expect((await call(getPortalPost, f.as(f.bob), { number: 1 })).comments.find((c) => c.body === "Held remark")).toMatchObject({ pinned: false });
  // Shown as no pin: the team pins another from there.
  expect(await call(pinComment, f.key, { number: 1, comment: f.reply.id, from: null })).toEqual({ comment: f.reply.id });
  await expect(call(likeComment, f.as(f.carol), { number: 1, id: f.remark.id, liked: true })).rejects.toMatchObject({ status: 404 });
  await expect(call(createComment, f.as(f.carol), { number: 1, body: "Agreed", replyTo: f.remark.id })).rejects.toMatchObject({ status: 404 });
});

test("the sitemap, the posts' Markdown files and the changelog leave out held posts and comments", async () => {
  const f = await fixture();
  const map = await (await sitemap(new Request("http://x"), { params: Promise.resolve({ project: f.project.slug }) })).text();
  expect(map).toContain("dark-mode-for-the-editor-1");
  expect(map).not.toContain("held");
  expect((await postFile(f.project.slug, f.board.slug, "dark-mode-for-the-editor-1"))?.body).toContain("On our list");
  expect((await postFile(f.project.slug, f.board.slug, "dark-mode-for-the-editor-1"))?.body).not.toContain("Held remark");
  expect(await postFile(f.project.slug, f.board.slug, "dark-mode-editor-held-2")).toBeNull();
});

test("a changelog entry lists a held post to the team only: readers and its webhook don't see it, and the team's write-back keeps it", async () => {
  const f = await fixture();
  await hook(f, ["changelog.published"]);
  await prisma.changelogEntry.create({ data: { projectId: f.project.id, number: 1, title: "Dark mode", posts: { create: [{ postId: f.open.id }, { postId: f.held.id }] } } });
  await call(publishChangelogEntry, f.key, { number: 1 });
  const published = told(f).filter((event) => event.type === "changelog.published");
  expect(published.map((event) => (event.data as { posts: { number: number }[] }).posts.map((post) => post.number))).toEqual([[1]]);
  expect((await publishedEntries(f.project.slug, null, { number: 1 }))[0]!.posts.map((post) => post.number)).toEqual([1]);
  expect((await call(listChangelog, f.as(f.carol), {})).entries[0]!.posts.map((post) => post.number)).toEqual([1]);
  // The team's view has both; writing them back (a published entry keeps its posts) changes nothing.
  const posts = (await call(getChangelogEntry, f.key, { number: 1 })).posts.map((post) => post.number);
  expect(posts.sort()).toEqual([1, 2]);
  await call(updateChangelogEntry, f.key, { number: 1, posts });
  expect(await prisma.changelogEntryPost.count({ where: { entry: { projectId: f.project.id } } })).toBe(2);
});
