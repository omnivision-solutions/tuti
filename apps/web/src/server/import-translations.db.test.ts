import { prisma } from "@tuti/db";
import { importsSettled } from "@tuti/jobs";
import {
  billingFile,
  FAKE_FEATUREBASE_FILES,
  FAKE_FEATUREBASE_KEY,
  FAKE_FERNDESK_KEY,
  FAKE_INTERCOM_TOKEN,
  FAKE_OPENAI_KEY,
  type FeaturebaseFake,
  featurebaseFixtures,
  type FerndeskFake,
  ferndeskFixtures,
  type IntercomFake,
  intercomFixtures,
  type OpenAIFake,
  type S3Fake,
  startFeaturebaseFake,
  startFerndeskFake,
  startIntercomFake,
  startOpenAIFake,
  startS3Fake,
} from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { getImport, startImport } from "@/server/operations/imports";
import { call } from "@/test/call";
import { actAs, createProject, signUp, type TestUser } from "@/test/helpers";

/** Imports bring their help center's other languages as translations, and its default language must be the portal's (docs/plan.md L19). */

let featurebase: FeaturebaseFake;
let intercom: IntercomFake;
let ferndesk: FerndeskFake;
let openai: OpenAIFake;
let s3: S3Fake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeAll(async () => {
  [featurebase, intercom, ferndesk, openai, s3] = await Promise.all([startFeaturebaseFake(), startIntercomFake(), startFerndeskFake(), startOpenAIFake(), startS3Fake()]);
});
afterAll(() => Promise.all([featurebase.close(), intercom.close(), ferndesk.close(), openai.close(), s3.close()]));
afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  vi.stubEnv("FEATUREBASE_API_URL", featurebase.url);
  vi.stubEnv("INTERCOM_API_URL", intercom.url);
  vi.stubEnv("FERNDESK_API_URL", ferndesk.url);
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true");
  vi.stubEnv("OPENAI_API_KEY", FAKE_OPENAI_KEY);
  vi.stubEnv("OPENAI_BASE_URL", openai.url);
  featurebase.fixtures = featurebaseFixtures();
  featurebase.onFile = undefined;
  intercom.fixtures = intercomFixtures();
  ferndesk.fixtures = ferndeskFixtures();
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  actAs(owner);
});

const asOwner = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const start = (source: "featurebase" | "intercom" | "ferndesk", extra: { takeLanguage?: boolean; parts?: ("docs" | "contacts")[] } = {}) =>
  call(startImport, asOwner(), {
    source,
    key: { featurebase: FAKE_FEATUREBASE_KEY, intercom: FAKE_INTERCOM_TOKEN, ferndesk: FAKE_FERNDESK_KEY }[source],
    parts: extra.parts ?? ["docs"],
    ...(source === "ferndesk" && { publishArticles: true }),
    ...(extra.takeLanguage !== undefined && { takeLanguage: extra.takeLanguage }),
  });
async function importDocs(source: "featurebase" | "intercom" | "ferndesk") {
  await start(source);
  await importsSettled();
  return (await call(getImport, asOwner(), {})).import!;
}
/** The versions the import brought (Keep up to date off), by language and article. */
const versions = () =>
  prisma.articleTranslation.findMany({
    where: { projectId: project.id, automatic: false },
    orderBy: [{ language: "asc" }, { article: { title: "asc" } }],
    select: { language: true, automatic: true, title: true, slug: true, body: true, publishedAt: true, draft: true, article: { select: { title: true } } },
  });

test("Featurebase's other locales come as translations the team writes, adding languages within the plan's limit", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  // Pro: the default and two others. German is there (Automatic); one more fits.
  await prisma.project.update({ where: { id: project.id }, data: { plan: "pro", languages: { create: { code: "de" } } } });
  const [welcome, , , enterprise] = featurebase.fixtures.articles;
  // Its own image, which this server can't keep: left out, and said with the article's.
  const de = {
    title: "Willkommen bei Acme",
    description: "Was Acme macht.",
    body: `<p>Acme bewahrt jede Rechnung an einem Ort auf.</p><img src="${FAKE_FEATUREBASE_FILES}willkommen.png" alt="Das Dashboard">`,
    slug: "0200001-willkommen-bei-acme",
  };
  Object.assign(welcome!, {
    defaultLocale: "en",
    publishedLocales: ["en", "de", "fr", "ja", "tlh"],
    translations: {
      en: { title: "Welcome to Acme" },
      de,
      fr: { title: "Bienvenue chez Acme", body: "<p>Acme garde chaque facture au même endroit.</p>", slug: "0200001-bienvenue-chez-acme" },
      ja: { title: "Acmeへようこそ", body: "<p>請求書</p>" },
      tlh: { title: "Acme", body: "<p>Qapla'</p>" },
      // Not published there.
      es: { title: "Bienvenido a Acme", body: "<p>Hola</p>" },
    },
  });
  // Only some people could read it: a draft here, its version too.
  Object.assign(enterprise!, {
    publishedLocales: ["en", "de"],
    translations: { de: { title: "Single Sign-on für Enterprise", body: "<p>Nur für Enterprise.</p>", slug: "0200004-single-sign-on-fuer-enterprise" } },
  });

  const run = await importDocs("featurebase");

  expect(await versions()).toEqual([
    {
      language: "de",
      automatic: false,
      title: "",
      // Its address is the source's too, waiting for it to be published.
      slug: "single-sign-on-fuer-enterprise",
      body: "",
      publishedAt: null,
      draft: expect.objectContaining({ title: "Single Sign-on für Enterprise", titleEdited: true }),
      article: { title: "Single sign-on for Enterprise" },
    },
    {
      language: "de",
      automatic: false,
      title: "Willkommen bei Acme",
      slug: "willkommen-bei-acme",
      body: "Acme bewahrt jede Rechnung an einem Ort auf.\nDas Dashboard",
      publishedAt: expect.any(Date),
      draft: null,
      article: { title: "Welcome to Acme" },
    },
    expect.objectContaining({ language: "fr", automatic: false, title: "Bienvenue chez Acme", slug: "bienvenue-chez-acme", article: { title: "Welcome to Acme" } }),
  ]);
  // French added offline, Manual for new pages, translating nothing: Paying by card has no French version.
  expect(await prisma.projectLanguage.findMany({ where: { projectId: project.id }, orderBy: { createdAt: "asc" }, select: { code: true, automatic: true, live: true } })).toEqual([
    { code: "de", automatic: true, live: false },
    { code: "fr", automatic: false, live: false },
  ]);
  expect(run.counts.translations).toEqual({
    imported: 3,
    leftOut: { "in Japanese, past the plan's 3 languages (not brought)": 1, "in tlh, a language Tuti doesn't offer (not brought)": 1 },
  });
  // The article's image and its German version's.
  expect(run.counts.articleImages?.leftOut).toEqual({ "with nowhere to keep them": 2 });
  // Searchable at once: their search data written, nothing left for the retry job.
  expect(await prisma.articleTranslation.findMany({ where: { projectId: project.id, automatic: false, publishedAt: { not: null } }, select: { retryAt: true, tries: true } })).toEqual([
    { retryAt: null, tries: 0 },
    { retryAt: null, tries: 0 },
  ]);
});

test("a version that can't come is never converted: its images aren't copied", async () => {
  for (const [name, value] of Object.entries(s3.env)) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("BILLING_CONFIG", billingFile());
  // Free: the default language only.
  const fetched: string[] = [];
  featurebase.onFile = (name) => fetched.push(name);
  Object.assign(featurebase.fixtures.articles[0]!, {
    publishedLocales: ["en", "ja"],
    translations: { ja: { title: "Acmeへようこそ", body: `<p>請求書</p><img src="${FAKE_FEATUREBASE_FILES}ja.png">` } },
  });
  const run = await importDocs("featurebase");
  expect(fetched).toContain("welcome.png");
  expect(fetched).not.toContain("ja.png");
  expect(run.counts.translations?.leftOut).toEqual({ "in Japanese, past the plan's 1 language (not brought)": 1 });
});

test("Intercom's and Ferndesk's published translations come across", async () => {
  const [welcome] = intercom.fixtures.articles;
  Object.assign(welcome!, {
    default_locale: "en",
    translated_content: {
      type: "article_translated_content",
      en: { type: "article_content", title: "Welcome to Acme", state: "published" },
      de: { type: "article_content", title: "Willkommen bei Acme", body: "<p>Hallo</p>", state: "published", url: "https://help.acme.example/de/articles/201-willkommen-bei-acme" },
      fr: { type: "article_content", title: "Bienvenue", body: "<p>Bonjour</p>", state: "draft", url: null },
    },
  });
  await importDocs("intercom");
  expect(await versions()).toEqual([expect.objectContaining({ language: "de", title: "Willkommen bei Acme", slug: "willkommen-bei-acme", body: "Hallo", article: { title: "Welcome to Acme" } })]);

  project = await createProject(owner);
  const [first] = ferndesk.fixtures.articles;
  ferndesk.requests = [];
  ferndesk.fixtures.translations = {
    [first!.id as string]: [
      // Its default language's: the article's own text, never read.
      { language: "en", title: "In English", contentHtml: "<p>Hello</p>", url: null, status: "published" },
      { language: "de", title: "Auf Deutsch", contentHtml: "<p>Hallo</p>", url: "https://help.acme.example/de/auf-deutsch-de01", status: "published" },
      { language: "fr", title: "En français", contentHtml: "<p>Bonjour</p>", url: null, status: "draft" },
    ],
  };
  await importDocs("ferndesk");
  expect(await versions()).toEqual([expect.objectContaining({ language: "de", title: "Auf Deutsch", slug: "auf-deutsch", body: "Hallo" })]);
  expect(ferndesk.requests.filter((request) => request.includes("/translations/"))).toEqual([`GET /v1/articles/${first!.id as string}/translations/de?format=html`, `GET /v1/articles/${first!.id as string}/translations/fr?format=html`]);
});

test("the help center's default language must be the portal's: a project with no text yet takes it once confirmed", async () => {
  featurebase.fixtures.helpCenters[0]!.defaultLocale = "de";
  // Without the help center, nothing is asked.
  await start("featurebase", { parts: ["contacts"] });
  await importsSettled();

  await expect(start("featurebase")).rejects.toMatchObject({ status: 409, code: "confirm_language", message: "Your portal's language becomes Deutsch, including its own text." });
  expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).language).toBe("en");
  await start("featurebase", { takeLanguage: true });
  await importsSettled();
  expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).language).toBe("de");
  // Its own text in German too: the board it came with.
  expect((await prisma.board.findMany({ where: { projectId: project.id }, select: { slug: true, name: true } }))).toEqual([{ slug: "feature-requests", name: "Funktionswünsche" }]);

  // One that took German but got no text of its own since (its import failed, say) is still as it came: it can take
  // another help center's language, its board named again.
  project = await createProject(owner);
  await prisma.project.update({ where: { id: project.id }, data: { language: "de", boards: { updateMany: { where: {}, data: { name: "Funktionswünsche" } } } } });
  featurebase.fixtures.helpCenters[0]!.defaultLocale = "fr";
  await expect(start("featurebase")).rejects.toMatchObject({ status: 409, code: "confirm_language" });
  await start("featurebase", { takeLanguage: true });
  await importsSettled();
  expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).language).toBe("fr");
  expect((await prisma.board.findFirstOrThrow({ where: { projectId: project.id } })).name).toBe("Demandes de fonctionnalités");
  featurebase.fixtures.helpCenters[0]!.defaultLocale = "de";

  // A project with text of its own is refused, whatever's confirmed; so is a language Tuti doesn't offer.
  project = await createProject(owner);
  await prisma.collection.create({ data: { projectId: project.id, slug: "billing", name: "Billing" } });
  await expect(start("featurebase", { takeLanguage: true })).rejects.toMatchObject({
    status: 400,
    message: "Featurebase's help center is in German and your portal is in English, so its articles can't come in. Import it into a new project, or leave Help center out.",
  });
  project = await createProject(owner);
  featurebase.fixtures.helpCenters[0]!.defaultLocale = "sv";
  await expect(start("featurebase", { takeLanguage: true })).rejects.toMatchObject({ status: 400, code: "other_language" });
  expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).language).toBe("en");
});

test("Intercom's and Ferndesk's help center languages are checked too", async () => {
  Object.assign(intercom.fixtures.articles[0]!, { default_locale: "de" });
  await expect(start("intercom")).rejects.toMatchObject({ status: 409, code: "confirm_language" });
  ferndesk.fixtures.language = "fr";
  await prisma.docsTab.create({ data: { projectId: project.id, slug: "guides", name: "Guides" } });
  await expect(start("ferndesk", { takeLanguage: true })).rejects.toMatchObject({ status: 400, code: "other_language" });
});

test("any text of the project's own keeps its language: the help center's is refused", async () => {
  featurebase.fixtures.helpCenters[0]!.defaultLocale = "de";
  const board = (projectId: string) => prisma.board.findFirstOrThrow({ where: { projectId } });
  const cases: [string, (projectId: string) => Promise<unknown>][] = [
    ["a renamed board", async (projectId) => prisma.board.update({ where: { id: (await board(projectId)).id }, data: { name: "Ideas" } })],
    ["a board's description", async (projectId) => prisma.board.update({ where: { id: (await board(projectId)).id }, data: { description: "Tell us" } })],
    ["a board's post button", async (projectId) => prisma.board.update({ where: { id: (await board(projectId)).id }, data: { postButton: "Suggest" } })],
    ["a board's title placeholder", async (projectId) => prisma.board.update({ where: { id: (await board(projectId)).id }, data: { titlePlaceholder: "Your idea" } })],
    ["a board's details placeholder", async (projectId) => prisma.board.update({ where: { id: (await board(projectId)).id }, data: { detailsPlaceholder: "Tell us more" } })],
    ["another board", (projectId) => prisma.board.create({ data: { projectId, slug: "bugs", name: "Bugs" } })],
    ["a post", async (projectId) => prisma.post.create({ data: { projectId, boardId: (await board(projectId)).id, authorId: owner.id, title: "Dark mode", number: 1 } })],
    ["a changelog entry", (projectId) => prisma.changelogEntry.create({ data: { projectId, title: "Dark mode", number: 1 } })],
    ["an article", (projectId) => prisma.article.create({ data: { projectId, title: "Billing", slug: "billing" } })],
    ["another language", (projectId) => prisma.projectLanguage.create({ data: { projectId, code: "fr" } })],
  ];
  for (const [what, make] of cases) {
    project = await createProject(owner);
    await make(project.id);
    await expect(start("featurebase", { takeLanguage: true }), what).rejects.toMatchObject({ status: 400, code: "other_language" });
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).language, what).toBe("en");
  }
});
