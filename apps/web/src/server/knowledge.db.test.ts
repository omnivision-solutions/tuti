import { fileKey } from "@tuti/content";
import { type Prisma, prisma } from "@tuti/db";
import { claimKnowledgeRead, crawlPace, creditBalance, firecrawlRead, grantCredits, handlers, knowledgeRead, knowledgeReadsSettled, queueKnowledgeRead } from "@tuti/jobs";
import type { JobInput } from "@tuti/shared";
import { creditsOn, FAKE_OPENAI_KEY, type FirecrawlFake, type HelpCenterFake, type OpenAIFake, type S3Fake, startFirecrawlFake, startHelpCenterFake, startOpenAIFake, startS3Fake } from "@tuti/testkit";
import { type AddressInfo, createServer, type Socket } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { addKnowledgeFile, addKnowledgeWebsite, KNOWLEDGE_READS_PER_DAY, listKnowledge, READ_AGAIN_AFTER_MS, readKnowledgeAgain, removeKnowledge } from "@/server/operations/knowledge";
import { getUsage } from "@/server/operations/usage";
import { call } from "@/test/call";
import { actAs, createProject, signUp, type TestUser, untilWaitingOnLock } from "@/test/helpers";

// The machine's resolver is never asked: one name that doesn't exist, the rest as they are (these tests' addresses are IPs).
vi.mock("node:dns/promises", async (original) => {
  const dns = await original<typeof import("node:dns/promises")>();
  return {
    ...dns,
    lookup: (async (host: string, options: object) => {
      // A public site's name: Firecrawl reads it, without anything here asking it.
      if (host === "public.test") {
        return [{ address: "93.184.216.34", family: 4 }];
      }
      if (host === "help.invalid") {
        throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: "ENOTFOUND" });
      }
      return dns.lookup(host, options as never);
    }) as typeof dns.lookup,
  };
});
// Hatchet as the web app reaches it, here a stand-in that refuses every run unless told to keep them: only the tests of
// a read that couldn't be queued and of one queued again switch jobs off inline (with inline jobs a read is never queued).
const hatchet = vi.hoisted(() => ({ runs: null as unknown[] | null }));
vi.mock("@tuti/shared/hatchet", () => ({
  getHatchet: () => ({
    runNoWait: async (_name: string, input: unknown) => {
      if (!hatchet.runs) {
        throw new Error("Hatchet isn't answering");
      }
      hatchet.runs.push(input);
    },
  }),
}));

/** Websites and files as AI knowledge (docs/plan.md, KS1): read into embedded sections, against a local help center and embeddings fake. */

let site: HelpCenterFake;
let openai: OpenAIFake;
let s3: S3Fake;
let firecrawl: FirecrawlFake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
const log = { info: () => {}, warn: () => {} };
const budgetMs = knowledgeRead.budgetMs;
const firecrawlDefaults = { ...firecrawlRead };

beforeAll(async () => {
  [site, openai, s3, firecrawl] = await Promise.all([startHelpCenterFake(), startOpenAIFake(), startS3Fake(), startFirecrawlFake()]);
  crawlPace.ms = 0;
});
afterAll(() => Promise.all([site.close(), openai.close(), s3.close(), firecrawl.close()]));
afterEach(() => {
  vi.unstubAllEnvs();
  knowledgeRead.budgetMs = budgetMs;
  knowledgeRead.maxPages = 50;
  site.sitemap = true;
  site.retryAfter = null;
  site.redirectStartTo = null;
  Object.assign(firecrawl, { pages: [], scrapingFor: 0, failStart: null, failCrawls: false, next: null, perPart: 0, failParts: null, beforeStatus: null, failStatus: null, beforeStartAnswer: null, starts: [], requests: [] });
  Object.assign(firecrawlRead, firecrawlDefaults);
  hatchet.runs = null;
});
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
/** Read again, its last read moved back past the wait between reads. */
async function readAgain(id: string) {
  await prisma.knowledgeSource.update({ where: { id }, data: { readAt: new Date(Date.now() - READ_AGAIN_AFTER_MS - 60_000) } });
  await call(readKnowledgeAgain, asOwner(), { id });
  await knowledgeReadsSettled();
}
const sourceOf = (id: string) => prisma.knowledgeSource.findUniqueOrThrow({ where: { id }, select: { state: true, error: true, pages: true, readAt: true } });
const chunksOf = (sourceId: string) => prisma.knowledgeChunk.findMany({ where: { sourceId }, orderBy: { position: "asc" }, select: { id: true, page: true, title: true, heading: true, text: true } });

test("knowledge.list counts the help center's articles and API references answers read: published, articles not hidden, deleted or sample content, and references with an operation shown", async () => {
  const article = (slug: string, extra: Partial<Prisma.ArticleUncheckedCreateInput> = {}) => prisma.article.create({ data: { projectId: project.id, slug, title: slug, publishedAt: new Date(), ...extra } });
  await Promise.all([article("live"), article("also-live"), article("draft", { publishedAt: null }), article("hidden", { listing: "HIDDEN" }), article("deleted", { publishedAt: null, deletedAt: new Date() }), article("sample", { sample: true })]);
  const tab = await prisma.docsTab.create({ data: { projectId: project.id, slug: "reference", name: "Reference" } });
  const reference = (slug: string, publishedAt: Date | null, shownCount = 1) =>
    prisma.apiReference.create({ data: { projectId: project.id, tabId: tab.id, slug, name: slug, format: "OPENAPI", spec: "{}", doc: {}, state: {}, publishedAt, shownCount } });
  await Promise.all([reference("api", new Date()), reference("draft-api", null), reference("all-hidden", new Date(), 0)]);
  expect(await call(listKnowledge, asOwner(), {})).toEqual({ sources: [], articles: 2, apiReferences: 1 });
});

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

test("without a Firecrawl key, a website is read with Tuti's crawler and Firecrawl is never asked", async () => {
  vi.stubEnv("FIRECRAWL_URL", firecrawl.env.FIRECRAWL_URL);
  const id = await addWebsite();

  expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 6 });
  expect(firecrawl.requests).toEqual([]);
});

/** Firecrawl's crawl of the site: its pages as Firecrawl gives them (Markdown, a client-rendered pricing page among them). */
function withFirecrawl() {
  vi.stubEnv("FIRECRAWL_URL", firecrawl.env.FIRECRAWL_URL);
  vi.stubEnv("FIRECRAWL_API_KEY", firecrawl.env.FIRECRAWL_API_KEY);
  firecrawl.pages = [
    { url: site.url, title: "Docs", markdown: "Welcome to the docs." },
    { url: `${site.origin}/docs/pricing/`, title: "Pricing", markdown: "Plans for every team.\n\n## Refunds\n\nWithin **30 days**." },
  ];
}

test("with a Firecrawl key, a website is read through Firecrawl's crawl, within the page limit, each page under its address", async () => {
  withFirecrawl();
  const id = await addWebsite();

  expect(await sourceOf(id)).toMatchObject({ state: "READY", error: null, pages: 2 });
  expect((await chunksOf(id)).map(({ page, title, heading, text }) => ({ page, title, heading, text }))).toEqual([
    { page: site.url, title: "Docs", heading: "", text: "Welcome to the docs." },
    { page: `${site.origin}/docs/pricing`, title: "Pricing", heading: "", text: "Plans for every team." },
    { page: `${site.origin}/docs/pricing`, title: "Pricing", heading: "Refunds", text: "Within 30 days." },
  ]);
  expect(firecrawl.starts).toEqual([{ url: site.url, limit: 50, scrapeOptions: { formats: ["markdown"], onlyMainContent: true } }]);
  // Tuti's crawler never asked the site; with credits off, nothing is charged.
  expect(site.requests).toEqual([]);
  expect(await prisma.aiUsage.count({ where: { projectId: project.id } })).toBe(0);
  expect(await prisma.knowledgeSource.findUniqueOrThrow({ where: { id }, select: { firecrawlId: true } })).toEqual({ firecrawlId: null });
});

test("a Firecrawl crawl that outlasts a run is read on by the next, the same crawl", async () => {
  withFirecrawl();
  firecrawlRead.waitMs = 0;
  firecrawl.scrapingFor = 1;
  const id = await addWebsite();

  expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 2 });
  expect(firecrawl.starts).toHaveLength(1);
  const reads = firecrawl.requests.filter((r) => r.startsWith("GET /v2/crawl/"));
  expect(reads).toHaveLength(2);
  expect(new Set(reads).size).toBe(1);
});

test("Firecrawl failing (a 5xx, out of credits, a failed crawl) reads the site with Tuti's crawler", async () => {
  withFirecrawl();
  const id = await addWebsite();
  for (const fail of [() => (firecrawl.failStart = 503), () => (firecrawl.failStart = 402), () => (firecrawl.failCrawls = true)]) {
    firecrawl.failStart = null;
    firecrawl.failCrawls = false;
    fail();
    site.requests = [];
    await readAgain(id);
    expect(await sourceOf(id)).toMatchObject({ state: "READY", error: null, pages: 6 });
    expect(site.requests).toContain("/docs/billing/refunds");
  }
});

test("a crawl that fails is charged the pages Firecrawl crawled before it did", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2 }));
  await grantCredits(project.id, "MANUAL", 200, {});
  firecrawl.failCrawls = true;
  const id = await addWebsite();

  expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 6 });
  expect((await creditBalance(project.id)).balance).toBe(196);
});

test("a crawl still going once the hold has no room for another run (its hour queued, its half hour) is charged what it crawled and cancelled, and Tuti's crawler reads the site", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2.5 }));
  await grantCredits(project.id, "MANUAL", 200, {});
  firecrawlRead.waitMs = 0;
  firecrawl.scrapingFor = 5;
  const source = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READY" } });
  await claimKnowledgeRead(source.id);
  // The hold taken 45 minutes ago by the database's clock: past the 30 that leave room, unless this one's is 15 off.
  const [held] = await prisma.$queryRaw<{ readingSince: Date }[]>`
    UPDATE knowledge_source SET "readingSince" = "readingSince" - interval '45 minutes' WHERE id = ${source.id} RETURNING "readingSince"`;
  await handlers.readKnowledgeSource({ sourceId: source.id, claimedAt: held!.readingSince.toISOString() }, log);

  expect(await sourceOf(source.id)).toMatchObject({ state: "READY", pages: 6 });
  const [read] = firecrawl.requests.filter((r) => r.startsWith("GET /v2/crawl/"));
  // Its status read once more for what it crawled (the fake's 2 pages so far), charged, then cancelled.
  expect(firecrawl.requests).toEqual(["POST /v2/crawl", read, read, read!.replace(/^GET/, "DELETE")]);
  expect((await creditBalance(project.id)).balance).toBe(195);
});

test("a crawl's pages in two parts are all read and charged; a later part failing still charges the whole crawl, as Firecrawl billed it", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2 }));
  await grantCredits(project.id, "MANUAL", 200, {});
  firecrawl.perPart = 1;
  const id = await addWebsite();

  expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 2 });
  expect([...new Set((await chunksOf(id)).map((c) => c.page))]).toEqual([site.url, `${site.origin}/docs/pricing`]);
  expect(firecrawl.requests.filter((r) => r.endsWith("?skip=1"))).toHaveLength(1);
  expect((await creditBalance(project.id)).balance).toBe(196);

  firecrawl.failParts = 503;
  await readAgain(id);
  expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 6 });
  // Both pages, though only the first part came.
  expect((await creditBalance(project.id)).balance).toBe(192);
});

test("a crawl with no page Tuti can use (empty, gone) is read with Tuti's crawler; a next page elsewhere never gets the key", async () => {
  withFirecrawl();
  firecrawl.pages = [
    { url: site.url, title: "Docs", markdown: "  " },
    { url: `${site.origin}/docs/gone`, title: "Gone", markdown: "Not found", statusCode: 404 },
  ];
  const id = await addWebsite();
  expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 6 });

  withFirecrawl();
  firecrawl.next = `${site.origin}/v2/crawl/elsewhere`;
  site.requests = [];
  await readAgain(id);
  expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 6 });
  expect(site.requests).not.toContain("/v2/crawl/elsewhere");
});

test("only public addresses: a start address that isn't public never goes to Firecrawl, and a page it returns that isn't is left out", async () => {
  withFirecrawl();
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "");
  const source = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "private", url: site.url, state: "READY" } });
  await handlers.readKnowledgeSource({ sourceId: source.id, claimedAt: (await claimKnowledgeRead(source.id))!.toISOString() }, log);
  expect(firecrawl.requests).toEqual([]);
  expect(await sourceOf(source.id)).toMatchObject({ state: "FAILED" });

  firecrawl.pages = [
    { url: "https://public.test/docs", title: "Docs", markdown: "Welcome to the docs." },
    { url: "http://10.0.0.8/docs/internal", title: "Internal", markdown: "Internal notes." },
  ];
  const { source: added } = await call(addKnowledgeWebsite, asOwner(), { url: "https://public.test/docs" });
  await knowledgeReadsSettled();
  expect(await sourceOf(added.id)).toMatchObject({ state: "READY", pages: 1 });
  expect((await chunksOf(added.id)).map((c) => c.page)).toEqual(["https://public.test/docs"]);
});

test("with credits on, each page Firecrawl returns is charged credits.perWebsitePage; Tuti's crawler's pages are free", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2 }));
  await grantCredits(project.id, "MANUAL", 100, {});
  const id = await addWebsite();

  expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 2 });
  expect((await creditBalance(project.id)).balance).toBe(96);
  expect((await prisma.aiUsage.findMany({ where: { projectId: project.id }, select: { feature: true } })).map((row) => row.feature)).toEqual(["website_pages", "website_pages"]);
  expect((await call(getUsage, asOwner(), {})).months[0]!.features).toEqual([expect.objectContaining({ feature: "website_pages", requests: 2, credits: 4 })]);

  // Firecrawl down: read with Tuti's crawler, at no charge.
  firecrawl.failStart = 503;
  await readAgain(id);
  expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 6 });
  expect((await creditBalance(project.id)).balance).toBe(96);
});

test("Firecrawl is used only while the balance pays for a whole read; under it, Tuti's crawler reads the site", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2.5 }));
  await grantCredits(project.id, "MANUAL", 125, {});
  const id = await addWebsite();
  expect(firecrawl.starts.map((start) => start.limit)).toEqual([50]);
  // Its two pages charged: 120 left, under the 125 a whole read may cost.
  expect((await creditBalance(project.id)).balance).toBe(120);

  firecrawl.requests = [];
  await readAgain(id);
  expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 6 });
  expect(firecrawl.requests).toEqual([]);
  expect((await creditBalance(project.id)).balance).toBe(120);
});

test("a read that charged its crawl and then died isn't charged for it again by the hourly job", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2 }));
  await grantCredits(project.id, "MANUAL", 200, {});
  // Embeddings that never answer: the read stops after charging its pages, as one whose worker went away does.
  const sockets = new Set<Socket>();
  const silent = createServer((socket) => void sockets.add(socket));
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("OPENAI_BASE_URL", `http://127.0.0.1:${(silent.address() as AddressInfo).port}/v1`);
  const source = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READY" } });
  const reading = handlers.readKnowledgeSource({ sourceId: source.id, claimedAt: (await claimKnowledgeRead(source.id))!.toISOString() }, log).catch(() => {});
  await vi.waitFor(async () => expect((await creditBalance(project.id)).balance).toBe(196), { timeout: 10_000 });
  firecrawl.requests = [];

  // Its hold gone stale with the read still stuck: the hourly job finds no crawl of it left to charge.
  await prisma.knowledgeSource.update({ where: { id: source.id }, data: { readAt: new Date(), readingSince: new Date(Date.now() - 3 * 3_600_000) } });
  await handlers.knowledgeReadsDue({}, log);
  expect(firecrawl.requests).toEqual([]);
  expect((await creditBalance(project.id)).balance).toBe(196);

  sockets.forEach((socket) => socket.destroy());
  await new Promise((resolve) => silent.close(resolve));
  await reading;
  await prisma.knowledgeSource.delete({ where: { id: source.id } });
});

test("a project's crawls still going count against its balance: a second site is read with Tuti's crawler when the balance covers one", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2.5 }));
  await grantCredits(project.id, "MANUAL", 200, {});
  await prisma.knowledgeSource.create({
    data: { projectId: project.id, kind: "WEBSITE", name: "crawling", url: "https://public.test/docs", state: "READING", readingSince: new Date(), firecrawlId: "00000000-0000-4000-8000-000000000001" },
  });
  const id = await addWebsite();

  expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 6 });
  expect(firecrawl.requests).toEqual([]);
});

test("a source removed, or its project deleted, while its Firecrawl crawl runs has the crawl charged what it crawled and cancelled by the read's next run", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2.5 }));
  await grantCredits(project.id, "MANUAL", 200, {});
  firecrawlRead.waitMs = 0;
  firecrawl.scrapingFor = 5;
  vi.stubEnv("JOBS_DRIVER", "hatchet");
  // Removed: the project pays for the 2 pages crawled so far, so removing a site mid-crawl gets none free.
  // Its project deleted: nobody left to charge, and the crawl is cancelled all the same.
  for (const [remove, balance] of [
    [(id: string) => call(removeKnowledge, asOwner(), { id }), 195],
    [() => prisma.project.delete({ where: { id: project.id } }), null],
  ] as const) {
    hatchet.runs = [];
    firecrawl.requests = [];
    const source = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READY" } });
    await handlers.readKnowledgeSource({ sourceId: source.id, claimedAt: (await claimKnowledgeRead(source.id))!.toISOString() }, log);
    const [next] = hatchet.runs as JobInput<"readKnowledgeSource">[];
    await remove(source.id);
    await handlers.readKnowledgeSource(next!, log);

    const [read] = firecrawl.requests.filter((r) => r.startsWith("GET /v2/crawl/"));
    expect(firecrawl.requests).toEqual(["POST /v2/crawl", read, read, read!.replace(/^GET/, "DELETE")]);
    if (balance !== null) {
      expect((await creditBalance(project.id)).balance).toBe(balance);
    }
  }
});

test("a source removed while its own run waits for the crawl is still charged what Firecrawl crawled", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2.5 }));
  await grantCredits(project.id, "MANUAL", 200, {});
  firecrawl.scrapingFor = 1;
  firecrawlRead.pollMs = 0;
  const source = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READY" } });
  // Removed once the crawl answered "scraping", before its second status read (completed) is answered.
  firecrawl.beforeStatus = async (read) => {
    if (read === 2) {
      await call(removeKnowledge, asOwner(), { id: source.id });
    }
  };
  await handlers.readKnowledgeSource({ sourceId: source.id, claimedAt: (await claimKnowledgeRead(source.id))!.toISOString() }, log);

  expect(firecrawl.requests.filter((r) => r.startsWith("GET /v2/crawl/"))).toHaveLength(2);
  expect((await creditBalance(project.id)).balance).toBe(195);
});

test("a source removed while its crawl starts has the crawl charged what it crawled and cancelled at once", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2.5 }));
  await grantCredits(project.id, "MANUAL", 200, {});
  firecrawl.scrapingFor = 5;
  const source = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READY" } });
  // Removed after Firecrawl started the crawl, before Tuti hears its id.
  firecrawl.beforeStartAnswer = () => call(removeKnowledge, asOwner(), { id: source.id }).then(() => {});
  await handlers.readKnowledgeSource({ sourceId: source.id, claimedAt: (await claimKnowledgeRead(source.id))!.toISOString() }, log).catch(() => {});

  const [read] = firecrawl.requests.filter((r) => r.startsWith("GET /v2/crawl/"));
  expect(firecrawl.requests.slice(0, 3)).toEqual(["POST /v2/crawl", read, read!.replace(/^GET/, "DELETE")]);
  // The fake's 2 pages crawled so far.
  expect((await creditBalance(project.id)).balance).toBe(195);
});

test("a crawl's next run reads on even when the address check fails now (a DNS blip), so the crawl is still charged", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2.5 }));
  await grantCredits(project.id, "MANUAL", 200, {});
  firecrawlRead.waitMs = 0;
  firecrawl.scrapingFor = 1;
  vi.stubEnv("JOBS_DRIVER", "hatchet");
  hatchet.runs = [];
  const source = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READY" } });
  await handlers.readKnowledgeSource({ sourceId: source.id, claimedAt: (await claimKnowledgeRead(source.id))!.toISOString() }, log);
  const [next] = hatchet.runs as JobInput<"readKnowledgeSource">[];
  // The site's address no longer passes the check (as when its DNS fails for a moment).
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "false");
  await handlers.readKnowledgeSource(next!, log).catch(() => {});

  expect(firecrawl.requests.filter((r) => r.startsWith("GET /v2/crawl/"))).toHaveLength(2);
  expect((await creditBalance(project.id)).balance).toBe(195);
  await prisma.knowledgeSource.delete({ where: { id: source.id } });
});

test("a crawl the hourly job settled while its next run sat queued isn't charged again when that run comes", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2.5 }));
  await grantCredits(project.id, "MANUAL", 200, {});
  firecrawlRead.waitMs = 0;
  firecrawl.scrapingFor = 5;
  vi.stubEnv("JOBS_DRIVER", "hatchet");
  hatchet.runs = [];
  const source = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READY" } });
  await handlers.readKnowledgeSource({ sourceId: source.id, claimedAt: (await claimKnowledgeRead(source.id))!.toISOString() }, log);
  const [next] = hatchet.runs as JobInput<"readKnowledgeSource">[];
  // Its hold gone stale with the next run still queued: the hourly job charges the 2 pages crawled so far.
  await prisma.knowledgeSource.update({ where: { id: source.id }, data: { readAt: new Date(), readingSince: new Date(Date.now() - 3 * 3_600_000) } });
  await handlers.knowledgeReadsDue({}, log);
  expect((await creditBalance(project.id)).balance).toBe(195);

  await handlers.readKnowledgeSource(next!, log);
  expect((await creditBalance(project.id)).balance).toBe(195);
  await prisma.knowledgeSource.delete({ where: { id: source.id } });
});

test("a crawl whose next run can't be queued is settled (charged, cancelled), and the source says the read failed", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2.5 }));
  await grantCredits(project.id, "MANUAL", 200, {});
  firecrawlRead.waitMs = 0;
  firecrawl.scrapingFor = 5;
  vi.stubEnv("JOBS_DRIVER", "hatchet");
  const source = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READY" } });
  await handlers.readKnowledgeSource({ sourceId: source.id, claimedAt: (await claimKnowledgeRead(source.id))!.toISOString() }, log).catch(() => {});

  const [read] = firecrawl.requests.filter((r) => r.startsWith("GET /v2/crawl/"));
  expect(firecrawl.requests).toEqual(["POST /v2/crawl", read, read, read!.replace(/^GET/, "DELETE")]);
  // The fake's 2 pages crawled so far, at 2.5.
  expect((await creditBalance(project.id)).balance).toBe(195);
  expect(await sourceOf(source.id)).toMatchObject({ state: "FAILED" });
  // Never read: the hourly job would start it in a later test.
  await prisma.knowledgeSource.delete({ where: { id: source.id } });
});

test("Read again leaves a dead read's crawl for the new read, which reads on from it and charges it once (with the key where it claims, or without, as the web app)", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2.5 }));
  await grantCredits(project.id, "MANUAL", 200, {});
  for (const [keyWhereItClaims, balance] of [[firecrawl.env.FIRECRAWL_API_KEY, 195], ["", 190]] as const) {
    const started = await fetch(`${firecrawl.env.FIRECRAWL_URL}/v2/crawl`, {
      method: "POST",
      headers: { authorization: `Bearer ${firecrawl.env.FIRECRAWL_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ url: site.url }),
    });
    const { id: firecrawlId } = (await started.json()) as { id: string };
    firecrawl.requests = [];
    firecrawl.starts = [];
    const { id } = await prisma.knowledgeSource.create({
      data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READING", readingSince: new Date(Date.now() - 3 * 3_600_000), firecrawlId },
    });

    vi.stubEnv("FIRECRAWL_API_KEY", keyWhereItClaims);
    const claimedAt = await claimKnowledgeRead(id);
    expect(await prisma.knowledgeSource.findUniqueOrThrow({ where: { id }, select: { firecrawlId: true } })).toEqual({ firecrawlId });
    expect(firecrawl.requests).toEqual([]);
    withFirecrawl();
    await handlers.readKnowledgeSource({ sourceId: id, claimedAt: claimedAt!.toISOString() }, log);

    // The read went on from that crawl (no new one) and charged its 2 pages, once.
    expect(firecrawl.starts).toEqual([]);
    expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 2 });
    expect((await creditBalance(project.id)).balance).toBe(balance);
  }
});

test("a read still polling after a newer read took its source (and its crawl) leaves the crawl to it", async () => {
  withFirecrawl();
  firecrawl.scrapingFor = 1;
  firecrawlRead.pollMs = 0;
  const source = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READY" } });
  // While the old read polls, its hold goes stale and Read again (no key, as the web app) takes the source, keeping the
  // crawl; then the crawl answers failed, so the old read lets go of it.
  firecrawl.beforeStatus = async (read) => {
    if (read === 2) {
      await prisma.knowledgeSource.update({ where: { id: source.id }, data: { readingSince: new Date(Date.now() - 3 * 3_600_000) } });
      vi.stubEnv("FIRECRAWL_API_KEY", "");
      await claimKnowledgeRead(source.id);
      vi.stubEnv("FIRECRAWL_API_KEY", firecrawl.env.FIRECRAWL_API_KEY);
      firecrawl.failCrawls = true;
    }
  };
  await handlers.readKnowledgeSource({ sourceId: source.id, claimedAt: (await claimKnowledgeRead(source.id))!.toISOString() }, log).catch(() => {});

  expect(firecrawl.requests.filter((r) => r.startsWith("DELETE"))).toEqual([]);
  expect(await prisma.knowledgeSource.findUniqueOrThrow({ where: { id: source.id }, select: { firecrawlId: true } })).not.toEqual({ firecrawlId: null });
  await prisma.knowledgeSource.delete({ where: { id: source.id } });
});

test("a dead read's late next run leaves alone the crawl a new read took over and reads on from", async () => {
  withFirecrawl();
  firecrawlRead.waitMs = 0;
  firecrawl.scrapingFor = 5;
  vi.stubEnv("JOBS_DRIVER", "hatchet");
  hatchet.runs = [];
  const source = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READY" } });
  await handlers.readKnowledgeSource({ sourceId: source.id, claimedAt: (await claimKnowledgeRead(source.id))!.toISOString() }, log);
  const [late] = hatchet.runs as JobInput<"readKnowledgeSource">[];
  // The read went stale; Read again where there's no key takes the source, keeping its crawl for the new read.
  await prisma.knowledgeSource.update({ where: { id: source.id }, data: { readingSince: new Date(Date.now() - 3 * 3_600_000) } });
  vi.stubEnv("FIRECRAWL_API_KEY", "");
  await claimKnowledgeRead(source.id);
  withFirecrawl();
  firecrawl.requests = [];
  await handlers.readKnowledgeSource(late!, log);

  expect(firecrawl.requests).toEqual([]);
  await prisma.knowledgeSource.delete({ where: { id: source.id } });
});

test("a crawl a keyless Read again kept stays on the source when the new read can't start, and the hourly job charges it", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2.5 }));
  await grantCredits(project.id, "MANUAL", 200, {});
  const started = await fetch(`${firecrawl.env.FIRECRAWL_URL}/v2/crawl`, {
    method: "POST",
    headers: { authorization: `Bearer ${firecrawl.env.FIRECRAWL_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ url: site.url }),
  });
  const { id: firecrawlId } = (await started.json()) as { id: string };
  const { id } = await prisma.knowledgeSource.create({
    data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READING", readAt: new Date(), readingSince: new Date(Date.now() - 3 * 3_600_000), firecrawlId },
  });
  vi.stubEnv("FIRECRAWL_API_KEY", "");
  vi.stubEnv("JOBS_DRIVER", "hatchet");
  // The queue refuses the new read (Hatchet restarting).
  await expect(queueKnowledgeRead(id, (await claimKnowledgeRead(id))!)).rejects.toThrow();

  expect(await prisma.knowledgeSource.findUniqueOrThrow({ where: { id }, select: { state: true, firecrawlId: true } })).toEqual({ state: "FAILED", firecrawlId });

  // The next hour, on the worker (with the key): its 2 pages charged, its id cleared.
  withFirecrawl();
  await handlers.knowledgeReadsDue({}, log);
  expect((await creditBalance(project.id)).balance).toBe(195);
  expect(await prisma.knowledgeSource.findUniqueOrThrow({ where: { id }, select: { firecrawlId: true } })).toEqual({ firecrawlId: null });
  await prisma.knowledgeSource.delete({ where: { id } });
});

test("the hourly job leaves a crawl alone once Read again has taken its source meanwhile", async () => {
  withFirecrawl();
  firecrawl.scrapingFor = 5;
  const start = async () => {
    const started = await fetch(`${firecrawl.env.FIRECRAWL_URL}/v2/crawl`, {
      method: "POST",
      headers: { authorization: `Bearer ${firecrawl.env.FIRECRAWL_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ url: site.url }),
    });
    const { id: firecrawlId } = (await started.json()) as { id: string };
    const { id } = await prisma.knowledgeSource.create({
      data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READING", readAt: new Date(), readingSince: new Date(Date.now() - 3 * 3_600_000), firecrawlId },
    });
    return { id, firecrawlId };
  };
  const [a, b] = [await start(), await start()];
  firecrawl.requests = [];
  // While the hourly job settles one, Read again where there's no key takes the other, keeping its crawl.
  let taken = false;
  firecrawl.beforeStatus = async () => {
    if (!taken) {
      taken = true;
      const other = firecrawl.requests.at(-1)!.endsWith(a.firecrawlId) ? b : a;
      vi.stubEnv("FIRECRAWL_API_KEY", "");
      await claimKnowledgeRead(other.id);
      vi.stubEnv("FIRECRAWL_API_KEY", firecrawl.env.FIRECRAWL_API_KEY);
    }
  };
  await handlers.knowledgeReadsDue({}, log);

  const settled = firecrawl.requests[0]!.endsWith(a.firecrawlId) ? a : b;
  const kept = settled === a ? b : a;
  expect(firecrawl.requests.filter((r) => r.endsWith(kept.firecrawlId))).toEqual([]);
  expect(await prisma.knowledgeSource.findUniqueOrThrow({ where: { id: kept.id }, select: { firecrawlId: true } })).toEqual({ firecrawlId: kept.firecrawlId });
  await prisma.knowledgeSource.deleteMany({ where: { id: { in: [a.id, b.id] } } });
});

test("a read that couldn't use a crawl it inherited (no key where it ran) leaves it for the hourly job to charge", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2.5 }));
  await grantCredits(project.id, "MANUAL", 200, {});
  const started = await fetch(`${firecrawl.env.FIRECRAWL_URL}/v2/crawl`, {
    method: "POST",
    headers: { authorization: `Bearer ${firecrawl.env.FIRECRAWL_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ url: site.url }),
  });
  const { id: firecrawlId } = (await started.json()) as { id: string };
  const { id } = await prisma.knowledgeSource.create({
    data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READING", readAt: new Date(), readingSince: new Date(Date.now() - 3 * 3_600_000), firecrawlId },
  });
  vi.stubEnv("FIRECRAWL_API_KEY", "");
  await handlers.readKnowledgeSource({ sourceId: id, claimedAt: (await claimKnowledgeRead(id))!.toISOString() }, log);
  expect(await prisma.knowledgeSource.findUniqueOrThrow({ where: { id }, select: { state: true, firecrawlId: true } })).toEqual({ state: "READY", firecrawlId });

  withFirecrawl();
  await handlers.knowledgeReadsDue({}, log);
  expect((await creditBalance(project.id)).balance).toBe(195);
  await prisma.knowledgeSource.delete({ where: { id } });
});

test("a crawl let go while Firecrawl is down keeps its id, and the hourly job charges it once Firecrawl answers", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2.5 }));
  await grantCredits(project.id, "MANUAL", 200, {});
  firecrawl.failStatus = 503;
  const id = await addWebsite();
  // Its status unread, the read went to Tuti's crawler; the crawl's id stays for later.
  expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 6 });
  expect((await creditBalance(project.id)).balance).toBe(200);
  expect((await prisma.knowledgeSource.findUniqueOrThrow({ where: { id }, select: { firecrawlId: true } })).firecrawlId).not.toBeNull();

  firecrawl.failStatus = null;
  await handlers.knowledgeReadsDue({}, log);
  expect((await creditBalance(project.id)).balance).toBe(195);
  expect(await prisma.knowledgeSource.findUniqueOrThrow({ where: { id }, select: { firecrawlId: true } })).toEqual({ firecrawlId: null });

  // A status read that can never work (a crawl Firecrawl no longer has: 404) lets the id go, so the site's next read
  // starts its own crawl.
  firecrawl.failStatus = 404;
  await readAgain(id);
  expect(await prisma.knowledgeSource.findUniqueOrThrow({ where: { id }, select: { firecrawlId: true } })).toEqual({ firecrawlId: null });
});

test("a read that died mid-crawl has its crawl charged what Firecrawl billed, once, and cancelled if still going, by the hourly job", async () => {
  withFirecrawl();
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perWebsitePage: 2 }));
  await grantCredits(project.id, "MANUAL", 100, {});
  /** A source whose read died 3 hours ago, leaving a crawl going at Firecrawl (read lately: the hourly job starts no read of it). */
  async function died() {
    const started = await fetch(`${firecrawl.env.FIRECRAWL_URL}/v2/crawl`, {
      method: "POST",
      headers: { authorization: `Bearer ${firecrawl.env.FIRECRAWL_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ url: site.url }),
    });
    const { id: firecrawlId } = (await started.json()) as { id: string };
    firecrawl.requests = [];
    const { id } = await prisma.knowledgeSource.create({
      data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READING", readAt: new Date(), readingSince: new Date(Date.now() - 3 * 3_600_000), firecrawlId },
    });
    return { id, status: `GET /v2/crawl/${firecrawlId}` };
  }

  // Its crawl completed: its two pages charged, nothing cancelled; the next hour reads it no more.
  const done = await died();
  await handlers.knowledgeReadsDue({}, log);
  await handlers.knowledgeReadsDue({}, log);
  expect(firecrawl.requests).toEqual([done.status]);
  expect((await creditBalance(project.id)).balance).toBe(96);
  expect(await prisma.knowledgeSource.findUniqueOrThrow({ where: { id: done.id }, select: { state: true, firecrawlId: true } })).toEqual({ state: "FAILED", firecrawlId: null });

  // Still going: the pages it reports crawled charged, and it's cancelled.
  firecrawl.scrapingFor = 5;
  const going = await died();
  await handlers.knowledgeReadsDue({}, log);
  expect(firecrawl.requests).toEqual([going.status, going.status.replace(/^GET/, "DELETE")]);
  expect((await creditBalance(project.id)).balance).toBe(92);

  // Completed, its pages in two parts and the second failing: the whole crawl charged, as Firecrawl billed it, from its
  // count, without downloading its parts.
  firecrawl.scrapingFor = 0;
  firecrawl.perPart = 1;
  firecrawl.failParts = 503;
  const parts = await died();
  await handlers.knowledgeReadsDue({}, log);
  expect(firecrawl.requests).toEqual([parts.status]);
  expect((await creditBalance(project.id)).balance).toBe(88);

  // Never read: the hourly job would start them in a later test.
  await prisma.knowledgeSource.deleteMany({ where: { id: { in: [done.id, going.id, parts.id] } } });
});

test("a site with more pages than the limit stops at it: 50, here 20 (each page read is two HTML parses and an embedding)", async () => {
  expect(knowledgeRead.maxPages).toBe(50);
  knowledgeRead.maxPages = 20;
  site.extraPages = 30;
  const id = await addWebsite();

  expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 20 });
  expect(new Set((await chunksOf(id)).map((c) => c.page)).size).toBe(20);
  // The start page and the sitemap's first: its 5 other pages, a redirect off the site (gone), then 14 more.
  expect(site.requests.filter((path) => path.startsWith("/docs/more/")).length).toBe(20 - 6);
});

test("a site whose pace doesn't let every page fit in the time is read as far as it does", async () => {
  site.extraPages = 50;
  // Every request a minute after the last (a site's Crawl-delay, say), with no real waiting: about 20 fit in 20 minutes.
  const pace = { ms: crawlPace.ms, now: crawlPace.now, wait: crawlPace.wait };
  // On this clock alone: the site's pace as earlier reads left it (on the real clock) forgotten first.
  crawlPace.sites.clear();
  Object.assign(crawlPace, { ms: 60_000, now: () => 0, wait: async () => {} });
  try {
    const id = await addWebsite();
    const { state, pages } = await sourceOf(id);
    expect({ state, read: pages > 0 && pages < 56 }).toEqual({ state: "READY", read: true });
    expect(new Set((await chunksOf(id)).map((c) => c.page)).size).toBe(pages);
  } finally {
    Object.assign(crawlPace, pace);
    crawlPace.sites.clear();
  }
});

test("reading again replaces a source's sections in one go; a read that fails keeps the last one's", async () => {
  const id = await addWebsite();
  const first = await chunksOf(id);

  // The embeddings fail after every page is read: nothing of the new read is written, the old sections all stay.
  openai.failNext(500);
  await readAgain(id);
  expect(await sourceOf(id)).toMatchObject({ state: "FAILED", pages: 6 });
  expect(await chunksOf(id)).toEqual(first);

  // A page failing for a while (a 503, after its retries): the read fails rather than a short one replacing the whole one.
  site.failing.set("/docs/billing/plans", 503);
  await readAgain(id);
  expect(await sourceOf(id)).toMatchObject({ state: "FAILED", error: `${new URL(site.origin).hostname} isn't answering at the moment. Tuti tries again next week, or now with Read again.`, pages: 6 });
  expect(await chunksOf(id)).toEqual(first);
  site.failing.clear();

  // A page gone since: the next read's sections replace all of the old ones.
  site.failing.set("/docs/billing/refunds", 404);
  await readAgain(id);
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
  expect((await sourceOf(due.id)).readAt!.getTime()).toBeGreaterThan(due.readAt!.getTime());
  expect(await sourceOf(recent.id)).toMatchObject({ readAt: recent.readAt, pages: 0 });
  expect(await sourceOf(file.id)).toMatchObject({ readAt: file.readAt });
});

test("one read of a source at a time: Read again while one holds it starts none, and a read whose hold is gone writes nothing", async () => {
  const source = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "held", url: site.url, state: "READING", readingSince: new Date() } });

  await call(readKnowledgeAgain, asOwner(), { id: source.id });
  await knowledgeReadsSettled();
  expect(site.requests).toEqual([]);
  expect(await sourceOf(source.id)).toMatchObject({ state: "READING", pages: 0 });

  // A read started under an earlier hold (since taken over by this one), then one whose source is removed.
  await handlers.readKnowledgeSource({ sourceId: source.id, claimedAt: new Date(Date.now() - 3_600_000).toISOString() }, log);
  const { readingSince } = await prisma.knowledgeSource.findUniqueOrThrow({ where: { id: source.id } });
  await call(removeKnowledge, asOwner(), { id: source.id });
  await handlers.readKnowledgeSource({ sourceId: source.id, claimedAt: readingSince!.toISOString() }, log);
  expect(site.requests).toEqual([]);
  expect(await prisma.knowledgeChunk.count({ where: { projectId: project.id } })).toBe(0);
});

test("a read that died holding its source is failed by the hourly job, a file's too, and a website's is read again; one still running is left alone", async () => {
  // Two hours: its wait for a turn (up to an hour) and its run (30 minutes) are over.
  const died = new Date(Date.now() - 121 * 60_000);
  const file = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "FILE", name: "notes.txt", state: "READING", readingSince: died } });
  const website = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "site", url: site.url, state: "READING", readingSince: died } });
  // One that waited an hour for its turn and is running now.
  const running = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "running", url: `${site.origin}/docs/billing`, state: "READING", readingSince: new Date(Date.now() - 90 * 60_000) } });

  await handlers.knowledgeReadsDue({}, log);
  await knowledgeReadsSettled();

  expect(await sourceOf(file.id)).toMatchObject({ state: "FAILED", error: "Tuti couldn't finish reading it. Try again." });
  expect(await sourceOf(website.id)).toMatchObject({ state: "READY", pages: 6 });
  expect(await prisma.knowledgeSource.findUniqueOrThrow({ where: { id: running.id } })).toMatchObject({ state: "READING", readingSince: running.readingSince });
});

test("the same website or file twice is refused", async () => {
  const media = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 20, status: "READY", filename: "notes.txt" } });
  s3.objects.set(fileKey(media.id), { body: Buffer.from("Open on weekdays."), contentType: "text/plain" });
  await addWebsite();
  await call(addKnowledgeFile, asOwner(), { mediaId: media.id });
  await knowledgeReadsSettled();

  await expect(call(addKnowledgeWebsite, asOwner(), { url: site.url })).rejects.toMatchObject({ status: 409 });
  await expect(call(addKnowledgeFile, asOwner(), { mediaId: media.id })).rejects.toMatchObject({ status: 409 });
  expect(await prisma.knowledgeSource.count({ where: { projectId: project.id } })).toBe(2);
});

test("a source whose read couldn't be queued is added, failed, and Read again says so too", async () => {
  vi.stubEnv("JOBS_DRIVER", "hatchet");
  const { source } = await call(addKnowledgeWebsite, asOwner(), { url: site.url });
  expect(source).toMatchObject({ state: "FAILED", error: "Tuti couldn't start reading it. Try again." });

  // Its read never ran (no readAt): Read again may start it, and fails the same way, without an error.
  expect(await call(readKnowledgeAgain, asOwner(), { id: source.id })).toMatchObject({ source: { state: "FAILED", error: "Tuti couldn't start reading it. Try again." } });
});

test("Read again waits a few minutes after a read, and a file that was read isn't read again", async () => {
  const id = await addWebsite();
  await expect(call(readKnowledgeAgain, asOwner(), { id })).rejects.toMatchObject({ status: 429, message: "It was just read. Try again in a few minutes." });

  const media = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 20, status: "READY", filename: "notes.txt" } });
  s3.objects.set(fileKey(media.id), { body: Buffer.from("Open on weekdays."), contentType: "text/plain" });
  const { source } = await call(addKnowledgeFile, asOwner(), { mediaId: media.id });
  await knowledgeReadsSettled();
  await prisma.knowledgeSource.update({ where: { id: source.id }, data: { readAt: new Date(Date.now() - READ_AGAIN_AFTER_MS - 60_000) } });
  await expect(call(readKnowledgeAgain, asOwner(), { id: source.id })).rejects.toMatchObject({ status: 409, message: "This file is read already" });
});

test("Read again right after a read that failed starts it, as the failure says", async () => {
  openai.failNext(500);
  const id = await addWebsite();
  expect(await sourceOf(id)).toMatchObject({ state: "FAILED" });

  // Not refused (no wait after a failed read): it starts, and reads the site.
  await call(readKnowledgeAgain, asOwner(), { id });
  await knowledgeReadsSettled();
  expect(await sourceOf(id)).toMatchObject({ state: "READY", pages: 6 });
});

test("the reads the team starts are limited a day: removing and adding a file again counts each time", async () => {
  expect(KNOWLEDGE_READS_PER_DAY).toBe(20);
  const media = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 20, status: "READY", filename: "notes.txt" } });
  s3.objects.set(fileKey(media.id), { body: Buffer.from("Open on weekdays."), contentType: "text/plain" });
  for (let read = 0; read < KNOWLEDGE_READS_PER_DAY; read++) {
    const { source } = await call(addKnowledgeFile, asOwner(), { mediaId: media.id });
    await knowledgeReadsSettled();
    await call(removeKnowledge, asOwner(), { id: source.id });
  }
  const embedded = openai.received;

  await expect(call(addKnowledgeFile, asOwner(), { mediaId: media.id })).rejects.toMatchObject({ status: 429, message: "This project has read a lot of sources today. Try again tomorrow." });
  await expect(call(addKnowledgeWebsite, asOwner(), { url: site.url })).rejects.toMatchObject({ status: 429 });
  expect(await prisma.knowledgeSource.count({ where: { projectId: project.id } })).toBe(0);
  expect(openai.received).toBe(embedded);
});

test("Read again counts against the day's reads: past them, a failed website isn't read", async () => {
  const source = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "failed", url: site.url, state: "FAILED", error: "Earlier", readAt: new Date() } });
  await prisma.knowledgeReadStart.createMany({ data: Array.from({ length: KNOWLEDGE_READS_PER_DAY }, () => ({ projectId: project.id })) });
  const embedded = openai.received;

  await expect(call(readKnowledgeAgain, asOwner(), { id: source.id })).rejects.toMatchObject({ status: 429, message: "This project has read a lot of sources today. Try again tomorrow." });
  await knowledgeReadsSettled();
  expect(await prisma.knowledgeSource.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ state: "FAILED", error: "Earlier", readingSince: null });
  expect(site.requests).toEqual([]);
  expect(openai.received).toBe(embedded);
});

/** Holds a lock in a transaction of its own (`lock` takes it) until the returned function lets it go. */
async function hold(lock: (tx: Prisma.TransactionClient) => Promise<unknown>) {
  let locked!: () => void;
  let release!: () => void;
  const holding = new Promise<void>((resolve) => (locked = resolve));
  const done = prisma.$transaction(
    async (tx) => {
      await lock(tx);
      locked();
      await new Promise<void>((resolve) => (release = resolve));
    },
    { timeout: 30_000 },
  );
  await holding;
  return () => {
    release();
    return done;
  };
}

test("two Read agains at once start one read, counted once", async () => {
  const source = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "failed", url: site.url, state: "FAILED" } });
  // The project's lock until both calls wait on it; the source's row until both wait again, so neither's claim lands
  // before the other has checked, unless the claim is made under the project's lock.
  const releaseProject = await hold((tx) => tx.$executeRaw`SELECT 1 FROM project WHERE id = ${project.id} FOR UPDATE`);
  const releaseSource = await hold((tx) => tx.$executeRaw`SELECT 1 FROM knowledge_source WHERE id = ${source.id} FOR UPDATE`);
  const calls = [call(readKnowledgeAgain, asOwner(), { id: source.id }), call(readKnowledgeAgain, asOwner(), { id: source.id })];
  await untilWaitingOnLock(2);
  await releaseProject();
  // The first claiming (waiting on the source's row), the second on the project's lock behind it.
  await untilWaitingOnLock(2);
  await releaseSource();
  const results = await Promise.all(calls);
  await knowledgeReadsSettled();

  expect(results.map((r) => r.source.id)).toEqual([source.id, source.id]);
  expect(await prisma.knowledgeReadStart.count({ where: { projectId: project.id } })).toBe(1);
  // One read: the start page asked for twice (to find the site, then to read it), not four times.
  expect(site.requests.filter((path) => path === "/docs").length).toBe(2);
  expect(await sourceOf(source.id)).toMatchObject({ state: "READY", pages: 6 });
});

test("a site's failures are told in a source's words: not answering, out of time, not a public address", async () => {
  const host = new URL(site.origin).hostname;
  const again = "Tuti tries again next week, or now with Read again.";
  const errorOf = async () => (await prisma.knowledgeSource.findFirstOrThrow({ where: { projectId: project.id }, select: { error: true } })).error;

  // A page asking for a long wait (a 429 and Retry-After): not "start the import again".
  site.failing.set("/docs/billing/plans", 429);
  site.retryAfter = "120";
  const id = await addWebsite();
  expect(await errorOf()).toBe(`${host} isn't answering at the moment. ${again}`);
  site.failing.clear();
  site.retryAfter = null;

  // No sitemap: a page of the link crawl failing for a while after the first.
  site.sitemap = false;
  site.failing.set("/docs/billing", 503);
  await readAgain(id);
  expect(await errorOf()).toBe(`${host} isn't answering at the moment. ${again}`);
  site.failing.clear();

  // Out of time finding the links: a minute between requests, four and a half to read in, no real waiting.
  const pace = { ms: crawlPace.ms, now: crawlPace.now, wait: crawlPace.wait };
  crawlPace.sites.clear();
  Object.assign(crawlPace, { ms: 60_000, now: () => 0, wait: async () => {} });
  knowledgeRead.budgetMs = 4.5 * 60_000;
  try {
    await readAgain(id);
  } finally {
    Object.assign(crawlPace, pace);
    crawlPace.sites.clear();
  }
  expect(await errorOf()).toBe(`${host} took too long to read. ${again}`);

  // The start page sending Tuti to an address that isn't https.
  site.redirectStartTo = "ftp://files.example.com/docs";
  await readAgain(id);
  expect(await errorOf()).toBe(`Tuti reads public https:// websites only, and ${host} isn't one (or sends Tuti to one that isn't).`);
});

test("files and addresses Tuti can't read are refused", async () => {
  const upload = (data: { filename?: string; size?: number; status?: "READY" | "UPLOADING"; projectId?: string }) =>
    prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 20, status: "READY", filename: "notes.txt", ...data } });
  const other = await createProject(owner);
  const refusals = [
    [await upload({ filename: "guide.pdf" }), { status: 400, message: "Only text, Markdown and CSV files can be added" }],
    [await upload({ size: 11 * 1024 * 1024 }), { status: 400, message: "Files can be up to 10 MB" }],
    [await upload({ projectId: other.id }), { status: 404 }],
    [await upload({ status: "UPLOADING" }), { status: 404 }],
  ] as const;
  for (const [media, refusal] of refusals) {
    await expect(call(addKnowledgeFile, asOwner(), { mediaId: media.id })).rejects.toMatchObject(refusal);
  }
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "");
  await expect(call(addKnowledgeWebsite, asOwner(), { url: "https://help.invalid/docs" })).rejects.toMatchObject({ status: 400, message: "Tuti couldn't find help.invalid. Check the address." });
  expect(await prisma.knowledgeSource.count({ where: { projectId: { in: [project.id, other.id] } } })).toBe(0);
});

test("a website at a private address is refused", async () => {
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "");
  for (const url of ["https://127.0.0.1/", "https://10.0.0.8/docs", site.url]) {
    await expect(call(addKnowledgeWebsite, asOwner(), { url })).rejects.toMatchObject({ status: 400 });
  }
  expect(await prisma.knowledgeSource.count({ where: { projectId: project.id } })).toBe(0);
});
