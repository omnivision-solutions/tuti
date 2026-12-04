import { fileKey } from "@tuti/content";
import { prisma } from "@tuti/db";
import { crawlPace, handlers, knowledgeReadsSettled } from "@tuti/jobs";
import { FAKE_OPENAI_KEY, type HelpCenterFake, type OpenAIFake, type S3Fake, startHelpCenterFake, startOpenAIFake, startS3Fake } from "@tuti/testkit";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { addKnowledgeFile, addKnowledgeWebsite, listKnowledge, readKnowledgeAgain, removeKnowledge } from "@/server/operations/knowledge";
import { call } from "@/test/call";
import { actAs, createProject, signUp, type TestUser } from "@/test/helpers";

/** Websites and files as AI knowledge (docs/plan.md, KS1): read into embedded sections, against a local help center and embeddings fake. */

let site: HelpCenterFake;
let openai: OpenAIFake;
let s3: S3Fake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
const log = { info: () => {}, warn: () => {} };

beforeAll(async () => {
  [site, openai, s3] = await Promise.all([startHelpCenterFake(), startOpenAIFake(), startS3Fake()]);
  crawlPace.ms = 0;
});
afterAll(() => Promise.all([site.close(), openai.close(), s3.close()]));
beforeEach(async () => {
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true");
  vi.stubEnv("OPENAI_API_KEY", FAKE_OPENAI_KEY);
  vi.stubEnv("OPENAI_BASE_URL", openai.url);
  for (const [name, value] of Object.entries(s3.env)) {
    vi.stubEnv(name, value);
  }
  site.requests = [];
  site.failing.clear();
  site.extraPages = 0;
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  actAs(owner);
});

const asOwner = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
async function addWebsite(url = site.url) {
  const { source } = await call(addKnowledgeWebsite, asOwner(), { url });
  await knowledgeReadsSettled();
  return source.id;
}
const sourceOf = (id: string) => prisma.knowledgeSource.findUniqueOrThrow({ where: { id }, select: { state: true, error: true, pages: true, readAt: true } });
const chunksOf = (sourceId: string) => prisma.knowledgeChunk.findMany({ where: { sourceId }, orderBy: { position: "asc" }, select: { id: true, page: true, title: true, heading: true, text: true } });

test("a website's start page and the pages under it are read into sections, within robots.txt and the site's bounds", async () => {
  const id = await addWebsite();

  expect(await sourceOf(id)).toMatchObject({ state: "READY", error: null, pages: 6 });
  const chunks = await chunksOf(id);
  expect(new Set(chunks.map((c) => c.page.replace(site.origin, "")))).toEqual(
    new Set(["/docs", "/docs/getting-started", "/docs/getting-started/install", "/docs/getting-started/first-project", "/docs/billing/plans", "/docs/billing/refunds"]),
  );
  // Each page's main content under its title: the site's header, navigation and footer left out.
  expect(chunks.find((c) => c.page.endsWith("/refunds"))).toMatchObject({ title: "Refunds", text: "Within 30 days." });
  // robots.txt closes /docs/private: never asked for. A page outside the address's folder isn't read either.
  expect(site.requests).not.toContain("/docs/private/secret");
  expect(site.requests).not.toContain("/blog/launch");
  // Embedded, each section with its page's title.
  expect(openai.inputs).toContain("Refunds\n\nWithin 30 days.");
  expect((await call(listKnowledge, asOwner(), {})).sources).toEqual([
    expect.objectContaining({ id, kind: "WEBSITE", name: `${new URL(site.url).host}/docs`, url: site.url, state: "READY", pages: 6 }),
  ]);
});

test("a site with more pages than the limit stops at 200", async () => {
  site.extraPages = 250;
  const id = await addWebsite();

  expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 200 });
  expect(new Set((await chunksOf(id)).map((c) => c.page)).size).toBe(200);
  expect(site.requests.filter((path) => path.startsWith("/docs/more/")).length).toBe(200 - 6);
});

test("reading again replaces a source's sections in one go; a read that fails keeps the last one's", async () => {
  const id = await addWebsite();
  const first = await chunksOf(id);

  // The embeddings fail after every page is read: nothing of the new read is written, the old sections all stay.
  openai.failNext(500);
  await call(readKnowledgeAgain, asOwner(), { id });
  await knowledgeReadsSettled();
  expect(await sourceOf(id)).toMatchObject({ state: "FAILED", pages: 6 });
  expect(await chunksOf(id)).toEqual(first);

  // A page gone since: the next read's sections replace all of the old ones.
  site.failing.set("/docs/billing/refunds", 404);
  await call(readKnowledgeAgain, asOwner(), { id });
  await knowledgeReadsSettled();
  expect(await sourceOf(id)).toMatchObject({ state: "READY", error: null, pages: 5 });
  const second = await chunksOf(id);
  expect(second.map((c) => c.page)).not.toContain(`${site.origin}/docs/billing/refunds`);
  expect(second.some((c) => first.some((old) => old.id === c.id))).toBe(false);
});

test("removing a source deletes its sections, and its file's upload is let go", async () => {
  const media = await prisma.media.create({
    data: { projectId: project.id, uploaderId: owner.id, size: 20, status: "READY", filename: "notes.txt", createdAt: new Date(Date.now() - 3 * 86_400_000) },
  });
  s3.objects.set(fileKey(media.id), { body: Buffer.from("Our office is open on weekdays."), contentType: "text/plain" });
  const { source } = await call(addKnowledgeFile, asOwner(), { mediaId: media.id });
  await knowledgeReadsSettled();
  const website = await addWebsite();
  expect(await prisma.knowledgeChunk.count({ where: { sourceId: { in: [source.id, website] } } })).toBeGreaterThan(1);

  // Its upload counts as used while the source is, however long ago it was added.
  await prisma.media.update({ where: { id: media.id }, data: { attachedAt: new Date(Date.now() - 2 * 86_400_000) } });
  await handlers.releaseMedia({}, log);
  expect((await prisma.media.findUniqueOrThrow({ where: { id: media.id } })).attachedAt).not.toBeNull();

  await call(removeKnowledge, asOwner(), { id: source.id });
  await call(removeKnowledge, asOwner(), { id: website });
  expect(await prisma.knowledgeChunk.count({ where: { projectId: project.id } })).toBe(0);
  await handlers.releaseMedia({}, log);
  expect((await prisma.media.findUniqueOrThrow({ where: { id: media.id } })).attachedAt).toBeNull();
});

test("a project has five sources at most", async () => {
  await prisma.knowledgeSource.createMany({
    data: Array.from({ length: 5 }, (_, n) => ({ projectId: project.id, kind: "WEBSITE" as const, name: `site ${n}`, url: `https://site-${n}.example/`, state: "READY" as const })),
  });
  await expect(call(addKnowledgeWebsite, asOwner(), { url: site.url })).rejects.toMatchObject({ status: 409, code: "limit_reached" });
  expect(await prisma.knowledgeSource.count({ where: { projectId: project.id } })).toBe(5);
});

test("a Markdown file is read into sections by its headings", async () => {
  const media = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 60, status: "READY", filename: "pricing.md" } });
  s3.objects.set(fileKey(media.id), { body: Buffer.from("Plans for every team.\n\n## Refunds\n\nWithin **30 days**."), contentType: "text/markdown" });

  const { source } = await call(addKnowledgeFile, asOwner(), { mediaId: media.id });
  await knowledgeReadsSettled();

  expect(source).toMatchObject({ kind: "FILE", name: "pricing.md", url: null });
  expect(await sourceOf(source.id)).toMatchObject({ state: "READY", pages: 1 });
  expect((await chunksOf(source.id)).map(({ page, title, heading, text }) => ({ page, title, heading, text }))).toEqual([
    { page: "pricing.md", title: "pricing.md", heading: "", text: "Plans for every team." },
    { page: "pricing.md", title: "pricing.md", heading: "Refunds", text: "Within 30 days." },
  ]);
});

test("the weekly job reads again websites last read a week ago, not files nor websites read since", async () => {
  const week = 7 * 86_400_000;
  const due = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "due", url: site.url, state: "READY", readAt: new Date(Date.now() - week - 60_000) } });
  const recent = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "recent", url: `${site.origin}/docs/billing`, state: "READY", readAt: new Date(Date.now() - week + 3_600_000) } });
  const file = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "FILE", name: "old.txt", state: "READY", readAt: new Date(Date.now() - 4 * week) } });

  await handlers.knowledgeReadsDue({}, log);
  await knowledgeReadsSettled();

  expect(await sourceOf(due.id)).toMatchObject({ state: "READY", pages: 6 });
  expect((await sourceOf(due.id)).readAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
  expect(await sourceOf(recent.id)).toMatchObject({ readAt: recent.readAt, pages: 0 });
  expect(await sourceOf(file.id)).toMatchObject({ readAt: file.readAt });
});

test("a website at a private address is refused", async () => {
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "");
  for (const url of ["https://127.0.0.1/", "https://10.0.0.8/docs", site.url]) {
    await expect(call(addKnowledgeWebsite, asOwner(), { url })).rejects.toMatchObject({ status: 400 });
  }
  expect(await prisma.knowledgeSource.count({ where: { projectId: project.id } })).toBe(0);
});
