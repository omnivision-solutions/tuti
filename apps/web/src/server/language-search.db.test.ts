import { type Doc, toChunks } from "@tuti/content";
import { prisma } from "@tuti/db";
import { embedTranslation } from "@tuti/jobs";
import { ANSWER_MIN_SIMILARITY, articleChunkText, toVectorLiteral } from "@tuti/shared";
import { type ModelFake, startModelFake } from "@tuti/testkit";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { WidgetDocs } from "@/components/widget-docs";
import { SIGNED_OUT } from "@/lib/read-access";
import { call } from "@/test/call";
import { actAs, createProject, signUp, type TestUser } from "@/test/helpers";
import { request } from "@/test/next-headers";

import { portalAddress } from "./custom-domains";
import { searchDocsAsTyped } from "@/test/docs-readers";
import { askDocs } from "@/test/ask-ai";
import { searchesLogged, searchForReader } from "./docs-search";
import { articleChanged, fillSourceHashes, purgeArticles, translationSource } from "@tuti/jobs";
import { answerQuestion, askDocs as askDocsOperation } from "./operations/docs-ask";
import { createArticle, deleteArticle, getArticle, listRevisions, publishArticle, restoreArticle, searchArticles, updateArticle } from "./operations/docs";
import { listVerifications } from "./operations/verify";
import { updateLanguages } from "./operations/languages";

/** Search and AI answers in the reader's language, citing its articles (docs/plan.md L10). */

let model: ModelFake;
beforeAll(async () => {
  model = await startModelFake();
});
afterAll(() => model.close());

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
const as = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const log = { info: () => {}, warn: () => {} };
/** A unit vector with exactly `similarity` to the question's (cosine). */
const along = (similarity: number) => [similarity, Math.sqrt(1 - similarity ** 2)];

/** A page's request at `language`'s address, as proxy.ts sends it on (null: the default language's). */
const at = (language: string | null) =>
  (request.headers = language ? { "x-tuti-language": language, "x-tuti-language-prefix": `/${language}`, "x-tuti-language-default": "en" } : { "x-tuti-language": "en", "x-tuti-language-default": "en" });

/**
 * A published article; with `german`, its German version (written by the team, so current; `stale`: one kept up to date
 * made from an older English; `kept`: one kept up to date made from the English as it is).
 */
async function article(title: string, body: string | { type: "doc"; content: unknown[] }, german?: { title: string; slug: string; body: string; description?: string; stale?: true; kept?: true }) {
  const { slug } = await call(createArticle, as(), typeof body === "string" ? { title, body } : { title, content: body });
  await call(publishArticle, as(), { slug });
  if (german) {
    const { id: articleId, sourceHash } = await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug } });
    const { id } = await prisma.articleTranslation.create({
      data: {
        articleId,
        projectId: project.id,
        language: "de",
        title: german.title,
        slug: german.slug,
        body: german.body,
        description: german.description,
        publishedAt: new Date(),
        ...(german.stale ? { automatic: true, sourceHash: "an older English" } : german.kept ? { automatic: true, sourceHash } : { automatic: false }),
      },
    });
    return { slug, versionId: id };
  }
  return { slug, versionId: null };
}

beforeEach(async () => {
  // The decision model says the sections found answer it (docs-ask.db.test.ts owns when it says they don't).
  model.otherwiseDecide({ answerable: 0.9 }, "");
  owner = await signUp("Owner");
  project = await createProject(owner);
  request.headers = {};
  await call(updateLanguages, as(), { languages: [{ code: "de", live: true, newPages: "manual" }] });
});
afterEach(() => {
  vi.unstubAllEnvs();
  model.requests.length = 0;
  model.done();
});

const search = (query: string) => searchForReader(project.id, project.slug, query, 10);

test("searching at a language's address: its translations, at their slug there and marked as in it; the articles not translated, in the team's", async () => {
  await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen." });
  await article("Setup", "Install the app.");
  at("de");
  expect(await search("Karte")).toEqual([{ slug: "abrechnung", title: "Abrechnung", snippet: "Mit Karte zahlen.", lang: "de" }]);
  expect(await search("install")).toEqual([{ slug: "setup", title: "Setup", snippet: "Install the app." }]);
  // A translated one its German doesn't match but its English does: listed as its German version (its title, its text's
  // start), at its German page and marked as in German.
  expect(await search("card")).toEqual([{ slug: "abrechnung", title: "Abrechnung", snippet: "Mit Karte zahlen.", lang: "de" }]);
  // One with a description there: that, rather than its text's start.
  await article("Invoices", "Invoices come by email.", { title: "Rechnungen", slug: "rechnungen", body: "Rechnungen kommen per Post.", description: "Wo Rechnungen ankommen." });
  expect(await search("email")).toEqual([{ slug: "rechnungen", title: "Rechnungen", snippet: "Wo Rechnungen ankommen.", lang: "de" }]);
  // At the default language's address: the team's words only.
  at(null);
  expect(await search("Karte")).toEqual([]);
  expect((await search("card")).map((result) => result.title)).toEqual(["Billing"]);
});

test("a version made from an older English is never searched: the article is found in the team's words instead", async () => {
  await article("Refunds", "Ask us for a refund.", { title: "Erstattung", slug: "erstattung", body: "Erstattung zu alten Preisen.", stale: true });
  at("de");
  expect(await search("Erstattung")).toEqual([]);
  expect(await search("refund")).toEqual([{ slug: "refunds", title: "Refunds", snippet: "Ask us for a refund." }]);
});

test("an AI answer at a language's address answers from the articles translated there, and its sources link to their pages there", async () => {
  for (const [name, value] of Object.entries(model.env)) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("TUTI_CONFIG", "");
  // Billing's English is the closest, but it has a German version: that's what's sent. Setup has none: its English is.
  model.embeddings.setVector("Wie zahle ich?", along(1));
  model.embeddings.setVector(articleChunkText("Billing", { heading: "", text: "Pay by card." }, []), along(0.95));
  model.embeddings.setVector(articleChunkText("Abrechnung", { heading: "", text: "Mit Karte zahlen." }, []), along(0.9));
  model.embeddings.setVector(articleChunkText("Setup", { heading: "", text: "Install the app." }, []), along(0.85));
  const billing = await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen." });
  await article("Setup", "Install the app.");
  await embedTranslation(billing.versionId!, log);
  model.reply(JSON.stringify({ answer: "Mit Karte.", sources: ["s1", "s2"] }));
  const answer = await answerQuestion(project.id, "asker", "Wie zahle ich?", "PORTAL", SIGNED_OUT, { language: { code: "de", prefix: "/de" } });
  const sent = JSON.stringify(model.requests.at(-1)!.messages);
  expect(sent).toContain("Mit Karte zahlen.");
  expect(sent).toContain("Install the app.");
  expect(sent).not.toContain("Pay by card.");
  const portal = await portalAddress(project.slug);
  // Each source in its own language: the translation's German (`de`), the article not translated the default's (none).
  expect(answer).toMatchObject({ status: "answered" });
  expect(answer.sources).toEqual([
    { slug: "abrechnung", title: "Abrechnung", url: `${portal}/de/help/abrechnung`, language: "de" },
    { slug: "setup", title: "Setup", url: `${portal}/de/help/setup` },
  ]);
});

test("the API's search (articles.search) with a `language`: its translations there, marked with it, and every result at its page there; without one, the default language's", async () => {
  await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen." });
  await article("Setup", "Install the app.");
  const portal = await portalAddress(project.slug);
  expect((await call(searchArticles, as(), { q: "Karte", language: "de" })).results).toEqual([
    { slug: "abrechnung", title: "Abrechnung", snippet: "Mit Karte zahlen.", url: `${portal}/de/help/abrechnung`, language: "de" },
  ]);
  // Found by its English though translated there: its own slug (no `language`), at its page there.
  expect((await call(searchArticles, as(), { q: "card", language: "de" })).results).toEqual([
    { slug: "billing", title: "Billing", snippet: "Pay by card.", url: `${portal}/de/help/billing` },
  ]);
  expect((await call(searchArticles, as(), { q: "install", language: "de" })).results).toEqual([
    { slug: "setup", title: "Setup", snippet: "Install the app.", url: `${portal}/de/help/setup` },
  ]);
  // The default language's, named or not.
  for (const language of ["en", undefined]) {
    expect((await call(searchArticles, as(), { q: "card", language })).results).toEqual([{ slug: "billing", title: "Billing", snippet: "Pay by card.", url: `${portal}/help/billing` }]);
  }
  // A language the portal doesn't serve.
  // Refused before it's searched: not counted in the team's insights either.
  await searchesLogged();
  const searches = async () => (await prisma.docsSearchDay.aggregate({ where: { projectId: project.id }, _sum: { searches: true } }))._sum.searches;
  const before = await searches();
  await expect(call(searchArticles, as(), { q: "card", language: "fr" })).rejects.toMatchObject({ status: 400, code: "invalid_input" });
  await searchesLogged();
  expect(await searches()).toBe(before);
});

test("the API's article (articles.get) with a `language`: its translation there, by its ID or any of its slugs; else the default language's, at its page there", async () => {
  const billing = await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen." });
  await article("Setup", "Install the app.");
  const outdated = await article("Export", "Export as CSV.", { title: "Export", slug: "exportieren", body: "Als CSV.", stale: true });
  const portal = await portalAddress(project.slug);
  const reader = { actor: { kind: "user" as const, userId: (await signUp("Reader")).id }, projectId: project.id };
  const { id } = await call(getArticle, reader, { slug: billing.slug });
  await prisma.articleOldSlug.create({ data: { projectId: project.id, articleId: (await prisma.article.findFirstOrThrow({ where: { publicId: id } })).id, language: "de", slug: "zahlung" } });
  // By its ID, its default-language slug, its German slug, or an old German one.
  for (const slug of [id, "billing", "abrechnung", "zahlung"]) {
    expect(await call(getArticle, reader, { slug, language: "de" })).toMatchObject({
      id,
      slug: "abrechnung",
      title: "Abrechnung",
      body: "Mit Karte zahlen.",
      url: `${portal}/de/help/abrechnung`,
      language: "de",
    });
  }
  // The team reads it in German, then changes it by the ID it came with (its German slug is no team operation's).
  const read = await call(getArticle, as(), { slug: "abrechnung", language: "de" });
  expect(read).toMatchObject({ id, slug: "abrechnung", language: "de" });
  expect(await call(updateArticle, as(), { slug: read.id, keywords: ["invoice"] })).toMatchObject({ id, slug: "billing", keywords: ["invoice"] });
  await expect(call(updateArticle, as(), { slug: read.slug, keywords: [] })).rejects.toMatchObject({ status: 404 });
  // Verify's by the ID too (deleting by it: at the end).
  expect(await call(listVerifications, as(), { slug: read.id })).toEqual({ verifications: [] });
  // Another live language's slug, in German: the German version, as /de/help/facturation goes to it.
  await call(updateLanguages, as(), { languages: [{ code: "de", live: true, newPages: "manual" }, { code: "fr", live: true, newPages: "manual" }] });
  const billingId = (await prisma.article.findFirstOrThrow({ where: { publicId: id } })).id;
  await prisma.articleTranslation.create({ data: { articleId: billingId, projectId: project.id, language: "fr", title: "Facturation", slug: "facturation", body: "Par carte.", publishedAt: new Date() } });
  expect(await call(getArticle, reader, { slug: "facturation", language: "de" })).toMatchObject({ id, slug: "abrechnung", language: "de" });
  // A slug that's another language's for one article and an old default-language one of another: the other language's,
  // as /de/help/invoices shows (the page reaches old default-language slugs last).
  await article("Invoices", "Where invoices are.");
  await call(updateArticle, as(), { slug: "invoices", newSlug: "invoice-list" });
  const setupId = (await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug: "setup" } })).id;
  await prisma.articleTranslation.create({ data: { articleId: setupId, projectId: project.id, language: "fr", title: "Factures", slug: "invoices", body: "Installer.", publishedAt: new Date() } });
  expect(await call(getArticle, reader, { slug: "invoices", language: "de" })).toMatchObject({ slug: "setup", url: `${portal}/de/help/setup` });
  // Without a language, the default language's: its old slug.
  expect(await call(getArticle, reader, { slug: "invoices" })).toMatchObject({ slug: "invoice-list" });
  // A version not named yet (its slug comes in a job of its own): at the default language's slug.
  await prisma.articleTranslation.update({ where: { articleId_language: { articleId: billingId, language: "de" } }, data: { slug: null } });
  expect(await call(getArticle, reader, { slug: "billing", language: "de" })).toMatchObject({ slug: "billing", title: "Abrechnung", url: `${portal}/de/help/billing`, language: "de" });
  // Not translated there, or only by a version made from an older English: the default language's, no `language`.
  for (const slug of ["setup", outdated.slug]) {
    const shown = await call(getArticle, reader, { slug, language: "de" });
    expect(shown).toMatchObject({ slug, url: `${portal}/de/help/${slug}` });
    expect(shown).not.toHaveProperty("language");
  }
  // Without one (or the default language), as before: a German slug isn't the default language's.
  for (const language of [undefined, "en"]) {
    expect(await call(getArticle, reader, { slug: "billing", language })).toMatchObject({ slug: "billing", title: "Billing", url: `${portal}/help/billing` });
  }
  await expect(call(getArticle, reader, { slug: "abrechnung" })).rejects.toMatchObject({ status: 404 });
  // A language the portal doesn't serve: refused.
  await expect(call(getArticle, reader, { slug: "billing", language: "es" })).rejects.toMatchObject({ status: 400, code: "invalid_input" });
  // A slug that's one article's in German and another's old default-language one: the German one's there, as its page
  // /de/help/status shows; the other's in the default language.
  await article("Status", "Where things stand.");
  await call(updateArticle, as(), { slug: "status", newSlug: "state" });
  await article("Health", "All systems go.", { title: "Status", slug: "status", body: "Alles läuft." });
  expect(await call(getArticle, reader, { slug: "status", language: "de" })).toMatchObject({ slug: "status", title: "Status", body: "Alles läuft.", language: "de" });
  expect(await call(getArticle, reader, { slug: "status" })).toMatchObject({ slug: "state", title: "Status", body: "Where things stand." });
  // For some readers only (its page shows them a lock): missing to the rest, never the other article the slug names.
  await prisma.article.updateMany({ where: { projectId: project.id, slug: "health" }, data: { access: "GROUPS", noAccess: "LOCK" } });
  await expect(call(getArticle, reader, { slug: "status", language: "de" })).rejects.toMatchObject({ status: 404 });
  // Hidden from the rest (its page passes over it to the next article the slug names, as if it weren't there): that one.
  await prisma.article.updateMany({ where: { projectId: project.id, slug: "health" }, data: { noAccess: "HIDE" } });
  expect(await call(getArticle, reader, { slug: "status", language: "de" })).toMatchObject({ slug: "state", body: "Where things stand." });
  await prisma.article.updateMany({ where: { projectId: project.id, slug: "health" }, data: { access: "INHERIT", noAccess: "INHERIT" } });
  // One without a page (hidden) is passed over for the next the slug names: the German one hidden, the other (not translated).
  await call(updateArticle, as(), { slug: "health", listing: "hidden" });
  const other = await call(getArticle, reader, { slug: "status", language: "de" });
  expect(other).toMatchObject({ slug: "state", body: "Where things stand.", url: `${portal}/de/help/state` });
  await call(updateArticle, as(), { slug: "state", listing: "hidden" });
  await expect(call(getArticle, reader, { slug: "status", language: "de" })).rejects.toMatchObject({ status: 404 });
  // Deleted by its ID: the answer names its slug, which restores it; so does its ID.
  const { deleted } = await call(deleteArticle, as(), { slug: id });
  expect(deleted).toBe("billing");
  await call(restoreArticle, as(), { slug: deleted });
  expect(await call(getArticle, as(), { slug: "billing" })).toMatchObject({ id });
  await call(deleteArticle, as(), { slug: id });
  expect(await call(restoreArticle, as(), { slug: id })).toMatchObject({ id, slug: "billing" });
  // Live, it isn't deleted: a version to restore is needed.
  await expect(call(restoreArticle, as(), { slug: id })).rejects.toMatchObject({ status: 400, code: "invalid_input" });
  // A version of a live article brought back by its ID, as articles.revisions lists them by it.
  const { revisions } = await call(listRevisions, as(), { slug: id });
  const first = revisions.at(-1)!;
  expect(await call(restoreArticle, as(), { slug: id, revision: first.id })).toMatchObject({ id, slug: "billing" });
  // A hidden article is missing to a reader in any language.
  await call(updateArticle, as(), { slug: "setup", listing: "hidden" });
  await expect(call(getArticle, reader, { slug: "setup", language: "de" })).rejects.toMatchObject({ status: 404 });
});

test("the API's answers (docs.ask) with a `language`: from the articles' translations there, citing their pages there", async () => {
  withAi();
  model.embeddings.setVector("Wie zahle ich?", along(1));
  model.embeddings.setVector(articleChunkText("Abrechnung", { heading: "", text: "Mit Karte zahlen." }, []), along(0.9));
  const billing = await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen." });
  await embedTranslation(billing.versionId!, log);
  model.reply(JSON.stringify({ answer: "Mit Karte.", sources: ["s1"] }));
  expect(await call(askDocsOperation, as(), { q: "Wie zahle ich?", language: "de" })).toMatchObject({
    status: "answered",
    sources: [{ slug: "abrechnung", title: "Abrechnung", url: `${await portalAddress(project.slug)}/de/help/abrechnung`, language: "de" }],
  });
  expect(JSON.stringify(model.requests.at(-1)!.messages)).toContain("Mit Karte zahlen.");
  // Refused before anything else: no question counted (in the hourly limits and the team's insights), the model not asked.
  const [questions, requests] = [await prisma.docsQuestion.count({ where: { projectId: project.id } }), model.requests.length];
  await expect(call(askDocsOperation, as(), { q: "Wie zahle ich?", language: "fr" })).rejects.toMatchObject({ status: 400, code: "invalid_input" });
  expect(await prisma.docsQuestion.count({ where: { projectId: project.id } })).toBe(questions);
  expect(model.requests.length).toBe(requests);
});

/** The model and embeddings fakes, for AI answers. */
function withAi() {
  for (const [name, value] of Object.entries(model.env)) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("TUTI_CONFIG", "");
}

test("a translated article whose German isn't embedded yet, or isn't close enough to the question, answers from its English, rather than not at all", async () => {
  withAi();
  model.embeddings.setVector("Wie zahle ich?", along(1));
  model.embeddings.setVector(articleChunkText("Billing", { heading: "", text: "Pay by card." }, []), along(0.95));
  await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen." });
  model.reply(JSON.stringify({ answer: "By card.", sources: ["s1"] }));
  const answer = await answerQuestion(project.id, "asker", "Wie zahle ich?", "PORTAL", SIGNED_OUT, { language: { code: "de", prefix: "/de" } });
  expect(JSON.stringify(model.requests.at(-1)!.messages)).toContain("Pay by card.");
  // Its page there is still the German one.
  expect(answer.sources).toEqual([{ slug: "billing", title: "Billing", url: `${await portalAddress(project.slug)}/de/help/billing` }]);
});

test("the answer on the docs' search results page (askDocs) at a language's address: its sources at their pages there", async () => {
  withAi();
  model.embeddings.setVector("Wie zahle ich?", along(1));
  model.embeddings.setVector(articleChunkText("Abrechnung", { heading: "", text: "Mit Karte zahlen." }, []), along(0.9));
  const billing = await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen." });
  await embedTranslation(billing.versionId!, log);
  model.reply(JSON.stringify({ answer: "Mit Karte.", sources: ["s1"] }));
  at("de");
  expect(await askDocs(project.slug, "Wie zahle ich?")).toMatchObject({
    status: "answered",
    sources: [{ slug: "abrechnung", title: "Abrechnung", url: `${await portalAddress(project.slug)}/de/help/abrechnung`, language: "de" }],
  });
});

test("asked at the address of a language that isn't live: answered from the English for readers; only the team's preview gets the German", async () => {
  withAi();
  model.embeddings.setVector("Wie zahle ich?", along(1));
  model.embeddings.setVector(articleChunkText("Billing", { heading: "", text: "Pay by card." }, []), along(0.9));
  model.embeddings.setVector(articleChunkText("Abrechnung", { heading: "", text: "Mit Karte zahlen." }, []), along(0.9));
  const billing = await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen." });
  await embedTranslation(billing.versionId!, log);
  await call(updateLanguages, as(), { languages: [{ code: "de", live: false, newPages: "manual" }] });
  at("de");
  // A reader, signed out: the page's language isn't one they may have, so the English answers.
  model.reply(JSON.stringify({ answer: "By card.", sources: ["s1"] }));
  expect(await askDocs(project.slug, "Wie zahle ich?")).toMatchObject({ status: "answered", sources: [{ slug: "billing", title: "Billing" }] });
  // The team, signed in to the app (previewing German): the German.
  actAs(owner);
  model.reply(JSON.stringify({ answer: "Mit Karte.", sources: ["s1"] }));
  expect(await askDocs(project.slug, "Wie zahle ich?")).toMatchObject({ status: "answered", sources: [{ slug: "abrechnung", language: "de" }] });
});

test("the English matching a question its German translation doesn't (not close enough): answered from the English", async () => {
  withAi();
  model.embeddings.setVector("How do I pay?", along(1));
  model.embeddings.setVector(articleChunkText("Billing", { heading: "", text: "Pay by card." }, []), along(0.9));
  // Below the cutoff, though close enough for the decision model to read: it never hides the close English.
  model.embeddings.setVector(articleChunkText("Abrechnung", { heading: "", text: "Mit Karte zahlen." }, []), along(ANSWER_MIN_SIMILARITY - 0.1));
  const billing = await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen." });
  await embedTranslation(billing.versionId!, log);
  model.reply(JSON.stringify({ answer: "By card.", sources: ["s1"] }));
  const answer = await answerQuestion(project.id, "asker", "How do I pay?", "PORTAL", SIGNED_OUT, { language: { code: "de", prefix: "/de" } });
  expect(answer).toMatchObject({ status: "answered", sources: [{ slug: "billing", title: "Billing" }] });
});

test("a translation below the cutoff, with its English further still, reaches the decision model and answers in the reader's language", async () => {
  withAi();
  model.embeddings.setVector("Wie zahle ich?", along(1));
  model.embeddings.setVector(articleChunkText("Billing", { heading: "", text: "Pay by card." }, []), along(0.1));
  model.embeddings.setVector(articleChunkText("Abrechnung", { heading: "", text: "Mit Karte zahlen." }, []), along(ANSWER_MIN_SIMILARITY - 0.1));
  const billing = await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen." });
  await embedTranslation(billing.versionId!, log);
  model.reply(JSON.stringify({ answer: "Mit Karte.", sources: ["s1"] }));
  const answer = await answerQuestion(project.id, "asker", "Wie zahle ich?", "PORTAL", SIGNED_OUT, { language: { code: "de", prefix: "/de" } });
  expect(answer).toMatchObject({ status: "answered", sources: [{ slug: "abrechnung", language: "de" }] });
  expect(model.decisions.at(-1)!.state).toMatchObject({ sections: [{ title: "Abrechnung" }] });
});

test("an article answering from a loose translation doesn't use up the English search's places: an untranslated one still gets in", async () => {
  withAi();
  model.embeddings.setVector("Wie zahle ich?", along(1));
  const loose = (similarity: number) => along(similarity);
  // Three articles with two English sections each, looser than their one German section: they answer in German.
  for (const n of [1, 2, 3]) {
    const doc = { type: "doc" as const, content: ["One", "Two"].flatMap((name) => [{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: name }] }, { type: "paragraph", content: [{ type: "text", text: `Step ${name}.` }] }]) };
    for (const name of ["One", "Two"]) model.embeddings.setVector(articleChunkText(`Paying ${n}`, { heading: name, text: `Step ${name}.` }, []), loose(ANSWER_MIN_SIMILARITY - 0.1));
    model.embeddings.setVector(articleChunkText(`Zahlen ${n}`, { heading: "", text: `Zahlen ${n}.` }, []), loose(ANSWER_MIN_SIMILARITY - 0.05));
    const { versionId } = await article(`Paying ${n}`, doc, { title: `Zahlen ${n}`, slug: `zahlen-${n}`, body: `Zahlen ${n}.` });
    await embedTranslation(versionId!, log);
  }
  // Untranslated, looser still: one English section.
  model.embeddings.setVector(articleChunkText("Invoices", { heading: "", text: "Invoices are emailed." }, []), loose(ANSWER_MIN_SIMILARITY - 0.15));
  await article("Invoices", "Invoices are emailed.");
  model.reply(JSON.stringify({ answer: "Per Karte.", sources: ["s1"] }));
  await answerQuestion(project.id, "asker", "Wie zahle ich?", "PORTAL", SIGNED_OUT, { language: { code: "de", prefix: "/de" } });
  const sent = JSON.parse(model.requests.at(-1)!.user.slice(model.requests.at(-1)!.user.indexOf("{"))) as { sections: { article: string }[] };
  expect(sent.sections.map((section) => section.article).sort()).toEqual(["Invoices", "Zahlen 1", "Zahlen 2", "Zahlen 3"]);
});

test("a version made from an older English never answers, even embedded: its English does", async () => {
  withAi();
  model.embeddings.setVector("Wie zahle ich?", along(1));
  model.embeddings.setVector(articleChunkText("Billing", { heading: "", text: "Pay by card." }, []), along(0.8));
  model.embeddings.setVector(articleChunkText("Abrechnung", { heading: "", text: "Zu alten Preisen zahlen." }, []), along(0.95));
  const billing = await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Zu alten Preisen zahlen.", stale: true });
  await embedTranslation(billing.versionId!, log);
  model.reply(JSON.stringify({ answer: "By card.", sources: ["s1"] }));
  await answerQuestion(project.id, "asker", "Wie zahle ich?", "PORTAL", SIGNED_OUT, { language: { code: "de", prefix: "/de" } });
  const sent = JSON.stringify(model.requests.at(-1)!.messages);
  expect(sent).toContain("Pay by card.");
  expect(sent).not.toContain("Zu alten Preisen");
});

test("a search at a language's address is counted once in the team's insights; the box's as-you-type search isn't counted", async () => {
  await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen." });
  at("de");
  await search("Karte");
  await searchDocsAsTyped(project.slug, "Karte");
  // Counted without being waited for by the search: every count written, then read.
  await searchesLogged();
  expect((await prisma.docsSearchDay.findMany({ where: { projectId: project.id } })).map(({ searches, failed }) => ({ searches, failed }))).toEqual([{ searches: 1, failed: 0 }]);
});

test("a version made from an older English with many close sections can't crowd out a current translation: it still answers", async () => {
  withAi();
  model.embeddings.setVector("Wie zahle ich?", along(1));
  // Refunds' outdated German: 13 sections, every one closer than Billing's German (more than the sections looked at).
  const parts = Array.from({ length: 13 }, (_, i) => [`Teil ${i + 1}`, `Alte Preise ${i + 1}.`]);
  const content: Doc = {
    type: "doc",
    content: parts.flatMap(([heading, text]) => [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: heading }] },
      { type: "paragraph", content: [{ type: "text", text }] },
    ]),
  };
  for (const chunk of toChunks(content)) {
    model.embeddings.setVector(articleChunkText("Erstattung", chunk, []), along(0.99));
  }
  const refunds = await article("Refunds", "Ask us for a refund.", { title: "Erstattung", slug: "erstattung", body: "Alte Preise.", stale: true });
  await prisma.articleTranslation.update({ where: { id: refunds.versionId! }, data: { content } });
  await embedTranslation(refunds.versionId!, log);
  expect(await prisma.articleTranslationChunk.count({ where: { translationId: refunds.versionId! } })).toBe(13);
  model.embeddings.setVector(articleChunkText("Abrechnung", { heading: "", text: "Mit Karte zahlen." }, []), along(0.9));
  const billing = await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen." });
  await embedTranslation(billing.versionId!, log);
  model.reply(JSON.stringify({ answer: "Mit Karte.", sources: ["s1"] }));
  await answerQuestion(project.id, "asker", "Wie zahle ich?", "PORTAL", SIGNED_OUT, { language: { code: "de", prefix: "/de" } });
  const sent = JSON.stringify(model.requests.at(-1)!.messages);
  expect(sent).toContain("Mit Karte zahlen.");
  expect(sent).not.toContain("Alte Preise");
});

test("however many outdated translations are closer than a current one kept up to date, the current one answers", async () => {
  withAi();
  model.embeddings.setVector("Wie zahle ich?", along(1));
  // More than the 48 translations an answer looked at (eight times its 6 sections): published articles with an outdated
  // German version each, its section closer than the current one's, written as the jobs leave them (a few rows each).
  const close = toVectorLiteral([...along(0.99), ...Array<number>(1534).fill(0)]);
  for (let i = 1; i <= 49; i++) {
    const old = await prisma.article.create({ data: { projectId: project.id, slug: `old-${i}`, title: `Old ${i}`, body: `Old prices ${i}.`, publishedAt: new Date() } });
    const version = await prisma.articleTranslation.create({
      data: { articleId: old.id, projectId: project.id, language: "de", title: `Alt ${i}`, slug: `alt-${i}`, body: `Alte Preise ${i}.`, publishedAt: new Date(), automatic: true, sourceHash: "an older English" },
    });
    await prisma.$executeRaw`
      INSERT INTO article_translation_chunk (id, "translationId", "articleId", "projectId", language, position, heading, text, model, "contentHash", embedding)
      VALUES (gen_random_uuid()::text, ${version.id}, ${old.id}, ${project.id}, 'de', 0, '', ${`Alte Preise ${i}.`}, 'fake', 'fake', ${close}::vector)`;
  }
  model.embeddings.setVector(articleChunkText("Abrechnung", { heading: "", text: "Mit Karte zahlen." }, []), along(0.9));
  const billing = await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen.", kept: true });
  await embedTranslation(billing.versionId!, log);
  model.reply(JSON.stringify({ answer: "Mit Karte.", sources: ["s1"] }));
  await answerQuestion(project.id, "asker", "Wie zahle ich?", "PORTAL", SIGNED_OUT, { language: { code: "de", prefix: "/de" } });
  const sent = JSON.stringify(model.requests.at(-1)!.messages);
  expect(sent).toContain("Mit Karte zahlen.");
  expect(sent).not.toContain("Alte Preise");
});

test("the search box as the reader types at a language's address: current translations (the team's, and ones kept up to date from the English as it is) at their slug there; one made from an older English by its English", async () => {
  await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen." });
  await article("Shipping", "We ship worldwide.", { title: "Versand", slug: "versand", body: "Versand mit Karte.", kept: true });
  await article("Refunds", "Ask us for a refund.", { title: "Erstattung", slug: "erstattung", body: "Erstattung zu alten Preisen.", stale: true });
  at("de");
  expect(await searchDocsAsTyped(project.slug, "Karte")).toEqual([
    { slug: "abrechnung", title: "Abrechnung", snippet: "Mit Karte zahlen.", lang: "de" },
    { slug: "versand", title: "Versand", snippet: "Versand mit Karte.", lang: "de" },
  ]);
  // Never its old text.
  expect(await searchDocsAsTyped(project.slug, "Erstattung")).toEqual([]);
  expect(await searchDocsAsTyped(project.slug, "refund")).toEqual([{ slug: "refunds", title: "Refunds", snippet: "Ask us for a refund." }]);
});

test("an article's English changed since its translation was made: the translation is out of search until it's made again", async () => {
  await article("Shipping", "We ship worldwide.", { title: "Versand", slug: "versand", body: "Versand mit Karte.", kept: true });
  at("de");
  expect((await search("Karte")).map((result) => result.slug)).toEqual(["versand"]);
  // As the previous release writes it during a deploy: the text alone (the hash cleared), never stored again by it.
  await prisma.$executeRaw`UPDATE article SET title = 'Shipping to Europe' WHERE "projectId" = ${project.id} AND slug = 'shipping'`;
  expect(await search("Karte")).toEqual([]);
  // The hourly catch-up stores the new text's hash: still not the translation's.
  await purgeArticles({}, log);
  const shipping = await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug: "shipping" } });
  expect(shipping.sourceHash).toBe(translationSource(shipping).hash);
  expect(await search("Karte")).toEqual([]);
});

/** `count` articles whose German, kept up to date, was made from an older English and says "Preise". */
async function outdated(count: number) {
  for (let i = 1; i <= count; i++) {
    await article(`Old ${i}`, `Old ${i}.`, { title: `Alt ${i}`, slug: `alt-${i}`, body: `Alte Preise ${i}.`, stale: true });
  }
}

test("outdated translations matching a search can't fill the translations looked at before a current one: it's still found", async () => {
  // More than twice the page's 10: the window was that.
  await outdated(21);
  await article("Payments", "How to pay.", { title: "Zahlung", slug: "zahlung", body: "Unsere Preise." });
  at("de");
  expect(await search("Preise")).toEqual([{ slug: "zahlung", title: "Zahlung", snippet: "Unsere Preise.", lang: "de" }]);
});

test("a translation whose English changes while a search runs, after it was found by it: left out, never shown at the English's slug as if current", async () => {
  await article("Shipping", "We ship worldwide.", { title: "Versand", slug: "versand", body: "Versand mit Karte.", kept: true });
  at("de");
  // Between finding it and looking up its slug there: an edit to its English (clearing the hash).
  const query = prisma.$queryRaw.bind(prisma);
  const spy = vi.spyOn(prisma, "$queryRaw").mockImplementation(((sql: TemplateStringsArray, ...values: unknown[]) => {
    const edited = Array.isArray(sql) && sql.join("").includes("AS there")
      ? prisma.$executeRaw`UPDATE article SET title = 'Shipping to Europe' WHERE "projectId" = ${project.id} AND slug = 'shipping'`
      : Promise.resolve(0);
    return edited.then(() => query(sql, ...values));
  }) as typeof prisma.$queryRaw);
  try {
    expect(await search("Karte")).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});

test("storing an article's hash failing holds up nothing else its job does: its sections are still embedded", async () => {
  withAi();
  const { slug } = await article("Shipping", "We ship worldwide.");
  const { id: articleId } = await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug } });
  await prisma.articleChunk.deleteMany({ where: { articleId } });
  // The hash's transaction, the job's first: as when the article's lock is waited on past its timeout.
  const spy = vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("Transaction already closed"));
  try {
    await articleChanged({ articleId }, log);
  } finally {
    spy.mockRestore();
  }
  expect(await prisma.articleChunk.count({ where: { articleId } })).toBeGreaterThan(0);
});

test("an article without its hash stored (as after the migration): its translation kept up to date is back once the hashes are filled, as the server does when it starts", async () => {
  await article("Shipping", "We ship worldwide.", { title: "Versand", slug: "versand", body: "Versand mit Karte.", kept: true });
  await prisma.$executeRaw`UPDATE article SET "sourceHash" = NULL WHERE "projectId" = ${project.id}`;
  at("de");
  expect(await search("Karte")).toEqual([]);
  await fillSourceHashes(log);
  expect((await search("Karte")).map((result) => result.slug)).toEqual(["versand"]);
});

test("however many outdated translations match a search, a current one kept up to date is found by its translation", async () => {
  // More than four times the page's 10: the window was that.
  await outdated(41);
  await article("Payments", "How to pay.", { title: "Zahlung", slug: "zahlung", body: "Unsere Preise.", kept: true });
  at("de");
  expect(await search("Preise")).toEqual([{ slug: "zahlung", title: "Zahlung", snippet: "Unsere Preise.", lang: "de" }]);
});

test("a translated article's English can't crowd an untranslated one out of an answer: it's left out before the sections are counted", async () => {
  withAi();
  model.embeddings.setVector("Wie zahle ich?", along(1));
  // Billing's English: 13 sections, every one closer than Setup's (more than the sections looked at); its German, one close.
  const content: Doc = {
    type: "doc",
    content: Array.from({ length: 13 }, (_, i) => [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: `Part ${i + 1}` }] },
      { type: "paragraph", content: [{ type: "text", text: `Paying ${i + 1}.` }] },
    ]).flat(),
  };
  for (const chunk of toChunks(content)) {
    model.embeddings.setVector(articleChunkText("Billing", chunk, []), along(0.99));
  }
  model.embeddings.setVector(articleChunkText("Abrechnung", { heading: "", text: "Mit Karte zahlen." }, []), along(0.9));
  model.embeddings.setVector(articleChunkText("Setup", { heading: "", text: "Install the app." }, []), along(0.85));
  const { slug } = await call(createArticle, as(), { title: "Billing", content });
  await call(publishArticle, as(), { slug });
  const { id: articleId } = await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug } });
  const { id: versionId } = await prisma.articleTranslation.create({
    data: { articleId, projectId: project.id, language: "de", title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen.", automatic: false, publishedAt: new Date() },
  });
  await embedTranslation(versionId, log);
  await article("Setup", "Install the app.");
  model.reply(JSON.stringify({ answer: "Mit Karte.", sources: ["s1"] }));
  await answerQuestion(project.id, "asker", "Wie zahle ich?", "PORTAL", SIGNED_OUT, { language: { code: "de", prefix: "/de" } });
  const sent = JSON.stringify(model.requests.at(-1)!.messages);
  expect(sent).toContain("Mit Karte zahlen.");
  expect(sent).toContain("Install the app.");
  expect(sent).not.toContain("Paying 1.");
});

test("at a language's address the query is embedded once per search, as the reader types, on the results page and for an answer", async () => {
  withAi();
  await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen." });
  at("de");
  const embedded = async (run: () => Promise<unknown>) => {
    const before = model.embeddings.received;
    await run();
    return model.embeddings.received - before;
  };
  expect(await embedded(() => searchDocsAsTyped(project.slug, "Karte"))).toBe(1);
  expect(await embedded(() => search("Karte"))).toBe(1);
  // (Nothing close enough: "I don't know", the model not asked.)
  expect(await embedded(() => answerQuestion(project.id, "asker", "Wie zahle ich mit Karte?", "PORTAL", SIGNED_OUT, { language: { code: "de", prefix: "/de" } }))).toBe(1);
});

test("an answer's source opened in the widget's panel by its slug in another language: the article, not \"Article not found\"", async () => {
  await article("Billing", "Pay by card.", { title: "Abrechnung", slug: "abrechnung", body: "Mit Karte zahlen." });
  // The widget's panel, at no language's address ("Ask a follow-up" hands it the answer with its sources).
  const widget = (await WidgetDocs({ projectSlug: project.slug, query: "", article: "abrechnung" })) as ReactElement<object>;
  const texts = (node: ReactNode): string[] =>
    Array.isArray(node)
      ? node.flatMap(texts)
      : typeof node === "string"
        ? [node]
        : isValidElement<{ children?: ReactNode; title?: string }>(node)
          ? [...(node.props.title ? [node.props.title] : []), ...texts(node.props.children)]
          : [];
  const shown = texts(await (widget.type as (props: object) => Promise<ReactNode>)(widget.props));
  expect(shown).toContain("Billing");
  expect(shown).not.toContain("Article not found");
});

