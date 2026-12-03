import { prisma } from "@tuti/db";
import { expect, test } from "vitest";

import { actAs, asTheApp, callerNow, createProject, signUp } from "@/test/helpers";

/** posts.pinComment, and the reads that put the pinned comment first. */

async function setUp() {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const post = (number: number, projectId = project.id, boardId = project.boards[0]!.id) =>
    prisma.post.create({ data: { projectId, boardId, authorId: owner.id, number, title: `Post ${number}` } });
  const comment = (postId: string, body: string, minute: number, parentId?: string) =>
    prisma.comment.create({ data: { projectId: project.id, postId, authorId: owner.id, body, parentId, createdAt: new Date(Date.UTC(2026, 11, 1, 0, minute)) } });
  const first = await post(1);
  const [early, late] = [await comment(first.id, "Early", 1), await comment(first.id, "Late", 2)];
  actAs(owner);
  const pin = (id: string | null, number = 1) => asTheApp((caller) => caller.posts.pinComment({ project: project.slug, number, comment: id }));
  const pinned = async () => (await prisma.post.findUniqueOrThrow({ where: { id: first.id }, select: { pinnedCommentId: true } })).pinnedCommentId;
  return { owner, project, first, early, late, post, comment, pin, pinned };
}

test("pinning a comment puts it first on the portal, in the API and on the team's page; another replaces it; null unpins", async () => {
  const { project, early, late, pin, pinned } = await setUp();
  const caller = await callerNow();
  const order = async () => ({
    portal: (await caller.feedback.portalPost({ project: project.slug, number: 1 })).comments.map((c) => [c.body, c.pinned]),
    api: (await caller.comments.list({ project: project.slug, number: 1 })).comments.map((c) => [c.body, c.pinned ?? false]),
    team: (await caller.posts.team({ project: project.slug, number: 1 })).post.comments.filter((c) => c.pinned).map((c) => c.body),
  });

  expect(await pin(late.id)).toEqual({ comment: late.id });
  expect(await order()).toEqual({ portal: [["Late", true], ["Early", false]], api: [["Late", true], ["Early", false]], team: ["Late"] });

  await pin(early.id);
  expect(await pinned()).toBe(early.id);

  // Unpinning the earlier one from a page not yet refreshed: the newer pin stays.
  expect(await asTheApp((c) => c.posts.pinComment({ project: project.slug, number: 1, comment: null, from: late.id }))).toEqual({
    error: "The pinned comment changed since: look at it again",
  });
  expect(await pinned()).toBe(early.id);

  await pin(null);
  expect(await order()).toEqual({ portal: [["Early", false], ["Late", false]], api: [["Early", false], ["Late", false]], team: [] });
});

test("only a top-level comment on that post can be pinned: another post's, another project's or a reply is refused", async () => {
  const { owner, first, early, post, comment, pin, pinned } = await setUp();
  const other = await post(2);
  const elsewhere = await comment(other.id, "On another post", 3);
  const reply = await comment(first.id, "A reply", 4, early.id);
  const otherProject = await createProject(owner);
  const theirs = await prisma.comment.create({
    data: { projectId: otherProject.id, postId: (await post(1, otherProject.id, otherProject.boards[0]!.id)).id, authorId: owner.id, body: "Theirs" },
  });
  // A note isn't a comment at all (its own table): its id is no comment's.
  const note = await prisma.postNote.create({ data: { postId: first.id, authorId: owner.id, body: "Internal" } });

  for (const id of [elsewhere.id, theirs.id, reply.id, note.id]) {
    expect(await pin(id)).toEqual({ error: "There's no such comment on this post" });
  }
  expect(await pinned()).toBeNull();
});

test("deleting the pinned comment unpins it, and a merged post can't pin (its comments moved)", async () => {
  const { project, early, late, post, pin, pinned } = await setUp();
  await pin(early.id);
  await prisma.comment.delete({ where: { id: early.id } });
  expect(await pinned()).toBeNull();

  await pin(late.id);
  await post(2);
  await (await callerNow()).posts.merge({ project: project.slug, number: 1, into: 2 });
  // The merged post keeps no pin to a comment that's now the other post's.
  expect(await pinned()).toBeNull();
  expect(await pin(late.id)).toEqual({ error: "This post was merged into another one; pin a comment there instead" });
  // A pin the previous release's merge left on the merged post doesn't stop the comment being pinned where it is now.
  await prisma.post.update({ where: { projectId_number: { projectId: project.id, number: 1 } }, data: { pinnedCommentId: late.id } });
  expect(await pin(late.id, 2)).toEqual({ comment: late.id });
  expect(await pinned()).toBeNull();
});
