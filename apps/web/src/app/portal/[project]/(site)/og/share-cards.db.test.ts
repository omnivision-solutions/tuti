import { prisma } from "@tuti/db";
import { startS3Fake } from "@tuti/testkit";
import { expect, onTestFinished, test, vi } from "vitest";

import { generateMetadata as changelogEntryMetadata } from "@/app/portal/[project]/(site)/changelog/[number]/page";
import { generateMetadata as postMetadata } from "@/app/portal/[project]/(site)/feedback/[board]/[post]/page";
import { generateMetadata as boardMetadata } from "@/app/portal/[project]/(site)/feedback/[board]/page";
import { generateMetadata as layoutMetadata } from "@/app/portal/[project]/(site)/layout";
import { generateMetadata as signInMetadata } from "@/app/portal/[project]/(site)/sign-in/page";
import { portalUrl } from "@/lib/hosts";
import { PREVIEW } from "@/lib/portal-base";
import { request } from "@/test/next-headers";
import { createApiReference } from "@/server/operations/api-references";
import { createArticle, createCollection, createTab, publishArticle } from "@/server/operations/docs";
import { call } from "@/test/call";
import { actAs, createProject, onPortalHost, signUp } from "@/test/helpers";

import { cardImage } from "@/server/portal-files/card";
import { cookieCaller } from "@/server/trpc/server";

import { GET as shareImage } from "./[[...path]]/route";

const image = (slug: string, path: string[], headers: Record<string, string> = {}) =>
  shareImage(new Request("http://x", { headers }), { params: Promise.resolve({ project: slug, path }) });

const bytes = async (response: Response) => Buffer.from(await response.arrayBuffer());

/**
 * What a page's card says, as the router gives it for this project, path and reader, once the route has drawn exactly
 * that card: its image byte for byte the router's card drawn as the route draws one (cardImage), and its caching the card's.
 */
async function drawn(slug: string, path: string[]) {
  const response = await image(slug, path);
  expect(response.status).toBe(200);
  const found = await (await cookieCaller()).portalFiles.card({ project: slug, path });
  expect(response.headers.get("cache-control")).toBe(found.cacheControl);
  expect((await bytes(response)).equals(await bytes(await cardImage(slug, found)))).toBe(true);
  return found.card;
}

async function portalWithPost(visibility: "PUBLIC" | "PRIVATE" = "PUBLIC") {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  onPortalHost(project.slug);
  const board = project.boards[0]!;
  await prisma.post.create({
    data: { projectId: project.id, boardId: board.id, authorId: owner.id, number: 7, title: "Dark mode", body: "Easier on the eyes at night.", visibility, voteCount: 12 },
  });
  actAs(null);
  return { owner, project, board, portal: portalUrl(project.slug) };
}

test("a post's link card: its title, description, canonical address, an article's Open Graph and an image made for it, all on the portal's address", async () => {
  const { project, board, portal } = await portalWithPost();
  const path = `/feedback/${board.slug}/dark-mode-7`;
  expect(await postMetadata({ params: Promise.resolve({ project: project.slug, board: board.slug, post: "dark-mode-7" }) } as never)).toMatchObject({
    title: "Dark mode",
    description: "Easier on the eyes at night.",
    alternates: { canonical: `${portal}${path}` },
    openGraph: {
      type: "article",
      url: `${portal}${path}`,
      siteName: project.name,
      publishedTime: expect.any(String),
      images: [{ url: `${portal}/og${path}`, width: 1200, height: 630, alt: "Dark mode" }],
    },
  });
  // Every page: the portal's address as the base of its links, a large Twitter card (its title, text and image come
  // from the page's Open Graph), the portal's name after the page's title, and its own image for pages without one.
  expect(await layoutMetadata({ params: Promise.resolve({ project: project.slug }) } as never)).toMatchObject({
    metadataBase: new URL(portal),
    title: { default: project.name, template: `%s · ${project.name}` },
    twitter: { card: "summary_large_image" },
    openGraph: { siteName: project.name, images: [{ url: `${portal}/og`, width: 1200, height: 630 }] },
  });

  const response = await image(project.slug, ["feedback", board.slug, "dark-mode-7"]);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  // What anyone signed out sees: shared caches may keep it a while.
  expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
  const png = new Uint8Array(await response.arrayBuffer());
  expect([...png.slice(1, 4)].map((c) => String.fromCharCode(c)).join("")).toBe("PNG");
});

test("an off product's pages have no link card: a post's with Feedback off, the help center's with it off", async () => {
  const { project, board } = await portalWithPost();
  const path = ["feedback", board.slug, "dark-mode-7"];
  expect((await image(project.slug, path)).status).toBe(200);
  expect((await image(project.slug, ["help"])).status).toBe(200);
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["FEEDBACK"] } });
  expect((await image(project.slug, path)).status).toBe(404);
  expect((await image(project.slug, ["roadmap"])).status).toBe(404);
  // The help center at /help (and its old /docs addresses) too.
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["HELP_CENTER"] } });
  expect((await image(project.slug, ["help"])).status).toBe(404);
  expect((await image(project.slug, ["docs"])).status).toBe(404);
  expect((await image(project.slug, path)).status).toBe(200);
});

test("a changelog entry's link card is an article's, with its date", async () => {
  const { owner, project, portal } = await portalWithPost();
  const publishedAt = new Date("2026-11-03T10:00:00Z");
  await prisma.changelogEntry.create({ data: { projectId: project.id, createdById: owner.id, number: 3, title: "Dark mode is here", body: "Turn it on in Settings.", publishedAt } });
  expect(await changelogEntryMetadata({ params: Promise.resolve({ project: project.slug, number: "3" }) } as never)).toMatchObject({
    title: "Dark mode is here",
    alternates: { canonical: `${portal}/changelog/3` },
    openGraph: { type: "article", publishedTime: publishedAt.toISOString(), images: [{ url: `${portal}/og/changelog/3` }] },
  });
  expect((await image(project.slug, ["changelog", "3"])).status).toBe(200);
  expect((await image(project.slug, ["changelog", "4"])).status).toBe(404);
});

test("a changelog entry with a featured image has it as its link card: a lasting 1200px JPEG on the app's address, not the card made for it", async () => {
  const s3 = await startS3Fake();
  onTestFinished(() => s3.close());
  for (const [name, value] of Object.entries(s3.env)) {
    vi.stubEnv(name, value);
  }
  const { owner, project, portal } = await portalWithPost();
  const cover = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 10, status: "READY", width: 2400, height: 1260 } });
  // Still processing: no image yet, so the card made for it.
  const processing = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 10, status: "PROCESSING" } });
  await prisma.changelogEntry.createMany({
    data: [
      { projectId: project.id, createdById: owner.id, number: 3, title: "Dark mode is here", body: "", publishedAt: new Date(), coverId: cover.id },
      { projectId: project.id, createdById: owner.id, number: 4, title: "Faster search", body: "", publishedAt: new Date(), coverId: processing.id },
    ],
  });
  const metadata = (number: string) => changelogEntryMetadata({ params: Promise.resolve({ project: project.slug, number }) } as never);
  const [card] = (await metadata("3")).openGraph?.images as { url: string; width: number; height: number; alt: string }[];
  expect(card).toEqual({ url: expect.stringMatching(new RegExp(`^${process.env.APP_URL}/api/media/${cover.id}/email\\.jpg\\?s=`)), width: 1200, height: 630, alt: "Dark mode is here" });
  expect(card!.url).not.toMatch(/X-Amz-Expires/i);
  expect((await metadata("4")).openGraph?.images).toEqual([expect.objectContaining({ url: `${portal}/og/changelog/4` })]);
});

test("a post only its author may see has no title in its metadata and no card for anyone else", async () => {
  const { project, board } = await portalWithPost("PRIVATE");
  expect(await postMetadata({ params: Promise.resolve({ project: project.slug, board: board.slug, post: "dark-mode-7" }) } as never)).toEqual({});
  expect((await image(project.slug, ["feedback", board.slug, "dark-mode-7"])).status).toBe(404);
});

test("a post only its author may see: their card isn't kept by shared caches", async () => {
  const { owner, project, board } = await portalWithPost("PRIVATE");
  actAs(owner);
  // The request carries their session, as a browser's does (the router reads the request's own cookie).
  const response = await image(project.slug, ["feedback", board.slug, "dark-mode-7"], { cookie: owner.cookie });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});

test("a Team only board's name is in neither its metadata nor a card", async () => {
  const { project, board } = await portalWithPost();
  await prisma.board.update({ where: { id: board.id }, data: { postVisibility: "TEAM" } });
  expect(await boardMetadata({ params: Promise.resolve({ project: project.slug, board: board.slug }) } as never)).toEqual({});
  expect((await image(project.slug, ["feedback", board.slug])).status).toBe(404);
});

test("the docs' cards follow who may read them: a collection for people signed in has none for anyone else", async () => {
  const { owner, project } = await portalWithPost();
  const as = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
  const { slug: collection } = await call(createCollection, as(), { name: "Billing" });
  const { slug } = await call(createArticle, as(), { title: "Changing your plan", body: "From Settings.", collection });
  await call(publishArticle, as(), { slug });
  const article = await image(project.slug, ["help", slug]);
  expect(article.status).toBe(200);
  expect(article.headers.get("cache-control")).toBe("public, max-age=3600");
  expect((await image(project.slug, ["help", collection])).status).toBe(200);
  expect((await image(project.slug, ["help"])).status).toBe(200);
  // A card shared at the help center's address before /help still draws.
  expect((await image(project.slug, ["docs", slug])).status).toBe(200);
  await prisma.collection.update({ where: { projectId_slug: { projectId: project.id, slug: collection } }, data: { access: "SIGNED_IN", noAccess: "HIDE" } });
  expect((await image(project.slug, ["help", collection])).status).toBe(404);
  expect((await image(project.slug, ["help", slug])).status).toBe(404);
});

test("a tab showing its one API reference, and /help when the first tab or the docs without tabs hold one alone: the reference's name under Help center", async () => {
  const { owner, project } = await portalWithPost();
  const as = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
  const spec = "openapi: 3.1.0\ninfo: { title: Acme, version: '1' }\npaths:\n  /a: { get: { summary: One, responses: { '200': { description: ok } } } }\n";
  // Guides has an article; API holds the reference alone.
  await call(createTab, as(), { name: "Guides" });
  await call(createTab, as(), { name: "API" });
  const { slug: collection } = await call(createCollection, as(), { name: "Basics", tab: "guides" });
  const { slug } = await call(createArticle, as(), { title: "Welcome", body: "Hello.", collection });
  await call(publishArticle, as(), { slug });
  await call(createApiReference, as(), { name: "Acme API", spec, tab: "api" });
  const card = (path: string[]) => drawn(project.slug, path);
  const reference = { eyebrow: "Help center", title: "Acme API", picture: "page" };
  expect(await card(["help", "api"])).toEqual(reference);
  // The first tab holding it alone: /help.
  await prisma.article.deleteMany({ where: { projectId: project.id } });
  await prisma.collection.deleteMany({ where: { projectId: project.id } });
  const guides = await prisma.docsTab.findFirstOrThrow({ where: { projectId: project.id, slug: "guides" } });
  await prisma.apiReference.updateMany({ where: { projectId: project.id }, data: { tabId: guides.id } });
  expect(await card(["help"])).toEqual(reference);
  // The docs without tabs.
  await prisma.docsTab.deleteMany({ where: { projectId: project.id } });
  expect(await card(["help"])).toEqual(reference);
});

test("the portal's own card, its sections' and a title in any script: made here, with nothing fetched", async () => {
  const { owner, project, board } = await portalWithPost();
  await prisma.post.update({ where: { projectId_number: { projectId: project.id, number: 7 } }, data: { title: "Łódź, 東京 and Привет 🎉" } });
  await prisma.changelogEntry.create({ data: { projectId: project.id, createdById: owner.id, number: 1, title: "Hello", body: "", publishedAt: new Date() } });
  const fetches = vi.spyOn(globalThis, "fetch");
  for (const path of [[], ["feedback"], ["roadmap"], ["changelog"], ["feedback", board.slug, "dark-mode-7"]]) {
    expect((await image(project.slug, path)).status).toBe(200);
  }
  expect(fetches).not.toHaveBeenCalled();
  expect((await image(project.slug, ["nothing-here"])).status).toBe(404);
});

test("a public post on a Team only board: its card doesn't name the board, and counts its published comments", async () => {
  const { owner, project, board } = await portalWithPost();
  await prisma.board.update({ where: { id: board.id }, data: { postVisibility: "TEAM", name: "Secret plans" } });
  const { id: postId } = await prisma.post.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: 7 } } });
  await prisma.comment.createMany({ data: [null, null, new Date()].map((heldAt) => ({ projectId: project.id, postId, authorId: owner.id, body: "Please!", heldAt })) });
  expect(await drawn(project.slug, ["feedback", board.slug, "dark-mode-7"])).toEqual({ eyebrow: "Feedback", title: "Dark mode", facts: ["Open", "12 votes", "2 comments"], picture: { votes: 12 } });
});

test("the page the portal opens on has the team's own description and share image; every other page has its card", async () => {
  const s3 = await startS3Fake();
  onTestFinished(() => s3.close());
  for (const [name, value] of Object.entries(s3.env)) {
    vi.stubEnv(name, value);
  }
  const { owner, project, board, portal } = await portalWithPost();
  const media = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 10, status: "READY", width: 1200, height: 630 } });
  await prisma.project.update({ where: { id: project.id }, data: { seoImageId: media.id } });
  await prisma.project.update({ where: { id: project.id }, data: { seoDescription: "Ideas for Acme." } });
  // One board: the portal opens on it.
  const home = await boardMetadata({ params: Promise.resolve({ project: project.slug, board: board.slug }) } as never);
  expect(home.description).toBe("Ideas for Acme.");
  expect(home.openGraph?.images).toEqual([expect.objectContaining({ url: expect.stringContaining(media.id), width: 1200, height: 630 })]);
  expect(await postMetadata({ params: Promise.resolve({ project: project.slug, board: board.slug, post: "dark-mode-7" }) } as never)).toMatchObject({
    description: "Easier on the eyes at night.",
    openGraph: { images: [{ url: `${portal}/og/feedback/${board.slug}/dark-mode-7` }] },
  });
});

test("a private portal's card, previewed as people signed out see it, isn't kept by shared caches", async () => {
  const { owner, project, board } = await portalWithPost();
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
  actAs(owner);
  request.headers = { [PREVIEW.header]: PREVIEW.value };
  onTestFinished(() => {
    request.headers = {};
  });
  // The request carries their session, as a browser's does (the router reads the request's own cookie).
  const response = await image(project.slug, ["feedback", board.slug, "dark-mode-7"], { cookie: owner.cookie });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});

test("a private portal's cards aren't made for people who may not read it", async () => {
  const { project, board } = await portalWithPost();
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
  for (const path of [[], ["feedback", board.slug, "dark-mode-7"], ["feedback", board.slug], ["roadmap"]]) {
    const response = await image(project.slug, path);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).not.toBe("image/png");
  }
});

// One reader and page a test: each card is drawn twice (the route's and cardImage's).
test.each([
  { reader: "anyone", page: "a board", path: (board: string) => ["feedback", board], facts: ["1 idea"] },
  { reader: "anyone", page: "the roadmap", path: () => ["roadmap"], facts: ["1 planned", "1 in progress"] },
  { reader: "the author of a private post", page: "a board", path: (board: string) => ["feedback", board], facts: ["2 ideas"] },
  { reader: "the author of a private post", page: "the roadmap", path: () => ["roadmap"], facts: ["2 planned", "1 in progress"] },
])("$page's counts for $reader are of the posts they may see, as on its page", async ({ reader, path, facts }) => {
  const { owner, project, board } = await portalWithPost();
  const someone = await signUp("Someone");
  const team = await prisma.board.create({ data: { projectId: project.id, slug: "team", name: "Team", postVisibility: "TEAM" } });
  await prisma.post.update({ where: { projectId_number: { projectId: project.id, number: 7 } }, data: { status: "PLANNED" } });
  await prisma.post.createMany({
    data: [
      // Someone else's, only they see: in no count but theirs.
      { projectId: project.id, boardId: board.id, authorId: someone.id, number: 8, title: "Mine alone", visibility: "PRIVATE", status: "PLANNED" },
      // Public, on a Team only board: on the roadmap, as its columns have it.
      { projectId: project.id, boardId: team.id, authorId: owner.id, number: 9, title: "On the roadmap", status: "IN_PROGRESS" },
    ],
  });
  actAs(reader === "anyone" ? null : someone);
  expect((await drawn(project.slug, path(board.slug))).facts).toEqual(facts);
});

test("the changelog's later pages have cards as far as they have entries, at one address each", async () => {
  const { owner, project } = await portalWithPost();
  await prisma.changelogEntry.createMany({
    data: Array.from({ length: 21 }, (_, i) => ({ projectId: project.id, createdById: owner.id, number: i + 1, title: `Entry ${i + 1}`, body: "", publishedAt: new Date(Date.UTC(2026, 0, i + 1)) })),
  });
  expect((await image(project.slug, ["changelog", "page", "2"])).status).toBe(200);
  for (const page of ["3", "02", "1", "abc", "999"]) {
    expect((await image(project.slug, ["changelog", "page", page])).status).toBe(404);
  }
});

test("a private portal without a share image of the team's names no card: a link's preview is fetched signed out", async () => {
  const { project } = await portalWithPost();
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
  const metadata = await layoutMetadata({ params: Promise.resolve({ project: project.slug }) } as never);
  expect(metadata.openGraph).not.toHaveProperty("images");
});

test("a page for the reader alone (signing in) isn't for search engines", async () => {
  expect(await signInMetadata()).toMatchObject({ title: "Sign in", robots: { index: false, follow: false } });
});

// One page a test: each card is drawn twice (the route's and cardImage's), a few hundred milliseconds apiece on a busy runner.
test.each([
  { page: "the portal", path: () => [], picture: "page" },
  { page: "the docs", path: () => ["help"], picture: "page" },
  { page: "feedback", path: () => ["feedback"], picture: "board" },
  { page: "a board", path: (board: string) => ["feedback", board], picture: "board" },
  { page: "a post", path: (board: string) => ["feedback", board, "dark-mode-7"], picture: { votes: 12 } },
  { page: "the roadmap", path: () => ["roadmap"], picture: "roadmap" },
  { page: "the changelog", path: () => ["changelog"], picture: "changelog" },
  { page: "a changelog entry", path: () => ["changelog", "1"], picture: "changelog" },
])("each kind of page has its own drawing: $page's is $picture", async ({ path, picture }) => {
  const { owner, project, board } = await portalWithPost();
  await prisma.changelogEntry.create({ data: { projectId: project.id, createdById: owner.id, number: 1, title: "Dark mode", body: "", publishedAt: new Date() } });
  expect((await drawn(project.slug, path(board.slug))).picture).toEqual(picture);
});
