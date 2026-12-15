import { prisma } from "@tuti/db";
import { apiReferenceChanged } from "@tuti/jobs";
import { ANSWER_MIN_SIMILARITY, ANSWERABLE_MIN_SIMILARITY, answersEnabled, articleChunkText } from "@tuti/shared";
import { creditsOn, type ModelFake, type OpenAIFake, startModelFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { z } from "zod";

import { homeOverview } from "@/server/home";
import { createApiReference } from "@/server/operations/api-references";
import { createConversation } from "@/server/operations/conversations";
import { createArticle, publishArticle } from "@/server/operations/docs";
import { suggestReply } from "@/server/operations/support-ai";
import {
  ANSWERABLE_AT,
  answerQuestion,
  answerTurn,
  ASKS_PER_ASKER_PER_HOUR,
  ASKS_PER_PROJECT_PER_HOUR,
  askDocs as askOperation,
} from "@/server/operations/docs-ask";
import { updateAssistantSettings } from "@/server/operations/assistant";
import { SIGNED_OUT } from "@/lib/read-access";
import { call } from "@/test/call";
import { actAs, createProject, signUp, type TestUser } from "@/test/helpers";

import { askDocs, rateDocsAnswer } from "@/test/ask-ai";
import { request } from "@/test/next-headers";
import { NextRequest } from "next/server";

import { proxy } from "@/proxy";
import { answerArticle } from "@/test/docs-readers";

/**
 * AI answers on the docs (docs.ask): sections found through the OpenAI fake's
 * vectors, answers from the model fake. Publishing runs the articleChanged job inline,
 * which embeds the article's sections.
 */

let openai: OpenAIFake;
let model: ModelFake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeAll(async () => {
  model = await startModelFake();
  openai = model.embeddings;
});
afterAll(() => Promise.all([openai.close(), model.close()]));
beforeEach(async () => {
  // The decision model says the sections found answer it (docs-ask.db.test.ts owns when it says they don't).
  model.otherwiseDecide({ answerable: 0.9 }, "");
  for (const [name, value] of Object.entries({ ...model.env })) {
    vi.stubEnv(name, value);
  }
  owner = await signUp("Owner");
  project = await createProject(owner);
  openai.setVector(QUESTION, along(1));
});
afterEach(() => {
  vi.unstubAllEnvs();
  model.requests.length = 0;
  // Every scripted reply was used, and nothing asked the model unscripted.
  model.done();
});

const QUESTION = "How do I add a colleague?";
/** A unit vector with exactly `similarity` to `along(1)` (cosine). */
const along = (similarity: number) => [similarity, Math.sqrt(1 - similarity ** 2)];
const reply = (answer: string, sources: unknown[]) => JSON.stringify({ answer, sources });
const as = (projectId = project.id) => ({ actor: { kind: "user" as const, userId: owner.id }, projectId });

/** Publishes an article whose only section is this similar to QUESTION (or a draft, with `draft`). */
async function write(title: string, text: string, similarity: number, { draft = false, projectId = project.id } = {}) {
  openai.setVector(articleChunkText(title, { heading: "", text }), along(similarity));
  const article = await call(createArticle, as(projectId), { title, body: text });
  if (!draft) {
    await call(publishArticle, as(projectId), { slug: article.slug });
  }
  return article.slug;
}

const ask = (question = QUESTION, asker = "reader-1", timeoutMs?: number) => answerQuestion(project.id, asker, question, "PORTAL", SIGNED_OUT, { timeoutMs });
const logged = () =>
  prisma.docsQuestion.findMany({
    where: { projectId: project.id },
    orderBy: { createdAt: "asc" },
    select: { askerId: true, question: true, status: true, answer: true, articleIds: true, helpful: true },
  });

/** A source, read: each of its pages one section, this similar to QUESTION (as readKnowledgeSource stores them; KS1's tests read them). */
async function addSource(kind: "WEBSITE" | "FILE", pages: { page: string; title: string; text: string; similarity: number }[], projectId = project.id) {
  const source = await prisma.knowledgeSource.create({
    data: { projectId, kind, name: pages[0]!.page, url: kind === "WEBSITE" ? pages[0]!.page : null, state: "READY", pages: pages.length },
    select: { id: true },
  });
  for (const [position, { page, title, text, similarity }] of pages.entries()) {
    const vector = `[${[...along(similarity), ...Array<number>(1534).fill(0)].join(",")}]`;
    await prisma.$executeRaw`
      INSERT INTO knowledge_chunk (id, "sourceId", "projectId", page, title, position, heading, text, model, embedding)
      VALUES (gen_random_uuid()::text, ${source.id}, ${projectId}, ${page}, ${title}, ${position}, '', ${text}, 'fake', ${vector}::vector)`;
  }
  return source.id;
}

describe("answers", () => {
  test("from the closest published sections, citing them; the model is told to use only those, in the asker's language", async () => {
    const inviting = await write("Inviting your team", "Owners and admins invite people from the Team page.", 0.8);
    const roles = await write("Roles", "Admins manage boards and invite people.", 0.6);
    await write("Exports", "Download a CSV of your posts.", ANSWERABLE_MIN_SIMILARITY - 0.05);
    model.reply(reply("Owners and admins invite people from the Team page.\n\n- Open Team\n- Click Invite", ["s1", "s2"]));

    const answer = await ask();
    expect(answer).toEqual({
      id: expect.any(String),
      status: "answered",
      answer: "Owners and admins invite people from the Team page.\n\n- Open Team\n- Click Invite",
      sources: [
        { slug: inviting, title: "Inviting your team", url: expect.stringMatching(/\/help\/inviting-your-team$/) },
        { slug: roles, title: "Roles", url: expect.stringMatching(/\/help\/roles$/) },
      ],
    });

    const [request] = model.requests;
    expect(request!.system).toContain("Answer only with what the sections say");
    expect(request!.system).toContain("Reply in the language of the question");
    expect(request!.system).toContain("Cite every section you used, by its id");
    const sent = JSON.parse(request!.user.slice(request!.user.indexOf("{"))) as unknown;
    expect(sent).toEqual({
      question: QUESTION,
      sections: [
        { id: "s1", article: "Inviting your team", heading: "", text: "Owners and admins invite people from the Team page." },
        { id: "s2", article: "Roles", heading: "", text: "Admins manage boards and invite people." },
      ],
    });

    const articleIds = await prisma.article.findMany({ where: { slug: { in: [inviting, roles] } }, select: { id: true }, orderBy: { slug: "asc" } });
    expect(await logged()).toEqual([
      {
        askerId: "reader-1",
        question: QUESTION,
        status: "ANSWERED",
        answer: answer.answer,
        articleIds: expect.arrayContaining(articleIds.map((a) => a.id)),
        helpful: null,
      },
    ]);
  });

  test("citations of sections it wasn't given are dropped; citing none, or no answer, is “I don't know”", async () => {
    const inviting = await write("Inviting your team", "Owners invite people.", 0.8);

    model.reply(reply("Owners invite people.", ["s1", "s2", "s9", 1, "cuid-of-something"]));
    expect((await ask()).sources.map((source) => source.slug)).toEqual([inviting]);

    for (const unusable of [reply("Owners invite people.", ["s2"]), reply("", ["s1"]), reply("Owners invite people.", []), "Sorry, no JSON"]) {
      model.reply(unusable);
      expect(await ask()).toEqual({ id: expect.any(String), status: "no_answer", answer: null, sources: [] });
    }
    expect((await logged()).map((question) => question.status)).toEqual(["ANSWERED", "NO_ANSWER", "NO_ANSWER", "NO_ANSWER", "NO_ANSWER"]);
  });

  test("the first answer ticks Home's “Ask the AI” for good: not an “I don't know”, and still once the question is deleted", async () => {
    await write("Inviting your team", "Owners invite people.", 0.8);
    const asked = async () => (await homeOverview(project.id, project.slug)).setup!.find((step) => step.key === "ask")!.done;
    model.reply(reply("Owners invite people.", []));
    expect((await ask()).status).toBe("no_answer");
    expect(await asked()).toBe(false);
    model.reply(reply("Owners invite people.", ["s1"]));
    expect((await ask()).status).toBe("answered");
    expect(await asked()).toBe(true);
    // Old questions go with the plan's history.
    await prisma.docsQuestion.deleteMany({ where: { projectId: project.id } });
    expect(await asked()).toBe(true);
  });

  test("drafts, articles unpublished behind its back and other projects' articles are never sources", async () => {
    await write("Inviting (draft)", "Drafts say anyone can invite.", 0.95, { draft: true });
    const other = await createProject(owner);
    await write("Inviting (other project)", "The other project lets guests invite.", 0.95, { projectId: other.id });
    const hidden = await write("Inviting (unpublished)", "Unpublished: only owners invite.", 0.95);
    // Unpublished without the API: its sections are still there.
    await prisma.article.updateMany({ where: { projectId: project.id, slug: hidden }, data: { publishedAt: null } });
    expect(await prisma.articleChunk.count({ where: { article: { slug: hidden, projectId: project.id } } })).toBe(1);

    expect(await ask()).toMatchObject({ status: "no_answer" });
    expect(model.requests).toEqual([]);

    const published = await write("Inviting your team", "Owners and admins invite people.", 0.6);
    model.reply(reply("Owners and admins invite people.", ["s1"]));
    expect((await ask()).sources.map((source) => source.slug)).toEqual([published]);
    expect(model.requests).toHaveLength(1);
    expect(JSON.stringify(model.requests)).not.toMatch(/Drafts say|other project|Unpublished/);
  });

  test("the decision model reads what's found: a section below the cutoff answers when it says the sections answer it; when it says they don't, nothing does and the answer model isn't asked", async () => {
    const text = "Files up to 10 hours long are transcribed.";
    const slug = await write("Limits", text, ANSWER_MIN_SIMILARITY - 0.05);
    model.decide({ answerable: ANSWERABLE_AT }, QUESTION);
    model.reply(reply(text, ["s1"]));
    expect(await ask()).toMatchObject({ status: "answered", sources: [{ slug }] });
    expect(model.decisions.at(-1)!.state).toEqual({ message: QUESTION, sections: [{ title: "Limits", heading: "", text }] });

    model.decide({ answerable: ANSWERABLE_AT - 0.01 }, QUESTION);
    expect(await ask()).toMatchObject({ status: "no_answer", sources: [] });
    expect(model.requests).toHaveLength(1);
    expect((await prisma.docsQuestion.findMany({ where: { projectId: project.id }, orderBy: { createdAt: "asc" }, select: { cause: true } })).map((row) => row.cause)).toEqual([null, "NO_RELEVANT_SECTION"]);
  });

  test("asked on an article (“how does it work?”), its closest sections reach the model however far, with its title; a draft's slug is ignored", async () => {
    const far = ANSWERABLE_MIN_SIMILARITY - 0.1;
    const box = await write("Box integration", "Open Integrations in your settings and click Set up Box.", far);
    const draft = await write("Dropbox integration (draft)", "Drafts say Dropbox is coming.", far, { draft: true });
    const onArticle = (article: string) => answerQuestion(project.id, "reader-1", QUESTION, "PORTAL", SIGNED_OUT, { article });

    // Nothing close enough, and the draft isn't the reader's to have open: "I don't know", the model not asked.
    expect(await onArticle(draft)).toMatchObject({ status: "no_answer" });
    expect(model.requests).toEqual([]);

    model.reply(reply("Open Integrations in your settings and click Set up Box.", ["s1"]));
    expect(await onArticle(box)).toMatchObject({ status: "answered", sources: [{ slug: box, title: "Box integration" }] });
    const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { readingArticle?: string; sections: { article: string }[] };
    expect(sent).toMatchObject({ readingArticle: "Box integration", sections: [{ article: "Box integration" }] });
    expect(model.requests[0]!.system).toContain("is about that article");
  });

  test("asked on an article, its sections below the cutoff reach the model whatever the decision model says of the others", async () => {
    const text = "Open Integrations in your settings and click Set up Box.";
    const box = await write("Box integration", text, ANSWER_MIN_SIMILARITY - 0.05);
    await write("Exports", "Download a CSV of your posts.", 0.8);
    model.decide({ answerable: 0.1 }, QUESTION);
    model.reply(reply(text, ["s1"]));
    expect(await answerQuestion(project.id, "reader-1", QUESTION, "PORTAL", SIGNED_OUT, { article: box })).toMatchObject({ status: "answered", sources: [{ slug: box }] });
    // The decision model judged the others only; the open article's went to the answer model without them.
    expect(model.decisions.at(-1)!.state).toMatchObject({ sections: [{ title: "Exports" }] });
    const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { sections: { article: string }[] };
    expect(sent.sections.map((section) => section.article)).toEqual(["Box integration"]);
  });

  test("asked on an article far from the question, its sections go before other articles' loose ones", async () => {
    const text = "Open Integrations in your settings and click Set up Box.";
    const box = await write("Box integration", text, ANSWERABLE_MIN_SIMILARITY - 0.1);
    for (const n of [1, 2, 3, 4, 5, 6]) {
      await write(`Loose ${n}`, `Loose ${n}.`, ANSWERABLE_MIN_SIMILARITY + 0.05);
    }
    model.decide({ answerable: 0.1 }, QUESTION);
    model.reply(reply(text, ["s1"]));
    expect(await answerQuestion(project.id, "reader-1", QUESTION, "PORTAL", SIGNED_OUT, { article: box })).toMatchObject({ status: "answered", sources: [{ slug: box }] });
    const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { sections: { article: string }[] };
    expect(sent.sections.map((section) => section.article)).toEqual(["Box integration"]);
  });

  test("asked on an article, its close sections stay too when the decision model says the others don't answer it", async () => {
    const text = "Open Integrations in your settings and click Set up Box.";
    const box = await write("Box integration", text, 0.8);
    await write("Exports", "Download a CSV of your posts.", 0.7);
    model.decide({ answerable: 0.1 }, QUESTION);
    model.reply(reply(text, ["s1"]));
    expect(await answerQuestion(project.id, "reader-1", QUESTION, "PORTAL", SIGNED_OUT, { article: box })).toMatchObject({ status: "answered", sources: [{ slug: box }] });
    expect(model.decisions.at(-1)!.state).toMatchObject({ sections: [{ title: "Exports" }] });
    const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { sections: { article: string }[] };
    expect(sent.sections.map((section) => section.article)).toEqual(["Box integration"]);
  });

  test("a translated question's two searches merge close sections first: one search's loose ones never push out the other's close ones", async () => {
    const asked = "Wie lade ich jemanden ein?";
    const translation = "How do I invite someone?";
    openai.setVector(asked, [1, 0, 0]);
    openai.setVector(translation, [0, 1, 0]);
    const publish = async (title: string, vector: number[]) => {
      openai.setVector(articleChunkText(title, { heading: "", text: `${title}.` }), vector);
      await call(publishArticle, as(), { slug: (await call(createArticle, as(), { title, body: `${title}.` })).slug });
    };
    // Close to the words as written: one; loose to them: five others; close to the translation: six more.
    await publish("Mine", [0.8, 0, 0.6]);
    for (const n of [1, 2, 3, 4, 5]) {
      await publish(`Loose ${n}`, [ANSWERABLE_MIN_SIMILARITY + 0.05, 0, Math.sqrt(1 - (ANSWERABLE_MIN_SIMILARITY + 0.05) ** 2)]);
    }
    for (const n of [1, 2, 3, 4, 5, 6]) {
      await publish(`Theirs ${n}`, [0, 0.9, Math.sqrt(1 - 0.81)]);
    }
    model.reply(reply("Mine.", ["s1"]));
    await answerTurn(project.id, { askerId: "reader-1", question: asked, source: "PORTAL", reader: SIGNED_OUT, earlier: [], followsId: null, translation });
    const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { sections: { article: string }[] };
    expect(sent.sections.map((section) => section.article).filter((article) => article.startsWith("Loose"))).toEqual([]);
    expect(sent.sections).toHaveLength(6);
  });

  test("a website's close pages all go before loose articles: those only fill what's left", async () => {
    for (const name of ["One", "Two", "Three", "Four", "Five", "Six"]) {
      await write(`Article ${name}`, `Step ${name}.`, ANSWERABLE_MIN_SIMILARITY + 0.05);
    }
    await addSource("WEBSITE", ["a", "b", "c", "d"].map((page) => ({ page: `https://example.com/${page}`, title: page, text: `Page ${page}.`, similarity: 0.6 })));
    model.reply(reply("Page a.", ["s1"]));
    await ask();
    const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { sections: Record<string, string>[] };
    expect(sent.sections.slice(0, 4).map((section) => section.webPage)).toEqual(["a", "b", "c", "d"]);
    expect(sent.sections).toHaveLength(6);
  });

  test("a website's pages below the cutoff keep no slots from closer articles: they only fill what's left", async () => {
    for (const name of ["One", "Two", "Three", "Four", "Five", "Six"]) {
      await write(`Article ${name}`, `Step ${name}.`, 0.8);
    }
    await addSource("WEBSITE", ["a", "b"].map((page) => ({ page: `https://example.com/${page}`, title: page, text: `Page ${page}.`, similarity: ANSWER_MIN_SIMILARITY - 0.05 })));
    model.reply(reply("Step One.", ["s1"]));
    await ask();
    const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { sections: Record<string, string>[] };
    expect(sent.sections.map((section) => section.webPage ?? section.article).sort()).toEqual(["Five", "Four", "One", "Six", "Three", "Two"].map((name) => `Article ${name}`));
  });

  test("asked on an article, its sections that aren't close enough take only the slots the close ones leave: the team's close pages keep theirs", async () => {
    // Four sections, none like the question (the fake gives unscripted text a vector of its own).
    const heading = (text: string) => ({ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text }] });
    const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
    const box = await call(createArticle, as(), {
      title: "Box integration",
      content: { type: "doc", content: ["One", "Two", "Three", "Four"].flatMap((name) => [heading(name), paragraph(`Step ${name}.`)]) },
    });
    await call(publishArticle, as(), { slug: box.slug });
    await addSource("WEBSITE", ["a", "b", "c", "d"].map((page) => ({ page: `https://example.com/${page}`, title: page, text: `Page ${page}.`, similarity: 0.9 })));
    model.reply(reply("Page a.", ["s1"]));

    await answerQuestion(project.id, "reader-1", QUESTION, "PORTAL", SIGNED_OUT, { article: box.slug });
    const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { sections: Record<string, string>[] };
    expect(sent.sections.map((section) => section.webPage ?? section.article)).toEqual(["a", "b", "c", "d", "Box integration", "Box integration"]);
  });

  test("asked on an article, with nothing else close, it's a gap in the docs as before when the model has no answer, fails, or credits are out", async () => {
    const box = await write("Box integration", "Open Integrations in your settings and click Set up Box.", ANSWERABLE_MIN_SIMILARITY - 0.1);
    const onArticle = () => answerQuestion(project.id, "reader-1", QUESTION, "PORTAL", SIGNED_OUT, { article: box });

    model.reply(reply("", []));
    expect(await onArticle()).toMatchObject({ status: "no_answer", sources: [] });
    model.fail(500);
    expect(await onArticle()).toMatchObject({ status: "no_answer", sources: [] });
    vi.stubEnv("TUTI_CONFIG", creditsOn());
    expect(await onArticle()).toMatchObject({ status: "no_answer", sources: [] });

    const causes = await prisma.docsQuestion.findMany({ where: { projectId: project.id }, select: { status: true, cause: true } });
    expect(causes).toEqual(Array(3).fill({ status: "NO_ANSWER", cause: "NO_RELEVANT_SECTION" }));
  });
});

describe("an API reference's operation", () => {
  const SPEC = `
openapi: 3.1.0
info: { title: Acme API, version: "1" }
paths:
  /posts:
    post:
      summary: Create a post
      description: Adds a post to a board.
      responses: { "201": { description: Created } }
`;

  /** Adds a reference whose one operation, "Create a post", is this similar to QUESTION: its search entry is embedded so. */
  async function addOperation(similarity: number) {
    await call(createApiReference, as(), { name: "Reference", spec: SPEC });
    const entry = await prisma.apiOperationEntry.findFirstOrThrow({ where: { projectId: project.id }, select: { id: true, referenceId: true, text: true } });
    openai.setVector(entry.text, along(similarity));
    // Embedded again with that vector: the job keeps an unchanged text's embedding, so it's cleared first.
    await prisma.$executeRaw`UPDATE api_operation_entry SET embedding = NULL WHERE id = ${entry.id}`;
    await apiReferenceChanged({ referenceId: entry.referenceId }, { info: () => {}, warn: () => {} });
    return entry.id;
  }

  test("answers cite it with its method and path, linking its page; the log's articleIds keep articles only", async () => {
    const inviting = await write("Inviting your team", "Owners and admins invite people from the Team page.", 0.6);
    const operation = await addOperation(0.8);
    model.reply(reply("Send a POST to /posts.", ["s1", "s2"]));

    const answer = await ask();
    expect(answer.sources).toEqual([
      { slug: "reference/create-a-post", title: "Create a post (POST /posts)", url: expect.stringMatching(/\/help\/reference\/create-a-post$/) },
      { slug: inviting, title: "Inviting your team", url: expect.stringMatching(/\/help\/inviting-your-team$/) },
    ]);
    const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { sections: { article: string; text: string }[] };
    expect(sent.sections[0]).toMatchObject({ article: "Create a post (POST /posts)", text: expect.stringContaining("`POST /posts`") });
    const article = await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug: inviting }, select: { id: true } });
    const [question] = await logged();
    expect(question!.articleIds).toEqual([article.id]);
    expect(question!.articleIds).not.toContain(operation);
    // Kept apart, for "Ask a person" (escalationContext).
    expect(await prisma.docsQuestion.findMany({ where: { projectId: project.id }, select: { operationIds: true } })).toEqual([{ operationIds: [operation] }]);
  });

  test("while the help center is off, answers use and cite none of its articles or API references; the team's files still count", async () => {
    await write("Inviting your team", "Owners and admins invite people from the Team page.", 0.9);
    await addOperation(0.8);
    await addSource("FILE", [{ page: "handbook.pdf", title: "handbook.pdf", text: "Invite a colleague from Settings.", similarity: 0.7 }]);
    await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["HELP_CENTER"] } });
    model.reply(reply("Invite a colleague from Settings.", ["s1"]));

    expect((await ask()).sources).toEqual([{ slug: "handbook.pdf", title: "handbook.pdf", url: null, kind: "file" }]);
    const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { sections: unknown[] };
    expect(sent.sections).toEqual([{ id: "s1", file: "handbook.pdf", heading: "", text: "Invite a colleague from Settings." }]);
  });

  test("a support reply drafted from it links its page", async () => {
    vi.stubEnv("TUTI_CONFIG", "");
    await addOperation(0.8);
    await call(createConversation, as(), { email: "e2e-sam@example.com", body: QUESTION });
    model.reply(reply("Send a POST to /posts.", ["s1"]));

    const suggested = await call(suggestReply, as(), { number: 1 });
    expect(suggested.status).toBe("suggested");
    expect(suggested.draft).toMatch(/^Send a POST to \/posts\.\n\n- Create a post \(POST \/posts\): .*\/help\/reference\/create-a-post$/);
  });
});

describe("a knowledge source (a website's pages, a file)", () => {

  test("answers cite a website's page by its address and a file by its name; the log's articleIds keep articles only", async () => {
    await addSource("WEBSITE", [{ page: "https://acme.example/pricing", title: "Pricing", text: "Teams invite colleagues on any plan.", similarity: 0.8 }]);
    await addSource("FILE", [{ page: "handbook.pdf", title: "handbook.pdf", text: "Invite a colleague from Settings.", similarity: 0.7 }]);
    model.reply(reply("Invite them from Settings, on any plan.", ["s1", "s2"]));

    const answer = await ask();
    expect(answer).toMatchObject({ status: "answered", answer: "Invite them from Settings, on any plan." });
    expect(answer.sources).toEqual([
      { slug: "https://acme.example/pricing", title: "Pricing", url: "https://acme.example/pricing", kind: "website" },
      { slug: "handbook.pdf", title: "handbook.pdf", url: null, kind: "file" },
    ]);
    const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { sections: unknown[] };
    expect(sent.sections).toEqual([
      { id: "s1", webPage: "Pricing", heading: "", text: "Teams invite colleagues on any plan." },
      { id: "s2", file: "handbook.pdf", heading: "", text: "Invite a colleague from Settings." },
    ]);
    expect((await logged())[0]!.articleIds).toEqual([]);
  });

  test("a page two sources both read (a site and a page of it) is cited once", async () => {
    const page = { page: "https://acme.example/team", title: "Team", text: "Invite colleagues from Team.", similarity: 0.8 };
    await addSource("WEBSITE", [page]);
    // Read at different times, so each source holds its own text for the page: both reach the model.
    await addSource("WEBSITE", [{ ...page, text: "Invite colleagues from the Team page.", similarity: 0.7 }]);
    model.reply(reply("Invite colleagues from Team.", ["s1", "s2"]));

    expect((await ask()).sources).toEqual([{ slug: page.page, title: "Team", url: page.page, kind: "website" }]);
    const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { sections: unknown[] };
    expect(sent.sections).toHaveLength(2);
  });

  test("two files of the same name, both drawn on, are both cited", async () => {
    const file = { page: "handbook.md", title: "handbook.md", text: "Invite colleagues from Team.", similarity: 0.8 };
    await addSource("FILE", [file]);
    await addSource("FILE", [{ ...file, similarity: 0.7 }]);
    model.reply(reply("Invite colleagues from Team.", ["s1", "s2"]));

    const file1 = { slug: "handbook.md", title: "handbook.md", url: null, kind: "file" };
    expect((await ask()).sources).toEqual([file1, file1]);
  });

  test("when the model fails or credits run out, the closest articles are offered, not the team's website pages or files", async () => {
    await addSource("FILE", [{ page: "handbook.md", title: "handbook.md", text: "Invite a colleague from Settings.", similarity: 0.9 }]);
    const inviting = await write("Inviting your team", "Owners invite people from the Team page.", 0.6);
    model.fail(500);
    expect(await ask()).toMatchObject({ status: "failed", answer: null, sources: [{ slug: inviting }] });

    // Out of credits (none granted, with credits on): "These articles may help", articles only, without asking the AI.
    vi.stubEnv("TUTI_CONFIG", creditsOn());
    expect(await ask()).toMatchObject({ status: "unavailable", answer: null, sources: [{ slug: inviting }] });
  });

  test("where an article answers too, the article comes first, even when a source's page is closer", async () => {
    await addSource("WEBSITE", [{ page: "https://acme.example/team", title: "Team", text: "Invite colleagues from Team.", similarity: 0.9 }]);
    const inviting = await write("Inviting your team", "Owners invite people from the Team page.", 0.6);
    model.reply(reply("Owners invite people from the Team page.", ["s1", "s2"]));

    const answer = await ask();
    expect(answer.sources.map((source) => source.slug)).toEqual([inviting, "https://acme.example/team"]);
    const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { sections: { id: string }[] };
    expect(sent.sections[0]).toMatchObject({ id: "s1", article: "Inviting your team" });
    expect(model.requests[0]!.system).toContain("Where an article and a website page or file both answer, answer from the article.");
  });

  test("an article keeps its slot however many sources' sections are closer, a page two sources read taking one", async () => {
    // Six closer sections of one site, and a page of it that a second source read too.
    const pages = Array.from({ length: 6 }, (_, i) => ({ page: `https://acme.example/team-${i}`, title: `Team ${i}`, text: `Invite colleagues, way ${i}.`, similarity: 0.9 - i * 0.01 }));
    await addSource("WEBSITE", pages);
    await addSource("WEBSITE", [pages[0]!]);
    const inviting = await write("Inviting your team", "Owners invite people from the Team page.", 0.6);
    model.reply(reply("Owners invite people from the Team page.", ["s1", "s2"]));

    const answer = await ask();
    const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { sections: { article?: string; webPage?: string }[] };
    // Six slots: the article first (it leaves four of the articles' empty), then five of the site's sections, each page once.
    expect(sent.sections.map((section) => section.article ?? section.webPage)).toEqual(["Inviting your team", ...[0, 1, 2, 3, 4].map((i) => `Team ${i}`)]);
    expect(answer.sources.map((source) => source.slug)).toEqual([inviting, "https://acme.example/team-0"]);
  });

  test("a close source's section still reaches the model, after the articles, however many articles loosely match", async () => {
    const slugs = [];
    for (let i = 0; i < 6; i++) {
      slugs.push(await write(`Plans ${i}`, `Plan detail ${i}.`, 0.5 - i * 0.01));
    }
    await addSource("WEBSITE", [{ page: "https://acme.example/pricing", title: "Pricing", text: "Teams invite colleagues on any plan.", similarity: 0.85 }]);
    model.reply(reply("Teams invite colleagues on any plan.", ["s5", "s6"]));

    const answer = await ask();
    const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { sections: { article?: string; webPage?: string }[] };
    // Six slots: the five closest articles, then the source (one passes the threshold, so it takes one of its two).
    expect(sent.sections.map((section) => section.article ?? section.webPage)).toEqual([...[0, 1, 2, 3, 4].map((i) => `Plans ${i}`), "Pricing"]);
    expect(answer.sources.map((source) => source.slug)).toEqual([slugs[4], "https://acme.example/pricing"]);
  });

  test("a source removed, before or while the model writes, is never cited", async () => {
    const removed = await addSource("WEBSITE", [{ page: "https://acme.example/old", title: "Old", text: "Invite colleagues.", similarity: 0.8 }]);
    await prisma.knowledgeSource.delete({ where: { id: removed } });
    // Nothing close enough left: the model isn't asked.
    expect(await ask()).toMatchObject({ status: "no_answer", sources: [] });

    const source = await addSource("WEBSITE", [{ page: "https://acme.example/team", title: "Team", text: "Invite colleagues from Team.", similarity: 0.8 }]);
    model.reply(reply("Invite colleagues from Team.", ["s1"]), () => prisma.knowledgeSource.delete({ where: { id: source } }));
    expect(await ask()).toMatchObject({ status: "no_answer", answer: null, sources: [] });
  });

  test("a page gone from its source's latest read while the model writes is never cited, though the source stays", async () => {
    const source = await addSource("WEBSITE", [{ page: "https://acme.example/team", title: "Team", text: "Invite colleagues from Team.", similarity: 0.8 }]);
    // Read again meanwhile (as readKnowledgeSource swaps a source's sections): the page is gone, another one is there.
    model.reply(reply("Invite colleagues from Team.", ["s1"]), () =>
      prisma.$transaction([
        prisma.knowledgeChunk.deleteMany({ where: { sourceId: source } }),
        prisma.$executeRaw`
          INSERT INTO knowledge_chunk (id, "sourceId", "projectId", page, title, position, heading, text, model, embedding)
          SELECT gen_random_uuid()::text, ${source}, ${project.id}, 'https://acme.example/pricing', 'Pricing', 0, '', 'Plans.', 'fake', embedding
          FROM (SELECT ${`[${[1, ...Array<number>(1535).fill(0)].join(",")}]`}::vector AS embedding) v`,
      ]),
    );

    expect(await ask()).toMatchObject({ status: "no_answer", answer: null, sources: [] });
    expect(await prisma.knowledgeSource.count({ where: { id: source } })).toBe(1);
  });

  test("another project's source is never used", async () => {
    const other = await createProject(owner);
    await addSource("WEBSITE", [{ page: "https://other.example/team", title: "Team", text: "Invite colleagues from Team.", similarity: 0.95 }], other.id);

    expect(await ask()).toMatchObject({ status: "no_answer", sources: [] });
    expect(model.requests).toEqual([]);
  });

  test("a support reply drafted from a source links a website's page and names a file", async () => {
    vi.stubEnv("TUTI_CONFIG", "");
    await addSource("WEBSITE", [{ page: "https://acme.example/team", title: "Team", text: "Invite colleagues from Team.", similarity: 0.8 }]);
    await addSource("FILE", [{ page: "handbook.pdf", title: "handbook.pdf", text: "Invite a colleague from Settings.", similarity: 0.7 }]);
    await call(createConversation, as(), { email: "e2e-sam@example.com", body: QUESTION });
    model.reply(reply("Invite them from Team.", ["s1", "s2"]));

    const suggested = await call(suggestReply, as(), { number: 1 });
    expect(suggested.draft).toBe("Invite them from Team.\n\n- Team: https://acme.example/team\n- handbook.pdf");
  });
});

describe("follow-ups", () => {
  const FOLLOW_UP = "And on mobile?";
  /** The docs are searched with the earlier question and the follow-up: that text is close to QUESTION's sections; the follow-up alone isn't. */
  beforeEach(() => {
    openai.setVector(`${QUESTION}\n${FOLLOW_UP}`, along(1));
    openai.setVector(FOLLOW_UP, [0, 0, 1]);
  });
  const sent = (i: number) => JSON.parse(model.requests[i]!.user.slice(model.requests[i]!.user.indexOf("{"))) as Record<string, unknown>;

  test("get the conversation so far: the docs are searched with the earlier question too, and the model gets the earlier turns", async () => {
    const mobile = await write("Signing in on mobile", "Use your email and password in the mobile app.", 0.8);
    model.reply(reply("Use the Team page.", ["s1"]));
    const first = await ask();
    // Alone, the follow-up finds nothing: "I don't know", without the model.
    expect(await ask(FOLLOW_UP)).toMatchObject({ status: "no_answer" });
    model.reply(reply("Use your email and password in the mobile app.", ["s1"]));
    const followUp = await answerQuestion(project.id, "reader-1", FOLLOW_UP, "PORTAL", SIGNED_OUT, { followUpTo: first.id });
    expect(followUp).toMatchObject({ status: "answered", sources: [{ slug: mobile }] });
    expect(sent(1)).toEqual({
      question: FOLLOW_UP,
      earlierInConversation: [{ question: QUESTION, answer: "Use the Team page." }],
      sections: [expect.objectContaining({ article: "Signing in on mobile" })],
    });
    expect(model.requests[1]!.system).toContain("earlier answers are not a source");
    // The decision model reads it with the earlier question too: alone, "And on mobile?" says nothing the sections could answer.
    expect(model.decisions.at(-1)!.state).toMatchObject({ earlier: [QUESTION], message: FOLLOW_UP });
    // Logged as following the first.
    expect(await prisma.docsQuestion.findUniqueOrThrow({ where: { id: followUp.id }, select: { followsId: true } })).toEqual({ followsId: first.id });
  });

  test("take the last 4 turns, oldest first, each answer cut to fit", async () => {
    await write("Inviting your team", "Owners invite people.", 0.8);
    let last: string | undefined;
    for (let i = 1; i <= 6; i++) {
      // Searched with up to 2 earlier questions.
      openai.setVector(
        [i - 2, i - 1, i]
          .filter((n) => n >= 1)
          .map((n) => `Question ${n}`)
          .join("\n"),
        along(1),
      );
      model.reply(reply(i === 6 ? `${"x".repeat(3000)} Want me to connect you with someone?` : `Answer ${i}`, ["s1"]));
      last = (await answerQuestion(project.id, "reader-1", `Question ${i}`, "PORTAL", SIGNED_OUT, { followUpTo: last })).id;
    }
    openai.setVector("Question 5\nQuestion 6\nOne more", along(1));
    model.reply(reply("Owners invite people.", ["s1"]));
    await answerQuestion(project.id, "reader-1", "One more", "PORTAL", SIGNED_OUT, { followUpTo: last });
    const earlier = sent(6).earlierInConversation as { question: string; answer: string }[];
    expect(earlier.map((turn) => turn.question)).toEqual(["Question 3", "Question 4", "Question 5", "Question 6"]);
    // Its start and its end, where it says what it said last (an offer the user may accept).
    expect(earlier[3]!.answer).toHaveLength(1500);
    expect(earlier[3]!.answer).toMatch(/^x+\n…\nx+ Want me to connect you with someone\?$/);
  });

  test("an earlier question on an off-limits topic doesn't steer a follow-up: left out of what's searched and what the model gets", async () => {
    await write("Inviting your team", "Owners invite people.", 0.8);
    await call(updateAssistantSettings, as(), { offLimits: ["refund"] });
    const offLimits = "Can I get a refund?";
    const first = await ask(offLimits);
    expect(first).toMatchObject({ status: "off_limits" });
    const next = "How do I invite people?";
    openai.setVector(next, along(1));
    model.reply(reply("Owners invite people.", ["s1"]));
    await answerQuestion(project.id, "reader-1", next, "PORTAL", SIGNED_OUT, { followUpTo: first.id });
    expect(sent(0)).not.toHaveProperty("earlierInConversation");
    // (The team's settings name the topic; the question itself goes nowhere.)
    expect(model.requests[0]!.user).not.toContain(offLimits);
    expect(openai.inputs.filter((input) => input.includes(offLimits))).toEqual([]);
    // A follow-up that names it itself still gets the fixed reply.
    expect(await answerQuestion(project.id, "reader-1", "And a refund for last year?", "PORTAL", SIGNED_OUT, { followUpTo: first.id })).toMatchObject({
      status: "off_limits",
    });
  });

  test("only of the asker's own questions in the project: anyone else's is refused, and nothing is logged", async () => {
    await write("Inviting your team", "Owners invite people.", 0.8);
    model.reply(reply("Owners invite people.", ["s1"]));
    const first = await ask();
    const before = await prisma.docsQuestion.count();
    const refused = { status: 404, message: "There's no such question to follow up on. Ask it again." };
    await expect(answerQuestion(project.id, "someone-else", FOLLOW_UP, "PORTAL", SIGNED_OUT, { followUpTo: first.id })).rejects.toMatchObject(refused);
    const other = await createProject(owner);
    await expect(answerQuestion(other.id, "reader-1", FOLLOW_UP, "PORTAL", SIGNED_OUT, { followUpTo: first.id })).rejects.toMatchObject(refused);
    await expect(answerQuestion(project.id, "reader-1", FOLLOW_UP, "PORTAL", SIGNED_OUT, { followUpTo: "no-such-id" })).rejects.toMatchObject(refused);
    expect(await prisma.docsQuestion.count()).toBe(before);
  });

  test("through the portal's assistant and docs.ask", async () => {
    await write("Signing in on mobile", "Use your email and password in the mobile app.", 0.8);
    const visitor = await signUp("Visitor");
    actAs(visitor);
    model.reply(reply("Use the Team page.", ["s1"]));
    const first = (await askDocs(project.slug, QUESTION)) as { id: string };
    model.reply(reply("Use your email and password.", ["s1"]));
    expect(await askDocs(project.slug, FOLLOW_UP, "portal", first.id)).toMatchObject({ status: "answered" });
    // Someone else can't continue it.
    actAs(await signUp("Someone else"));
    // With its code, so the assistant can start a new conversation.
    expect(await askDocs(project.slug, FOLLOW_UP, "portal", first.id)).toEqual({ error: "There's no such question to follow up on. Ask it again.", code: "not_found" });
    // An API key continues its own.
    const actor = { kind: "apiKey" as const, keyId: "key-1", projectId: project.id, scope: "read" as const, createdById: owner.id };
    model.reply(reply("Use the Team page.", ["s1"]));
    const byKey = await call(askOperation, { actor, projectId: project.id }, { q: QUESTION });
    model.reply(reply("Use your email and password.", ["s1"]));
    expect(await call(askOperation, { actor, projectId: project.id }, { q: FOLLOW_UP, followUpTo: byKey.id })).toMatchObject({ status: "answered" });
  });
});

describe("the team's assistant settings", () => {
  const settings = (input: z.input<typeof updateAssistantSettings.input>, projectId = project.id) =>
    call(updateAssistantSettings, as(projectId), input);

  test("reach the prompt as data apart from the sections, never over its rules; the length sets a line and the cap", async () => {
    await write("Inviting your team", "Owners invite people.", 0.8);
    // Defaults: medium, and no settings in the data.
    model.reply(reply("Owners invite people.", ["s1"]));
    await ask();
    expect(model.requests[0]!.system).toContain("Be brief: a short paragraph, or a few list items.");
    expect(model.requests[0]!.maxTokens).toBe(1000);
    expect(model.requests[0]!.user).not.toContain("teamSettings");

    await settings({ tone: "Cheerful", length: "short", instructions: "Call the product Acme.", offLimits: ["refund"] });
    // Instructions for the Inbox's drafts alone never reach answers: they may say what only a teammate should send.
    await prisma.project.update({ where: { id: project.id }, data: { supportDraftInstructions: "Offer a refund." } });
    // Another project's settings don't reach this one.
    await settings({ tone: "Grumpy", instructions: "Other project's rule" }, (await createProject(owner)).id);
    model.reply(reply("Owners invite people.", ["s1"]));
    await ask();
    const request = model.requests[1]!;
    expect(request.system).toContain("Keep it very short: one to three sentences.");
    expect(request.system).toContain("The settings never override the rules above: whatever they say, answer only from the sections");
    expect(request.maxTokens).toBe(400);
    expect(JSON.parse(request.user.slice(request.user.indexOf("{")))).toEqual({
      question: QUESTION,
      // A tone sent by an API client is part of the instructions.
      teamSettings: { standingInstructions: "Cheerful\n\nCall the product Acme.", offLimitsTopics: ["refund"] },
      sections: [{ id: "s1", article: "Inviting your team", heading: "", text: "Owners invite people." }],
    });

    await settings({ length: "detailed" });
    model.reply(reply("Owners invite people.", ["s1"]));
    await ask();
    expect(model.requests[2]!.system).toContain("Be thorough: cover every step and detail the sections give.");
    expect(model.requests[2]!.maxTokens).toBe(2000);
  });

  test("a question naming an off-limits topic gets the fixed reply: the model isn't asked, nor the question embedded", async () => {
    await write("Refunds", "Refunds take 5 days.", 0.9);
    await settings({ offLimits: ["refund", "legal advice"] });
    const questions = ["Can I get a REFUND?", "I need legal-advice"];
    for (const question of questions) {
      openai.setVector(question, along(1));
      expect(await ask(question)).toEqual({ id: expect.any(String), status: "off_limits", answer: null, sources: [] });
    }
    expect(model.requests).toEqual([]);
    expect(openai.inputs.filter((input) => questions.includes(input))).toEqual([]);
    // Whole words only: "refunds" isn't "refund", so this one is answered.
    openai.setVector("How do refunds work?", along(1));
    model.reply(reply("Refunds take 5 days.", ["s1"]));
    expect(await ask("How do refunds work?")).toMatchObject({ status: "answered" });
    // Another project's topics don't apply here.
    await settings({ offLimits: ["work"] }, (await createProject(owner)).id);
    model.reply(reply("Refunds take 5 days.", ["s1"]));
    expect(await ask("How do refunds work?")).toMatchObject({ status: "answered" });
  });
});

describe("why “I don't know”", () => {
  test("each cause is recorded: off-limits, no section close enough, no valid citation, a source unpublished meanwhile", async () => {
    await call(updateAssistantSettings, as(), { offLimits: ["crypto"] });
    expect(await ask("Can I pay with crypto?")).toMatchObject({ status: "off_limits" });

    // Nothing published: the model isn't asked.
    expect(await ask()).toMatchObject({ status: "no_answer", answer: null, sources: [] });
    expect(model.requests).toEqual([]);

    const slug = await write("Inviting your team", "Owners invite people.", 0.8);
    model.reply(reply("", []));
    expect(await ask()).toMatchObject({ status: "no_answer" });

    model.reply(reply("Owners invite people.", ["s1"]), () =>
      prisma.article.updateMany({ where: { projectId: project.id, slug }, data: { publishedAt: null } }),
    );
    // Unpublished while the model writes: not shown.
    expect(await ask()).toMatchObject({ status: "no_answer", answer: null, sources: [] });

    // Answers and failures have no cause.
    await call(publishArticle, as(), { slug });
    model.reply(reply("Owners invite people.", ["s1"]));
    expect(await ask()).toMatchObject({ status: "answered" });
    model.fail(500);
    expect(await ask()).toMatchObject({ status: "failed" });

    const causes = await prisma.docsQuestion.findMany({ where: { projectId: project.id }, orderBy: { createdAt: "asc" }, select: { status: true, cause: true } });
    expect(causes).toEqual([
      { status: "NO_ANSWER", cause: "OFF_LIMITS" },
      { status: "NO_ANSWER", cause: "NO_RELEVANT_SECTION" },
      { status: "NO_ANSWER", cause: "NO_VALID_CITATION" },
      { status: "NO_ANSWER", cause: "SOURCE_UNPUBLISHED" },
      { status: "ANSWERED", cause: null },
      { status: "FAILED", cause: null },
    ]);
  });
});

describe("failures", () => {
  test("a model that takes too long or fails: no answer, and the closest articles instead", async () => {
    const slug = await write("Inviting your team", "Owners invite people.", 0.8);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    model.reply(reply("Too late", ["s1"]), () => held);
    try {
      expect(await ask(QUESTION, "reader-1", 100)).toMatchObject({ status: "failed", answer: null, sources: [{ slug }] });
    } finally {
      release();
    }

    model.fail(500);
    expect(await ask()).toMatchObject({ status: "failed", answer: null, sources: [{ slug }] });
    expect((await logged()).map((question) => [question.status, question.answer])).toEqual([
      ["FAILED", null],
      ["FAILED", null],
    ]);
  });

  test("if the question can't be embedded, the model isn't asked", async () => {
    await write("Inviting your team", "Owners invite people.", 0.8);
    openai.failNext();
    expect(await ask()).toMatchObject({ status: "failed", sources: [] });
    expect(model.requests).toEqual([]);
  });

  test("off without an AI key, or with only an OpenAI key for embeddings (no chat), and nothing is logged", async () => {
    expect(answersEnabled()).toBe(true);
    for (const env of [{ OPENAI_API_KEY: "" }, { OPENAI_API_KEY: "sk-proj-embeddings-only", OPENAI_BASE_URL: "" }]) {
      for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
      expect(answersEnabled()).toBe(false);
      await expect(ask()).rejects.toMatchObject({ status: 503, message: "AI answers aren't set up on this server" });
      expect(await askDocs(project.slug, QUESTION)).toEqual({ error: "AI answers aren't set up on this server", code: "ai_unavailable" });
      for (const [name, value] of Object.entries(model.env)) vi.stubEnv(name, value);
    }
    expect(await logged()).toEqual([]);
  });
});

describe("rate limits", () => {
  const hourAgo = () => new Date(Date.now() - 61 * 60 * 1000);

  test(`up to ${ASKS_PER_ASKER_PER_HOUR} questions an hour per asker`, async () => {
    // Questions from more than an hour ago don't count.
    await prisma.docsQuestion.createMany({
      data: Array.from({ length: ASKS_PER_ASKER_PER_HOUR }, () => ({ projectId: project.id, askerId: "reader-1", question: "Old", source: "PORTAL" as const, createdAt: hourAgo() })),
    });
    for (let i = 0; i < ASKS_PER_ASKER_PER_HOUR; i++) {
      await ask();
    }
    await expect(ask()).rejects.toMatchObject({ status: 429, message: "You've asked a lot of questions in the last hour. Try again later." });
    // Someone else still may.
    expect(await ask(QUESTION, "reader-2")).toMatchObject({ status: "no_answer" });
  });

  test(`up to ${ASKS_PER_PROJECT_PER_HOUR} questions an hour per project`, async () => {
    await prisma.docsQuestion.createMany({
      data: Array.from({ length: ASKS_PER_PROJECT_PER_HOUR - 1 }, (_, i) => ({ projectId: project.id, askerId: `reader-${i}`, question: "Q", source: "PORTAL" as const })),
    });
    expect(await ask(QUESTION, "someone")).toMatchObject({ status: "no_answer" });
    await expect(ask(QUESTION, "someone-else")).rejects.toMatchObject({
      status: 429,
      message: "These docs have had a lot of questions in the last hour. Try again later.",
    });
    // Another project's questions don't count.
    expect(await answerQuestion((await createProject(owner)).id, "someone-else", QUESTION, "PORTAL", SIGNED_OUT)).toMatchObject({ status: "no_answer" });
  });

  test("questions asked at the same time can't overrun the limit together", async () => {
    await prisma.docsQuestion.createMany({
      data: Array.from({ length: ASKS_PER_ASKER_PER_HOUR - 2 }, () => ({ projectId: project.id, askerId: "reader-1", question: "Q", source: "PORTAL" as const })),
    });
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => ask()));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(2);
  });
});

describe("the portal's Ask AI and the question log", () => {
  test("a browser that loaded the portal's page is one reader: its question and its article answer sent at once land under the id the page set", async () => {
    actAs(null);
    const slug = await write("Inviting your team", "Owners invite people.", 0.1);
    // The page's load: proxy.ts sets the reader's cookie, there being none.
    const host = `${project.slug}.localhost:3100`;
    const loaded = await proxy(new NextRequest(`http://${host}/help`, { headers: { host, "sec-fetch-dest": "document" } }));
    const id = /^tuti_reader=([^;]+)/.exec(loaded.headers.getSetCookie().find((cookie) => cookie.startsWith("tuti_reader=")) ?? "")?.[1];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    request.cookie = `tuti_reader=${id}`;
    try {
      // From the page, at once: a question (nothing close, so "I don't know") and "Was this helpful?" on the article.
      const [asked] = await Promise.all([askDocs(project.slug, "Something else entirely"), answerArticle(project.slug, slug, true)]);
      expect(asked).toMatchObject({ status: "no_answer" });
      expect((await logged()).map((question) => question.askerId)).toEqual([id]);
      expect((await prisma.articleFeedback.findMany({ where: { article: { projectId: project.id } }, select: { readerId: true } })).map((row) => row.readerId)).toEqual([id]);
    } finally {
      request.cookie = "";
    }
  });

  test("logs who asked, and the asker's thumbs up or down on the answer", async () => {
    const visitor = await signUp("Visitor");
    actAs(visitor);
    await write("Inviting your team", "Owners invite people.", 0.8);
    model.reply(reply("Owners invite people.", ["s1"]));
    const answer = await askDocs(project.slug, `  ${QUESTION}  `);
    expect(answer).toMatchObject({ status: "answered", answer: "Owners invite people." });
    const id = (answer as { id: string }).id;

    expect(await rateDocsAnswer(project.slug, id, false)).toEqual({});
    expect(await logged()).toEqual([expect.objectContaining({ askerId: visitor.id, question: QUESTION, status: "ANSWERED", helpful: false })]);
    // Rating again replaces it.
    expect(await rateDocsAnswer(project.slug, id, true)).toEqual({});
    expect((await logged())[0]!.helpful).toBe(true);

    // Not through another project, and not a question without an answer.
    const other = await createProject(owner);
    expect(await rateDocsAnswer(other.slug, id, false)).toEqual({ error: "There's no such answer" });
    const unanswered = await askDocs(project.slug, "Something else entirely");
    expect(unanswered).toMatchObject({ status: "no_answer" });
    expect(await rateDocsAnswer(project.slug, (unanswered as { id: string }).id, true)).toEqual({ error: "There's no such answer" });
    expect((await logged()).map((question) => question.helpful)).toEqual([true, null]);

    expect(await askDocs(project.slug, " ")).toMatchObject({ error: "Type a question" });
  });

  test("records where each question was asked: the portal, the widget or the API", async () => {
    actAs(null);
    const key = { kind: "apiKey" as const, keyId: "key-1", projectId: project.id, scope: "read" as const, createdById: owner.id };
    await askDocs(project.slug, "From the portal");
    await askDocs(project.slug, "From the widget", "widget");
    await call(askOperation, { actor: key, projectId: project.id }, { q: "From the API" });
    const questions = await prisma.docsQuestion.findMany({ where: { projectId: project.id }, orderBy: { createdAt: "asc" }, select: { question: true, source: true, askerId: true } });
    expect(questions).toEqual([
      { question: "From the portal", source: "PORTAL", askerId: expect.any(String) },
      { question: "From the widget", source: "WIDGET", askerId: expect.any(String) },
      // docs.ask with an API key counts as the key.
      { question: "From the API", source: "API", askerId: "key-1" },
    ]);
  });
});
