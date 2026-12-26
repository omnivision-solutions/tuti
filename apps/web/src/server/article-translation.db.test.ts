import { fromPlainText, segmentsOf } from "@tuti/content";
import { prisma } from "@tuti/db";
import { handlers, languageTranslationsDone, lostAfterMs, PRODUCT_SETTING_CHANGED, queueArticleTranslations, retryBatch, retryDelay, translateArticle, translationSource } from "@tuti/jobs";
import { creditsOn, type ModelFake, startModelFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp, type TestUser } from "@/test/helpers";

import { createArticle, deleteArticle, publishArticle, updateArticle } from "./operations/docs";
import { createChangelogEntry, publishChangelogEntry } from "./operations/changelog";
import { getLanguages, languageCost, retranslateLanguage, updateLanguages } from "./operations/languages";
import type { InputOf } from "@/server/operations/define";

/** Article translations (docs/plan.md, Languages, L6): the translate-article job, run inline. */

let model: ModelFake;
beforeAll(async () => {
  model = await startModelFake();
});
afterAll(() => model.close());

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
beforeEach(async () => {
  for (const [name, value] of Object.entries(model.env)) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("TUTI_CONFIG", "");
  owner = await signUp("Owner");
  project = await createProject(owner);
  // Its first board out of the way: boards are translated too (docs/plan.md L14), so this file's replies stay its own pages'.
  await prisma.board.deleteMany({ where: { projectId: project.id } });
});
afterEach(() => {
  vi.unstubAllEnvs();
  model.requests.length = 0;
  model.done();
});

const as = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const log = { info: () => {}, warn: () => {} };

/** languages.update and languages.retranslate, once the translating they start (in the background, inline) is done. */
const languages = async (input: InputOf<typeof updateLanguages>) => {
  const result = await call(updateLanguages, as(), input);
  await languageTranslationsDone();
  return result;
};
const retranslate = async (input: InputOf<typeof retranslateLanguage>) => {
  const result = await call(retranslateLanguage, as(), input);
  await languageTranslationsDone();
  return result;
};

/** Publishes "Getting started", once its translating (in the background, inline) is done. */
const publish = async () => {
  await call(publishArticle, as(), { slug: "getting-started" });
  await languageTranslationsDone();
};

const BODY = "Open Settings and click New project.\n\nPick a plan that fits your team.";

/** A reply translating every segment of "Getting started" with `body`: `[tag] ` before each one's text. */
function reply(tag = "de", body = BODY) {
  const { segments } = segmentsOf(translationSource({ title: "Getting started", description: "How to start", keywords: ["setup"], body, content: null }).doc);
  return JSON.stringify({ segments: Object.fromEntries(segments.map(({ id, text }) => [id, `[${tag}] ${text}`])) });
}

/** A draft "Getting started", with a description and keywords. */
async function draft() {
  await call(createArticle, as(), { title: "Getting started", body: BODY });
  await prisma.article.updateMany({ where: { projectId: project.id }, data: { description: "How to start", keywords: ["setup"] } });
}

/** As Retranslate marks a page: its next translation reuses nothing. */
const markRetranslate = (articleId: string) => prisma.articleTranslation.updateMany({ where: { articleId }, data: { retranslate: { increment: 1 } } });

const translation = (language = "de") => prisma.articleTranslation.findFirstOrThrow({ where: { projectId: project.id, language } });

test("publishing translates into each language kept up to date, its title, description, keywords and text, charged as Translation", async () => {
  await languages({ languages: [{ code: "de" }, { code: "fr", newPages: "manual" }] });
  await draft();
  model.reply(reply());
  await publish();

  expect(model.requests).toHaveLength(1);
  expect(model.requests[0]!.system).toContain("from English into German");
  // The product isn't available in German: its words stay as written.
  expect(model.requests[0]!.system).toContain("keep the names of its buttons");
  const de = await translation();
  expect(de).toMatchObject({ title: "[de] Getting started", description: "[de] How to start", keywords: ["[de] setup"], error: null, productAvailable: false });
  expect(de.body).toContain("[de] Open Settings and click New project.");
  expect(de.publishedAt).not.toBeNull();
  // Manual for new pages: the team writes French.
  expect(await prisma.articleTranslation.count({ where: { projectId: project.id, language: "fr" } })).toBe(0);
  expect(await prisma.aiUsage.findMany({ where: { projectId: project.id }, select: { feature: true } })).toEqual([{ feature: "translation" }]);
  expect((await call(getLanguages, as(), {})).languages[0]).toMatchObject({ code: "de", articles: { translated: 1, waiting: 0, why: null } });

  // Publishing again sends only what changed.
  const changed = "Open Settings and click New project.\n\nPick any plan.";
  model.reply(reply("de", changed));
  await call(updateArticle, as(), { slug: "getting-started", body: changed, publish: true });
  await languageTranslationsDone();
  expect(model.requests).toHaveLength(2);
  expect(model.requests[1]!.user).toContain("Pick any plan.");
  expect(model.requests[1]!.user).not.toContain("Open Settings");
  expect((await translation()).body).toContain("[de] Pick any plan.");
});

test("adding a language translates every published article; Retranslate sends everything again", async () => {
  await draft();
  await publish();
  model.reply(reply());
  await languages({ languages: [{ code: "de" }] });
  expect(await translation()).toMatchObject({ title: "[de] Getting started" });

  model.reply(reply("de2"));
  expect(await retranslate({ code: "de" })).toEqual({ queued: 1 });
  expect(model.requests.at(-1)!.user).toContain("Open Settings");
  expect(await translation()).toMatchObject({ title: "[de2] Getting started" });
  await expect(call(retranslateLanguage, as(), { code: "it" })).rejects.toMatchObject({ status: 404 });
});

test("languages.cost: the pages adding a language, Retranslate or the product switch would translate, at the translation model's prices", async () => {
  await draft();
  await publish();
  const { number } = await call(createChangelogEntry, as(), { title: "New view", body: "See everything at once." });
  await call(publishChangelogEntry, as(), { number });
  const cost = (code: "de" | "fr", action: "add" | "retranslate" | "product") => call(languageCost, as(), { code, action });
  // Adding: every published page. The default translation model's prices (the fake's), no credits.
  const added = await cost("de", "add");
  expect(added).toEqual({ pages: 2, cost: { dollars: expect.any(Number), credits: null } });
  expect(added.cost!.dollars).toBeGreaterThan(2 * 1000 * 0.0000004);

  // German, Automatic: the article's version kept up to date; the entry has none yet.
  const { id: articleId } = await prisma.article.findFirstOrThrow({ where: { projectId: project.id } });
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "de" } });
  await prisma.articleTranslation.create({ data: { articleId, projectId: project.id, language: "de", automatic: true } });
  await prisma.article.updateMany({ where: { projectId: project.id }, data: { content: fromPlainText(BODY) } });
  // Retranslate starts the entry's version too; the switch doesn't.
  expect((await cost("de", "retranslate")).pages).toBe(2);
  const product = await cost("de", "product");
  expect(product.pages).toBe(1);
  // Manual for new pages: only the version kept up to date.
  await prisma.projectLanguage.updateMany({ where: { projectId: project.id, code: "de" }, data: { automatic: false } });
  expect(await cost("de", "retranslate")).toEqual(product);
  // Longer text costs more: about 4 characters a token, each way.
  const more = " Then invite your team.".repeat(200);
  await prisma.article.updateMany({ where: { projectId: project.id }, data: { content: fromPlainText(BODY + more) } });
  expect((await cost("de", "product")).cost!.dollars - product.cost!.dollars).toBeCloseTo((more.length / 4) * (0.0000004 + 0.0000016), 6);
  vi.stubEnv("TUTI_CONFIG", creditsOn({ perUsageDollar: 100 }));
  const credited = (await cost("de", "product")).cost!;
  expect(credited.credits).toBeCloseTo(credited.dollars * 100, 9);
  // Nothing kept up to date there (French has no row; German's version is the team's): nothing to translate, no cost.
  await prisma.articleTranslation.updateMany({ where: { articleId }, data: { automatic: false } });
  expect(await cost("de", "retranslate")).toEqual({ pages: 0, cost: null });
  expect(await cost("fr", "product")).toEqual({ pages: 0, cost: null });
  expect(model.requests).toHaveLength(0);
});

test("the product setting changing: versions kept up to date retranslated anew under it, manual ones marked behind", async () => {
  await languages({ languages: [{ code: "de" }] });
  await draft();
  model.reply(reply());
  await publish();
  // A version the team writes.
  const { id: articleId } = await prisma.article.findFirstOrThrow({ where: { projectId: project.id } });
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "fr", automatic: false } });
  await prisma.articleTranslation.create({ data: { articleId, projectId: project.id, language: "fr", automatic: false, title: "Bien démarrer", publishedAt: new Date() } });

  model.reply(reply("on"));
  await languages({ languages: [{ code: "de", productAvailable: true }, { code: "fr", productAvailable: true }] });
  const asked = model.requests.at(-1)!;
  expect(asked.system).toContain("translate the names of its buttons");
  // The memory came from the other setting: nothing of it is reused.
  expect(asked.user).toContain("Open Settings");
  expect(await translation()).toMatchObject({ title: "[on] Getting started", productAvailable: true });
  const fr = await translation("fr");
  expect(fr.title).toBe("Bien démarrer");
  expect(Object.values(fr.behind as Record<string, string>)).toEqual([PRODUCT_SETTING_CHANGED]);
  // Set again to what it is: nothing to do.
  await languages({ languages: [{ code: "de", productAvailable: true }, { code: "fr" }] });
  expect(model.requests).toHaveLength(2);
});

test("the setting changing between a job's translating and its write: it writes nothing, the switch's own job writes", async () => {
  await languages({ languages: [{ code: "de" }] });
  await draft();
  model.reply(reply());
  await publish();

  // Retranslate's job is waiting for its answer when the switch changes; the switch's job is answered first.
  model.reply(reply("stale"), () => call(updateLanguages, as(), { languages: [{ code: "de", productAvailable: true }] }));
  model.reply(reply("on"));
  await retranslate({ code: "de" });
  expect(model.requests).toHaveLength(3);
  expect(model.requests[2]!.system).toContain("translate the names of its buttons");
  expect(await translation()).toMatchObject({ title: "[on] Getting started", productAvailable: true });
});

test("a job queued under the old setting stops before asking anything", async () => {
  await languages({ languages: [{ code: "de" }] });
  await draft();
  model.reply(reply());
  await publish();
  const { articleId } = await translation();
  await markRetranslate(articleId);
  // As a job would see it partway: the setting counted a change since it read it (its first read, mocked to the old one).
  const findUnique = prisma.articleTranslation.findUnique.bind(prisma.articleTranslation);
  const spy = vi.spyOn(prisma.articleTranslation, "findUnique").mockImplementation((async (args: Parameters<typeof findUnique>[0]) => {
    const row = (await findUnique(args)) as { projectLanguage?: { productVersion: number } } | null;
    // (Reads of other fields, its memory say, as they are.)
    return row?.projectLanguage ? { ...row, projectLanguage: { ...row.projectLanguage, productVersion: row.projectLanguage.productVersion - 1 } } : row;
  }) as never);
  try {
    expect(await translateArticle({ articleId, language: "de" }, log)).toEqual({ skipped: "the product's language setting changed" });
  } finally {
    spy.mockRestore();
  }
  expect(model.requests).toHaveLength(1);
});

test("can't run: provider failures are retried, then the page waits with why and is tried again on its own; out of credits too", async () => {
  await languages({ languages: [{ code: "de" }] });
  await draft();
  // Inline, the job's first run is its last try: the provider failing (asked, then asked again once), the page waits.
  model.fail(500);
  model.fail(500);
  await publish();
  const { articleId } = await translation();
  expect(await translation()).toMatchObject({ publishedAt: null, error: "The translation provider didn't answer", tries: 1 });
  // Not the last try: thrown for Hatchet's retry.
  model.fail(500);
  model.fail(500);
  await expect(translateArticle({ articleId, language: "de" }, log, { lastTry: false })).rejects.toThrow("didn't answer");
  model.fail(500);
  model.fail(500);
  expect(await translateArticle({ articleId, language: "de" }, log)).toEqual({ failed: "The translation provider didn't answer" });
  const waiting = await translation();
  expect(waiting).toMatchObject({ publishedAt: null, error: "The translation provider didn't answer", tries: 2 });
  expect(waiting.retryAt!.getTime()).toBeGreaterThan(Date.now());
  expect((await call(getLanguages, as(), {})).languages[0]!.articles).toEqual({ translated: 0, waiting: 1, why: "The translation provider didn't answer" });
  // A refusal (its terms, a budget) would come again: never thrown for a retry, the page waits with what it said.
  model.fail(403);
  model.fail(403);
  expect(await translateArticle({ articleId, language: "de" }, log, { lastTry: false })).toEqual({ failed: "The AI provider refused it: fake failure" });
  expect(await translation()).toMatchObject({ error: "The AI provider refused it: fake failure", tries: 3 });

  // Not due yet: left alone. Due: tried again.
  expect(await handlers.retryArticleTranslations({}, log)).toMatchObject({ queued: 0 });
  await prisma.articleTranslation.updateMany({ where: { articleId }, data: { retryAt: new Date(Date.now() - 1000) } });
  model.requests.length = 0;
  model.reply(reply());
  expect(await handlers.retryArticleTranslations({}, log)).toMatchObject({ queued: 1 });
  expect(await translation()).toMatchObject({ title: "[de] Getting started", error: null, retryAt: null });
  // Try again queues only those waiting: none now.
  expect(await retranslate({ code: "de", waiting: true })).toEqual({ queued: 0 });

  // Out of credits: the model isn't asked.
  model.requests.length = 0;
  vi.stubEnv("TUTI_CONFIG", creditsOn());
  await markRetranslate(articleId);
  expect(await translateArticle({ articleId, language: "de" }, log)).toEqual({ failed: "Out of credits" });
  expect(model.requests).toHaveLength(0);
  expect(await translation()).toMatchObject({ title: "[de] Getting started", error: "Out of credits", tries: 1 });
});

test("a page that waits for one sentence sends only that one on its next tries; all of it once the product setting changes", async () => {
  await languages({ languages: [{ code: "de" }] });
  await draft();
  /** Every sentence but the last, which comes back empty: asked, then asked once more. */
  const without = (tag?: string) => {
    const { segments } = JSON.parse(reply(tag)) as { segments: Record<string, string> };
    delete segments[Object.keys(segments).at(-1)!];
    return JSON.stringify({ segments });
  };
  const fails = (tag?: string) => [without(tag), without(tag)].forEach((text) => model.reply(text));
  const sent = () => model.requests.splice(0).map(({ user }) => [user.includes("Open Settings"), user.includes("Pick a plan")]);
  const again = async () => translateArticle({ articleId: (await translation()).articleId, language: "de" }, log);
  fails();
  await publish();
  expect(await translation()).toMatchObject({ publishedAt: null, title: "", error: expect.stringContaining("failed its checks"), tries: 1 });
  expect(sent()).toEqual([[true, true], [false, true]]);

  fails();
  await again();
  expect(await translation()).toMatchObject({ publishedAt: null, tries: 2 });
  expect(sent()).toEqual([[false, true], [false, true]]);

  // What passed was made under the other setting: none of it is reused.
  fails("on");
  await languages({ languages: [{ code: "de", productAvailable: true }] });
  expect(sent()).toEqual([[true, true], [false, true]]);

  model.reply(reply("last"));
  await again();
  expect(sent()).toEqual([[false, true]]);
  const de = await translation();
  expect(de).toMatchObject({ title: "[on] Getting started", error: null, tries: 0, retryAt: null, productAvailable: true });
  expect(de.body).toBe("[on] Open Settings and click New project.\n[last] Pick a plan that fits your team.");
});

test("a published page whose text was made under the other product setting isn't labelled with the new one while it waits", async () => {
  await languages({ languages: [{ code: "de" }] });
  await draft();
  model.reply(reply());
  await publish();
  model.fail(500);
  model.fail(500);
  await languages({ languages: [{ code: "de", productAvailable: true }] });
  expect(await translation()).toMatchObject({ title: "[de] Getting started", productAvailable: false, tries: 1 });
  // Its next try sends all of it.
  model.reply(reply("on"));
  await translateArticle({ articleId: (await translation()).articleId, language: "de" }, log);
  expect(await translation()).toMatchObject({ title: "[on] Getting started", productAvailable: true });
});

test("the provider failing halfway through a page: Hatchet's retry asks only for the rest", async () => {
  await languages({ languages: [{ code: "de" }] });
  // Two requests' worth of text (6,000 characters each at most).
  const body = `First ${"part ".repeat(1000)}\n\nSecond ${"half ".repeat(1000)}`.trim();
  await call(createArticle, as(), { title: "Long", body });
  const { segments } = segmentsOf(translationSource({ title: "Long", description: "", keywords: [], body, content: null }).doc);
  const all = JSON.stringify({ segments: Object.fromEntries(segments.map(({ id, text }) => [id, `[de] ${text}`])) });
  await prisma.article.updateMany({ where: { projectId: project.id }, data: { publishedAt: new Date() } });
  const { id: articleId } = await prisma.article.findFirstOrThrow({ where: { projectId: project.id } });
  await prisma.articleTranslation.create({ data: { articleId, projectId: project.id, language: "de" } });
  model.reply(all, undefined, "First part");
  model.fail(500);
  model.fail(500);
  await expect(translateArticle({ articleId, language: "de" }, log, { lastTry: false })).rejects.toThrow("didn't answer");
  model.requests.length = 0;
  model.reply(all);
  await translateArticle({ articleId, language: "de" }, log);
  expect(model.requests.map(({ user }) => user.includes("First part"))).toEqual([false]);
  expect((await translation()).body).toContain("[de] First part");
});

test("tried again on its own after 15 minutes, twice as long each time, up to a day", () => {
  expect([1, 2, 3, 7, 100].map(retryDelay)).toEqual([15, 30, 60, 960, 1440].map((minutes) => minutes * 60_000));
});

test("on its last try, any other error marks the page as waiting, to be tried again in a day", async () => {
  await languages({ languages: [{ code: "de" }] });
  await draft();
  model.reply(reply());
  await publish();
  const { articleId } = await translation();
  await markRetranslate(articleId);
  // Its write fails (the database, say): thrown for Hatchet's retry before the last try, kept on the page on it (the
  // failure's own write, through the same guards, goes in).
  const spy = vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("database blip")).mockRejectedValueOnce(new Error("database blip"));
  try {
    model.reply(reply("again"));
    model.reply(reply("again"));
    await expect(translateArticle({ articleId, language: "de" }, log, { lastTry: false })).rejects.toThrow("database blip");
    const before = Date.now();
    expect(await translateArticle({ articleId, language: "de" }, log)).toEqual({ failed: "error" });
    const waiting = await translation();
    expect(waiting).toMatchObject({ title: "[de] Getting started", error: "Couldn't translate it", tries: 1 });
    expect(waiting.retryAt!.getTime()).toBeGreaterThanOrEqual(before + 24 * 60 * 60_000);
  } finally {
    spy.mockRestore();
  }
});

test("a translation that can't be queued, or whose job is lost, waits and is queued again by the retry job", async () => {
  await draft();
  await publish();
  // Queuing fails when German is added (Hatchet unreachable, say): the page waits with a time to try again.
  const unreachable = vi.spyOn(handlers, "translateArticle").mockRejectedValue(new Error("Hatchet unreachable"));
  try {
    await languages({ languages: [{ code: "de" }] });
    // With its project, whose pages share a lane of the worker's translations (apps/worker's tasks.ts).
    expect(unreachable.mock.calls[0]![0]).toMatchObject({ projectId: project.id });
  } finally {
    unreachable.mockRestore();
  }
  const waiting = await translation();
  expect(waiting).toMatchObject({ publishedAt: null, error: "Couldn't translate it" });
  expect(waiting.retryAt!.getTime()).toBeGreaterThan(Date.now());
  expect((await call(getLanguages, as(), {})).languages[0]!.articles).toMatchObject({ waiting: 1, why: "Couldn't translate it" });

  // Due: queued again and translated, nothing left to try.
  await prisma.articleTranslation.updateMany({ where: { projectId: project.id }, data: { retryAt: new Date(Date.now() - 1000) } });
  model.reply(reply());
  expect(await handlers.retryArticleTranslations({}, log)).toMatchObject({ queued: 1 });
  expect(await translation()).toMatchObject({ title: "[de] Getting started", error: null, retryAt: null });

  // A job lost after it was queued (no error, its safety net's time passed) is queued again; up to date, it ends there.
  await prisma.articleTranslation.updateMany({ where: { projectId: project.id }, data: { retryAt: new Date(Date.now() - 1000) } });
  expect(await handlers.retryArticleTranslations({}, log)).toMatchObject({ queued: 1 });
  expect(await translation()).toMatchObject({ retryAt: null });
  expect(await handlers.retryArticleTranslations({}, log)).toMatchObject({ queued: 0 });
});

test("a job lost from the queue is queued again after the longest it may wait; an up-to-date job leaves a newer queuing's safety net", async () => {
  // Inline nothing waits in a queue: an hour. On Hatchet longer than its 24 hours' scheduleTimeout plus 10 minutes' run.
  expect(lostAfterMs()).toBe(60 * 60_000);
  vi.stubEnv("JOBS_DRIVER", "hatchet");
  expect(lostAfterMs()).toBeGreaterThanOrEqual((24 * 60 + 10) * 60_000);
  vi.stubEnv("JOBS_DRIVER", "inline");

  await draft();
  await publish();
  model.reply(reply());
  await languages({ languages: [{ code: "de" }] });
  const { articleId } = await translation();
  // Job A reads its page (up to date, with its safety net), then the page is queued again before A clears its net:
  // that queuing moves the net, so A leaves it for the newer job (which Hatchet might lose).
  await prisma.articleTranslation.updateMany({ where: { projectId: project.id }, data: { retryAt: new Date(Date.now() + 60_000) } });
  const read = prisma.articleTranslation.findUnique.bind(prisma.articleTranslation);
  const lost = vi.spyOn(handlers, "translateArticle").mockResolvedValue({ skipped: "lost" } as never);
  const findUnique = vi.spyOn(prisma.articleTranslation, "findUnique").mockImplementationOnce((async (args: never) => {
    const row = await read(args);
    await queueArticleTranslations(articleId);
    await languageTranslationsDone();
    return row;
  }) as never);
  try {
    expect(await translateArticle({ articleId, language: "de" }, log)).toEqual({ skipped: "up to date" });
  } finally {
    findUnique.mockRestore();
    lost.mockRestore();
  }
  expect((await translation()).retryAt!.getTime()).toBeGreaterThan(Date.now() + 30 * 60_000);
});

test("inline, the retry job takes no page while a language's pages are still being queued, so none is translated twice", async () => {
  await draft();
  await publish();
  let during: unknown;
  // An hour into translating the language one page at a time: every page's net is due, and the retry job runs.
  model.reply(reply(), async () => {
    await prisma.articleTranslation.updateMany({ where: { projectId: project.id }, data: { retryAt: new Date(Date.now() - 1000) } });
    during = await handlers.retryArticleTranslations({}, log);
  });
  await languages({ languages: [{ code: "de" }] });
  expect(during).toEqual({ queued: 0 });
  expect(model.requests).toHaveLength(1);
});

test("inline, a retry run takes no page an earlier run is still translating", async () => {
  await draft();
  await publish();
  vi.spyOn(handlers, "translateArticle").mockResolvedValueOnce({ skipped: "lost" } as never);
  await languages({ languages: [{ code: "de" }] });
  vi.restoreAllMocks();
  await prisma.articleTranslation.updateMany({ where: { projectId: project.id }, data: { retryAt: new Date(Date.now() - 1000) } });
  let second: unknown;
  // An hour into the first run's batch: the page's claimed time has passed, and the next run starts.
  model.reply(reply(), async () => {
    await prisma.articleTranslation.updateMany({ where: { projectId: project.id }, data: { retryAt: new Date(Date.now() - 1000) } });
    second = await handlers.retryArticleTranslations({}, log);
  });
  expect(await handlers.retryArticleTranslations({}, log)).toMatchObject({ queued: 1 });
  expect(second).toEqual({ queued: 0 });
  expect(model.requests).toHaveLength(1);
});

test("inline, a batch holding many due pages doesn't keep the retry job from others past them", async () => {
  await draft();
  await publish();
  // French couldn't be queued (Hatchet unreachable, say): it waits, due.
  const unreachable = vi.spyOn(handlers, "translateArticle").mockRejectedValue(new Error("Hatchet unreachable"));
  try {
    await languages({ languages: [{ code: "fr" }] });
  } finally {
    unreachable.mockRestore();
  }
  // German's batch holds its page; that page is due and older than French's, and a run reads one page at a time.
  const size = retryBatch.size;
  retryBatch.size = 1;
  let during: unknown;
  model.reply(reply(), async () => {
    await prisma.articleTranslation.updateMany({ where: { projectId: project.id, language: "de" }, data: { retryAt: new Date(Date.now() - 2000) } });
    await prisma.articleTranslation.updateMany({ where: { projectId: project.id, language: "fr" }, data: { retryAt: new Date(Date.now() - 1000) } });
    model.reply(reply("fr"));
    during = await handlers.retryArticleTranslations({}, log);
  });
  try {
    await languages({ languages: [{ code: "fr" }, { code: "de" }] });
  } finally {
    retryBatch.size = size;
  }
  // French was taken, past German's held page.
  expect(during).toEqual({ queued: 1 });
  expect(await translation("fr")).toMatchObject({ title: "[fr] Getting started", error: null });
});

test("inline, a page two batches hold stays held until both finish", async () => {
  await draft();
  await publish();
  vi.spyOn(handlers, "translateArticle").mockResolvedValueOnce({ skipped: "lost" } as never);
  await languages({ languages: [{ code: "de" }] });
  vi.restoreAllMocks();
  const { articleId } = await translation();
  await prisma.articleTranslation.updateMany({ where: { projectId: project.id }, data: { retryAt: new Date(Date.now() - 1000) } });
  let second: unknown;
  // Retry run R holds the page; while it waits for its answer a publish's batch B holds it too, runs and finishes.
  model.reply(reply(), async () => {
    model.reply(reply());
    await queueArticleTranslations(articleId);
    await languageTranslationsDone();
    // R still holds it: the next run leaves it.
    await prisma.articleTranslation.updateMany({ where: { projectId: project.id }, data: { retryAt: new Date(Date.now() - 1000) } });
    second = await handlers.retryArticleTranslations({}, log);
  });
  expect(await handlers.retryArticleTranslations({}, log)).toMatchObject({ queued: 1 });
  expect(second).toEqual({ queued: 0 });
  expect(model.requests).toHaveLength(2);
});

test("without AI on the server, pages wait and say why", async () => {
  await draft();
  await publish();
  vi.stubEnv("OPENAI_API_KEY", "");
  await languages({ languages: [{ code: "de" }] });
  expect((await call(getLanguages, as(), {})).languages[0]!.articles).toMatchObject({ translated: 0, waiting: 1, why: "AI isn't set up on this server" });
  // Its safety net stays, so once AI is set up the retry job translates it.
  expect((await translation()).retryAt).not.toBeNull();
  // Meanwhile the retry job queues nothing.
  await prisma.articleTranslation.updateMany({ where: { projectId: project.id }, data: { retryAt: new Date(Date.now() - 1000) } });
  expect(await handlers.retryArticleTranslations({}, log)).toMatchObject({ skipped: "AI isn't set up" });
  vi.stubEnv("OPENAI_API_KEY", model.env.OPENAI_API_KEY!);
  await prisma.articleTranslation.updateMany({ where: { projectId: project.id }, data: { retryAt: new Date(Date.now() - 1000) } });
  model.reply(reply());
  expect(await handlers.retryArticleTranslations({}, log)).toMatchObject({ queued: 1 });
  expect(await translation()).toMatchObject({ title: "[de] Getting started", retryAt: null });
});

test("pages a language queues all get their safety net before the first is translated, so a restart partway strands none", async () => {
  await draft();
  await publish();
  await call(createArticle, as(), { title: "Billing", body: "Pay by card." });
  await call(publishArticle, as(), { slug: "billing" });
  let during: { retryAt: Date | null }[] = [];
  // While a page is being translated (whichever is first), as a restart would find them.
  const look = async () => {
    if (during.length > 0) return;
    during = await prisma.articleTranslation.findMany({ where: { projectId: project.id }, select: { retryAt: true } });
  };
  model.reply(reply(), look, "Pick a plan");
  model.reply(JSON.stringify({ segments: { "1": "[de] Billing", "2": "[de] Pay by card." } }), look, "Pay by card");
  await languages({ languages: [{ code: "de" }] });
  expect(during).toHaveLength(2);
  expect(during.every(({ retryAt }) => retryAt !== null && retryAt.getTime() > Date.now())).toBe(true);
  expect(await prisma.articleTranslation.count({ where: { projectId: project.id, retryAt: null } })).toBe(2);
});

test("a Retranslate that fails is retried as one: its retry reuses nothing either", async () => {
  await languages({ languages: [{ code: "de" }] });
  await draft();
  model.reply(reply());
  await publish();
  model.fail(500);
  model.fail(500);
  await retranslate({ code: "de" });
  expect(await translation()).toMatchObject({ error: "The translation provider didn't answer", retranslate: 1, retranslated: 0 });

  await prisma.articleTranslation.updateMany({ where: { projectId: project.id }, data: { retryAt: new Date(Date.now() - 1000) } });
  model.requests.length = 0;
  model.reply(reply("again"));
  expect(await handlers.retryArticleTranslations({}, log)).toMatchObject({ queued: 1 });
  // Everything sent again, nothing taken from the memory.
  expect(model.requests[0]!.user).toContain("Open Settings");
  expect(await translation()).toMatchObject({ title: "[again] Getting started", error: null, retranslate: 1, retranslated: 1 });
});

test("a language's reason to wait counts only the articles counted as waiting: never sample content", async () => {
  await languages({ languages: [{ code: "de", newPages: "manual" }] });
  const sample = await prisma.article.create({ data: { projectId: project.id, slug: "sample", title: "Sample", publishedAt: new Date(), sample: true } });
  await prisma.articleTranslation.create({ data: { articleId: sample.id, projectId: project.id, language: "de", error: "Out of credits" } });
  expect((await call(getLanguages, as(), {})).languages[0]!.articles).toEqual({ translated: 0, waiting: 0, why: null });
});

test("Retranslate asked for while an ordinary translation runs: the older job writes nothing, even after the Retranslate's job wrote", async () => {
  await languages({ languages: [{ code: "de" }] });
  await draft();
  model.reply(reply());
  await publish();
  const changed = "Open Settings and click New project.\n\nPick any plan.";
  // Publishing again sends only the changed paragraph; while it waits for its answer, Retranslate is asked for and its
  // job (everything sent again) writes first.
  let written = false;
  model.reply(reply("old", changed), async () => {
    // The Retranslate's job, run here and awaited (its queued copy held back), rather than waited for by the clock.
    const held = vi.spyOn(handlers, "translateArticle").mockResolvedValueOnce({ skipped: "held" } as never);
    try {
      await call(retranslateLanguage, as(), { code: "de" });
    } finally {
      held.mockRestore();
    }
    const { articleId } = await translation();
    await translateArticle({ articleId, language: "de" }, log);
    written = (await translation()).retranslated === 1;
  });
  model.reply(reply("new", changed));
  await call(updateArticle, as(), { slug: "getting-started", body: changed, publish: true });
  await languageTranslationsDone();
  expect(model.requests).toHaveLength(3);
  expect(model.requests[2]!.user).toContain("Open Settings");
  // The Retranslate's job wrote before the older one's answer came: else this test proves nothing.
  expect(written).toBe(true);
  expect(await translation()).toMatchObject({ title: "[new] Getting started", retranslate: 1, retranslated: 1 });
});

test("the product setting changing marks manual versions behind before languages.update answers, in the change's own transaction", async () => {
  await draft();
  await publish();
  const { id: articleId } = await prisma.article.findFirstOrThrow({ where: { projectId: project.id } });
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "fr", automatic: false } });
  await prisma.articleTranslation.create({ data: { articleId, projectId: project.id, language: "fr", automatic: false, title: "Bien démarrer", publishedAt: new Date() } });
  // Called as Settings does, waiting on nothing in the background.
  await call(updateLanguages, as(), { languages: [{ code: "fr", productAvailable: true }] });
  const fr = await translation("fr");
  expect(Object.values(fr.behind as Record<string, string>)).toEqual([PRODUCT_SETTING_CHANGED]);
  expect(await prisma.projectLanguage.findFirstOrThrow({ where: { projectId: project.id, code: "fr" } })).toMatchObject({ productAvailable: true, productVersion: 1 });
  await languageTranslationsDone();
  expect(model.requests).toHaveLength(0);
});

test("an older job's unexpected error never marks a newer translation as failed", async () => {
  await languages({ languages: [{ code: "de" }] });
  await draft();
  model.reply(reply());
  await publish();
  const changed = "Open Settings and click New project.\n\nPick any plan.";
  let spy: ReturnType<typeof vi.spyOn> | undefined;
  let written = false;
  // Retranslate's job waits for its answer while the article is published again and that job writes the newer
  // translation; then the older job's write fails unexpectedly.
  model.reply(reply("old"), async () => {
    // The publish's job, run here and awaited (its queued copy held back), rather than waited for by the clock.
    const held = vi.spyOn(handlers, "translateArticle").mockResolvedValueOnce({ skipped: "held" } as never);
    try {
      await call(updateArticle, as(), { slug: "getting-started", body: changed, publish: true });
    } finally {
      held.mockRestore();
    }
    const { articleId } = await translation();
    await translateArticle({ articleId, language: "de" }, log);
    written = (await translation()).title.startsWith("[new]");
    spy = vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("database blip"));
  });
  model.reply(reply("new", changed));
  try {
    await retranslate({ code: "de" });
  } finally {
    spy?.mockRestore();
  }
  // The newer translation was written before the older job's answer came: else this test proves nothing.
  expect(written).toBe(true);
  expect(model.requests).toHaveLength(3);
  const kept = await translation();
  expect(kept).toMatchObject({ title: "[new] Getting started", error: null, tries: 0 });
  expect(kept.body).toContain("[new] Pick any plan.");
});

test("deleted articles are never translated: neither adding a language nor Retranslate queues them", async () => {
  await draft();
  await publish();
  await call(deleteArticle, as(), { slug: "getting-started" });
  await languages({ languages: [{ code: "de" }] });
  expect(await retranslate({ code: "de" })).toEqual({ queued: 0 });
  expect(await prisma.articleTranslation.count({ where: { projectId: project.id } })).toBe(0);
  expect(model.requests).toHaveLength(0);
});

test("the product setting changing marks many manual versions behind in a few statements, inside the change's transaction", async () => {
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "fr", automatic: false } });
  const ids = Array.from({ length: 1200 }, (_, i) => `a${i}`);
  await prisma.article.createMany({ data: ids.map((id, i) => ({ id: `${project.id}-${id}`, projectId: project.id, slug: `page-${i}`, title: `Page ${i}`, body: `Text ${i}`, publishedAt: new Date() })) });
  await prisma.articleTranslation.createMany({
    data: ids.map((id) => ({ articleId: `${project.id}-${id}`, projectId: project.id, language: "fr", automatic: false, title: "Page", publishedAt: new Date() })),
  });
  await call(updateLanguages, as(), { languages: [{ code: "fr", productAvailable: true }] });
  const behind = await prisma.articleTranslation.findMany({ where: { projectId: project.id, language: "fr" }, select: { behind: true } });
  expect(behind).toHaveLength(1200);
  expect(behind.every((row) => Object.values(row.behind as Record<string, string>).every((why) => why === PRODUCT_SETTING_CHANGED) && Object.keys(row.behind as object).length === 1)).toBe(true);
});
