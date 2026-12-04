import { prisma } from "@tuti/db";
import { expect, test } from "vitest";

import { addMember, callerAs, createProject, signUp, untilWaitingOnLock } from "@/test/helpers";

/** Tags on posts (tags.*, posts.setTags) and the post lists' `tags` filter: the team's alone. */

async function setUp() {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const post = (number: number, title: string) =>
    prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number, title, voteCount: number } });
  await Promise.all([post(1, "Invoices"), post(2, "Offline mode"), post(3, "Dark mode")]);
  const team = await callerAs(owner);
  const [billing, mobile] = [await team.tags.create({ project: project.slug, name: "Billing" }), await team.tags.create({ project: project.slug, name: "Mobile" })];
  return { owner, project, team, billing, mobile };
}

test("a tag deleted comes off its posts, and the posts stay", async () => {
  const { project, team, billing, mobile } = await setUp();
  await team.posts.setTags({ project: project.slug, number: 1, add: [billing.id, mobile.id] });
  await team.tags.delete({ project: project.slug, id: billing.id });
  expect((await team.posts.get({ project: project.slug, number: 1 })).tags).toEqual([mobile]);
  expect((await team.tags.list({ project: project.slug })).tags).toEqual([{ ...mobile, posts: 1 }]);
});

test("two people tagging one post at once both keep their tag", async () => {
  const { project, team, billing, mobile } = await setUp();
  const member = await callerAs(await addMember(project.id, "MEMBER"));
  await Promise.all([
    team.posts.setTags({ project: project.slug, number: 1, add: [billing.id] }),
    member.posts.setTags({ project: project.slug, number: 1, add: [mobile.id] }),
  ]);
  expect((await team.posts.get({ project: project.slug, number: 1 })).tags).toEqual([billing, mobile]);
  // Taking one off leaves the other.
  expect((await member.posts.setTags({ project: project.slug, number: 1, remove: [billing.id] })).tags).toEqual([mobile]);
  // One waits for another still running on the post (each takes the post's row first): two touching the same tags in
  // opposite orders take turns, never wait on each other.
  let tagged: Promise<unknown> | undefined;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM post WHERE "projectId" = ${project.id} AND number = 1 FOR NO KEY UPDATE`;
    tagged = team.posts.setTags({ project: project.slug, number: 1, add: [billing.id] });
    await untilWaitingOnLock();
  });
  await tagged;
});

test("a tag deleted while a post's tags change: one goes first, the other after, neither waits on the other", async () => {
  const { project, team, billing } = await setUp();
  await team.posts.setTags({ project: project.slug, number: 1, add: [billing.id] });
  // The tag held while the delete, then the post's change (taking it off and putting it back), queue for it: the delete
  // goes first, then the change finds it gone.
  let deleted: Promise<unknown> | undefined;
  let changed: Promise<unknown> | undefined;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM post_tag WHERE id = ${billing.id} FOR UPDATE`;
    deleted = team.tags.delete({ project: project.slug, id: billing.id });
    await untilWaitingOnLock(1);
    changed = team.posts.setTags({ project: project.slug, number: 1, remove: [billing.id], add: [billing.id] }).catch((error: Error) => error.message);
    await untilWaitingOnLock(2);
  });
  expect(await deleted).toEqual({ deleted: billing.id });
  expect(await changed).toBe("Tag not found");
  expect((await team.posts.get({ project: project.slug, number: 1 })).tags).toEqual([]);
});

test("a tag made while an import page holds the project waits for it: the page's tag of that name and the new one are one, no deadlock", async () => {
  const { project, team } = await setUp();
  let created: Promise<unknown> | undefined;
  // As an import page saves: the project held, then its posts' tags made by name.
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM project WHERE id = ${project.id} FOR UPDATE`;
    created = team.tags.create({ project: project.slug, name: "Android" });
    await untilWaitingOnLock(1);
    await tx.postTag.createMany({ data: [{ projectId: project.id, name: "android" }], skipDuplicates: true });
  });
  expect(await created).toMatchObject({ name: "android" });
  expect(await prisma.postTag.count({ where: { projectId: project.id, name: { equals: "android", mode: "insensitive" } } })).toBe(1);
});

test("a merged post's tags don't change: the post it's merged into has them", async () => {
  const { project, team, billing } = await setUp();
  await team.posts.merge({ project: project.slug, number: 3, into: 1 });
  await expect(team.posts.setTags({ project: project.slug, number: 3, add: [billing.id] })).rejects.toThrow("This post was merged into another one; tag that one instead");
  expect(await prisma.postTagging.count({ where: { post: { projectId: project.id } } })).toBe(0);
});

test("Feedback's list and the API's posts, filtered by several tags, have the posts with any of them (the list's rows with their tags)", async () => {
  const { project, team, billing, mobile } = await setUp();
  await team.posts.setTags({ project: project.slug, number: 1, add: [billing.id] });
  // Made last, named first: a row's tags by name.
  const android = await team.tags.create({ project: project.slug, name: "Android" });
  await team.posts.setTags({ project: project.slug, number: 2, add: [mobile.id, android.id] });
  const list = await team.feedback.list({ project: project.slug, tags: [billing.id, mobile.id] });
  expect(list.posts.map((post) => [post.number, post.tags])).toEqual([
    [2, [android, mobile]],
    [1, [billing]],
  ]);
  expect(list.counts.all).toBe(2);
  const api = await team.posts.list({ project: project.slug, tags: `${billing.id},${mobile.id}` });
  expect(api.posts.map((post) => post.number)).toEqual([2, 1]);
});

test("a merged post's tags go to the post it's merged into", async () => {
  const { project, team, billing, mobile } = await setUp();
  await team.posts.setTags({ project: project.slug, number: 3, add: [billing.id, mobile.id] });
  await team.posts.setTags({ project: project.slug, number: 1, add: [billing.id] });
  await team.posts.merge({ project: project.slug, number: 3, into: 1 });
  expect((await team.posts.get({ project: project.slug, number: 1 })).tags).toEqual([billing, mobile]);
  expect((await team.feedback.list({ project: project.slug, tags: [mobile.id] })).posts.map((post) => post.number)).toEqual([1]);
  expect((await team.tags.list({ project: project.slug })).tags).toEqual([{ ...billing, posts: 1 }, { ...mobile, posts: 1 }]);
});

test("a tag's count leaves out merged posts, as the previous release's merge leaves their tags there", async () => {
  const { project, team, billing } = await setUp();
  await team.posts.merge({ project: project.slug, number: 3, into: 1 });
  const merged = await prisma.post.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: 3 } }, select: { id: true } });
  await prisma.postTagging.create({ data: { postId: merged.id, tagId: billing.id } });
  expect((await team.tags.list({ project: project.slug })).tags.find((tag) => tag.id === billing.id)?.posts).toBe(0);
});

test("a post deleted while its tags change is as missing as one never there", async () => {
  const { project, team, billing } = await setUp();
  let tagged: Promise<unknown> | undefined;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM post WHERE "projectId" = ${project.id} AND number = 1 FOR UPDATE`;
    tagged = team.posts.setTags({ project: project.slug, number: 1, add: [billing.id] }).catch((error: Error) => error.message);
    await untilWaitingOnLock();
    await tx.post.deleteMany({ where: { projectId: project.id, number: 1 } });
  });
  expect(await tagged).toBe("There's no post #1");
});

test("a tag deleted while its post is merged: the delete goes first, and the merge carries nothing of it", async () => {
  const { project, team, billing } = await setUp();
  await team.posts.setTags({ project: project.slug, number: 3, add: [billing.id] });
  let deleted: Promise<unknown> | undefined;
  let merged: Promise<unknown> | undefined;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM post_tag WHERE id = ${billing.id} FOR UPDATE`;
    deleted = team.tags.delete({ project: project.slug, id: billing.id });
    await untilWaitingOnLock(1);
    merged = team.posts.merge({ project: project.slug, number: 3, into: 1 });
    await untilWaitingOnLock(2);
  });
  expect(await deleted).toEqual({ deleted: billing.id });
  await merged;
  expect((await team.posts.get({ project: project.slug, number: 1 })).tags).toEqual([]);
});

test("a reader never sees tags: not on a post, nor through the list's filter", async () => {
  const { project, team, billing } = await setUp();
  await team.posts.setTags({ project: project.slug, number: 1, add: [billing.id] });
  const reader = await callerAs(await signUp("Reader"));
  const post = await reader.posts.get({ project: project.slug, number: 1 });
  expect(post.title).toBe("Invoices");
  expect(post).not.toHaveProperty("tags");
  await expect(reader.posts.list({ project: project.slug, tags: billing.id })).rejects.toThrow("Only the team can filter posts by tags");
});

test("a tag's name is the project's once, whatever its case", async () => {
  const { project, team, billing, mobile } = await setUp();
  // Made again from a picker: the tag there already.
  expect(await team.tags.create({ project: project.slug, name: "billing" })).toEqual(billing);
  // Its name as written, never as a pattern.
  await team.tags.create({ project: project.slug, name: "uixbug" });
  const bug = await team.tags.create({ project: project.slug, name: "UI_Bug" });
  expect(await team.tags.create({ project: project.slug, name: "ui_bug" })).toEqual(bug);
  await expect(team.tags.update({ project: project.slug, id: mobile.id, name: "BILLING" })).rejects.toThrow("There's a tag with that name already");
  expect(await team.tags.update({ project: project.slug, id: billing.id, name: "billing" })).toEqual({ id: billing.id, name: "billing" });
});
