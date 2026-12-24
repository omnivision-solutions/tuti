import { prisma } from "@tuti/db";
import { importsSettled } from "@tuti/jobs";
import { billingFile, FAKE_FEATUREBASE_KEY, FAKE_OPENAI_KEY, type FeaturebaseFake, featurebaseFixtures, type OpenAIFake, startFeaturebaseFake, startOpenAIFake } from "@tuti/testkit";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { proxy } from "@/proxy";
import { forgetLanguages } from "@/server/language-addresses";
import { forgetRedirects, hasImportedRedirects } from "@/server/portal-redirects";
import { getImport, startImport } from "@/server/operations/imports";
import { createRedirect, listRedirects, removeImportedRedirects } from "@/server/operations/redirects";
import { call } from "@/test/call";
import { actAs, createProject, signUp, type TestUser } from "@/test/helpers";

/** An API import's old addresses, each language's, redirected to their pages here (docs/plan.md L19). */

let featurebase: FeaturebaseFake;
let openai: OpenAIFake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeAll(async () => {
  [featurebase, openai] = await Promise.all([startFeaturebaseFake(), startOpenAIFake()]);
});
afterAll(() => Promise.all([featurebase.close(), openai.close()]));
afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  vi.stubEnv("FEATUREBASE_API_URL", featurebase.url);
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true");
  vi.stubEnv("OPENAI_API_KEY", FAKE_OPENAI_KEY);
  vi.stubEnv("OPENAI_BASE_URL", openai.url);
  featurebase.fixtures = featurebaseFixtures();
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  actAs(owner);
});

const as = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const host = () => `${project.slug}.localhost:3100`;
const visitStatus = async (path: string) => (await proxy(new NextRequest(`http://${host()}${path}`, { headers: { host: host() } }))).status;
/** Where a visit to `path` goes ("308 <location>"), or "served". */
async function where(path: string) {
  const response = await proxy(new NextRequest(`http://${host()}${path}`, { headers: { host: host() } }));
  return response.headers.get("x-middleware-rewrite") ? "served" : `${response.status} ${response.headers.get("location")}`;
}
async function setLive(live: boolean) {
  await prisma.projectLanguage.update({ where: { projectId_code: { projectId: project.id, code: "de" } }, data: { live } });
  forgetLanguages(project.slug);
}

test("an imported translated address goes to the language's page while it's live, to the default language's while it's offline", async () => {
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "de", automatic: false } });
  const [welcome] = featurebase.fixtures.articles;
  Object.assign(welcome!, {
    externalUrl: "https://help.acme.example/en/articles/0200001-welcome-to-acme",
    publishedLocales: ["en", "de"],
    translations: {
      de: { title: "Willkommen bei Acme", body: "<p>Hallo</p>", slug: "0200001-willkommen-bei-acme", externalUrl: "https://help.acme.example/de/articles/0200001-willkommen-bei-acme" },
    },
  });
  await call(startImport, as(), { source: "featurebase", key: FAKE_FEATUREBASE_KEY, parts: ["docs"] });
  await importsSettled();
  expect((await call(getImport, as(), {})).import!.counts.oldAddresses).toEqual({ imported: 2, leftOut: {} });
  // Not the team's: Redirects lists none, and counts them.
  expect(await call(listRedirects, as(), {})).toEqual({ redirects: [], imported: 2 });

  // The default language's address (its `en` segment, a language prefix here too) to no prefix.
  expect(await where("/en/articles/0200001-welcome-to-acme")).toBe(`308 http://${host()}/help/welcome-to-acme`);
  await setLive(true);
  expect(await where("/de/articles/0200001-Willkommen-bei-Acme/?ref=mail")).toBe(`308 http://${host()}/de/help/willkommen-bei-acme?ref=mail`);
  expect(await where("/de/help/willkommen-bei-acme")).toBe("served");
  await setLive(false);
  expect(await where("/de/articles/0200001-willkommen-bei-acme")).toBe(`307 http://${host()}/help/welcome-to-acme`);

  // The team's rule for the same address wins.
  await call(createRedirect, as(), { from: "/de/articles/0200001-willkommen-bei-acme", to: "/help" });
  expect(await where("/de/articles/0200001-willkommen-bei-acme")).toBe(`308 http://${host()}/help`);

  // Not while an import brings the help center across: it would keep adding them.
  const running = await prisma.dataImport.create({ data: { projectId: project.id, source: "FEATUREBASE", parts: ["docs"], state: "RUNNING", step: "docs-content" } });
  await expect(call(removeImportedRedirects, as(), {})).rejects.toMatchObject({ status: 409, message: "An import is bringing your help center across. Remove its redirects once it's done." });
  await prisma.dataImport.update({ where: { id: running.id }, data: { state: "DONE" } });

  // Remove imported redirects: the old addresses are the portal's again, the team's rule stays.
  // The proxy's cached copy is forgotten at once (the clock held, so it can't just expire): a missing page no longer looks them up.
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  try {
    expect(await hasImportedRedirects(project.slug)).toBe(true);
    expect(await call(removeImportedRedirects, as(), {})).toEqual({ removed: 2 });
    expect(await hasImportedRedirects(project.slug)).toBe(false);
  } finally {
    clock.mockRestore();
  }
  expect(await where("/en/articles/0200001-welcome-to-acme")).not.toMatch(/^308 /);
  expect(await call(listRedirects, as(), {})).toEqual({ redirects: [expect.objectContaining({ from: "/de/articles/0200001-willkommen-bei-acme" })], imported: 0 });
});

test("an address that's one of the portal's own pages, under a language's prefix or not, isn't redirected, and is reported", async () => {
  Object.assign(featurebase.fixtures.articles[0]!, { externalUrl: "https://help.acme.example/help/billing" });
  Object.assign(featurebase.fixtures.articles[1]!, { externalUrl: "https://help.acme.example/de/help/billing" });
  // An API operation's page.
  Object.assign(featurebase.fixtures.articles[3]!, { externalUrl: "https://help.acme.example/help/api/create-user" });
  const tab = await prisma.docsTab.create({ data: { projectId: project.id, slug: "guides", name: "Guides" } });
  await prisma.apiReference.create({ data: { projectId: project.id, tabId: tab.id, slug: "api", name: "API", format: "OPENAPI", spec: "{}", doc: {}, state: {}, publishedAt: new Date(), shownCount: 1 } });
  await call(startImport, as(), { source: "featurebase", key: FAKE_FEATUREBASE_KEY, parts: ["docs"] });
  await importsSettled();
  expect((await call(getImport, as(), {})).import!.counts.notRedirected).toEqual({ imported: 0, leftOut: { "taken by the portal's own pages (not redirected)": 3 } });
  expect(await prisma.importedRedirect.count({ where: { projectId: project.id } })).toBe(0);
  // Nor is a rule there followed, whatever made it: the page's own handling (here, German isn't a language of the portal's).
  await prisma.importedRedirect.create({ data: { projectId: project.id, from: "/de/help/billing", to: "/help/welcome-to-acme" } });
  expect(await where("/de/help/billing")).toBe(`307 http://${host()}/help/billing`);
  await prisma.importedRedirect.create({ data: { projectId: project.id, from: "/help/api/create-user", to: "/help/welcome-to-acme" } });
  expect(await where("/help/api/create-user")).toBe("served");
});

test("an import's target in an offline language with a team rule of its own goes by that rule, as the chain check followed it", async () => {
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "de", automatic: false } });
  await prisma.importedRedirect.create({ data: { projectId: project.id, from: "/old", to: "/de/help/foo" } });
  await call(createRedirect, as(), { from: "/de/help/foo", to: "/help/safe" });
  await call(createRedirect, as(), { from: "/help/foo", to: "/old" });
  // Not straight to /help/foo (German being offline), whose rule would send it back to /old: to the target, whose rule answers.
  expect(await where("/old")).toBe(`308 http://${host()}/de/help/foo`);
  expect(await where("/de/help/foo")).toBe(`308 http://${host()}/help/safe`);
});

test("a team rule and an import's never send each other round", async () => {
  Object.assign(featurebase.fixtures.articles[0]!, { externalUrl: "https://help.acme.example/kb/welcome-to-acme" });
  await call(startImport, as(), { source: "featurebase", key: FAKE_FEATUREBASE_KEY, parts: ["docs"] });
  await importsSettled();
  expect(await where("/kb/welcome-to-acme")).toBe(`308 http://${host()}/help/welcome-to-acme`);
  // The team sends an address the import leads to back to the old one: the two would go round, so neither is followed.
  await prisma.importedRedirect.create({ data: { projectId: project.id, from: "/kb/moved", to: "/help/moved" } });
  await call(createRedirect, as(), { from: "/help/moved", to: "/kb/moved" });
  expect(await where("/help/moved")).toBe("served");
  expect(await where("/kb/moved")).toBe("served");
  // The article's own page wins over the team's rule from its address (docs/plan.md ST6), so the import's goes on to it.
  await call(createRedirect, as(), { from: "/help/welcome-to-acme", to: "/kb/welcome-to-acme" });
  expect(await where("/help/welcome-to-acme")).toBe("served");
  expect(await where("/kb/welcome-to-acme")).toBe(`308 http://${host()}/help/welcome-to-acme`);
});

test("an address with the team's rule, or past 10,000 imported ones, isn't redirected, and is reported", async () => {
  const [welcome, paying] = featurebase.fixtures.articles;
  Object.assign(welcome!, { externalUrl: "https://help.acme.example/en/articles/0200001-welcome-to-acme" });
  Object.assign(paying!, { externalUrl: "https://help.acme.example/en/articles/0200002-paying-by-card" });
  await call(createRedirect, as(), { from: "/en/articles/0200001-welcome-to-acme", to: "/help" });
  // The allowance full (made in the database: 10,000 rows sent from here take seconds).
  await prisma.$executeRaw`INSERT INTO imported_redirect (id, "projectId", "from", "to") SELECT 'seed-' || g, ${project.id}, '/old/' || g, '/help' FROM generate_series(1, 10000) g`;
  await call(startImport, as(), { source: "featurebase", key: FAKE_FEATUREBASE_KEY, parts: ["docs"] });
  await importsSettled();
  expect((await call(getImport, as(), {})).import!.counts.notRedirected?.leftOut).toEqual({
    "already part of another redirect (not redirected)": 1,
    "past the portal's 10,000 imported redirects (not redirected)": 1,
  });
  expect(await where("/en/articles/0200001-welcome-to-acme")).toBe(`308 http://${host()}/help`);
  expect(await prisma.importedRedirect.count({ where: { projectId: project.id } })).toBe(10_000);
});

test("a version that didn't come goes to the default language's page; a draft's to its own address", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  // Pro: German fits, French doesn't (the default, German, and one more already).
  await prisma.project.update({ where: { id: project.id }, data: { plan: "pro", languages: { create: [{ code: "de", automatic: false }, { code: "it", automatic: false }] } } });
  const [welcome, , , enterprise] = featurebase.fixtures.articles;
  const at = (path: string) => `https://help.acme.example${path}`;
  Object.assign(welcome!, {
    publishedLocales: ["en", "fr", "tlh"],
    translations: {
      fr: { title: "Bienvenue", body: "<p>Bonjour</p>", externalUrl: at("/fr/articles/0200001-bienvenue") },
      tlh: { title: "Acme", body: "<p>Qapla'</p>", externalUrl: at("/tlh/articles/0200001-acme") },
    },
  });
  // Only some people could read it: a draft here, its German version too, at the source's slug.
  Object.assign(enterprise!, {
    publishedLocales: ["en", "de"],
    translations: { de: { title: "Single Sign-on", body: "<p>Nur für Enterprise.</p>", slug: "0200004-single-sign-on", externalUrl: at("/de/articles/0200004-single-sign-on") } },
  });
  await call(startImport, as(), { source: "featurebase", key: FAKE_FEATUREBASE_KEY, parts: ["docs"] });
  await importsSettled();
  expect((await call(getImport, as(), {})).import!.counts.oldAddresses).toEqual({ imported: 3, leftOut: {} });
  expect(await where("/fr/articles/0200001-bienvenue")).toBe(`308 http://${host()}/help/welcome-to-acme`);
  expect(await where("/tlh/articles/0200001-acme")).toBe(`308 http://${host()}/help/welcome-to-acme`);
  await setLive(true);
  expect(await where("/de/articles/0200004-single-sign-on")).toBe(`308 http://${host()}/de/help/single-sign-on`);
});

test("an address with a stray % is reported, not kept, and breaks neither the import nor the team's rules", async () => {
  // Undecodable where a reference's name would be: not an API operation's page.
  const tab = await prisma.docsTab.create({ data: { projectId: project.id, slug: "guides", name: "Guides" } });
  await prisma.apiReference.create({ data: { projectId: project.id, tabId: tab.id, slug: "api", name: "API", format: "OPENAPI", spec: "{}", doc: {}, state: {}, publishedAt: new Date(), shownCount: 1 } });
  Object.assign(featurebase.fixtures.articles[0]!, { externalUrl: "https://help.acme.example/docs/100%/refunds" });
  await call(startImport, as(), { source: "featurebase", key: FAKE_FEATUREBASE_KEY, parts: ["docs"] });
  await importsSettled();
  // Done, and the address reported: the portal answers 404 to it before any rule, so none is kept.
  const run = (await call(getImport, as(), {})).import!;
  expect([run.state, run.counts.oldAddresses, run.counts.notRedirected]).toEqual(["done", undefined, { imported: 0, leftOut: { "with a broken % escape (not redirected)": 1 } }]);
  expect(await prisma.importedRedirect.count({ where: { projectId: project.id } })).toBe(0);
  expect((await visitStatus("/help/100%/refunds"))).toBe(404);
  // A team rule to such an address still answers.
  await call(createRedirect, as(), { from: "/promo", to: "/help/50%off/x" });
  expect(await where("/promo")).toBe(`308 http://${host()}/help/50%off/x`);
});

// The first run's frame asks the portal just before an import (docs/design.md → The first run).
test("a portal asked just before an import sends its old addresses on once it's done: what was kept is forgotten as it starts", async () => {
  Object.assign(featurebase.fixtures.articles[0]!, { externalUrl: "https://help.acme.example/en/articles/0200001-welcome-to-acme" });
  // The clock held, so what the proxy kept can't just expire.
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  try {
    expect(await where("/en/articles/0200001-welcome-to-acme")).not.toMatch(/^308 /);
    await call(startImport, as(), { source: "featurebase", key: FAKE_FEATUREBASE_KEY, parts: ["docs"] });
    await importsSettled();
    expect(await where("/en/articles/0200001-welcome-to-acme")).toBe(`308 http://${host()}/help/welcome-to-acme`);
  } finally {
    clock.mockRestore();
  }
});

test("while an import runs the portal's redirects are kept a second, not ten: the worker adds them and can't say so", async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    await prisma.dataImport.create({ data: { projectId: project.id, source: "FEATUREBASE", parts: ["docs"], state: "RUNNING", step: "docs-content" } });
    expect(await where("/old/help")).toBe("served");
    await prisma.importedRedirect.create({ data: { projectId: project.id, from: "/old/help", to: "/help" } });
    expect(await where("/old/help")).toBe("served");
    clock.mockReturnValue(now + 1_000);
    expect(await where("/old/help")).toBe(`308 http://${host()}/help`);
  } finally {
    clock.mockRestore();
  }
});

test("a portal without imported redirects never looks one up: whether it has any is cached with its team rules", async () => {
  // Nor the API references' read (is it an operation's page?) that comes before one.
  const spies = [vi.spyOn(prisma.importedRedirect, "findUnique"), vi.spyOn(prisma.importedRedirect, "findFirst"), vi.spyOn(prisma.apiReference, "findFirst"), vi.spyOn(prisma.apiReference, "findMany")];
  const lookups = () => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
  expect(await where("/wp-login.php")).toBe("served");
  expect(await where("/old/help")).toBe("served");
  expect(await where("/help/old/help")).toBe("served");
  expect(lookups()).toBe(0);
  // One added (as an import's page saves it): asked for once the portal's redirects are read again.
  await prisma.importedRedirect.create({ data: { projectId: project.id, from: "/old/help", to: "/help" } });
  forgetRedirects(project.slug);
  expect(await where("/old/help")).toBe(`308 http://${host()}/help`);
  expect(lookups()).toBeGreaterThan(0);
  spies.forEach((spy) => spy.mockRestore());
});

test("on a portal with imported redirects, an API operation's page reads no references unless a rule would take it", async () => {
  const tab = await prisma.docsTab.create({ data: { projectId: project.id, slug: "guides", name: "Guides" } });
  await prisma.apiReference.create({ data: { projectId: project.id, tabId: tab.id, slug: "api", name: "API", format: "OPENAPI", spec: "{}", doc: {}, state: {}, publishedAt: new Date(), shownCount: 1 } });
  await prisma.importedRedirect.create({ data: { projectId: project.id, from: "/old/help", to: "/help" } });
  // Either way of reading them.
  const references = [vi.spyOn(prisma.apiReference, "findFirst"), vi.spyOn(prisma.apiReference, "findMany")];
  expect(await where("/help/api/create-user")).toBe("served");
  references.forEach((spy) => expect(spy).not.toHaveBeenCalled());
  references.forEach((spy) => spy.mockRestore());
});

test("a version in the portal's own language, one that couldn't be converted, and a second for a language already brought keep their addresses", async () => {
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "de", automatic: false, live: true } });
  const [welcome, paying] = featurebase.fixtures.articles;
  const at = (path: string) => `https://help.acme.example${path}`;
  Object.assign(welcome!, {
    defaultLocale: "en-US",
    translations: {
      // English, the portal's own language: its address goes to the article's page.
      en: { title: "Welcome", body: "<p>Hi</p>", externalUrl: at("/en/articles/0200001-welcome") },
      de: { title: "Willkommen", body: "<p>Hallo</p>", slug: "0200001-willkommen", externalUrl: at("/de/articles/0200001-willkommen") },
      // German again (Austria's): German is brought already, so its address goes to that version's page.
      "de-AT": { title: "Servus", body: "<p>Servus</p>", externalUrl: at("/de-at/articles/0200001-servus") },
    },
  });
  // Longer than an article may be: not converted, so its address goes to the article's page.
  Object.assign(paying!, { translations: { de: { title: "Zahlen", body: `<p>${"wort ".repeat(12_000)}</p>`, externalUrl: at("/de/articles/0200002-zahlen") } } });
  await call(startImport, as(), { source: "featurebase", key: FAKE_FEATUREBASE_KEY, parts: ["docs"] });
  await importsSettled();
  expect((await call(getImport, as(), {})).import!.counts.oldAddresses).toEqual({ imported: 4, leftOut: {} });
  forgetLanguages(project.slug);
  expect(await where("/en/articles/0200001-welcome")).toBe(`308 http://${host()}/help/welcome-to-acme`);
  expect(await where("/de/articles/0200001-willkommen")).toBe(`308 http://${host()}/de/help/willkommen`);
  expect(await where("/de-at/articles/0200001-servus")).toBe(`308 http://${host()}/de/help/willkommen`);
  expect(await where("/de/articles/0200002-zahlen")).toBe(`308 http://${host()}/help/paying-by-card`);
});
