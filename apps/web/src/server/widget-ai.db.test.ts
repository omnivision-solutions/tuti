import { prisma } from "@tuti/db";
import { handlers } from "@tuti/jobs";
import { ANSWER_MIN_SIMILARITY, articleChunkText } from "@tuti/shared";
import { type ModelFake, type S3Fake, startModelFake, startS3Fake } from "@tuti/testkit";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

// What the path leaves to `after`: the turn is run by hand (without its wait), as Next.js would once the request has answered.
const later = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after: (task: () => unknown) => void later.push(task) }));

import { widgetToken } from "@/server/auth/widget-session";
import { call } from "@/test/call";
import { actAs, createProject, signUp } from "@/test/helpers";

import { runAiTurn } from "./ai-turn";
import { AI_IMAGE_PIXELS, AI_IMAGE_SIDE, MAX_FILE_BYTES } from "./attachments";
import { rateDocsAnswer } from "@/test/ask-ai";
import { SIGNED_OUT } from "@/lib/read-access";
import { answerTurn } from "./operations/docs-ask";
import { createArticle, publishArticle } from "./operations/docs";
import { listConversations, replyToConversation } from "./operations/conversations";
import { createWorkflow } from "./operations/workflows";
import { notifyInboxNow, subscribeInbox } from "./live";
import { upsertProjectUser } from "./project-users";
import { widgetAskPerson, widgetConversation, widgetConversations, widgetSendMessage, widgetStartConversation, widgetUploadAttachment } from "@/test/widget-messages";

/**
 * The widget's Messages with the AI in the conversation (docs/plan.md, Inbox automation, W13): with "Answer with AI first"
 * on, a first message starts a conversation the AI has; its answers come in the thread with their sources and thumbs,
 * "answering" while its turn is due, and Ask a person hands it to the team.
 */

const QUESTION = "How do I export my data?";
const FOLLOW_UP = "And as JSON?";
/** What the AI reads in a test's screenshot. */
const SEEN = "An export error.";

let model: ModelFake;
let s3: S3Fake;
beforeAll(async () => {
  [model, s3] = await Promise.all([startModelFake(), startS3Fake()]);
});
afterAll(() => Promise.all([model.embeddings.close(), model.close(), s3.close()]));
beforeEach(() => {
  // The decision model says the sections found answer it (docs-ask.db.test.ts owns when it says they don't).
  model.otherwiseDecide({ answerable: 0.9 }, "");
  for (const [name, value] of Object.entries({ ...model.env, ...s3.env })) {
    vi.stubEnv(name, value);
  }
  model.embeddings.setVector(QUESTION, [1, 0]);
  // A follow-up is searched with the question before it.
  model.embeddings.setVector(`${QUESTION}\n${FOLLOW_UP}`, [1, 0]);
  // What the AI reads in a screenshot sent with it (imagesText) is searched beside it.
  model.embeddings.setVector(`${QUESTION}\n\n${SEEN}`, [1, 0]);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  later.length = 0;
  await prisma.conversation.updateMany({ where: { pathDueAt: { not: null } }, data: { pathDueAt: null } });
  model.done();
  model.requests.length = 0;
  model.decisions.length = 0;
});

const answer = (text: string) => JSON.stringify({ answer: text, sources: ["s1"] });

async function setup({ aiFirst = true } = {}) {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true, widgetAiFirst: aiFirst } });
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const text = "Settings → Export downloads everything as CSV.";
  model.embeddings.setVector(articleChunkText("Exporting", { heading: "", text }), [ANSWER_MIN_SIMILARITY + 0.1, Math.sqrt(1 - (ANSWER_MIN_SIMILARITY + 0.1) ** 2)]);
  const article = await call(createArticle, team, { title: "Exporting", body: text });
  await call(publishArticle, team, { slug: article.slug });
  const userId = await upsertProjectUser(project.id, "user-42", { name: "Sam", email: "e2e-sam@example.com" });
  actAs(null);
  const auth = { token: widgetToken(project.id, userId) };
  const conversation = () => prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: 1 } } });
  return {
    project,
    team,
    auth,
    article,
    conversation,
    turn: async () => runAiTurn((await conversation()).id),
    opened: async () => {
      const opened = await widgetConversation(project.slug, auth, 1);
      if ("error" in opened) {
        throw new Error(opened.error);
      }
      return opened;
    },
  };
}

test("an answer citing the team's website page shows it under the answer at its address, after the article", async () => {
  const { project, auth, article, turn, opened } = await setup();
  // A page of a website the team added (KS1 reads them; docs-ask.db.test.ts owns how they're searched).
  const page = "https://acme.example/export";
  const source = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "acme.example", url: page, state: "READY", pages: 1 }, select: { id: true } });
  const vector = `[${[1, ...Array<number>(1535).fill(0)].join(",")}]`;
  await prisma.$executeRaw`
    INSERT INTO knowledge_chunk (id, "sourceId", "projectId", page, title, position, heading, text, model, embedding)
    VALUES (gen_random_uuid()::text, ${source.id}, ${project.id}, ${page}, 'Export', 0, '', 'Export makes a CSV.', 'fake', ${vector}::vector)`;
  expect(await widgetStartConversation(project.slug, auth, QUESTION)).toEqual({ number: 1 });
  model.decide({ person: 0.05, reply: 0.9, feature: 0.05 }, QUESTION);
  model.reply(JSON.stringify({ answer: "Go to Settings → Export.", sources: ["s1", "s2"] }), undefined, QUESTION);
  expect(await turn()).toBe("answered");

  const [, reply] = (await opened()).messages;
  expect(reply!.answer!.sources).toEqual([
    { slug: article.slug, title: "Exporting", url: expect.stringMatching(/\/help\/exporting$/) },
    { slug: page, title: "Export", url: page, kind: "website" },
  ]);
  expect((await prisma.conversationMessage.findFirstOrThrow({ where: { id: reply!.id } })).body).toMatch(/Sources: Exporting \(.*\), Export \(https:\/\/acme\.example\/export\)$/);
});

test("signed in through the widget, the AI answers for their own case: their app's properties go with the question", async () => {
  const { project, auth, turn } = await setup();
  await upsertProjectUser(project.id, "user-42", { properties: { plan: "Tier 1", seats: 3 } });
  expect(await widgetStartConversation(project.slug, auth, QUESTION)).toEqual({ number: 1 });
  model.decide({ person: 0.05, reply: 0.9, feature: 0.05 }, QUESTION);
  model.reply(answer("Your plan exports as CSV."), undefined, QUESTION);
  expect(await turn()).toBe("answered");
  const asked = model.requests.at(-1)!;
  expect((JSON.parse(asked.user.slice(asked.user.indexOf("{"))) as { customer?: unknown }).customer).toEqual({ Plan: "Tier 1", Seats: "3" });
  expect(asked.system).toContain("never repeat a property they didn't ask about");
  // Unread by any teammate: what the team's app keeps about them for itself is never said, even asked.
  expect(asked.system).toContain("never state it, even when they ask");
});

test("a first message in Messages starts a conversation the AI has: answered in the thread with its sources and thumbs, a follow-up too, then Ask a person hands it to the team", async () => {
  const { project, team, auth, article, conversation, turn, opened } = await setup();
  expect(await widgetStartConversation(project.slug, auth, QUESTION)).toEqual({ number: 1 });
  expect(await conversation()).toMatchObject({ origin: "WIDGET", handledBy: "AI" });
  expect(later).toHaveLength(1);
  // Answering while its turn is due; no "we'll reply" while the AI has it.
  expect(await opened()).toMatchObject({ withAi: true, answering: true, messages: [{ ai: false, body: QUESTION, answer: null }] });

  model.decide({ person: 0.05, reply: 0.9, feature: 0.05 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  expect(await turn()).toBe("answered");
  // Unseen till it's shown: the launcher's dot, for a panel closed while it answered. Their list says it's answered.
  expect(await widgetConversations(project.slug, auth)).toMatchObject({ unseen: 1, conversations: [{ replied: true, yours: false }] });
  const answered = await opened();
  expect(await widgetConversations(project.slug, auth)).toMatchObject({ unseen: 0 });
  expect(answered).toMatchObject({ withAi: true, answering: false, askPerson: true });
  // The answer's text alone (the email's "Sources: …" line is the list under it), its source and its question.
  const [, reply] = answered.messages;
  expect(reply).toMatchObject({ ai: true, fromTeam: true, body: "Go to Settings → Export.", answer: { sources: [{ slug: article.slug, title: "Exporting" }], helpful: null } });
  expect((await prisma.conversationMessage.findFirstOrThrow({ where: { id: reply!.id } })).body).toContain("Sources: Exporting");

  // Thumbs up: kept on the question, and shown so.
  expect(await rateDocsAnswer(project.slug, reply!.answer!.questionId, true)).toEqual({});
  expect((await opened()).messages[1]!.answer).toMatchObject({ helpful: true });

  // A follow-up gets its own turn and answer.
  expect(await widgetSendMessage(project.slug, auth, 1, FOLLOW_UP)).toEqual({});
  expect(await opened()).toMatchObject({ answering: true });
  model.decide({ person: 0.05, reply: 0.9, feature: 0.05 }, FOLLOW_UP);
  model.reply(answer("Export only makes CSV."), undefined, FOLLOW_UP);
  expect(await turn()).toBe("answered");
  expect((await opened()).messages.map((m) => [m.ai, m.body])).toEqual([
    [false, QUESTION],
    [true, "Go to Settings → Export."],
    [false, FOLLOW_UP],
    [true, "Export only makes CSV."],
  ]);

  // Ask a person: the team's, for "the user asked", without waiting for a model (none is scripted yet).
  const asked = model.requests.length;
  expect(await widgetAskPerson(project.slug, auth, 1)).toEqual({});
  expect(await conversation()).toMatchObject({ handledBy: "TEAM" });
  expect(model.requests).toHaveLength(asked);
  // Then the AI's summary of the latest question and answer, as a note.
  model.reply("They want to export as JSON.", undefined, FOLLOW_UP);
  await later.at(-1)!();
  const events = await prisma.conversationEvent.findMany({ where: { conversationId: (await conversation()).id, kind: "handed_over" }, select: { details: true } });
  expect(events.map((e) => e.details)).toEqual([{ reason: "user_asked" }]);
  expect(await prisma.conversationMessage.findFirst({ where: { conversationId: (await conversation()).id, note: true }, select: { body: true } })).toEqual({
    body: "Summary: They want to export as JSON.",
  });
  expect(await opened()).toMatchObject({ withAi: false, answering: false, askPerson: false });
  // Handed over, they wait for the team: the AI's answer isn't the team's reply.
  expect(await widgetConversations(project.slug, auth)).toMatchObject({ conversations: [{ replied: false }] });
  // Asked again: nothing more.
  expect(await widgetAskPerson(project.slug, auth, 1)).toEqual({});
  expect(await prisma.conversationEvent.count({ where: { conversationId: (await conversation()).id, kind: "handed_over" } })).toBe(1);

  // The team's reply, in the thread; their next message is the team's, with no turn for the AI.
  await call(replyToConversation, team, { number: 1, body: "Hi Sam, JSON is coming soon." });
  expect((await opened()).messages.at(-1)).toMatchObject({ ai: false, fromTeam: true, name: "Olive Owner" });
  await widgetSendMessage(project.slug, auth, 1, "Thanks!");
  expect(await conversation()).toMatchObject({ handledBy: "TEAM", pathDueAt: null });
}, 30_000);

/** Uploads a file through the widget, as its panel does: the upload's id. */
async function upload(slug: string, auth: { token: string }, filename: string, contentType: string, content: Uint8Array) {
  const started = await widgetUploadAttachment(slug, auth, { filename, contentType, size: content.byteLength });
  if ("error" in started) {
    throw new Error(started.error);
  }
  await fetch(started.uploadUrl, { method: "PUT", body: new Blob([new Uint8Array(content)]), headers: { "content-type": contentType } });
  return started.id;
}

test("a message with an image goes to the AI, which reads it scaled down, even where the text alone needs no reply; one with another file, or with Answer with AI first off, is the team's", async () => {
  const { project, auth, conversation, turn } = await setup();
  const screenshot = await sharp({ create: { width: 3000, height: 2000, channels: 4, background: "#ff000080" } }).png().toBuffer();
  const image = await upload(project.slug, auth, "error.png", "image/png", screenshot);
  expect(await widgetStartConversation(project.slug, auth, QUESTION, undefined, [image])).toEqual({ number: 1 });
  expect(await conversation()).toMatchObject({ handledBy: "AI" });
  // Read alone, the text needs no reply: with a screenshot, it's still answered.
  model.decide({ person: 0.05, reply: 0.1, feature: 0.05 }, QUESTION);
  model.reply(SEEN, undefined, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  expect(await turn()).toBe("answered");
  const asked = model.requests.at(-1)!;
  expect(asked.user).toContain("The user attached an image to it");
  expect(asked.images).toHaveLength(1);
  const [, data] = asked.images![0]!.split(",");
  expect(await sharp(Buffer.from(data!, "base64")).metadata()).toMatchObject({ format: "jpeg", width: AI_IMAGE_SIDE, height: Math.round((AI_IMAGE_SIDE * 2) / 3) });

  const pdf = await setup();
  const file = await upload(pdf.project.slug, pdf.auth, "invoice.pdf", "application/pdf", new TextEncoder().encode("%PDF-1.4"));
  expect(await widgetStartConversation(pdf.project.slug, pdf.auth, QUESTION, undefined, [file])).toEqual({ number: 1 });
  expect(await pdf.conversation()).toMatchObject({ handledBy: "TEAM", pathDueAt: null });
  // The AI would have answered it: it says it's passed it on, as when it hands over.
  expect(await lastAiLine(pdf.conversation)).toBe("I've passed this to our team.");
  expect(await handoverReasons(pdf.conversation)).toEqual(["unreadable_file"]);

  const off = await setup({ aiFirst: false });
  expect(await widgetStartConversation(off.project.slug, off.auth, QUESTION)).toEqual({ number: 1 });
  expect(await off.conversation()).toMatchObject({ handledBy: "TEAM", pathDueAt: null });
  expect(await lastAiLine(off.conversation)).toBeUndefined();
  expect(await handoverReasons(off.conversation)).toEqual(["ai_off"]);
  // Ask a person on one the team has does nothing.
  expect(await widgetAskPerson(off.project.slug, off.auth, 1)).toEqual({});
  expect(await prisma.conversationEvent.count({ where: { conversationId: (await off.conversation()).id, kind: "handed_over" } })).toBe(1);
});

test("a question whose screenshot shows what's asked is answered from the docs it finds: they're searched with what the AI reads in it", async () => {
  const { project, auth, turn } = await setup();
  const asked = "I get this error, please help";
  const image = await upload(project.slug, auth, "error.png", "image/png", await sharp({ create: { width: 100, height: 50, channels: 3, background: "#000000" } }).png().toBuffer());
  expect(await widgetStartConversation(project.slug, auth, asked, undefined, [image])).toEqual({ number: 1 });
  // Alone, their words are far from the article; with what the screenshot says, close.
  const seen = "Export failed: use Settings → Export.";
  model.embeddings.setVector(`${asked}\n\n${seen}`, [1, 0]);
  model.decide({ person: 0.05, reply: 0.9, feature: 0.05 }, asked);
  model.reply(seen, undefined, asked);
  model.reply(answer("Go to Settings → Export."), undefined, asked);
  expect(await turn()).toBe("answered");
  expect(model.requests.map((request) => request.images?.length)).toEqual([1, 1]);
});

test("a translated question is searched in the team's language with what its screenshot shows too", async () => {
  const { project } = await setup();
  // Their words with the screenshot's text are far from the article; the translation with it, close.
  const asked = "Ich bekomme diesen Fehler";
  const translation = "I get this error";
  model.embeddings.setVector(`${translation}\n\n${SEEN}`, [1, 0]);
  model.reply(SEEN, undefined, asked);
  model.reply(answer("Gehen Sie zu Einstellungen → Export."), undefined, asked);
  const turn = await answerTurn(project.id, { askerId: "someone", question: asked, images: ["data:image/jpeg;base64,AA=="], source: "INBOX", reader: SIGNED_OUT, earlier: [], followsId: null, translation });
  expect(turn.status).toBe("answered");
});

test("a screenshot showing an off-limits topic is the team's; one the AI can't read is searched by the text alone", async () => {
  const { project, auth, conversation, turn } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { assistantOffLimits: ["refunds"] } });
  const png = await sharp({ create: { width: 100, height: 50, channels: 3, background: "#000000" } }).png().toBuffer();
  expect(await widgetStartConversation(project.slug, auth, QUESTION, undefined, [await upload(project.slug, auth, "error.png", "image/png", png)])).toEqual({ number: 1 });
  model.decide({ person: 0.05, reply: 0.9, feature: 0.05 }, QUESTION);
  model.reply("Request refunds", undefined, QUESTION);
  model.reply("They want a refund.", undefined, QUESTION);
  expect(await turn()).toBe("handed_over");
  expect(await handoverReasons(conversation)).toEqual(["off_limits"]);

  // Reading the images failing: their text alone still finds the article, and it's answered.
  const failing = await setup();
  expect(await widgetStartConversation(failing.project.slug, failing.auth, QUESTION, undefined, [await upload(failing.project.slug, failing.auth, "error.png", "image/png", png)])).toEqual({ number: 1 });
  model.decide({ person: 0.05, reply: 0.9, feature: 0.05 }, QUESTION);
  model.fail(500);
  model.reply(answer("Go to Settings → Export."));
  expect(await failing.turn()).toBe("answered");
});

test("the AI reads a question's latest 4 images, not one over the widget's cap on a file (an email's), and hands over where one is too big to decode or isn't one it reads", async () => {
  const { project, auth, conversation, turn } = await setup();
  const images = [];
  for (const width of [100, 200, 300, 400, 500]) {
    images.push(await upload(project.slug, auth, `${width}.png`, "image/png", await sharp({ create: { width, height: 50, channels: 3, background: "#000000" } }).png().toBuffer()));
  }
  expect(await widgetStartConversation(project.slug, auth, QUESTION, undefined, images)).toEqual({ number: 1 });
  // An email's image may be bigger than the widget takes: it's left out, never read in part. (No file behind it: read, it would fail.)
  const [message] = await prisma.conversationMessage.findMany({ where: { conversationId: (await conversation()).id } });
  await prisma.conversationAttachment.create({
    data: { projectId: project.id, messageId: message!.id, key: `attachments/${project.id}/big`, filename: "photo.jpg", contentType: "image/jpeg", size: MAX_FILE_BYTES + 1 },
  });
  model.decide({ person: 0.05, reply: 0.9, feature: 0.05 }, QUESTION);
  model.reply(SEEN, undefined, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  expect(await turn()).toBe("answered");
  const widths = await Promise.all(model.requests.at(-1)!.images!.map(async (url) => (await sharp(Buffer.from(url.split(",")[1]!, "base64")).metadata()).width));
  expect(widths).toEqual([200, 300, 400, 500]);

  // Past AI_IMAGE_PIXELS (one colour: a small file), it isn't decoded: handed over, as a failed answer is.
  const huge = await sharp({ create: { width: 8000, height: AI_IMAGE_PIXELS / 8000 + 1, channels: 3, background: "#000000" } }).png().toBuffer();
  const big = await upload(project.slug, auth, "huge.png", "image/png", huge);
  expect(await widgetSendMessage(project.slug, auth, 1, "And this?", [big])).toEqual({});
  expect(await conversation()).toMatchObject({ handledBy: "AI" });
  // Searched with the question before it, it finds the article: only the image stops the answer.
  model.embeddings.setVector(`${QUESTION}\nAnd this?`, [1, 0]);
  model.decide({ person: 0.05, reply: 0.9, feature: 0.05 }, "And this?");
  model.reply("They sent an error.", undefined, "And this?");
  expect(await turn()).toBe("handed_over");
  expect(await conversation()).toMatchObject({ handledBy: "TEAM" });
  expect(await handoverReasons(conversation)).toEqual(["unreadable_file"]);
  // Never sent to the model: only the first question's images were (read for the search, then with the question).
  expect(model.requests.filter((request) => request.images)).toHaveLength(2);
});

test("an SVG sent as a PNG is never rendered: handed over", async () => {
  const { project, auth, conversation, turn } = await setup();
  const drawn = await upload(project.slug, auth, "error.png", "image/png", new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"/>'));
  expect(await widgetStartConversation(project.slug, auth, QUESTION, undefined, [drawn])).toEqual({ number: 1 });
  model.decide({ person: 0.05, reply: 0.9, feature: 0.05 }, QUESTION);
  model.reply("They sent an image.", undefined, QUESTION);
  expect(await turn()).toBe("handed_over");
  expect(await handoverReasons(conversation)).toEqual(["unreadable_file"]);
  expect(model.requests.filter((request) => request.images)).toEqual([]);
});

test("the media storage failing, not the file: handed over as the AI's answer failing", async () => {
  const { project, auth, conversation, turn } = await setup();
  const fine = await upload(project.slug, auth, "error.png", "image/png", await sharp({ create: { width: 100, height: 50, channels: 3, background: "#000000" } }).png().toBuffer());
  expect(await widgetStartConversation(project.slug, auth, QUESTION, undefined, [fine])).toEqual({ number: 1 });
  const [stored] = await prisma.conversationAttachment.findMany({ where: { projectId: project.id }, select: { key: true } });
  s3.objects.delete(stored!.key);
  model.decide({ person: 0.05, reply: 0.9, feature: 0.05 }, QUESTION);
  model.reply("They sent an image.", undefined, QUESTION);
  expect(await turn()).toBe("handed_over");
  expect(await handoverReasons(conversation)).toEqual(["answer_failed"]);
  expect(model.requests.filter((request) => request.images)).toEqual([]);
});

test("thanks with a screenshot the docs can't be searched for is handed over, not logged as a gap in the docs; a question with one is a gap", async () => {
  const { project, auth, conversation, turn } = await setup();
  const screenshot = await upload(project.slug, auth, "fixed.png", "image/png", await sharp({ create: { width: 100, height: 50, channels: 3, background: "#000000" } }).png().toBuffer());
  expect(await widgetStartConversation(project.slug, auth, "Thanks, see attached", undefined, [screenshot])).toEqual({ number: 1 });
  model.decide({ person: 0.05, reply: 0.1, feature: 0.05 }, "Thanks, see attached");
  model.reply("A black image.", undefined, "Thanks, see attached");
  model.reply("They sent a screenshot.", undefined, "Thanks, see attached");
  expect(await turn()).toBe("handed_over");
  expect(await conversation()).toMatchObject({ handledBy: "TEAM" });
  expect(await prisma.docsQuestion.findMany({ where: { projectId: project.id }, select: { status: true, cause: true } })).toEqual([{ status: "FAILED", cause: null }]);
  // To the team as the AI couldn't answer, not as it's off.
  const events = await prisma.conversationEvent.findMany({ where: { conversationId: (await conversation()).id, kind: "handed_over" }, select: { details: true } });
  expect(events.map((event) => event.details)).toEqual([{ reason: "no_answer" }]);

  // A question the docs don't cover, with a screenshot: a gap in the docs as without one.
  const asked = await setup();
  const image = await upload(asked.project.slug, asked.auth, "error.png", "image/png", await sharp({ create: { width: 100, height: 50, channels: 3, background: "#000000" } }).png().toBuffer());
  expect(await widgetStartConversation(asked.project.slug, asked.auth, "How do I invite my team?", undefined, [image])).toEqual({ number: 1 });
  model.decide({ person: 0.05, reply: 0.9, feature: 0.05 }, "How do I invite my team?");
  model.reply("A black image.", undefined, "How do I invite my team?");
  model.reply("They asked about invites.", undefined, "How do I invite my team?");
  expect(await asked.turn()).toBe("handed_over");
  expect(await prisma.docsQuestion.findMany({ where: { projectId: asked.project.id }, select: { status: true, cause: true } })).toEqual([{ status: "NO_ANSWER", cause: "NO_RELEVANT_SECTION" }]);
});

test("a later message with a file that isn't an image, on a conversation the AI has, goes to the team", async () => {
  const { project, auth, conversation } = await setup();
  await widgetStartConversation(project.slug, auth, QUESTION);
  expect(await conversation()).toMatchObject({ handledBy: "AI" });
  const file = await upload(project.slug, auth, "invoice.pdf", "application/pdf", new TextEncoder().encode("%PDF-1.4"));
  expect(await widgetSendMessage(project.slug, auth, 1, "Here's the invoice", [file])).toEqual({});
  expect(await conversation()).toMatchObject({ handledBy: "TEAM" });
  expect(await lastAiLine(conversation)).toBe("I've passed this to our team.");
  expect(await handoverReasons(conversation)).toEqual(["unreadable_file"]);
});

/** Why the conversation was handed to the team, each time, as its Activity keeps it. */
async function handoverReasons(conversation: () => Promise<{ id: string }>) {
  const { id } = await conversation();
  const events = await prisma.conversationEvent.findMany({ where: { conversationId: id, kind: "handed_over" }, orderBy: { createdAt: "asc" }, select: { details: true } });
  return events.map((event) => (event.details as { reason: string }).reason);
}

/** The body of the AI's latest message in the conversation, if it wrote any. */
async function lastAiLine(conversation: () => Promise<{ id: string }>) {
  const { id } = await conversation();
  return (await prisma.conversationMessage.findFirst({ where: { conversationId: id, author: "AI", note: false }, orderBy: { createdAt: "desc" }, select: { body: true } }))?.body;
}

test("a message that needs no reply ends the turn with none, and the open thread hears it stopped answering", async () => {
  const { project, auth, conversation, turn, opened } = await setup();
  await widgetStartConversation(project.slug, auth, "Thanks!");
  const { id } = await conversation();
  expect(await opened()).toMatchObject({ answering: true });
  // NOTIFYs arrive in order: once a marker sent after the turn is heard, so is all the turn said.
  const heard: string[] = [];
  const stop = subscribeInbox((c) => c.projectId === project.id && !!heard.push(c.conversationId), () => {});
  const change = { projectId: project.id, userId: null, visitorHash: null };
  try {
    await vi.waitFor(async () => {
      await notifyInboxNow({ ...change, conversationId: "marker-connected" });
      expect(heard).toContain("marker-connected");
    });
    heard.length = 0;
    model.decide({ person: 0.05, reply: 0.1, feature: 0.05 }, "Thanks!");
    model.decide({ automated: 0.05 }, "Thanks!");
    expect(await turn()).toBe("nothing");
    await notifyInboxNow({ ...change, conversationId: "marker" });
    await vi.waitFor(() => expect(heard).toContain("marker"));
    expect(heard).toContain(id);
  } finally {
    stop();
  }
  // Ask a person is still there: a first "hi" isn't left with nowhere to go. Pressed, it hands over with its summary.
  expect(await opened()).toMatchObject({ withAi: true, answering: false, askPerson: true, messages: [{ body: "Thanks!" }] });
  expect(await widgetAskPerson(project.slug, auth, 1)).toEqual({});
  expect(await conversation()).toMatchObject({ handledBy: "TEAM", pathDueAt: null });
});

test("an automated chat message that needs no reply is closed as a message, not an email, its sender's address and subject not asked about", async () => {
  const { project, auth, conversation, turn } = await setup();
  await widgetStartConversation(project.slug, auth, "Build #812 passed. This is an automated message.");
  model.decide({ person: 0.01, reply: 0.05, feature: 0.01 }, "Build #812");
  model.decide({ automated: 0.9 }, "Build #812");
  model.fail(500);
  expect(await turn()).toBe("closed");
  expect(model.decisions.at(-1)!.state).toMatchObject({ from: null, subject: null });
  const { id, status } = await conversation();
  expect(status).toBe("CLOSED");
  const note = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: id, note: true }, select: { author: true, body: true } });
  expect(note).toEqual({ author: "AI", body: "No reply needed, so I closed it: an automated message. It asks nothing of your team." });
  const events = await prisma.conversationEvent.findMany({ where: { conversationId: id, kind: "status" }, select: { actor: true, details: true } });
  expect(events).toEqual([{ actor: "ai", details: { status: "closed", automated: "message" } }]);
});

test("Ask a person on one closed with no reply after the AI's answer opens it for the team", async () => {
  const { project, team, auth, conversation, turn } = await setup();
  expect(await widgetStartConversation(project.slug, auth, QUESTION)).toEqual({ number: 1 });
  model.decide({ person: 0.05, reply: 0.9, feature: 0.05 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  expect(await turn()).toBe("answered");
  // Seen in the widget, then days with no reply: the close-answered job closes it.
  const days = new Date(Date.now() - 4 * 86_400_000);
  await prisma.conversationMessage.updateMany({ where: { conversationId: (await conversation()).id, author: "USER" }, data: { createdAt: new Date(days.getTime() - 60_000) } });
  await prisma.conversationMessage.updateMany({ where: { conversationId: (await conversation()).id, author: "AI" }, data: { createdAt: days, seenAt: days } });
  await prisma.conversation.update({ where: { id: (await conversation()).id }, data: { lastMessageAt: days } });
  expect(await handlers.closeAnswered({}, { info: () => {}, warn: () => {} })).toEqual({ closed: 1 });

  expect(await widgetAskPerson(project.slug, auth, 1)).toEqual({});
  expect(await conversation()).toMatchObject({ handledBy: "TEAM", status: "OPEN", waitingSince: expect.any(Date) });
  expect((await call(listConversations, team, { view: "open" })).conversations.map((c) => c.number)).toEqual([1]);
  const events = await prisma.conversationEvent.findMany({ where: { conversationId: (await conversation()).id }, orderBy: { createdAt: "desc" }, take: 2, select: { kind: true, actor: true, details: true } });
  expect(events).toEqual([
    { kind: "handed_over", actor: "workflow", details: { reason: "user_asked" } },
    { kind: "status", actor: "user", details: { status: "open" } },
  ]);

  // The team replies and closes it before the summary is written: the note is added all the same, and it stays closed.
  await call(replyToConversation, team, { number: 1, body: "Settings → Export, Sam.", close: true });
  const closed = await conversation();
  model.reply("They want to export.", undefined, QUESTION);
  await later.at(-1)!();
  expect(await prisma.conversationMessage.findFirst({ where: { conversationId: closed.id }, orderBy: { createdAt: "desc" }, select: { body: true, note: true } })).toEqual({ body: "Summary: They want to export.", note: true });
  expect(await conversation()).toEqual(closed);
});

test("kept with the AI by a workflow, Ask a person is gone, and no press asks a model for a summary", async () => {
  const { project, team, auth, conversation, turn, opened } = await setup();
  await call(createWorkflow, team, { name: "Everyone stays with the AI", trigger: "about_to_hand_over", conditions: [], actions: [{ kind: "dont_hand_over" }] });
  actAs(null);
  await widgetStartConversation(project.slug, auth, QUESTION);
  model.decide({ person: 0.05, reply: 0.9, feature: 0.05 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  await turn();
  const due = later.length;
  expect(await widgetAskPerson(project.slug, auth, 1)).toEqual({});
  expect(await conversation()).toMatchObject({ handledBy: "AI" });
  expect(await opened()).toMatchObject({ withAi: true, askPerson: false });
  expect(await widgetAskPerson(project.slug, auth, 1)).toEqual({});
  expect(later).toHaveLength(due);
  // Its claim let go: a press now isn't told the AI is answering.
  expect(await conversation()).toMatchObject({ pathDueAt: null });
  expect(await widgetAskPerson(project.slug, auth, 1)).toEqual({});
});

test("Ask a person pressed twice at once hands it over once, paying for one summary", async () => {
  const { project, auth, conversation, turn } = await setup();
  await widgetStartConversation(project.slug, auth, QUESTION);
  model.decide({ person: 0.05, reply: 0.9, feature: 0.05 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  await turn();
  const due = later.length;
  // One hands it over; the other finds it claimed (said so) or already the team's.
  const results = await Promise.all([widgetAskPerson(project.slug, auth, 1), widgetAskPerson(project.slug, auth, 1)]);
  expect(results).toContainEqual({});
  for (const result of results) {
    expect([{}, { error: "The AI is answering. Try again in a moment." }]).toContainEqual(result);
  }
  expect(later).toHaveLength(due + 1);
  model.reply("They want to export.", undefined, QUESTION);
  await later.at(-1)!();
  const { id, handledBy, pathDueAt } = await conversation();
  expect({ handledBy, pathDueAt }).toEqual({ handledBy: "TEAM", pathDueAt: null });
  expect(await prisma.conversationEvent.count({ where: { conversationId: id, kind: "handed_over" } })).toBe(1);
  expect(await prisma.conversationMessage.count({ where: { conversationId: id, note: true } })).toBe(1);
});

test("Ask a person while the AI is writing says so, and hands nothing over", async () => {
  const { project, auth, conversation } = await setup();
  await widgetStartConversation(project.slug, auth, QUESTION);
  // A running turn's lease.
  const { id } = await conversation();
  await prisma.conversation.update({ where: { id }, data: { pathDueAt: new Date(Date.now() + 5 * 60_000) } });
  expect(await widgetAskPerson(project.slug, auth, 1)).toEqual({ error: "The AI is answering. Try again in a moment." });
  expect(await conversation()).toMatchObject({ handledBy: "AI" });
  expect(await prisma.conversationEvent.count({ where: { conversationId: id, kind: "handed_over" } })).toBe(0);
});
