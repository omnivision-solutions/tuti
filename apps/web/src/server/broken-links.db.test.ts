import { randomBytes } from "node:crypto";

import { prisma } from "@tuti/db";
import { handlers, linkCheck, linkChecksSettled } from "@tuti/jobs";
import { type SiteFake, startSiteFake } from "@tuti/testkit";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import ReportingBrokenLinksPage from "@/app/app/(workspace)/[project]/reporting/broken-links/page";

import { call } from "@/test/call";
import { actAs, addMember, createProject, signUp, type TestUser } from "@/test/helpers";

import { checkDocsLinks, getBrokenLinks } from "./operations/docs-insights";
import { createRedirect } from "./operations/redirects";

/**
 * Broken links in the help center (docs/plan.md, BL1): published articles' links checked on "Check now" and weekly. Outside
 * pages come from a local site fake; the portal's own docs pages are looked up in the database.
 */

/** Names connections look up here (publicOnlyLookup's): one for the site fake's private address; the rest as usual. */
vi.mock("node:dns", async (importOriginal) => {
  const dns = await importOriginal<typeof import("node:dns")>();
  return {
    ...dns,
    lookup: (host: string, options: unknown, callback: (error: Error | null, addresses?: unknown) => void) =>
      host === "intranet.acme.test" ? callback(null, [{ address: "127.0.0.1", family: 4 }]) : (dns.lookup as (...args: unknown[]) => void)(host, options, callback),
  };
});

let site: SiteFake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
const kept = { ...linkCheck };
/** Requests the site holds unanswered (a page that never answers), let go after each test so the site can close. */
let holds: (() => void)[] = [];

beforeAll(async () => {
  site = await startSiteFake();
});
afterAll(() => site.close());
beforeEach(async () => {
  // The site fake is on this machine, as private addresses are allowed in tests.
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true");
  Object.assign(linkCheck, { paceMs: 0, wait: async () => {} });
  owner = await signUp("Owner");
  project = await createProject(owner);
});
afterEach(() => {
  Object.assign(linkCheck, kept);
  holds.forEach((release) => release());
  holds = [];
});

const log = { info() {}, warn() {} };
const as = (projectId = project.id) => ({ actor: { kind: "user" as const, userId: owner.id }, projectId });
const portal = (path: string) => `http://${project.slug}.localhost:3100${path}`;
/** "Check now", and the check it started (inline, it goes on after the call returns) to its end. */
async function check(projectId = project.id) {
  const started = await call(checkDocsLinks, as(projectId), {});
  await linkChecksSettled();
  return started;
}
/** The hourly job, and the checks it started to their end. */
async function due() {
  const result = await handlers.linkChecksDue({}, log);
  await linkChecksSettled();
  return result;
}
const listed = async () => (await call(getBrokenLinks, as(), {})).links.map(({ url, kind, status, article }) => ({ url, kind, status, article: article.slug }));
/** A check whose request to the site waits until the test ends: no answer in its (short) time. */
async function silentCheck() {
  site.during(() => new Promise<void>((resolve) => holds.push(resolve)));
  linkCheck.timeoutMs = 50;
  await check();
  linkCheck.timeoutMs = kept.timeoutMs;
}

async function article(slug: string, links: string[], projectId = project.id) {
  const content = { type: "doc", content: links.map((href) => ({ type: "paragraph", content: [{ type: "text", text: "a link", marks: [{ type: "link", attrs: { href } }] }] })) };
  return prisma.article.create({ data: { projectId, slug, title: slug, content, publishedAt: new Date() } });
}

test("a docs page no reader finds is broken at once, another site's missing page from its second check, and one that works again goes", async () => {
  site.answer("/fine", "Here");
  await article("guide", [`${site.origin}/fine`, `${site.origin}/gone`, `${site.origin}/gone#part`, portal("/help/nowhere"), portal("/help/guide#top"), "mailto:help@example.com"]);
  // A draft's and a hidden article's links aren't readers': not checked.
  await prisma.article.update({ where: { id: (await article("draft", [portal("/help/drafted")])).id }, data: { publishedAt: null } });
  await prisma.article.update({ where: { id: (await article("hidden", [portal("/help/hidden-away")])).id }, data: { listing: "HIDDEN" } });

  expect(await check()).toEqual({ started: true });
  expect(await listed()).toEqual([{ url: portal("/help/nowhere"), kind: "internal", status: 404, article: "guide" }]);

  await check();
  expect(await listed()).toEqual([
    { url: `${site.origin}/gone`, kind: "external", status: 404, article: "guide" },
    { url: `${site.origin}/gone#part`, kind: "external", status: 404, article: "guide" },
    { url: portal("/help/nowhere"), kind: "internal", status: 404, article: "guide" },
  ]);

  site.answer("/gone", "Back");
  await check();
  expect(await listed()).toEqual([{ url: portal("/help/nowhere"), kind: "internal", status: 404, article: "guide" }]);
  expect(await prisma.brokenLink.count({ where: { projectId: project.id } })).toBe(1);
});

test("a page that doesn't answer counts only on its second check in a row", async () => {
  site.answer("/slow", "Eventually");
  await article("guide", [`${site.origin}/slow`]);

  await silentCheck();
  expect(await listed()).toEqual([]);
  // It answered the next time: the blip is forgotten, and a later one starts over.
  await check();
  await silentCheck();
  expect(await listed()).toEqual([]);

  await silentCheck();
  expect(await listed()).toEqual([{ url: `${site.origin}/slow`, kind: "external", status: null, article: "guide" }]);
});

test("a moved article's old address still works, and a redirect added for a missing one fixes the links at its address", async () => {
  const moved = await article("plans", []);
  await prisma.docsRedirect.create({ data: { projectId: project.id, slug: "pricing", articleId: moved.id } });
  await article("guide", [portal("/help/pricing"), portal("/help/refunds")]);
  await article("old", [portal("/docs/refunds")]);

  await check();
  const broken = (url: string, from: string) => ({ url: portal(url), kind: "internal", status: 404, article: from });
  expect(await listed()).toEqual(expect.arrayContaining([broken("/help/refunds", "guide"), broken("/docs/refunds", "old")]));
  expect(await listed()).toHaveLength(2);

  // A rule from /docs/refunds is followed only for a link written there: the portal looks a /help link up at /help.
  await call(createRedirect, as(), { from: "/docs/refunds", to: "/docs/plans" });
  await check();
  expect(await listed()).toEqual([broken("/help/refunds", "guide")]);
  await call(createRedirect, as(), { from: "/help/refunds", to: "/help/plans" });
  await check();
  expect(await listed()).toEqual([]);
  // A /help rule fixes a link written at /docs too: /docs/<slug> goes on to /help/<slug>.
  await article("older", [portal("/docs/terms")]);
  await call(createRedirect, as(), { from: "/help/terms", to: "/help/plans" });
  await check();
  expect(await listed()).toEqual([]);
});

test("one check at a time per project, unless the one holding it is an hour old", async () => {
  await article("guide", [portal("/help/nowhere")]);
  await prisma.linkCheck.create({ data: { projectId: project.id, runningSince: new Date() } });
  expect(await check()).toEqual({ started: false });
  expect(await listed()).toEqual([]);

  await prisma.linkCheck.update({ where: { projectId: project.id }, data: { runningSince: new Date(Date.now() - 61 * 60_000) } });
  expect(await check()).toEqual({ started: true });
  expect(await call(getBrokenLinks, as(), {})).toMatchObject({ checking: false, links: [{ url: portal("/help/nowhere") }] });

  // A run that ends after its claim went stale and was taken again leaves the newer claim alone.
  const newer = new Date();
  await prisma.linkCheck.update({ where: { projectId: project.id }, data: { runningSince: newer } });
  // It checks nothing either: the newer run will.
  await prisma.brokenLink.deleteMany({ where: { projectId: project.id } });
  expect(await handlers.checkLinks({ projectId: project.id, claimedAt: new Date(newer.getTime() - 61 * 60_000).toISOString() }, log)).toEqual({ skipped: true });
  expect(await prisma.linkCheck.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ runningSince: newer });
  expect(await prisma.brokenLink.count({ where: { projectId: project.id } })).toBe(0);
});

test("a check that fails isn't counted as done, so the next hour's job runs it again", async () => {
  await article("guide", [portal("/help/nowhere")]);
  vi.spyOn(prisma.brokenLink, "findMany").mockRejectedValueOnce(new Error("connection reset"));
  await check();
  expect(await prisma.linkCheck.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ runningSince: null, checkedAt: null, offset: 0 });

  await due();
  expect(await listed()).toEqual([{ url: portal("/help/nowhere"), kind: "internal", status: 404, article: "guide" }]);
});

test("pages at private addresses aren't asked for, by address or by a name that leads to one", async () => {
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "");
  const { port } = new URL(site.origin);
  await article("guide", [`${site.origin}/gone`, `http://intranet.acme.test:${port}/gone`]);
  await check();
  await check();
  expect(await listed()).toEqual([]);
  expect(await prisma.brokenLink.count({ where: { projectId: project.id } })).toBe(0);
});

test("a docs page counts only where the portal has one: a collection with something to read, a published API reference", async () => {
  const collection = await prisma.collection.create({ data: { projectId: project.id, slug: "billing", name: "Billing" } });
  await prisma.apiReference.create({ data: { projectId: project.id, slug: "api", name: "API", format: "OPENAPI", spec: "{}", doc: {}, state: {} } });
  await article("guide", [portal("/help/billing"), portal("/help/api")]);
  await check();
  expect((await listed()).map((link) => link.url)).toEqual([portal("/help/api"), portal("/help/billing")]);

  await prisma.article.update({ where: { id: (await article("invoices", [])).id }, data: { collectionId: collection.id } });
  await check();
  expect((await listed()).map((link) => link.url)).toEqual([portal("/help/api")]);
});

test("each week, a project with published articles is checked again", async () => {
  await article("guide", [portal("/help/nowhere")]);
  const recent = await createProject(owner);
  await article("other", [], recent.id);
  await check();
  await check(recent.id);
  const weekAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000);
  await prisma.linkCheck.update({ where: { projectId: project.id }, data: { checkedAt: weekAgo } });
  const before = await prisma.linkCheck.findUniqueOrThrow({ where: { projectId: recent.id } });

  await due();

  expect((await prisma.linkCheck.findUniqueOrThrow({ where: { projectId: project.id } })).checkedAt!.getTime()).toBeGreaterThan(weekAgo.getTime());
  expect(await prisma.linkCheck.findUniqueOrThrow({ where: { projectId: recent.id } })).toEqual(before);
});

test("pages over a run's cap wait for the next, which goes on from where it stopped", async () => {
  await article("guide", [`${site.origin}/gone-b`, `${site.origin}/gone-a`]);
  linkCheck.maxUrls = 1;
  // One page a run, in turn: each has failed once after two runs, and counts from its second.
  await check();
  await check();
  expect(await listed()).toEqual([]);
  await check();
  expect((await listed()).map((link) => link.url)).toEqual([`${site.origin}/gone-a`]);
  await check();
  expect((await listed()).map((link) => link.url)).toEqual([`${site.origin}/gone-a`, `${site.origin}/gone-b`]);

  // Out of time before the first: nothing asked, everything as it was.
  linkCheck.budgetMs = 0;
  await check();
  expect((await listed()).map((link) => link.url)).toEqual([`${site.origin}/gone-a`, `${site.origin}/gone-b`]);

  // Not asked, but no longer in its article: it goes, though another article links the page.
  await prisma.article.updateMany({ where: { projectId: project.id, slug: "guide" }, data: { content: { type: "doc", content: [] } } });
  await article("other", [`${site.origin}/gone-a`]);
  await check();
  expect(await prisma.brokenLink.count({ where: { projectId: project.id } })).toBe(0);
});

test("on a portal under a path of the team's site, the rest of that site is another site's", async () => {
  await prisma.siteMount.create({ data: { projectId: project.id, origin: site.origin, path: "/support", verificationToken: "token", verifiedAt: new Date() } });
  await article("guide", [`${site.origin}/old-pricing`, `${site.origin}/support/roadmap`, `${site.origin}/support/help/nowhere`]);
  await check();
  await check();
  expect(await listed()).toEqual([
    { url: `${site.origin}/old-pricing`, kind: "external", status: 404, article: "guide" },
    { url: `${site.origin}/support/help/nowhere`, kind: "internal", status: 404, article: "guide" },
  ]);
});

test("a link longer than an index entry may be is kept", async () => {
  // Random, so the index can't compress it under its limit.
  const long = portal(`/help/${randomBytes(6000).toString("hex")}`);
  await article("guide", [long]);
  await check();
  expect((await listed()).map((link) => link.url)).toEqual([long]);
});

test("a link stops being listed once its article is unpublished, hidden or sample content, before the next check", async () => {
  const guide = await article("guide", [portal("/help/nowhere")]);
  await check();
  expect(await listed()).toHaveLength(1);
  for (const data of [{ publishedAt: null }, { listing: "AI_ONLY" as const }, { sample: true }]) {
    await prisma.article.update({ where: { id: guide.id }, data });
    expect(await listed()).toEqual([]);
    await prisma.article.update({ where: { id: guide.id }, data: { publishedAt: new Date(), listing: "EVERYWHERE", sample: false } });
  }
});

test("sample content isn't checked, nor a project with only that", async () => {
  await prisma.article.update({ where: { id: (await article("sample", [portal("/help/nowhere")])).id }, data: { sample: true } });
  await due();
  expect(await prisma.linkCheck.findUnique({ where: { projectId: project.id } })).toBeNull();
  await check();
  expect(await prisma.brokenLink.count({ where: { projectId: project.id } })).toBe(0);
});

test("the hourly job starts the longest unchecked first, skips projects a run holds, and goes on past one that fails to start", async () => {
  const held = project;
  await article("guide", [], held.id);
  await prisma.linkCheck.create({ data: { projectId: held.id, runningSince: new Date() } });
  // Made in this order, so by id the old one would come first.
  const old = await createProject(owner);
  const never = await createProject(owner);
  await article("guide", [], never.id);
  await article("guide", [], old.id);
  await prisma.linkCheck.create({ data: { projectId: old.id, checkedAt: new Date(Date.now() - 8 * 24 * 60 * 60_000) } });

  // One a run: not the held one (never checked, so first by its date), but the next.
  linkCheck.duePerRun = 1;
  expect(await due()).toEqual({ started: 1, failed: 0 });
  expect(await prisma.linkCheck.findUniqueOrThrow({ where: { projectId: never.id } })).toMatchObject({ checkedAt: expect.any(Date) });

  // The first's start fails (its claim): the next still starts.
  await prisma.linkCheck.delete({ where: { projectId: never.id } });
  linkCheck.duePerRun = kept.duePerRun;
  vi.spyOn(prisma, "$queryRaw").mockRejectedValueOnce(new Error("connection reset"));
  expect(await due()).toEqual({ started: 1, failed: 1 });
  expect(await prisma.linkCheck.findUnique({ where: { projectId: never.id } })).toBeNull();
  expect((await prisma.linkCheck.findUniqueOrThrow({ where: { projectId: old.id } })).checkedAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
});

test("a run with more links than Postgres takes bind parameters keeps those it didn't ask for", async () => {
  const pages = Array.from({ length: 17_000 }, (_, i) => `${site.origin}/page-${i}`);
  const guide = await article("guide", pages);
  await prisma.brokenLink.create({ data: { projectId: project.id, articleId: guide.id, url: pages[0]!, urlHash: "seen-before", kind: "EXTERNAL", status: 404, lastSeenAt: new Date(0) } });
  linkCheck.budgetMs = 0;
  await check();
  expect(await prisma.brokenLink.count({ where: { projectId: project.id } })).toBe(1);
});

test("a docs link with a query is looked up without it, and reported as written", async () => {
  await article("guide", [portal("/help/nowhere?utm_source=email"), portal("/help/guide?utm_source=email#top")]);
  await check();
  expect(await listed()).toEqual([{ url: portal("/help/nowhere?utm_source=email"), kind: "internal", status: 404, article: "guide" }]);
});

/** A collection named `slug`, holding a served article `levels` collections down (0: in it). */
async function filledCollection(slug: string, levels = 0) {
  const top = await prisma.collection.create({ data: { projectId: project.id, slug, name: slug } });
  let holder = top;
  for (let level = 1; level <= levels; level++) {
    holder = await prisma.collection.create({ data: { projectId: project.id, slug: `${slug}-${level}`, name: `${slug} ${level}`, parentId: holder.id } });
  }
  await prisma.article.update({ where: { id: (await article(`${slug}-article`, [])).id }, data: { collectionId: holder.id } });
  return top;
}

// Every kind of page /help/<slug> can be, each made at slug "target": a link to it isn't broken.
test.each<[string, () => Promise<unknown>]>([
  ["an article in another language", async () => {
    await prisma.projectLanguage.create({ data: { projectId: project.id, code: "de", live: true } });
    await prisma.articleTranslation.create({ data: { projectId: project.id, articleId: (await article("source", [])).id, language: "de", slug: "target" } });
  }],
  ["an article's old slug in another language", async () => {
    await prisma.articleOldSlug.create({ data: { projectId: project.id, articleId: (await article("source", [])).id, language: "de", slug: "target" } });
  }],
  ["a published API reference showing operations", () =>
    prisma.apiReference.create({ data: { projectId: project.id, slug: "target", name: "API", format: "OPENAPI", spec: "{}", doc: {}, state: {}, publishedAt: new Date(), shownCount: 1 } })],
  ["a collection with an article in a collection under it", () => filledCollection("target", 1)],
  ["a collection with an article two collections down", () => filledCollection("target", 2)],
  ["a tab with a collection holding an article", async () => {
    const tab = await prisma.docsTab.create({ data: { projectId: project.id, slug: "target", name: "Target" } });
    await prisma.collection.update({ where: { id: (await filledCollection("held")).id }, data: { tabId: tab.id } });
  }],
  ["a tab whose page is an article", async () => {
    await prisma.docsTab.create({ data: { projectId: project.id, slug: "target", name: "Target", landingArticleId: (await article("landing", [])).id } });
  }],
  ["a redirect to a collection holding an article", async () => {
    await prisma.docsRedirect.create({ data: { projectId: project.id, slug: "target", collectionId: (await filledCollection("moved")).id } });
  }],
  ["a redirect to a tab holding an article", async () => {
    const tab = await prisma.docsTab.create({ data: { projectId: project.id, slug: "moved-tab", name: "Moved" } });
    await prisma.collection.update({ where: { id: (await filledCollection("held")).id }, data: { tabId: tab.id } });
    await prisma.docsRedirect.create({ data: { projectId: project.id, slug: "target", tabId: tab.id } });
  }],
  ["an import's redirect", () => prisma.importedRedirect.create({ data: { projectId: project.id, from: "/help/target", to: "/help/source" } })],
])("a link to %s works", async (_, make) => {
  await make();
  await article("guide", [portal("/help/target")]);
  await check();
  expect(await listed()).toEqual([]);
});

test("a run's results are written all or nothing: one that fails partway leaves none", async () => {
  site.answer("/x", "Here");
  site.answer("/y", "Here");
  await article("guide", [portal("/help/nowhere"), `${site.origin}/x`, `${site.origin}/y`]);
  // Between the site's two pages, the project's check row goes: the run's last write (its offset) fails, after its rows.
  Object.assign(linkCheck, { paceMs: 1, wait: () => prisma.linkCheck.deleteMany({ where: { projectId: project.id } }) });
  await check();
  expect(await prisma.brokenLink.count({ where: { projectId: project.id } })).toBe(0);
});

/** Reporting → Broken links as whoever actAs() signed in, as HTML. */
const brokenLinksPage = async () => renderToStaticMarkup(await ReportingBrokenLinksPage({ params: Promise.resolve({ project: project.slug }) } as never));

test("Reporting's Broken links offers a missing page's redirect to owners and admins only: Settings → Address refuses the rest", async () => {
  await article("guide", [portal("/help/nowhere")]);
  await check();
  const page = async () => (await brokenLinksPage()).replace(/<[^>]+>/g, "|");
  actAs(owner);
  expect(await page()).toMatch(/Edit article.*Add redirect/);
  actAs(await addMember(project.id, "MEMBER"));
  const member = await page();
  expect(member).toContain("Edit article");
  expect(member).not.toContain("Add redirect");
});

test("Reporting's Broken links says what another site's page answered, with Edit article and no redirect (it isn't the portal's)", async () => {
  const guide = await article("guide", []);
  const answers = [
    { status: 404, says: "Not found" },
    { status: 410, says: "Gone" },
    { status: null, says: "No answer" },
    { status: 451, says: "Error 451" },
  ];
  // Listed from their second failed check in a row (BROKEN_AFTER).
  await prisma.brokenLink.createMany({
    data: answers.map(({ status }) => ({ projectId: project.id, articleId: guide.id, url: `${site.origin}/answers-${status}`, urlHash: `answers-${status}`, kind: "EXTERNAL" as const, status, failures: 2 })),
  });
  actAs(owner);
  const rows = (await brokenLinksPage()).split("<li").slice(1).map((row) => row.replace(/<[^>]+>/g, "|"));
  expect(rows).toHaveLength(answers.length);
  for (const { status, says } of answers) {
    const row = rows.find((shown) => shown.includes(`/answers-${status}|`))!;
    expect(row).toContain(`${says} · in “guide”`);
    expect(row).toContain("Edit article");
    expect(row).not.toContain("Add redirect");
  }
});
