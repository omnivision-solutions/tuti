import { prisma } from "@tuti/db";
import { handlers, languageTranslationsDone, queueStaleReferences } from "@tuti/jobs";
import type { ApiReferenceTranslations } from "@tuti/shared/api-reference";
import { type ModelFake, startModelFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp, type TestUser } from "@/test/helpers";

import { createApiReference, replaceApiReference, updateApiReference } from "./operations/api-references";
import { updateGlossary } from "./operations/glossary";
import { retranslateLanguage, updateLanguages } from "./operations/languages";

/** API references' translations (docs/plan.md, Languages, L18): the spec's words translated on sync, only what changed. */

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
  // Its first board out of the way, so the reference's words are the only ones translated.
  await prisma.board.deleteMany({ where: { projectId: project.id } });
});
afterEach(async () => {
  await languageTranslationsDone();
  vi.unstubAllEnvs();
  model.requests.length = 0;
  model.done();
});

const as = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const reply = (segments: Record<string, string>) => JSON.stringify({ segments });

/** A spec with a description (a paragraph and a code block), one tag and one operation, its response's description "OK". */
const spec = (summary: string, description = "Manage posts.\n\n```js\nawait acme.posts();\n```") =>
  JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Acme API", version: "1", description },
    paths: { "/posts": { get: { tags: ["Posts"], summary, parameters: [{ name: "limit", in: "query", schema: { type: "integer" } }], responses: { 200: { description: "OK" } } } } },
  });
const GERMAN = { r0: "Beiträge verwalten.", r1: "Beiträge", r2: "Beiträge auflisten", r3: "In Ordnung" };

const german = async () => (await prisma.apiReference.findFirstOrThrow({ where: { projectId: project.id } })).translations as ApiReferenceTranslations;
const add = async (published = true) => {
  if (!published) {
    // A draft from before the language was added (a new reference is published).
    await call(createApiReference, as(), { name: "API", spec: spec("List posts") });
    await call(updateApiReference, as(), { slug: "api", published: false });
  }
  await call(updateLanguages, as(), { languages: [{ code: "de" }] });
  if (published) {
    model.reply(reply(GERMAN));
    await call(createApiReference, as(), { name: "API", spec: spec("List posts") });
  }
  await languageTranslationsDone();
};

test("a reference's words are translated, never its paths, names or code; a new spec sends only what changed", async () => {
  await add();
  const [first] = model.requests;
  expect(first!.user).toContain("Manage posts.");
  for (const never of ["/posts", "limit", "acme.posts", "Acme API"]) expect(first!.user).not.toContain(never);
  const translations = await german();
  expect(translations.de!.words).toEqual({ "Manage posts.": "Beiträge verwalten.", Posts: "Beiträge", "List posts": "Beiträge auflisten", OK: "In Ordnung" });
  expect(translations.de!.source).not.toBeNull();

  // Reworded: that summary alone is sent, and the old one's translation is dropped.
  model.reply(reply({ r0: "Alle Beiträge auflisten" }));
  await call(replaceApiReference, as(), { slug: "api", spec: spec("List every post") });
  await languageTranslationsDone();
  expect(model.requests[1]!.user).toContain("List every post");
  expect(model.requests[1]!.user).not.toContain("Manage posts.");
  expect((await german()).de!.words).toEqual({ "Manage posts.": "Beiträge verwalten.", Posts: "Beiträge", "List every post": "Alle Beiträge auflisten", OK: "In Ordnung" });
  // Nothing left to do: the retry job queues nothing.
  expect(await queueStaleReferences()).toBe(0);
});

test("hiding a group drops its words without asking the model; a draft isn't translated until it's published", async () => {
  await add(false);
  expect(model.requests).toHaveLength(0);
  expect(await german()).toEqual({});

  model.reply(reply(GERMAN));
  await call(updateApiReference, as(), { slug: "api", published: true });
  await languageTranslationsDone();
  expect(Object.keys((await german()).de!.words)).toHaveLength(4);

  await call(updateApiReference, as(), { slug: "api", hideGroups: ["Posts"] });
  await languageTranslationsDone();
  expect(model.requests).toHaveLength(1);
  expect((await german()).de!.words).toEqual({ "Manage posts.": "Beiträge verwalten." });
});

test("a block that fails its checks waits with its own backoff, the rest kept; the retry job then sends only it", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de" }] });
  // r3 missing, twice (the first reply and its retry). The rest made, the next run goes at once with only it, and fails the
  // same way (its reply and retry): a run that makes nothing backs off.
  model.reply(reply({ r0: GERMAN.r0, r1: GERMAN.r1, r2: GERMAN.r2 }));
  model.reply(reply({}));
  model.reply(reply({}));
  model.reply(reply({}));
  await call(createApiReference, as(), { name: "API", spec: spec("List posts") });
  await languageTranslationsDone();
  const waiting = await german();
  expect(waiting.de).toMatchObject({ source: null, words: { "Manage posts.": GERMAN.r0 }, failed: { OK: expect.any(Number) } });
  expect(waiting.de!.words.OK).toBeUndefined();
  // The language waits with its own backoff: a try counted, the next one later, so the retry job doesn't take it now.
  const backoff = () => prisma.projectLanguage.findFirstOrThrow({ where: { projectId: project.id, code: "de" }, select: { referencesTries: true, referencesRetryAt: true } });
  const waited = await backoff();
  expect(waited.referencesTries).toBe(1);
  expect(waited.referencesRetryAt!.getTime()).toBeGreaterThan(Date.now());
  expect(await queueStaleReferences()).toBe(0);
  // The labels' own backoff is untouched: their job is another (its own slot on the server), never held up by this one.
  expect(await prisma.projectLanguage.findFirstOrThrow({ where: { projectId: project.id, code: "de" }, select: { labelsTries: true, labelsRetryAt: true } })).toEqual({ labelsTries: 0, labelsRetryAt: null });

  // Its wait over, the retry job sends only that block; once it's made, the backoff starts again.
  await prisma.projectLanguage.updateMany({ where: { projectId: project.id }, data: { referencesRetryAt: new Date(0) } });
  model.reply(reply({ r0: GERMAN.r3 }));
  expect(await queueStaleReferences()).toBe(1);
  await languageTranslationsDone();
  expect(model.requests.at(-1)!.user).not.toContain("Manage posts.");
  expect((await german()).de).toMatchObject({ source: expect.any(String), words: { OK: GERMAN.r3 } });
  expect(await backoff()).toEqual({ referencesTries: 0, referencesRetryAt: null });
});

test("Retranslate makes every word again, a glossary change those that use its term; the old ones show until replaced", async () => {
  await add();
  // What readers get while the new ones are being made: the old ones, set aside.
  let meanwhile: unknown;
  model.reply(reply(GERMAN), async () => (meanwhile = (await german()).de));
  await call(retranslateLanguage, as(), { code: "de" });
  await languageTranslationsDone();
  expect(meanwhile).toEqual({ words: {}, source: null, old: { "Manage posts.": GERMAN.r0, Posts: GERMAN.r1, "List posts": GERMAN.r2, OK: GERMAN.r3 } });
  expect(model.requests).toHaveLength(2);
  expect(model.requests[1]!.user).toContain("Manage posts.");
  // Made again: nothing old left.
  expect((await german()).de).toEqual({ source: expect.any(String), words: { "Manage posts.": GERMAN.r0, Posts: GERMAN.r1, "List posts": GERMAN.r2, OK: GERMAN.r3 } });

  model.reply(reply({ r0: "Posts verwalten.", r1: "Posts", r2: "Posts auflisten" }), async () => (meanwhile = (await german()).de));
  await call(updateGlossary, as(), { terms: [{ term: "Posts", translations: { de: "Posts" } }] });
  await languageTranslationsDone();
  expect(meanwhile).toEqual({ words: { OK: GERMAN.r3 }, source: null, old: { "Manage posts.": GERMAN.r0, Posts: GERMAN.r1, "List posts": GERMAN.r2 } });
  expect(model.requests[2]!.user).not.toContain("OK");
  expect((await german()).de!.words).toEqual({ "Manage posts.": "Posts verwalten.", Posts: "Posts", "List posts": "Posts auflisten", OK: "In Ordnung" });
});

test("a run going when Retranslate lands writes nothing: the run after it makes the words", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de" }] });
  const stale = { r0: "Alt verwalten.", r1: "Alt", r2: "Alt auflisten", r3: "Alt" };
  model.reply(reply(stale), () => call(retranslateLanguage, as(), { code: "de" }));
  model.reply(reply(GERMAN));
  await call(createApiReference, as(), { name: "API", spec: spec("List posts") });
  await languageTranslationsDone();
  expect(model.requests).toHaveLength(2);
  expect((await german()).de).toEqual({ source: expect.any(String), words: { "Manage posts.": GERMAN.r0, Posts: GERMAN.r1, "List posts": GERMAN.r2, OK: GERMAN.r3 } });
});

test("a language switched to Manual loses its words, and a job translating meanwhile writes nothing", async () => {
  await add();
  expect(Object.keys((await german()).de!.words)).toHaveLength(4);
  await call(updateLanguages, as(), { languages: [{ code: "de", newPages: "manual" }] });
  expect(await german()).toEqual({});

  // Back to Automatic: made again at once (not left to the retry job).
  model.reply(reply(GERMAN));
  await call(updateLanguages, as(), { languages: [{ code: "de", newPages: "automatic" }] });
  await languageTranslationsDone();
  expect(Object.keys((await german()).de!.words)).toHaveLength(4);

  // Retranslated, then switched to Manual while that translation is on its way: it writes nothing.
  model.reply(reply(GERMAN), () => call(updateLanguages, as(), { languages: [{ code: "de", newPages: "manual" }] }));
  await call(retranslateLanguage, as(), { code: "de" });
  await languageTranslationsDone();
  expect(await german()).toEqual({});
});

test("a block that reads like an object's own (constructor, toString) is translated like any other", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de" }] });
  // Its tag first, then its summary and its response.
  model.reply(reply({ r0: "Dinge", r1: "Konstruktor", r2: "Als Text" }));
  await call(createApiReference, as(), {
    name: "API",
    spec: JSON.stringify({ openapi: "3.1.0", info: { title: "Acme API", version: "1" }, paths: { "/a": { get: { tags: ["Things"], summary: "constructor", responses: { 200: { description: "toString" } } } } } }),
  });
  await languageTranslationsDone();
  expect(model.requests[0]!.user).toContain("constructor");
  expect((await german()).de).toEqual({ source: expect.any(String), words: { Things: "Dinge", constructor: "Konstruktor", toString: "Als Text" } });
});

test("a large spec is translated over several runs of at most 40,000 characters, each written as it ends", async () => {
  // Two paragraphs of 21,000 characters (a description holds 50,000): the second goes in a run of its own.
  const [alpha, bravo] = ["Alpha ", "Bravo "].map((word) => word.repeat(3_500).trim());
  const large = JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Acme API", version: "1", description: `${alpha}\n\n${bravo}` },
    paths: { "/posts": { get: { tags: ["Posts"], summary: "List posts", responses: { 200: { description: "OK" } } } } },
  });
  await call(updateLanguages, as(), { languages: [{ code: "de" }] });
  // The first run: the first paragraph (a request of its own, it's that long) and the short blocks; the second, the other paragraph.
  model.reply(reply({ r0: "Alpha auf Deutsch" }), undefined, "Alpha Alpha");
  model.reply(reply({ r1: "Beiträge", r2: "Beiträge auflisten", r3: "In Ordnung" }), undefined, "List posts");
  model.reply(reply({ r0: "Bravo auf Deutsch" }), undefined, "Bravo Bravo");
  await call(createApiReference, as(), { name: "API", spec: large });
  await languageTranslationsDone();
  expect(model.requests).toHaveLength(3);
  expect(model.requests.filter((request) => request.user.includes("Bravo Bravo"))).toHaveLength(1);
  expect(model.requests.find((request) => request.user.includes("Bravo Bravo"))!.user).not.toContain("Alpha Alpha");
  expect((await german()).de).toEqual({
    source: expect.any(String),
    words: { [alpha!]: "Alpha auf Deutsch", [bravo!]: "Bravo auf Deutsch", Posts: "Beiträge", "List posts": "Beiträge auflisten", OK: "In Ordnung" },
  });
});

test("a language that's Manual for new pages starts no translating: its readers get the spec as written", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de", newPages: "manual" }] });
  await call(createApiReference, as(), { name: "API", spec: spec("List posts") });
  await languageTranslationsDone();
  expect(await queueStaleReferences()).toBe(0);
  await languageTranslationsDone();
  expect(model.requests).toHaveLength(0);
  expect(await german()).toEqual({});
});

test("a block with nothing to translate (code, an address) is its own translation, so its text counts as translated whole", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de" }] });
  model.reply(reply(GERMAN));
  await call(createApiReference, as(), { name: "API", spec: spec("List posts", "Manage posts.\n\n`GET /posts`") });
  await languageTranslationsDone();
  expect(model.requests[0]!.user).not.toContain("GET /posts");
  expect((await german()).de).toEqual({
    source: expect.any(String),
    words: { "Manage posts.": GERMAN.r0, "`GET /posts`": "`GET /posts`", Posts: GERMAN.r1, "List posts": GERMAN.r2, OK: GERMAN.r3 },
  });
});

test("a translation that changes a link's target (here a titled link's path) fails its check: the block waits", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de" }] });
  // The anchor kept; the titled link's path translated.
  const changed = 'Siehe [Seiten](#pages) und [Fehler](/docs/fehler "Mehr").';
  model.reply(reply({ ...GERMAN, r0: changed }));
  // Asked again with the reason, it changes it again; and so in the run after (the rest made, it goes at once).
  model.reply(reply({ r0: changed }));
  model.reply(reply({ r0: changed }));
  model.reply(reply({ r0: changed }));
  await call(createApiReference, as(), { name: "API", spec: spec("List posts", 'See [Pages](#pages) and [Errors](/docs/errors "More").') });
  await languageTranslationsDone();
  expect(model.requests[1]!.user).toContain("a link's target changed");
  expect((await german()).de).toEqual({
    source: null,
    words: { Posts: GERMAN.r1, "List posts": GERMAN.r2, OK: GERMAN.r3 },
    failed: { 'See [Pages](#pages) and [Errors](/docs/errors "More").': expect.any(Number) },
  });
});

test("a block that keeps failing never holds a large spec up: the next chunk is sent at once, the failed block after it", async () => {
  // Two paragraphs of 21,000 characters: the second needs a run of its own.
  const [alpha, bravo] = ["Alpha ", "Bravo "].map((word) => word.repeat(3_500).trim());
  const large = JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Acme API", version: "1", description: `${alpha}\n\n${bravo}` },
    paths: { "/posts": { get: { tags: ["Posts"], summary: "List posts", responses: { 200: { description: "OK" } } } } },
  });
  await call(updateLanguages, as(), { languages: [{ code: "de" }] });
  // Run 1: the first paragraph, and the short blocks, of which "List posts" (r2) fails, asked twice.
  model.reply(reply({ r0: "Alpha auf Deutsch" }), undefined, "Alpha Alpha");
  model.reply(reply({ r1: "Beiträge", r3: "In Ordnung" }), undefined, "List posts");
  model.reply(reply({}), undefined, "List posts");
  // Run 2, at once: the second paragraph, not the block that failed.
  model.reply(reply({ r0: "Bravo auf Deutsch" }), undefined, "Bravo Bravo");
  // Run 3, at once: the failed block again, which fails again (asked twice): now the backoff.
  model.reply(reply({}), undefined, "List posts");
  model.reply(reply({}), undefined, "List posts");
  await call(createApiReference, as(), { name: "API", spec: large });
  await languageTranslationsDone();
  const bravoRequest = model.requests.findIndex((request) => request.user.includes("Bravo Bravo"));
  expect(model.requests[bravoRequest]!.user).not.toContain("List posts");
  expect((await german()).de).toMatchObject({ source: null, words: { [alpha!]: "Alpha auf Deutsch", [bravo!]: "Bravo auf Deutsch", Posts: "Beiträge", OK: "In Ordnung" }, failed: { "List posts": expect.any(Number) } });
  const waited = await prisma.projectLanguage.findFirstOrThrow({ where: { projectId: project.id, code: "de" }, select: { referencesTries: true, referencesRetryAt: true } });
  expect(waited.referencesTries).toBe(1);
  expect(waited.referencesRetryAt!.getTime()).toBeGreaterThan(Date.now());
});

test("a run whose one long block fails still sends the next chunk at once: the backoff waits only for the failed block", async () => {
  // A description of one 45,000-character paragraph: a run of its own.
  const alpha = "Alpha ".repeat(7_500).trim();
  await call(updateLanguages, as(), { languages: [{ code: "de" }] });
  // Run 1: the paragraph fails (asked twice). Run 2, at once: the short blocks. Run 3, at once: the paragraph again, which
  // fails again: now the backoff.
  for (let i = 0; i < 4; i++) model.reply(reply({}), undefined, "Alpha Alpha");
  model.reply(reply({ r0: "Beiträge", r1: "Beiträge auflisten", r2: "In Ordnung" }), undefined, "List posts");
  await call(createApiReference, as(), { name: "API", spec: spec("List posts", alpha) });
  await languageTranslationsDone();
  expect((await german()).de).toMatchObject({ source: null, words: { Posts: "Beiträge", "List posts": "Beiträge auflisten", OK: "In Ordnung" }, failed: { [alpha]: expect.any(Number) } });
  const waited = await prisma.projectLanguage.findFirstOrThrow({ where: { projectId: project.id, code: "de" }, select: { referencesTries: true } });
  expect(waited.referencesTries).toBe(1);
});

test("a provider that doesn't answer backs the language off, blocks left unsent or not: it isn't asked again run after run", async () => {
  // One long paragraph first, then the short blocks; the provider fails the paragraph's request and its one retry.
  const alpha = "Alpha ".repeat(7_500).trim();
  await call(updateLanguages, as(), { languages: [{ code: "de" }] });
  model.fail(503);
  model.fail(503);
  await call(createApiReference, as(), { name: "API", spec: spec("List posts", alpha) });
  await languageTranslationsDone();
  // That run's two requests, and no run after it.
  expect(model.requests).toHaveLength(2);
  const waited = await prisma.projectLanguage.findFirstOrThrow({ where: { projectId: project.id, code: "de" }, select: { referencesTries: true, referencesRetryAt: true } });
  expect(waited.referencesTries).toBe(1);
  expect(waited.referencesRetryAt!.getTime()).toBeGreaterThan(Date.now());
});

test("a run that makes progress ends a run of failures: a later failure backs off from the first wait, not a longer one", async () => {
  const [alpha, bravo] = ["Alpha ", "Bravo "].map((word) => word.repeat(3_500).trim());
  const large = JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Acme API", version: "1", description: `${alpha}\n\n${bravo}` },
    paths: { "/posts": { get: { tags: ["Posts"], summary: "List posts", responses: { 200: { description: "OK" } } } } },
  });
  await call(updateLanguages, as(), { languages: [{ code: "de" }] });
  // Three failures in a row before.
  await prisma.projectLanguage.updateMany({ where: { projectId: project.id, code: "de" }, data: { referencesTries: 3 } });
  // Run 1 makes progress; run 2's provider fails (its request and the retry).
  model.reply(reply({ r0: "Alpha auf Deutsch" }), undefined, "Alpha Alpha");
  model.reply(reply({ r1: "Beiträge", r2: "Beiträge auflisten", r3: "In Ordnung" }), undefined, "List posts");
  model.fail(503);
  model.fail(503);
  await call(createApiReference, as(), { name: "API", spec: large });
  await languageTranslationsDone();
  const waited = await prisma.projectLanguage.findFirstOrThrow({ where: { projectId: project.id, code: "de" }, select: { referencesTries: true } });
  expect(waited.referencesTries).toBe(1);
});

test("a run that makes progress and then hits a provider error backs off from the first wait, not a longer one", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de" }] });
  // Three failures in a row before.
  await prisma.projectLanguage.updateMany({ where: { projectId: project.id, code: "de" }, data: { referencesTries: 3 } });
  // One run, two requests: the description's long paragraph comes back; the short blocks' request (and its retry) fails.
  const alpha = "Alpha ".repeat(1_500).trim();
  model.reply(reply({ r0: "Alpha auf Deutsch" }), undefined, "Alpha Alpha");
  model.fail(503);
  model.fail(503);
  await call(createApiReference, as(), { name: "API", spec: spec("List posts", alpha) });
  await languageTranslationsDone();
  expect((await german()).de!.words[alpha]).toBe("Alpha auf Deutsch");
  const waited = await prisma.projectLanguage.findFirstOrThrow({ where: { projectId: project.id, code: "de" }, select: { referencesTries: true } });
  expect(waited.referencesTries).toBe(1);
});

test("failed blocks are sent again least recently tried first: one that always fails never keeps another from being sent", async () => {
  // A 45,000-character paragraph (a run of its own) that always fails, and a short one that fails once.
  const alpha = "Alpha ".repeat(7_500).trim();
  model.otherwise(reply({}), "Alpha Alpha");
  await call(updateLanguages, as(), { languages: [{ code: "de" }] });
  // Run 1: the long paragraph fails. Run 2, at once: the short paragraph fails (asked twice), the rest are made. Run 3, at
  // once: only failed blocks left, the long one first (least recently tried); it fails: the backoff.
  model.reply(reply({ r1: "Beiträge", r2: "Beiträge auflisten", r3: "In Ordnung" }), undefined, "List posts");
  model.reply(reply({}), undefined, "Bravo here.");
  await call(createApiReference, as(), { name: "API", spec: spec("List posts", `${alpha}\n\nBravo here.`) });
  await languageTranslationsDone();
  // The long one tried last: its number is the higher.
  const { failed } = (await german()).de!;
  expect(Object.keys(failed!).sort()).toEqual(["Bravo here.", alpha].sort());
  expect(failed![alpha]!).toBeGreaterThan(failed!["Bravo here."]!);

  // Its wait over: the short one, now least recently tried, goes first and is made.
  model.reply(reply({ r0: "Bravo hier." }), undefined, "Bravo here.");
  await prisma.projectLanguage.updateMany({ where: { projectId: project.id }, data: { referencesRetryAt: new Date(0) } });
  expect(await queueStaleReferences()).toBe(1);
  await languageTranslationsDone();
  expect((await german()).de).toMatchObject({ words: { "Bravo here.": "Bravo hier." }, failed: { [alpha]: expect.any(Number) } });
  expect(Object.keys((await german()).de!.failed!)).toEqual([alpha]);
});

test("failed blocks are sent least recently tried first across references: an earlier reference's always-failing block starves no later one", async () => {
  // The first reference: a 45,000-character paragraph (a run of its own) that always fails. The second: a short one that
  // fails once. Both added before the language, so one job takes them together.
  const alpha = "Alpha ".repeat(7_500).trim();
  model.otherwise(reply({}), "Alpha Alpha");
  await call(createApiReference, as(), { name: "First", spec: spec("List posts", alpha) });
  await call(createApiReference, as(), { name: "Second", spec: spec("List posts", "Bravo here.") });
  // Run 1: the long paragraph fails. Run 2, at once: the short blocks, of which "Bravo here." fails (asked twice). Run 3, at
  // once: only failed blocks left, the long one first; it fails: the backoff.
  model.reply(reply({ r0: "Beiträge", r1: "Beiträge auflisten", r2: "In Ordnung" }), undefined, "List posts");
  model.reply(reply({}), undefined, "Bravo here.");
  await call(updateLanguages, as(), { languages: [{ code: "de" }] });
  await languageTranslationsDone();
  const of = async (slug: string) => ((await prisma.apiReference.findFirstOrThrow({ where: { projectId: project.id, slug } })).translations as ApiReferenceTranslations).de!;
  expect(Object.keys((await of("second")).failed!)).toEqual(["Bravo here."]);

  // Its wait over: the second reference's block, now least recently tried, goes before the first's and is made.
  model.reply(reply({ r0: "Bravo hier." }), undefined, "Bravo here.");
  await prisma.projectLanguage.updateMany({ where: { projectId: project.id }, data: { referencesRetryAt: new Date(0) } });
  expect(await queueStaleReferences()).toBe(1);
  await languageTranslationsDone();
  expect((await of("second")).words["Bravo here."]).toBe("Bravo hier.");
  expect((await of("second")).failed).toBeUndefined();
  expect(Object.keys((await of("first")).failed!)).toEqual([alpha]);
});

test("the 15-minute retry job queues API references' words whose wait is over", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de" }] });
  // The provider fails (the request and its retry): the language waits.
  model.fail(503);
  model.fail(503);
  await call(createApiReference, as(), { name: "API", spec: spec("List posts") });
  await languageTranslationsDone();
  expect(await german()).toMatchObject({ de: { source: null, words: {} } });
  await prisma.projectLanguage.updateMany({ where: { projectId: project.id }, data: { referencesRetryAt: new Date(0) } });
  model.reply(reply(GERMAN));
  await handlers.retryArticleTranslations({}, { info: () => {}, warn: () => {} });
  await languageTranslationsDone();
  expect((await german()).de).toMatchObject({ source: expect.any(String), words: { "Manage posts.": GERMAN.r0, OK: GERMAN.r3 } });
});

test("\"Our product is available in\" changing makes the references' words again at once", async () => {
  await add();
  model.reply(reply({ r0: "Beiträge (Produkt) verwalten.", r1: "Beiträge", r2: "Beiträge auflisten", r3: "In Ordnung" }));
  await call(updateLanguages, as(), { languages: [{ code: "de", productAvailable: true }] });
  await languageTranslationsDone();
  expect(model.requests).toHaveLength(2);
  expect((await german()).de).toEqual({
    source: expect.any(String),
    words: { "Manage posts.": "Beiträge (Produkt) verwalten.", Posts: GERMAN.r1, "List posts": GERMAN.r2, OK: GERMAN.r3 },
  });
});

test("a removed language's words go with it", async () => {
  await add();
  await call(updateLanguages, as(), { languages: [] });
  expect(await german()).toEqual({});
});
