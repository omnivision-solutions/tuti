import { prisma } from "@tuti/db";
import { handlers, linkCheck } from "@tuti/jobs";
import { type SiteFake, startSiteFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp, type TestUser } from "@/test/helpers";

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

const as = (projectId = project.id) => ({ actor: { kind: "user" as const, userId: owner.id }, projectId });
const portal = (path: string) => `http://${project.slug}.localhost:3100${path}`;
const check = (projectId = project.id) => call(checkDocsLinks, as(projectId), {});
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
  await article("guide", [`${site.origin}/fine`, `${site.origin}/gone`, `${site.origin}/gone#part`, portal("/docs/nowhere"), portal("/docs/guide#top"), "mailto:help@example.com"]);
  // A draft's and a hidden article's links aren't readers': not checked.
  await prisma.article.update({ where: { id: (await article("draft", [portal("/docs/drafted")])).id }, data: { publishedAt: null } });
  await prisma.article.update({ where: { id: (await article("hidden", [portal("/docs/hidden-away")])).id }, data: { listing: "HIDDEN" } });

  expect(await check()).toEqual({ started: true });
  expect(await listed()).toEqual([{ url: portal("/docs/nowhere"), kind: "internal", status: 404, article: "guide" }]);

  await check();
  expect(await listed()).toEqual([
    { url: `${site.origin}/gone`, kind: "external", status: 404, article: "guide" },
    { url: `${site.origin}/gone#part`, kind: "external", status: 404, article: "guide" },
    { url: portal("/docs/nowhere"), kind: "internal", status: 404, article: "guide" },
  ]);

  site.answer("/gone", "Back");
  await check();
  expect(await listed()).toEqual([{ url: portal("/docs/nowhere"), kind: "internal", status: 404, article: "guide" }]);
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

test("a moved article's old address still works, and a redirect added for a missing one fixes it", async () => {
  const moved = await article("plans", []);
  await prisma.docsRedirect.create({ data: { projectId: project.id, slug: "pricing", articleId: moved.id } });
  await article("guide", [portal("/docs/pricing"), portal("/docs/refunds")]);

  await check();
  expect(await listed()).toEqual([{ url: portal("/docs/refunds"), kind: "internal", status: 404, article: "guide" }]);

  await call(createRedirect, as(), { from: "/docs/refunds", to: "/docs/plans" });
  await check();
  expect(await listed()).toEqual([]);
});

test("one check at a time per project, unless the one holding it is an hour old", async () => {
  await article("guide", [portal("/docs/nowhere")]);
  await prisma.linkCheck.create({ data: { projectId: project.id, runningSince: new Date() } });
  expect(await check()).toEqual({ started: false });
  expect(await listed()).toEqual([]);

  await prisma.linkCheck.update({ where: { projectId: project.id }, data: { runningSince: new Date(Date.now() - 61 * 60_000) } });
  expect(await check()).toEqual({ started: true });
  expect(await call(getBrokenLinks, as(), {})).toMatchObject({ checking: false, links: [{ url: portal("/docs/nowhere") }] });

  // A run that ends after its claim went stale and was taken again leaves the newer claim alone.
  const newer = new Date();
  await prisma.linkCheck.update({ where: { projectId: project.id }, data: { runningSince: newer } });
  await handlers.checkLinks({ projectId: project.id, claimedAt: new Date(newer.getTime() - 61 * 60_000).toISOString() }, { info() {}, warn() {} });
  expect(await prisma.linkCheck.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ runningSince: newer });
});

test("a check that fails isn't counted as done, so the next hour's job runs it again", async () => {
  await article("guide", [portal("/docs/nowhere")]);
  vi.spyOn(prisma.brokenLink, "upsert").mockRejectedValueOnce(new Error("connection reset"));
  await expect(check()).rejects.toThrow("connection reset");
  expect(await prisma.linkCheck.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ runningSince: null, checkedAt: null, offset: 0 });

  await handlers.linkChecksDue({}, { info() {}, warn() {} });
  expect(await listed()).toEqual([{ url: portal("/docs/nowhere"), kind: "internal", status: 404, article: "guide" }]);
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
  await article("guide", [portal("/docs/billing"), portal("/docs/api")]);
  await check();
  expect((await listed()).map((link) => link.url)).toEqual([portal("/docs/api"), portal("/docs/billing")]);

  await prisma.article.update({ where: { id: (await article("invoices", [])).id }, data: { collectionId: collection.id } });
  await check();
  expect((await listed()).map((link) => link.url)).toEqual([portal("/docs/api")]);
});

test("each week, a project with published articles is checked again", async () => {
  await article("guide", [portal("/docs/nowhere")]);
  const recent = await createProject(owner);
  await article("other", [], recent.id);
  await check();
  await check(recent.id);
  const weekAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000);
  await prisma.linkCheck.update({ where: { projectId: project.id }, data: { checkedAt: weekAgo } });
  const before = await prisma.linkCheck.findUniqueOrThrow({ where: { projectId: recent.id } });

  await handlers.linkChecksDue({}, { info() {}, warn() {} });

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
  await prisma.siteMount.create({ data: { projectId: project.id, origin: site.origin, path: "/help", verificationToken: "token", verifiedAt: new Date() } });
  await article("guide", [`${site.origin}/old-pricing`, `${site.origin}/help/roadmap`, `${site.origin}/help/docs/nowhere`]);
  await check();
  await check();
  expect(await listed()).toEqual([
    { url: `${site.origin}/help/docs/nowhere`, kind: "internal", status: 404, article: "guide" },
    { url: `${site.origin}/old-pricing`, kind: "external", status: 404, article: "guide" },
  ]);
});
