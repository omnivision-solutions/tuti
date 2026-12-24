import { prisma } from "@tuti/db";
import { handlers } from "@tuti/jobs";
import { configFile, type S3Fake, startS3Fake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { attachMedia } from "@/server/content";
import { createChangelogEntry, publishChangelogEntry, updateChangelogEntry, updateChangelogStyle } from "@/server/operations/changelog";
import { createChangelogComment } from "@/server/operations/changelog-comments";
import { createComment, createPost } from "@/server/operations/create";
import { getChangelogTranslation, saveChangelogTranslation } from "@/server/operations/changelog-translations";
import { createArticle, deleteArticle, updateArticle } from "@/server/operations/docs";
import { updateLanguages } from "@/server/operations/languages";
import { call } from "@/test/call";
import { actAs, uploadsAs, createProject, signUp, type TestUser, untilWaitingOnLock } from "@/test/helpers";

/** The `release-media` job: uploads no content uses any more are released, then deleted by `cleanup-media`. */

let s3: S3Fake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
const { createUpload } = await uploadsAs(() => project.slug);

beforeAll(async () => {
  s3 = await startS3Fake();
});
afterAll(() => s3.close());

beforeEach(async () => {
  for (const [name, value] of Object.entries(s3.env)) {
    vi.stubEnv(name, value);
  }
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
});
afterEach(() => vi.unstubAllEnvs());

const quiet = { info: () => {}, warn: () => {} };
/** Runs the job; returns how many uploads it released (in any project: the file's tests share a database). */
const release = async () => (await handlers.releaseMedia({}, quiet)).released;
const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
const as = (user: TestUser, projectId = project.id) => ({ actor: { kind: "user" as const, userId: user.id }, projectId });

/** A finished upload, uploaded two days ago. */
const upload = (projectId = project.id, size = 10) =>
  prisma.media.create({
    data: { projectId, uploaderId: owner.id, size, status: "READY", width: 480, height: 320, createdAt: daysAgo(2) },
  });
const image = (mediaId: string) => ({ type: "image", attrs: { mediaId, width: "100", align: "center", alt: "", w: 480, h: 320 } });
const doc = (...mediaIds: string[]) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "See below." }] }, ...mediaIds.map(image)],
});
/** As if the content using them was last saved two days ago. */
const ageAttachments = () =>
  prisma.media.updateMany({ where: { projectId: project.id, attachedAt: { not: null } }, data: { attachedAt: daysAgo(2) } });
const attached = async (...ids: string[]) =>
  (await prisma.media.findMany({ where: { id: { in: ids } }, select: { attachedAt: true } })).map((m) => m.attachedAt !== null);
const post = (title: string, ...mediaIds: string[]) =>
  call(createPost, as(owner), { board: "feature-requests", title, content: doc(...mediaIds) });
const postId = async (number: number) => (await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number } })).id;

test("an upload only a deleted post, comment or internal note used is released; one that other content uses, of any kind, is kept", async () => {
  const [inPost, inComment, inNote, alsoInChangelog] = [await upload(), await upload(), await upload(), await upload()];
  const deleted = await post("Screenshots", inPost.id, alsoInChangelog.id);
  const kept = await post("Another post");
  // An image alone is a comment.
  await call(createComment, as(owner), { number: kept.number, content: { type: "doc", content: [image(inComment.id)] } });
  await call(createComment, as(owner), { number: kept.number, content: doc(inNote.id), internal: true });
  await call(createChangelogEntry, as(owner), { title: "Screenshots", content: doc(alsoInChangelog.id) });
  await ageAttachments();

  expect(await release()).toBe(0);

  await prisma.post.delete({ where: { id: await postId(deleted.number) } });
  await prisma.comment.deleteMany({ where: { projectId: project.id } });
  await prisma.postNote.deleteMany({ where: { post: { projectId: project.id } } });
  expect(await release()).toBe(3);
  expect(await attached(inPost.id, inComment.id, inNote.id)).toEqual([false, false, false]);
  expect(await attached(alsoInChangelog.id)).toEqual([true]);
});

test("a CSV import's files are kept while it runs, and released once it ends", async () => {
  const [file, other] = [await upload(), await upload()];
  await prisma.media.updateMany({ where: { id: { in: [file.id, other.id] } }, data: { attachedAt: daysAgo(2) } });
  const running = await prisma.dataImport.create({
    data: { projectId: project.id, source: "CSV", parts: ["contacts"], step: "contacts", apiKey: "sealed", sourceState: { files: { people: { mediaId: file.id, fields: ["email"] } } } },
  });
  expect(await release()).toBe(1);
  expect(await attached(file.id, other.id)).toEqual([true, false]);
  await prisma.dataImport.update({ where: { id: running.id }, data: { state: "DONE", apiKey: null } });
  expect(await release()).toBe(1);
  expect(await attached(file.id)).toEqual([false]);
});

test("an upload in a comment on a changelog entry is kept while the comment is there", async () => {
  const inComment = await upload();
  const { number } = await call(createChangelogEntry, as(owner), { title: "Shipped", body: "x" });
  await call(publishChangelogEntry, as(owner), { number });
  await call(createChangelogComment, as(owner), { number, content: { type: "doc", content: [image(inComment.id)] } });
  await ageAttachments();

  expect(await release()).toBe(0);

  await prisma.changelogComment.deleteMany({ where: { entry: { projectId: project.id } } });
  expect(await release()).toBe(1);
  expect(await attached(inComment.id)).toEqual([false]);
});

test("a changelog entry's cover is kept while it's the cover, and released once it's replaced", async () => {
  const [first, second] = [await upload(), await upload()];
  await call(createChangelogEntry, as(owner), { title: "Dark mode", body: "x", cover: first.id });
  await ageAttachments();
  expect(await release()).toBe(0);

  await call(updateChangelogEntry, as(owner), { number: 1, cover: second.id });
  await ageAttachments();
  expect(await release()).toBe(1);
  expect(await attached(first.id)).toEqual([false]);
  expect(await attached(second.id)).toEqual([true]);
});

test("the changelog's cover background is kept while it's set, and released once it's replaced", async () => {
  const [first, second] = [await upload(), await upload()];
  await call(updateChangelogStyle, as(owner), { coverBackground: first.id });
  await ageAttachments();
  expect(await release()).toBe(0);

  await call(updateChangelogStyle, as(owner), { coverBackground: second.id });
  await ageAttachments();
  expect(await release()).toBe(1);
  expect(await attached(first.id)).toEqual([false]);
  expect(await attached(second.id)).toEqual([true]);
});

test("an image edited out of content less than a day ago stays attached for now", async () => {
  const photo = await upload();
  const saved = await post("Screenshot", photo.id);
  await prisma.post.delete({ where: { id: await postId(saved.number) } });

  expect(await release()).toBe(0);
  await ageAttachments();
  expect(await release()).toBe(1);
});

test("an article's uploads are kept while an old revision or the deleted article uses them, and released once it's purged", async () => {
  const [first, second] = [await upload(), await upload()];
  await call(createArticle, as(owner), { title: "Billing", content: doc(first.id) });
  // The current version uses only `second`; the first revision still uses `first`.
  await call(updateArticle, as(owner), { slug: "billing", content: doc(second.id) });
  await ageAttachments();
  expect(await release()).toBe(0);

  // Deleted, but restorable for 30 days.
  await call(deleteArticle, as(owner), { slug: "billing" });
  expect(await release()).toBe(0);
  expect(await attached(first.id, second.id)).toEqual([true, true]);

  await prisma.article.updateMany({ where: { projectId: project.id }, data: { deletedAt: daysAgo(31) } });
  await handlers.purgeArticles({}, quiet);
  expect(await release()).toBe(2);
  expect(await attached(first.id, second.id)).toEqual([false, false]);
});

test("an article's own content keeps its uploads, even without a revision", async () => {
  const photo = await upload();
  await prisma.article.create({ data: { projectId: project.id, slug: "setup", title: "Setup", content: doc(photo.id) } });
  await prisma.media.update({ where: { id: photo.id }, data: { attachedAt: daysAgo(2) } });
  expect(await release()).toBe(0);
});

test("one project's content doesn't keep another project's uploads, and their own content does", async () => {
  const other = await createProject(owner);
  const [used, unused] = [await upload(other.id), await upload(other.id)];
  const board = other.boards[0]!.id;
  await prisma.post.create({ data: { projectId: other.id, boardId: board, authorId: owner.id, number: 1, title: "Theirs", content: doc(used.id) } });
  // This project's content names the other project's upload (saves refuse that; this checks the release doesn't rely on it).
  await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "Ours", content: doc(unused.id) } });
  await prisma.media.updateMany({ where: { projectId: other.id }, data: { attachedAt: daysAgo(2) } });

  expect(await release()).toBe(1);
  expect(await attached(used.id, unused.id)).toEqual([true, false]);
});

describe("a save racing the release", () => {
  test("a save that attached the upload before the release reached it keeps it", async () => {
    const photo = await upload();
    await prisma.media.update({ where: { id: photo.id }, data: { attachedAt: daysAgo(2) } });

    let releasing: Promise<unknown> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.post.create({
        data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "Racing", content: doc(photo.id) },
      });
      await attachMedia(tx, project.id, [photo.id]);
      // The release doesn't see the uncommitted post, and waits for the upload's row.
      releasing = release();
      await untilWaitingOnLock();
    });
    expect(await releasing).toBe(0);
    expect(await attached(photo.id)).toEqual([true]);
  });

  test("a save that attaches the upload after the release took it keeps it", async () => {
    const photo = await upload();
    await prisma.media.update({ where: { id: photo.id }, data: { attachedAt: daysAgo(2) } });

    await prisma.$transaction(async (tx) => {
      await tx.post.create({
        data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "Racing", content: doc(photo.id) },
      });
      expect(await release()).toBe(1);
      await attachMedia(tx, project.id, [photo.id]);
    });
    expect(await attached(photo.id)).toEqual([true]);
  });
});

test("the quota frees once a released upload is cleaned up", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ media: { projectQuotaMb: 1 } }));
  actAs(owner);
  const big = await upload(project.id, 1024 * 1024 - 100);
  const saved = await post("Big screenshot", big.id);
  expect(await createUpload(project.slug, { type: "image/png", size: 1000 })).toEqual({ error: "This project has no space left for images" });

  await prisma.post.delete({ where: { id: await postId(saved.number) } });
  await ageAttachments();
  await release();
  await handlers.cleanupMedia({}, quiet);
  expect(await prisma.media.count({ where: { id: big.id } })).toBe(0);
  expect(await createUpload(project.slug, { type: "image/png", size: 1000 })).toEqual({ mediaId: expect.any(String), uploadUrl: expect.any(String), contentType: "image/png" });
});

test("thousands of rows: one release over a project's content", async () => {
  const media = await prisma.media.createManyAndReturn({
    data: Array.from({ length: 1500 }, () => ({ projectId: project.id, uploaderId: owner.id, size: 10, status: "READY" as const, attachedAt: daysAgo(2) })),
    select: { id: true },
  });
  const used = media.slice(0, 1000);
  const board = project.boards[0]!.id;
  // Made by Postgres: thousands of rows through Prisma take seconds on a busy runner. Every third post has an upload.
  await prisma.$executeRaw`
    INSERT INTO post (id, "projectId", "boardId", "authorId", number, title, content, "updatedAt")
    SELECT 'many-' || n, ${project.id}, ${board}, ${owner.id}, n, 'Post ' || n,
      CASE WHEN n % 3 = 0 THEN replace(${JSON.stringify(doc("MEDIA"))}, 'MEDIA', (${used.map((m) => m.id)}::text[])[n / 3])::jsonb ELSE ${JSON.stringify(doc())}::jsonb END, now()
    FROM generate_series(1, 3000) n`;
  await prisma.$executeRaw`
    INSERT INTO comment (id, "projectId", "postId", "authorId", body, content, "updatedAt")
    SELECT 'many-' || n, ${project.id}, 'many-' || n, ${owner.id}, '', ${JSON.stringify(doc())}::jsonb, now() FROM generate_series(1, 2000) n`;

  // The time is logged, not asserted: a busy CI machine mustn't fail a correct release.
  const started = performance.now();
  expect(await release()).toBe(500);
  console.info(`release-media: 1,500 uploads, 3,000 posts and 2,000 comments in ${Math.round(performance.now() - started)} ms`);
  expect(await prisma.media.count({ where: { id: { in: used.map((m) => m.id) }, attachedAt: null } })).toBe(0);
});

test("an upload in a version in another language is kept: a changelog entry's the team wrote, and an article version's text and draft", async () => {
  await call(updateLanguages, as(owner), { languages: [{ code: "de", newPages: "manual" }] });
  const { number } = await call(createChangelogEntry, as(owner), { title: "Dark mode", body: "Switch themes." });
  await call(publishChangelogEntry, as(owner), { number });
  // A German screenshot uploaded into the entry's German, saved from its editor (which attaches it).
  const german = await upload();
  const read = await call(getChangelogTranslation, as(owner), { number, language: "de" });
  await call(saveChangelogTranslation, as(owner), { number, language: "de", title: "Dunkler Modus", content: doc(german.id), version: read.version });
  // An article version's text and its unpublished draft, each with an upload of its own.
  const article = await prisma.article.create({ data: { projectId: project.id, slug: "billing", title: "Billing", publishedAt: new Date() } });
  const [text, drafted] = [await upload(), await upload()];
  await prisma.articleTranslation.create({
    data: { articleId: article.id, projectId: project.id, language: "de", automatic: false, title: "Abrechnung", content: doc(text.id), publishedAt: new Date(), draft: { title: "Abrechnung", content: doc(drafted.id) } },
  });
  await prisma.$transaction((tx) => attachMedia(tx, project.id, [text.id, drafted.id]));
  // Attached long enough ago to be released if nothing used them.
  await prisma.media.updateMany({ where: { id: { in: [german.id, text.id, drafted.id] } }, data: { attachedAt: daysAgo(2) } });
  await release();
  const kept = await prisma.media.findMany({ where: { id: { in: [german.id, text.id, drafted.id] } }, select: { id: true, attachedAt: true } });
  expect(kept.map(({ attachedAt }) => attachedAt)).not.toContain(null);
});
