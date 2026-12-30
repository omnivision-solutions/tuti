import { type Prisma, prisma } from "@tuti/db";
import { AI_TURN_TRANSLATION_WAIT_MS, grantCredits, handlers } from "@tuti/jobs";
import { ANSWER_MIN_SIMILARITY, articleChunkText, MAX_MESSAGE_LENGTH } from "@tuti/shared";
import { configFile, creditsOn, type ModelFake, startModelFake, startWebhookReceiver, type WebhookReceiver } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from "vitest";

// What the path leaves to `after`: counted here, and the turn run by hand (without its wait), as Next.js would once the
// request has answered.
const later = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after: (task: () => unknown) => void later.push(task) }));

import { POST as inboxDueRoute } from "@/app/api/inbox/due/route";
import { AUTOMATED_REPLIES_PER_HOUR } from "@/lib/workflows";
import { call } from "@/test/call";
import { actAs, callerAs, createProject, signUp } from "@/test/helpers";
import { postEmail, rawEmail } from "@/test/inbound";
import { mailbox } from "@/test/mailbox";

import { reportRange } from "@/lib/report-range";

import { AI_TURN_GIVE_UP_MS, runAiTurn } from "./ai-turn";
import { ASKS_PER_PROJECT_PER_HOUR } from "./operations/docs-ask";
import { summarize } from "./operations/docs-escalate";
import { mailSubdomain, supportAddress } from "./inbound";
import { createArticle, publishArticle } from "./operations/docs";
import { replyToConversation, updateConversation } from "./operations/conversations";
import { updateAiFirst } from "./operations/ai-first";
import { aiReport } from "./operations/reports";
import { createWorkflow } from "./operations/workflows";
import { upsertProjectUser } from "./project-users";
import { runDueInbox, runSpamChecks } from "./spam-models";

/**
 * The AI's turn in a conversation (docs/plan.md, Inbox automation, W12): a new email conversation starts with the AI where
 * "AI answers first" is on for email; once the request has answered, the AI answers the user's messages since the last
 * reply from the docs, or hands over (the user asked for a person, no answer, an off-limits topic, the AI unavailable,
 * the cap), checking again under the conversation's lock before it writes.
 */

const DOMAIN = "tuti.email";
const SENDER = "e2e-sender@example.com";
const QUESTION = "How do I export my data?";
const log = { info: () => {}, warn: () => {} };

let model: ModelFake;
// The project's webhook endpoint: local, so nothing reaches the network.
let receiver: WebhookReceiver;
beforeAll(async () => {
  [model, receiver] = await Promise.all([startModelFake(), startWebhookReceiver()]);
});
afterAll(() => Promise.all([model.embeddings.close(), model.close(), receiver.close()]));

beforeEach(() => {
  // The decision model says the sections found answer it (docs-ask.db.test.ts owns when it says they don't).
  model.otherwiseDecide({ answerable: 0.9 }, "");
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true");
  for (const [name, value] of Object.entries(model.env)) {
    vi.stubEnv(name, value);
  }
  model.embeddings.setVector(QUESTION, [1, 0]);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  later.length = 0;
  // The file's tests share its database, and the inbox-due job reads every project's: nothing a test left due (a turn
  // never run, a hold) is found by a later test's job, however long the tests took.
  await prisma.conversation.updateMany({ where: { OR: [{ pathDueAt: { not: null } }, { spamHeldAt: { not: null } }] }, data: { pathDueAt: null, spamHeldAt: null } });
  // Every scripted answer was used, and nothing asked the models unscripted.
  model.done();
  model.requests.length = 0;
  model.decisions.length = 0;
});

const answer = (text: string) => JSON.stringify({ answer: text, sources: ["s1"] });

async function setup({ aiFirst = true } = {}) {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const projectId = project.id;
  // Votes from chat on too: an email conversation never gets the card, so its turn never asks whether it's a feature request.
  await prisma.project.update({ where: { id: projectId }, data: { supportInbox: true, emailAiFirst: aiFirst, chatVotes: true } });
  await prisma.webhook.create({
    data: { projectId, url: receiver.url, secret: "secret", events: ["conversation.created", "conversation.message_created", "conversation.handed_over"], createdById: owner.id },
  });
  const admin = { actor: { kind: "user" as const, userId: owner.id }, projectId };
  // An article whose one section answers QUESTION.
  const text = "Settings → Export downloads everything as CSV.";
  model.embeddings.setVector(articleChunkText("Exporting", { heading: "", text }), [ANSWER_MIN_SIMILARITY + 0.1, Math.sqrt(1 - (ANSWER_MIN_SIMILARITY + 0.1) ** 2)]);
  const article = await call(createArticle, admin, { title: "Exporting", body: text });
  await call(publishArticle, admin, { slug: article.slug });
  const to = supportAddress(await mailSubdomain(projectId), DOMAIN);
  actAs(null);
  const conversation = (number = 1) => prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId, number } } });
  return {
    owner,
    admin,
    projectId,
    conversation,
    /** An email from SENDER (DMARC passed) starting a conversation. */
    mail: async (body = QUESTION, auth?: string) => {
      expect(await postEmail(rawEmail({ from: SENDER, to, subject: "Exporting", body }), { recipient: to, auth })).toEqual({ status: 200, body: { outcome: "added" } });
    },
    /** SENDER's reply by email. */
    reply: async (body: string, number = 1) => {
      const recipient = supportAddress(await mailSubdomain(projectId), DOMAIN, (await conversation(number)).replyToken);
      expect(await postEmail(rawEmail({ from: SENDER, to: recipient, subject: "Re: Exporting", body }), { recipient })).toEqual({ status: 200, body: { outcome: "added" } });
    },
    /** The turn, as `after` runs it. */
    turn: async (number = 1) => runAiTurn((await conversation(number)).id),
    /** Who has it, whether a turn is due, and its thread (notes marked). */
    state: async (number = 1) => {
      const { id, handledBy, pathDueAt } = await conversation(number);
      const messages = await prisma.conversationMessage.findMany({ where: { conversationId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { author: true, body: true, note: true } });
      return { handledBy, due: pathDueAt !== null, thread: messages.map((m) => `${m.note ? "note " : ""}${m.author}: ${m.body.split("\n")[0]}`) };
    },
    handovers: async () =>
      (await prisma.conversationEvent.findMany({ where: { conversation: { projectId }, kind: "handed_over" }, orderBy: { createdAt: "asc" }, select: { details: true } })).map(
        (row) => (row.details as { reason: string }).reason,
      ),
    told: async () =>
      (await prisma.webhookDelivery.findMany({ where: { webhook: { projectId } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { event: true, payload: true } })).map(
        (delivery) => `${delivery.event}${delivery.event === "conversation.handed_over" ? ` ${(delivery.payload as { data: { reason: string } }).data.reason}` : ""}`,
      ),
    questions: () => prisma.docsQuestion.findMany({ where: { projectId }, orderBy: { createdAt: "asc" }, select: { source: true, status: true, conversationId: true, question: true } }),
  };
}

/**
 * A job as the worker (Hatchet) runs it: its requests to the web app (APP_URL) reach the route here, the local fakes'
 * (the model's) go to them, and any other request fails. Only for the job: what it queues, and the turn it starts, run
 * inline again.
 */
async function onWorker<T>(job: () => Promise<T>): Promise<T> {
  vi.stubEnv("JOBS_DRIVER", "hatchet");
  vi.stubEnv("APP_URL", "https://tuti.example");
  vi.stubEnv("BETTER_AUTH_SECRET", process.env.BETTER_AUTH_SECRET || "test-secret-at-least-32-characters-long");
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.origin === "https://tuti.example") {
      return inboxDueRoute(new Request(url, init));
    }
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      return realFetch(input, init);
    }
    throw new Error(`Unexpected request to ${url.origin}`);
  });
  try {
    return await job();
  } finally {
    vi.stubEnv("JOBS_DRIVER", "inline");
    vi.unstubAllGlobals();
  }
}

/** The emails a teammate got. */
const teamEmails = (address: string) => mailbox.emails.filter((email) => email.to.includes(address)).length;

test("an email from a customer's address gets their app's properties only where its domain proved it (DMARC): anyone can type an address", async () => {
  const { projectId, mail, turn } = await setup();
  await upsertProjectUser(projectId, "user-7", { name: "Sam", email: SENDER, properties: { plan: "Tier 1" } });
  const customerSent = () => {
    const user = model.requests.at(-1)!.user;
    return (JSON.parse(user.slice(user.indexOf("{"))) as { customer?: unknown }).customer;
  };
  // Not proven (its domain has no DMARC): linked to nobody, so no properties. (It's the team's too: the AI never emails an
  // automated reply to mail it can't prove came from that address, whoever it claims to be.)
  await mail(QUESTION, "spf=pass dkim=none dmarc=none");
  expect(await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId, number: 1 } }, select: { userId: true, handledBy: true } })).toEqual({ userId: null, handledBy: "TEAM" });
  expect(await turn(1)).toBe("nothing");
  expect(model.requests).toEqual([]);

  await mail(QUESTION);
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("On Tier 1, go to Settings → Export."), undefined, QUESTION);
  expect(await turn(2)).toBe("answered");
  expect(customerSent()).toEqual({ Plan: "Tier 1" });
});

test("a new email conversation starts with the AI, which answers from the docs once the request has answered; its answer is emailed and the team hears nothing", async () => {
  const { owner, mail, turn, state, told, questions, conversation } = await setup();
  await mail();
  // In English, as the translation check leaves a message in the team's language.
  await prisma.conversation.update({ where: { id: (await conversation()).id }, data: { language: "en" } });
  // With the AI, its turn due, nobody on the team told.
  expect(await state()).toEqual({ handledBy: "AI", due: true, thread: [`USER: ${QUESTION}`] });
  expect(later).toHaveLength(1);
  expect(teamEmails(owner.email)).toBe(0);

  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  expect(await turn()).toBe("answered");
  expect(Object.keys(model.decisions[0]!.questions)).toEqual(["person", "reply"]);
  expect(await state()).toEqual({ handledBy: "AI", due: false, thread: [`USER: ${QUESTION}`, "AI: Go to Settings → Export."] });
  const { id } = await conversation();
  expect(await questions()).toEqual([{ source: "INBOX", status: "ANSWERED", conversationId: id, question: QUESTION }]);
  expect(await told()).toEqual(["conversation.created"]);
  // The answer keeps the conversation's language as it was when written (its translation for the team goes from it,
  // whatever the customer writes in next).
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: id, author: "AI" }, select: { language: true } })).toEqual({ language: "en" });
  // With its source, emailed to the sender (DMARC passed) as an automatic reply.
  await prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '2 minutes' WHERE "conversationId" = ${id}`;
  await handlers.sendConversationReplies({}, log);
  const sent = mailbox.emails.filter((email) => email.to.includes(SENDER));
  expect(sent).toHaveLength(1);
  expect(sent[0]!.text).toContain("Go to Settings → Export.");
  expect(sent[0]!.text).toContain("Sources: Exporting (");
  expect(sent[0]!.headers["auto-submitted"]).toBe("auto-replied");
  // From the project's name, with no name of the AI's set (W14).
  const { name } = await prisma.project.findFirstOrThrow({ where: { conversations: { some: { id } } }, select: { name: true } });
  expect(sent[0]!.from).toMatch(new RegExp(`^"${name}" <`));
  expect(teamEmails(owner.email)).toBe(0);

  // Run again: nothing more.
  expect(await turn()).toBe("nothing");
  expect((await state()).thread).toHaveLength(2);
});

test("a question in another language, far from the docs as written, is searched in the team's language too: the turn steps aside while its translation is coming, however long it takes, and the translation starts it; the model still gets the user's words", async () => {
  const { admin, projectId, mail, turn, state, conversation, questions } = await setup();
  // As written, too far from setup's "Exporting" (0.25 alike), which its English translation (QUESTION) is close to. Two
  // more articles: one close to the words as written only, one close to both (sent to the model once).
  const GERMAN = "Wie kann ich meine Datn exportieren?";
  model.embeddings.setVector(GERMAN, [0.5, 0, Math.sqrt(0.75)]);
  for (const [title, vector] of [
    ["Daten", [0, 0, 1]],
    ["Both", [0.6, 0, 0.8]],
  ] as const) {
    model.embeddings.setVector(articleChunkText(title, { heading: "", text: `${title}.` }), [...vector]);
    await call(publishArticle, admin, { slug: (await call(createArticle, admin, { title, body: `${title}.` })).slug });
  }
  actAs(null);
  await mail(GERMAN);
  // Translation on once the message is in: its job is still to run when the turn starts, half a minute on (a long
  // message, a queue). The turn steps aside, leaving the conversation due as it was, not held by a turn.
  await prisma.project.update({ where: { id: projectId }, data: { translateConversations: true } });
  const { id, pathDueAt } = await conversation();
  await prisma.conversationMessage.updateMany({ where: { conversationId: id }, data: { createdAt: new Date(Date.now() - 30_000) } });
  expect(await turn()).toBe("nothing");
  expect((await conversation()).pathDueAt).toEqual(pathDueAt);

  // The job on the worker, which asks the web app to run the turn once the message is translated.
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: id, author: "USER" } });
  model.decide({ needs_translation: 0.99, own_words: 0.99 });
  model.reply(JSON.stringify({ language: "de", segments: { "1": QUESTION } }));
  const queued = later.length;
  await onWorker(() => handlers.translateMessage({ messageId: message.id, projectId }, log));
  // Run once the web app's request has answered.
  expect(later).toHaveLength(queued + 1);
  model.decide({ person: 0.05, reply: 0.9 });
  model.reply(answer("Gehen Sie zu Einstellungen → Export."));
  // Its answer, translated for the team once it's in.
  model.reply(JSON.stringify({ segments: { "1": "Go to Settings → Export.<br/><br/>Sources: Both (<x1/>)" } }), undefined, "Gehen Sie zu Einstellungen");
  expect(await later.at(-1)!()).toBe("answered");
  const { body, teamText, language } = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: id, author: "AI" } });
  expect({ body: body.split("\n")[0], teamText: teamText?.split("\n")[0], language }).toEqual({ body: "Gehen Sie zu Einstellungen → Export.", teamText: "Go to Settings → Export.", language: "de" });
  // The answer's request: the last is its translation.
  const asked = model.requests.at(-2)!.user;
  const prompt = JSON.parse(asked.slice(asked.indexOf("{"))) as { question: string; sections: { article: string }[] };
  expect(prompt.question).toBe(GERMAN);
  // Each search's closest first, taking turns.
  expect(prompt.sections.map((section) => section.article)).toEqual(["Both", "Daten", "Exporting"]);
  expect((await state()).thread).toEqual([`USER: ${GERMAN}`, "AI: Gehen Sie zu Einstellungen → Export."]);
  expect(await questions()).toEqual([{ source: "INBOX", status: "ANSWERED", conversationId: id, question: GERMAN }]);
});

test("a message the translation job settles within the turn's wait for more (one in the team's language) is left to the request's turn, after the wait", async () => {
  const { projectId, mail, conversation } = await setup();
  await mail();
  await prisma.project.update({ where: { id: projectId }, data: { translateConversations: true } });
  const { id, pathDueAt } = await conversation();
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: id, author: "USER" } });
  // Settled a second after it's written, whatever the test's own pace.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(message.createdAt.getTime() + 1000);
  onTestFinished(() => void vi.useRealTimers());
  model.decide({ needs_translation: 0.01, own_words: 0.99 });
  const queued = later.length;
  await onWorker(() => handlers.translateMessage({ messageId: message.id, projectId }, log));
  // No turn started ("hi", then the question, still get one), and the request's is still due.
  expect(later).toHaveLength(queued);
  expect((await conversation()).pathDueAt).toEqual(pathDueAt);
});

test("a translation that fails on its last try starts the turn all the same, which answers from the user's words", async () => {
  const { projectId, mail, state, conversation } = await setup();
  await mail();
  await prisma.project.update({ where: { id: projectId }, data: { translateConversations: true } });
  const { id } = await conversation();
  await prisma.conversationMessage.updateMany({ where: { conversationId: id }, data: { createdAt: new Date(Date.now() - 30_000) } });
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: id, author: "USER" } });
  // Whatever went wrong (the database went away), out of tries.
  vi.spyOn(prisma.conversationMessage, "findUnique").mockRejectedValueOnce(new Error("The database went away"));
  const queued = later.length;
  expect(await onWorker(() => handlers.translateMessage({ messageId: message.id, projectId }, log))).toEqual({ failed: "error" });
  expect(later).toHaveLength(queued + 1);
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  expect(await later.at(-1)!()).toBe("answered");
  expect((await state()).thread).toEqual([`USER: ${QUESTION}`, "AI: Go to Settings → Export."]);
});

test("a translation that never starts the turn (the job lost, or slow past a minute): the inbox's minute runs it without it", async () => {
  const { projectId, mail, state, conversation } = await setup();
  await mail();
  // Translation on once the message is in, and its job never run.
  await prisma.project.update({ where: { id: projectId }, data: { translateConversations: true } });
  const { id } = await conversation();
  await prisma.conversationMessage.updateMany({ where: { conversationId: id }, data: { createdAt: new Date(Date.now() - AI_TURN_TRANSLATION_WAIT_MS - 1000) } });
  await prisma.conversation.update({ where: { id }, data: { pathDueAt: new Date(Date.now() - 1000) } });
  expect(await runDueInbox()).toEqual({ checked: 1 });
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  expect(await later.at(-1)!()).toBe(1);
  expect(await state()).toEqual({ handledBy: "AI", due: false, thread: [`USER: ${QUESTION}`, "AI: Go to Settings → Export."] });
});

test("a message written before translation was on, which no translation will settle, holds up no later message's turn", async () => {
  const { projectId, mail, reply, turn, conversation } = await setup();
  await mail();
  const { id } = await conversation();
  await prisma.conversationMessage.updateMany({ where: { conversationId: id }, data: { createdAt: new Date(Date.now() - 2 * AI_TURN_TRANSLATION_WAIT_MS) } });
  await prisma.project.update({ where: { id: projectId }, data: { translateConversations: true } });
  // The follow-up's translation, in its request: in the team's language.
  const FOLLOW_UP = "I also need the comments exported.";
  model.decide({ needs_translation: 0.01, own_words: 0.99 });
  await reply(FOLLOW_UP);
  model.embeddings.setVector(`${QUESTION}\n\n${FOLLOW_UP}`, [1, 0]);
  model.decide({ person: 0.05, reply: 0.9 });
  model.reply(answer("Go to Settings → Export."));
  expect(await turn()).toBe("answered");
});

test("a question in another language whose translation names an off-limits topic is handed over as off-limits, not answered from the docs", async () => {
  const { projectId, mail, turn, handovers, conversation } = await setup();
  const GERMAN = "Wie kann ich meine Datn exportieren?";
  model.embeddings.setVector(GERMAN, [0.5, 0, Math.sqrt(0.75)]);
  // The team's topic in its own language: only the translation (QUESTION, close to setup's "Exporting") has it.
  await prisma.project.update({ where: { id: projectId }, data: { assistantOffLimits: ["export"] } });
  actAs(null);
  await mail(GERMAN);
  // Translation on once the message is in, as in the test above, and its job run by hand before the turn.
  await prisma.project.update({ where: { id: projectId }, data: { translateConversations: true } });
  const { id } = await conversation();
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: id, author: "USER" } });
  model.decide({ needs_translation: 0.99, own_words: 0.99 });
  model.reply(JSON.stringify({ language: "de", segments: { "1": QUESTION } }));
  await handlers.translateMessage({ messageId: message.id, projectId }, log);
  model.decide({ person: 0.05, reply: 0.9 });
  model.reply("They want to export their data.", undefined, "askedBefore");
  expect(await turn()).toBe("handed_over");
  expect(await handovers()).toEqual(["off_limits"]);
});

test("an email's images aren't read: it's answered from its text, as before", async () => {
  const { mail, turn, conversation } = await setup();
  await mail();
  // An attachment saying it's a PNG (mail clients' types can be wrong): no file behind it, so reading it would fail.
  const { id, projectId } = await conversation();
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: id } });
  await prisma.conversationAttachment.create({ data: { projectId, messageId: message.id, key: `attachments/${projectId}/photo`, filename: "photo.png", contentType: "image/png", size: 100 } });
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  expect(await turn()).toBe("answered");
  expect(model.requests.at(-1)!.images).toBeUndefined();
});

test("the AI's emailed answer comes from the name the team gave it, at the project (W14)", async () => {
  const { admin, mail, turn, conversation, projectId } = await setup();
  expect(await call(updateAiFirst, admin, { name: "  Ada  " })).toMatchObject({ name: "Ada", email: true });
  await mail();
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  expect(await turn()).toBe("answered");
  const { id } = await conversation();
  await prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '2 minutes' WHERE "conversationId" = ${id}`;
  await handlers.sendConversationReplies({}, log);
  const { name } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true } });
  const sent = mailbox.emails.filter((email) => email.to.includes(SENDER) && email.from.startsWith(`"Ada at ${name}" <`));
  expect(sent).toHaveLength(1);
  expect(sent[0]!.text).toContain("Ada");
});

test("asking for a person hands it over with a summary for the team, told by email and conversation.handed_over; the team's reply is the team's", async () => {
  const { owner, admin, mail, reply, turn, state, handovers, told } = await setup();
  await mail();
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  await turn();

  await reply("A person please");
  expect((await state()).due).toBe(true);
  model.decide({ person: 0.95, reply: 0.9 }, "A person please");
  // The team has it, and is told, before the summary is asked for.
  let before: unknown;
  model.reply("They want to talk to a person about exporting.", async () => {
    before = [(await state()).handledBy, await told()];
  }, "askedBefore");
  expect(await turn()).toBe("handed_over");
  expect(before).toEqual(["TEAM", ["conversation.created", "conversation.message_created", "conversation.handed_over user_asked"]]);
  expect(await state()).toEqual({
    handledBy: "TEAM",
    due: false,
    thread: [`USER: ${QUESTION}`, "AI: Go to Settings → Export.", "USER: A person please", "note AI: Summary: They want to talk to a person about exporting."],
  });
  expect(await handovers()).toEqual(["user_asked"]);
  expect(await told()).toEqual(["conversation.created", "conversation.message_created", "conversation.handed_over user_asked"]);
  expect(teamEmails(owner.email)).toBe(1);
  // The summary's request had the question the decision model answered, and the earlier one.
  expect(model.requests.at(-1)!.messages.at(-1)!.content).toContain(QUESTION);
  // Written for the team, in its language, whatever the user wrote in.
  expect(model.requests.at(-1)!.messages[0]!.content).toContain("in English (the team's language");

  await call(replyToConversation, admin, { number: 1, body: "Hi, I'm Olive." });
  // Their next message goes to the team: the AI is silent.
  await reply("Thanks Olive");
  expect(await state()).toMatchObject({ handledBy: "TEAM", due: false });
  expect(later).toHaveLength(2);
});

test("the team's summary is in the team's language, else the project's, whatever the user wrote in", async () => {
  const { projectId } = await setup();
  const asked = { question: "Comment exporter mes données ?", askedBefore: [], answer: null, notHelpful: false, note: null };
  await prisma.project.update({ where: { id: projectId }, data: { language: "fr", teamLanguage: "de" } });
  model.reply("Sie möchten ihre Daten exportieren.", undefined, "askedBefore");
  expect(await summarize(projectId, asked)).toBe("Sie möchten ihre Daten exportieren.");
  expect(model.requests.at(-1)!.messages[0]!.content).toContain("in German (the team's language");
  await prisma.project.update({ where: { id: projectId }, data: { teamLanguage: null } });
  model.reply("Ils veulent exporter leurs données.", undefined, "askedBefore");
  await summarize(projectId, asked);
  expect(model.requests.at(-1)!.messages[0]!.content).toContain("in French (the team's language");
});

test("the team's summary keeps whole sentences: thinking kept low with room to finish, and a long one cut at a sentence's end", async () => {
  const { projectId } = await setup();
  const asked = { question: "Here's our newsletter, pasted in full.", askedBefore: [], answer: null, notHelpful: false, note: null };
  const sentence = (n: number) => `Sentence ${n} says what they pasted and what the team could ask them about it next.`;
  model.reply(Array.from({ length: 8 }, (_, i) => sentence(i + 1)).join(" "), undefined, "askedBefore");
  const summary = (await summarize(projectId, asked))!;
  expect(model.requests.at(-1)).toMatchObject({ maxTokens: 1000, reasoning: { effort: "low" } });
  expect(summary).toBe(Array.from({ length: 6 }, (_, i) => sentence(i + 1)).join(" "));
  // One long sentence: its words that fit, never half a word.
  const long = `They pasted ${"a very long newsletter ".repeat(30)}with no question.`;
  model.reply(long, undefined, "askedBefore");
  const words = (await summarize(projectId, asked))!;
  expect(words.length).toBeLessThanOrEqual(500);
  expect(words.endsWith("…") && long.startsWith(words.slice(0, -1)) && long[words.length - 1]).toBe(" ");
  // Cut right before a space: the last word is whole, so it's kept.
  model.reply(`${"x".repeat(494)} word and more.`, undefined, "askedBefore");
  expect(await summarize(projectId, asked)).toBe(`${"x".repeat(494)} word…`);
  // A short sentence, then a long one: the long one's words that fit, not the short one alone.
  model.reply(`They need billing help. They asked ${"about the invoice and the plan ".repeat(20)}today.`, undefined, "askedBefore");
  const both = (await summarize(projectId, asked))!;
  expect(both).toBe(`They need billing help. They asked ${"about the invoice and the plan ".repeat(15).trimEnd()}…`);
  // A short word, then a long link: the link is cut, not thrown away.
  model.reply(`See https://example.com/${"x".repeat(600)}`, undefined, "askedBefore");
  expect(await summarize(projectId, asked)).toBe(`See https://example.com/${"x".repeat(475)}…`);
  // No spaces to cut back to (emoji): within the limit, never half a character.
  model.reply("🎉".repeat(300), undefined, "askedBefore");
  const emoji = (await summarize(projectId, asked))!;
  expect(emoji).toBe(`${"🎉".repeat(249)}…`);
  model.reply("🇫🇷".repeat(130), undefined, "askedBefore");
  expect(await summarize(projectId, asked)).toBe(`${"🇫🇷".repeat(124)}…`);
});

test("Reporting counts a conversation the AI answered as handled, and one it handed over as passed to the team, each with its conversation", async () => {
  const { projectId, mail, turn } = await setup();
  await mail();
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  await turn(1);
  await mail("Do you sell gift cards?");
  model.decide({ person: 0.05, reply: 0.9 }, "gift cards");
  model.reply("They ask about gift cards.", undefined, "askedBefore");
  await turn(2);
  const report = await aiReport(projectId, reportRange(undefined));
  expect(report.totals).toMatchObject({ conversations: 2, escalated: 1, answered: 1 });
  expect(report.conversations.map((c) => [c.turns[0]!.question, c.source, c.escalated, c.turns[0]!.conversation]).sort()).toEqual([
    ["Do you sell gift cards?", "inbox", true, 2],
    [QUESTION, "inbox", false, 1],
  ]);
});

test("each reason to hand over: no answer in the docs, an off-limits topic, a model failing", async () => {
  const { projectId, mail, turn, handovers } = await setup();
  // Nothing in the docs is close: handed over without asking the answer model.
  await mail("Do you sell gift cards?");
  model.decide({ person: 0.05, reply: 0.9 }, "gift cards");
  model.reply("They ask about gift cards.", undefined, "askedBefore");
  expect(await turn(1)).toBe("handed_over");
  expect(await handovers()).toEqual(["no_answer"]);

  // An off-limits topic: the answer model isn't asked.
  await prisma.project.update({ where: { id: projectId }, data: { assistantOffLimits: ["refunds"] } });
  await mail("I want refunds");
  model.decide({ person: 0.05, reply: 0.9 }, "I want refunds");
  model.reply("They want a refund.", undefined, "askedBefore");
  expect(await turn(2)).toBe("handed_over");
  expect((await handovers()).at(-1)).toBe("off_limits");

  // The answer model failing: its answer failed, and the summary fails too (the note is left out).
  await mail();
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.fail(500);
  model.fail(500);
  expect(await turn(3)).toBe("handed_over");
  expect((await handovers()).at(-1)).toBe("answer_failed");
  expect(await prisma.conversationMessage.count({ where: { conversation: { projectId, number: 3 }, note: true } })).toBe(0);

  // Past the project's hourly questions: the AI is off for now, not failing.
  await prisma.docsQuestion.createMany({ data: Array.from({ length: ASKS_PER_PROJECT_PER_HOUR }, () => ({ projectId, askerId: "someone", question: "Old", source: "PORTAL" as const })) });
  await mail();
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply("They ask how to export.", undefined, "askedBefore");
  expect(await turn(4)).toBe("handed_over");
  expect((await handovers()).at(-1)).toBe("ai_off");
});

test("the decision model hands over when it's even a little sure they want a person, and answers whatever may need a reply", async () => {
  const { mail, turn, handovers, state } = await setup();
  // 30% sure they ask for a person: handed over.
  await mail("Can somebody look at this?");
  model.decide({ person: 0.3, reply: 0.9 }, "somebody look");
  model.reply("They want someone to look at it.", undefined, "askedBefore");
  expect(await turn(1)).toBe("handed_over");
  expect(await handovers()).toEqual(["user_asked"]);
  // The question it was asked, with accepting an offer to connect them counted as asking for a person.
  const { criteria } = model.decisions.at(-1)!.questions.person!;
  expect((criteria as { true: string }).true).toContain(`accept an earlier answer's offer to connect them with someone ("yes", "sure", "please do")`);

  // 40% sure it needs a reply: answered, never left silent.
  await mail();
  model.decide({ person: 0.05, reply: 0.4 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  expect(await turn(2)).toBe("answered");
  expect((await state(2)).thread).toEqual([`USER: ${QUESTION}`, "AI: Go to Settings → Export."]);
});

test("thanks after an answer needs no reply: the AI keeps it, with no handover and no gap logged; their next question gets its turn", async () => {
  const { projectId, mail, reply, turn, state, handovers, conversation } = await setup();
  await mail();
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  await turn();
  await reply("Thanks, that worked!");
  model.decide({ person: 0.02, reply: 0.05 }, "that worked");
  // A person's thanks, not an automated message: left open, with no note.
  model.decide({ automated: 0.05 }, "that worked");
  expect(await turn()).toBe("nothing");
  expect(await state()).toEqual({ handledBy: "AI", due: false, thread: [`USER: ${QUESTION}`, "AI: Go to Settings → Export.", "USER: Thanks, that worked!"] });
  expect((await conversation()).status).toBe("OPEN");
  expect(await handovers()).toEqual([]);
  expect(await prisma.docsQuestion.count({ where: { projectId } })).toBe(1);
});

test("a yes to a line the AI sent after its answer (an offer to connect them) is read with it and handed over; the same yes after the answer alone is thanks", async () => {
  const { mail, reply, turn, conversation, handovers } = await setup();
  const offer = "Want me to connect you with someone on the team?";
  // The decision model hands "Yes" over only where it sees the offer it accepts.
  model.otherwiseDecide({ person: 0.95, reply: 0.9 }, offer);
  model.otherwiseDecide({ person: 0.02, reply: 0.05 }, "Yes");
  for (const number of [1, 2]) {
    await mail();
    model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
    model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
    expect(await turn(number)).toBe("answered");
  }
  const { id, projectId } = await conversation(1);
  await prisma.conversationMessage.create({ data: { projectId, conversationId: id, author: "AI", body: offer, channel: "EMAIL", requestId: "offer" } });

  await reply("Yes", 1);
  model.reply("They accepted an offer to talk to someone.", undefined, "askedBefore");
  expect(await turn(1)).toBe("handed_over");
  const asked = model.decisions.filter((decision) => "person" in decision.questions && (decision.state as { message: string }).message === "Yes");
  expect((asked[0]!.state as { earlier: unknown }).earlier).toEqual([{ question: QUESTION, answer: expect.stringMatching(new RegExp(`^Go to Settings → Export\\.[^]*\\n\\n${offer.replace("?", "\\?")}$`)) }]);

  await reply("Yes", 2);
  model.decide({ automated: 0.05 }, "Yes");
  expect(await turn(2)).toBe("nothing");
  expect(await handovers()).toEqual(["user_asked"]);
});

test("a run of long replies after an answer reaches the decision model no longer than one message, its last line kept", async () => {
  const { mail, reply, turn, conversation } = await setup();
  await mail();
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  expect(await turn()).toBe("answered");
  const { id, projectId } = await conversation();
  const offer = "Want me to connect you with someone on the team?";
  for (const [i, body] of ["a".repeat(MAX_MESSAGE_LENGTH), "b".repeat(MAX_MESSAGE_LENGTH), offer].entries()) {
    await prisma.conversationMessage.create({ data: { projectId, conversationId: id, author: "TEAM", body, channel: "EMAIL", createdAt: new Date(Date.now() + i) } });
  }
  await reply("Yes");
  model.decide({ person: 0.95, reply: 0.9 }, "Yes");
  model.reply("They accepted an offer to talk to someone.", undefined, "askedBefore");
  await turn();
  const asked = model.decisions.find((decision) => "person" in decision.questions && (decision.state as { message: string }).message === "Yes")!;
  const [earlier] = (asked.state as { earlier: { answer: string }[] }).earlier;
  expect(earlier!.answer.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
  expect(earlier!.answer.endsWith(offer)).toBe(true);
});

test("an automated email that needs no reply: the AI closes it with a note saying why, in its Activity; writing again opens it with the AI", async () => {
  const { mail, reply, turn, state, conversation } = await setup();
  await mail("Your page is eligible for verification. This is an automated email, please do not reply.");
  model.decide({ person: 0.01, reply: 0.05 }, "eligible");
  model.decide({ automated: 0.95 }, "eligible");
  model.reply("An automated notification from Example Platform about page verification, sent from a no-reply address.", undefined, "eligible");
  expect(await turn()).toBe("closed");
  // Asked with who sent it, and the subject.
  expect(model.decisions.at(-1)!.state).toMatchObject({ from: SENDER, subject: "Exporting" });
  expect(await state()).toEqual({
    handledBy: "AI",
    due: false,
    thread: [
      "USER: Your page is eligible for verification. This is an automated email, please do not reply.",
      "note AI: No reply needed, so I closed it: an automated notification from Example Platform about page verification, sent from a no-reply address. It asks nothing of your team.",
    ],
  });
  const { id, status } = await conversation();
  expect(status).toBe("CLOSED");
  const activity = () => prisma.conversationEvent.findMany({ where: { conversationId: id, kind: "status" }, orderBy: { createdAt: "asc" }, select: { actor: true, details: true } });
  expect(await activity()).toEqual([{ actor: "ai", details: { status: "closed", automated: "email" } }]);

  // They write again: open, the AI's turn due, as with any closed conversation.
  later.length = 0;
  await reply(QUESTION);
  expect(await conversation()).toMatchObject({ status: "OPEN", handledBy: "AI", pathDueAt: expect.any(Date) });
  expect(later).toHaveLength(1);
  expect((await activity()).at(-1)).toEqual({ actor: "user", details: { status: "open", byMessage: true } });
});

test("an automated email whose reason the AI can't write is still closed, its note saying it plainly; one a teammate closes meanwhile is theirs", async () => {
  const { admin, mail, turn, state, conversation } = await setup();
  await mail("Your weekly digest. Do not reply.");
  model.decide({ person: 0.01, reply: 0.05 }, "digest");
  model.decide({ automated: 0.9 }, "digest");
  model.fail(500);
  expect(await turn()).toBe("closed");
  expect((await state()).thread.at(-1)).toBe("note AI: No reply needed, so I closed it: an automated email. It asks nothing of your team.");

  // A teammate closes the next one while the AI writes its reason: no note, and their close the only one in Activity.
  await mail("Your receipt for March. Do not reply.");
  model.decide({ person: 0.01, reply: 0.05 }, "receipt");
  model.decide({ automated: 0.9 }, "receipt");
  model.reply("a receipt from Example Platform", () => call(updateConversation, admin, { number: 2, status: "closed" }), "receipt");
  expect(await turn(2)).toBe("nothing");
  expect(await state(2)).toEqual({ handledBy: "AI", due: false, thread: ["USER: Your receipt for March. Do not reply."] });
  const events = await prisma.conversationEvent.findMany({ where: { conversationId: (await conversation(2)).id, kind: "status" }, select: { actor: true } });
  expect(events).toEqual([{ actor: "teammate" }]);

  // One a teammate snoozes meanwhile stays open and snoozed, with no note.
  await mail("Your invoice is ready. Do not reply.");
  model.decide({ person: 0.01, reply: 0.05 }, "invoice");
  model.decide({ automated: 0.9 }, "invoice");
  const until = new Date(Date.now() + 86_400_000);
  model.reply("an invoice from Example Platform", () => call(updateConversation, admin, { number: 3, snoozedUntil: until.toISOString() }), "invoice");
  expect(await turn(3)).toBe("nothing");
  expect((await state(3)).thread).toEqual(["USER: Your invoice is ready. Do not reply."]);
  expect(await conversation(3)).toMatchObject({ status: "OPEN", snoozedUntil: until });

  // Sample content is left alone, as the close-answered job leaves it.
  await mail("Your trial ends soon. Do not reply.");
  await prisma.conversation.update({ where: { id: (await conversation(4)).id }, data: { sample: true } });
  model.decide({ person: 0.01, reply: 0.05 }, "trial ends");
  model.decide({ automated: 0.9 }, "trial ends");
  model.reply("a trial reminder from Example Platform", undefined, "trial ends");
  expect(await turn(4)).toBe("nothing");
  expect((await state(4)).thread).toEqual(["USER: Your trial ends soon. Do not reply."]);
  expect((await conversation(4)).status).toBe("OPEN");
});

test("an automated email isn't closed over the person writing again, or a teammate taking over, while the AI writes its reason", async () => {
  const { admin, mail, reply, turn, state, conversation } = await setup();
  // They write a real question meanwhile: open, with its own turn due.
  await mail("Your password was changed. Do not reply.");
  model.decide({ person: 0.01, reply: 0.05 }, "password was changed");
  model.decide({ automated: 0.9 }, "password was changed");
  model.reply("a security notice from Example Platform", () => reply("Actually, I can't log in, please help"), "password was changed");
  expect(await turn()).toBe("nothing");
  expect(await conversation()).toMatchObject({ status: "OPEN", handledBy: "AI", pathDueAt: expect.any(Date) });
  expect((await state()).thread).toEqual(["USER: Your password was changed. Do not reply.", "USER: Actually, I can't log in, please help"]);

  // A teammate takes the next one over meanwhile: theirs, open, with no note and nothing closed by the AI.
  await mail("Your export is ready. Do not reply.");
  model.decide({ person: 0.01, reply: 0.05 }, "export is ready");
  model.decide({ automated: 0.9 }, "export is ready");
  model.reply("an export notice from Example Platform", () => call(updateConversation, admin, { number: 2, handledBy: "team" }), "export is ready");
  expect(await turn(2)).toBe("nothing");
  expect(await state(2)).toEqual({ handledBy: "TEAM", due: false, thread: ["USER: Your export is ready. Do not reply."] });
  const { id, status } = await conversation(2);
  expect(status).toBe("OPEN");
  expect(await prisma.conversationEvent.count({ where: { conversationId: id, kind: "status", actor: "ai" } })).toBe(0);
});

test("a request for a person after a long message is still read: the newest text is kept where the messages are too long", async () => {
  const { mail, reply, turn, handovers } = await setup();
  await mail(`My export fails. ${"Here is the log line. ".repeat(150)}`);
  await reply("A person please");
  model.decide({ person: 0.95, reply: 0.9 }, "A person please");
  model.reply("They want a person about a failing export.", undefined, "askedBefore");
  expect(await turn()).toBe("handed_over");
  expect(await handovers()).toEqual(["user_asked"]);
  // What the model read keeps both ends: the question before the pasted log, and their latest words; no longer than the limit.
  const { message } = model.decisions.at(-1)!.state as { message: string };
  expect(message.startsWith("My export fails.")).toBe(true);
  expect(message.endsWith("A person please")).toBe(true);
  expect(message.length).toBe(2000);
});

test("taken over while the AI writes: its answer is dropped", async () => {
  const { admin, mail, turn, state } = await setup();
  await mail();
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), () => call(updateConversation, admin, { number: 1, handledBy: "team" }), QUESTION);
  expect(await turn()).toBe("dropped");
  expect(await state()).toEqual({ handledBy: "TEAM", due: false, thread: [`USER: ${QUESTION}`] });
});

test("a second message while the first turn writes: one answer, to both, and no handover for the first", async () => {
  const { mail, reply, turn, state, handovers } = await setup();
  await mail("hi");
  // The first turn finds nothing in the docs for "hi" and would hand over; the second message arrives meanwhile.
  model.decide({ person: 0.05, reply: 0.9 }, '"hi"', () => reply(QUESTION));
  expect(await turn()).toBe("dropped");
  expect(await handovers()).toEqual([]);
  expect((await state()).handledBy).toBe("AI");

  // The second's turn answers both.
  model.embeddings.setVector(`hi\n\n${QUESTION}`, [1, 0]);
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  expect(await turn()).toBe("answered");
  expect(await state()).toEqual({ handledBy: "AI", due: false, thread: ["USER: hi", `USER: ${QUESTION}`, "AI: Go to Settings → Export."] });
  expect(model.requests.at(-1)!.messages.at(-1)!.content).toContain(`hi\\n\\n${QUESTION}`);
});

/**
 * While a turn is writing (its decision being asked), a teammate takes the conversation over, replies and hands it back to
 * the AI: the AI has it again, and the user's message is the newest of theirs, but the team answered it.
 */
async function answeredByTeamMeanwhile(person: number, afterwards?: () => void) {
  const { owner, admin, projectId, mail, turn, state, handovers } = await setup();
  await mail();
  const { slug } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } });
  model.decide({ person, reply: 0.9 }, QUESTION, async () => {
    // Through tRPC, as the Inbox's Take over and Hand back to the AI save.
    const caller = await callerAs(owner);
    await caller.conversations.update({ project: slug, number: 1, handledBy: "team" });
    await call(replyToConversation, admin, { number: 1, body: "Settings → Export, Sam." });
    await caller.conversations.update({ project: slug, number: 1, handledBy: "ai", ifNobodyWaits: true });
    afterwards?.();
  });
  return { turn, state, handovers };
}

test("a turn still writing when the team took over, replied and handed back posts no answer of its own", async () => {
  const { turn, state, handovers } = await answeredByTeamMeanwhile(0.05);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  expect(await turn()).toBe("dropped");
  expect(await state()).toEqual({ handledBy: "AI", due: false, thread: [`USER: ${QUESTION}`, "TEAM: Settings → Export, Sam."] });
  expect(await handovers()).toEqual([]);
});

test("a turn still writing when the team took over, replied and handed back doesn't hand it over again", async () => {
  const { turn, state, handovers } = await answeredByTeamMeanwhile(0.95);
  expect(await turn()).toBe("dropped");
  expect(await state()).toEqual({ handledBy: "AI", due: false, thread: [`USER: ${QUESTION}`, "TEAM: Settings → Export, Sam."] });
  expect(await handovers()).toEqual([]);
});

test("a turn still writing when the team took over, replied and handed back doesn't hand it over from the handover's fallback either", async () => {
  // The handover's own transaction fails: the next one once the team's acts are done (the summary is written only once it's theirs).
  let armed = false;
  let failed = 0;
  const real = prisma.$transaction.bind(prisma) as (...args: unknown[]) => Promise<unknown>;
  const transactions = vi.spyOn(prisma, "$transaction").mockImplementation(((...args: unknown[]) => {
    if (armed) {
      armed = false;
      failed++;
      return Promise.reject(new Error("connection reset"));
    }
    return real(...args);
  }) as never);
  const { turn, state, handovers } = await answeredByTeamMeanwhile(0.95, () => {
    armed = true;
  });
  expect(await turn()).toBe("dropped");
  transactions.mockRestore();
  expect(failed).toBe(1);
  // Nothing handed over or marked: the fallback found the team's reply.
  expect(await state()).toMatchObject({ handledBy: "AI", thread: [`USER: ${QUESTION}`, "TEAM: Settings → Export, Sam."] });
  expect(await handovers()).toEqual([]);
});

test("two turns at once: one runs, one answer", async () => {
  const { mail, turn, state } = await setup();
  await mail();
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  expect((await Promise.all([turn(), turn()])).sort()).toEqual(["answered", "nothing"]);
  expect((await state()).thread).toEqual([`USER: ${QUESTION}`, "AI: Go to Settings → Export."]);
});

test("a turn started while another runs for the same message leaves it to that one", async () => {
  const { mail, turn, state } = await setup();
  await mail();
  let second: unknown;
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION, async () => {
    second = await turn();
  });
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  expect(await turn()).toBe("answered");
  expect(second).toBe("nothing");
  expect((await state()).thread).toEqual([`USER: ${QUESTION}`, "AI: Go to Settings → Export."]);
});

test("someone a private portal doesn't let in gets no answer from its docs: handed over as the AI is off", async () => {
  const { projectId, mail, turn, state, handovers } = await setup();
  await prisma.project.update({ where: { id: projectId }, data: { portalAccess: "PRIVATE" } });
  await mail();
  model.reply("They ask how to export.", undefined, "askedBefore");
  expect(await turn()).toBe("handed_over");
  expect(await handovers()).toEqual(["ai_off"]);
  expect((await state()).handledBy).toBe("TEAM");
  // Nothing of the docs was read for them: no question asked of them.
  expect(await prisma.docsQuestion.count({ where: { projectId } })).toBe(0);
});

test("a workflow that keeps it with the AI when the user asks for a person: no handover, no summary note, and not counted as passed to the team", async () => {
  const { admin, projectId, mail, reply, turn, state, handovers } = await setup();
  await call(createWorkflow, admin, { name: "Keep", trigger: "about_to_hand_over", conditions: [], actions: [{ kind: "reply_text", text: "Our team is away; the AI can help." }, { kind: "dont_hand_over" }] });
  await mail();
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  await turn();
  await reply("Can I talk to a human?");
  model.decide({ person: 0.95, reply: 0.9 }, "talk to a human");
  expect(await turn()).toBe("kept");
  expect(await handovers()).toEqual([]);
  expect(await state()).toEqual({
    handledBy: "AI",
    due: false,
    thread: [`USER: ${QUESTION}`, "AI: Go to Settings → Export.", "USER: Can I talk to a human?", "AI: Our team is away; the AI can help."],
  });
  expect(await prisma.docsQuestion.findMany({ where: { projectId }, select: { escalatedAt: true } })).toEqual([{ escalatedAt: null }]);
});

test("a handover that fails and falls back still counts the AI's conversation as passed to the team", async () => {
  const { projectId, mail, reply, turn, state, handovers } = await setup();
  await mail();
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  await turn();
  await reply("A person please");
  model.decide({ person: 0.95, reply: 0.9 }, "A person please");
  model.reply("They want a person.", undefined, "askedBefore");
  // The handover's own transaction fails: its fallback gives it to the team.
  // Only that one: every later transaction (the fallback's) is the real one.
  const failure = new Error("connection reset");
  const transactions = vi.spyOn(prisma, "$transaction").mockImplementationOnce((() => Promise.reject(failure)) as never);
  expect(await turn()).toBe("handed_over");
  // It was the fallback: the forced failure happened, then the fallback's own transaction, then the summary's note.
  expect(transactions.mock.results).toHaveLength(3);
  await expect(transactions.mock.results[0]!.value).rejects.toBe(failure);
  transactions.mockRestore();
  expect((await state()).thread.at(-1)).toBe("note AI: Summary: They want a person.");
  expect(await state()).toMatchObject({ handledBy: "TEAM", due: false });
  expect(await handovers()).toEqual(["user_asked"]);
  expect(await prisma.docsQuestion.findMany({ where: { projectId }, select: { escalatedAt: true } })).toEqual([{ escalatedAt: expect.any(Date) }]);
});

test("out of credits: a new conversation goes to the team as the AI is off, and one the AI has is handed over on its next message", async () => {
  vi.stubEnv("TUTI_CONFIG", creditsOn());
  const { projectId, mail, reply, turn, state, handovers } = await setup();
  await grantCredits(projectId, "MANUAL", 100, { days: null });
  await mail();
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  await turn();
  await prisma.creditGrant.deleteMany({ where: { projectId } });

  await reply("And on mobile?");
  // The AI has it, but can't answer: handed over at once, asking nothing.
  expect(await state()).toMatchObject({ handledBy: "TEAM", due: false });
  expect(await handovers()).toEqual(["ai_off"]);
  expect(later).toHaveLength(1);

  await mail("Something else");
  expect(await state(2)).toMatchObject({ handledBy: "TEAM", due: false });
  expect(await handovers()).toEqual(["ai_off", "ai_off"]);

  // Running out while the turn reads the message: the AI is off for the answer, not failing.
  await grantCredits(projectId, "MANUAL", 100, { days: null });
  await mail();
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION, () => prisma.creditGrant.deleteMany({ where: { projectId } }));
  expect(await turn(3)).toBe("handed_over");
  expect(await handovers()).toEqual(["ai_off", "ai_off", "ai_off"]);
});

test("an email the spam filter holds gets no turn till it's released; one it files never does", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ spam: { decisions: { model: "acme/decider" } } }));
  const { projectId, mail, conversation, state, turn } = await setup();
  await prisma.project.update({ where: { id: projectId }, data: { spamGuidance: "SEO pitches are spam" } });
  await mail();
  expect(await state()).toMatchObject({ handledBy: "TEAM", due: true });
  expect(await turn()).toBe("nothing");
  model.decide({ spam: 0.1 }, '"examples":{"spam":');
  expect(await runSpamChecks((await conversation()).id)).toBe(true);
  // Released: the AI's now, its turn due.
  expect(await state()).toMatchObject({ handledBy: "AI", due: true });
  expect(later).toHaveLength(2);

  await mail("Rank #1 on Google");
  model.decide({ spam: 0.99 }, '"examples":{"spam":');
  expect(await runSpamChecks((await conversation(2)).id)).toBe(true);
  expect(await state(2)).toMatchObject({ handledBy: "TEAM", due: false });
  expect(await turn(2)).toBe("nothing");
});

test("sample articles alone aren't docs to answer from: the conversation goes to the team as the AI is off", async () => {
  const { projectId, mail, state, handovers } = await setup();
  await prisma.article.updateMany({ where: { projectId }, data: { sample: true } });
  await mail();
  expect(await state()).toMatchObject({ handledBy: "TEAM", due: false });
  expect(await handovers()).toEqual(["ai_off"]);
  expect(later).toHaveLength(0);
});

test("“AI answers first” off for email: the conversation goes to the team as before", async () => {
  const { mail, state, handovers } = await setup({ aiFirst: false });
  await mail();
  expect(await state()).toMatchObject({ handledBy: "TEAM", due: false });
  expect(await handovers()).toEqual(["ai_off"]);
  expect(later).toHaveLength(0);
});

test("an email whose sender isn't proven (no DMARC record) goes to the team: the AI's answer could never reach them", async () => {
  const { owner, mail, state, handovers } = await setup();
  await mail(QUESTION, "spf=pass dkim=none dmarc=none");
  expect(await state()).toMatchObject({ handledBy: "TEAM", due: false });
  expect(await handovers()).toEqual(["ai_off"]);
  expect(later).toHaveLength(0);
  expect(teamEmails(owner.email)).toBe(1);
});

test("giving a message to the AI failing hands it over as the AI's answer failing, a new conversation's and a reply's, and the team is told; a check before it failing, as the AI being off", async () => {
  const { owner, projectId, mail, reply, turn, state, handovers } = await setup();
  // The checks failing (whether the AI is available): the AI was never going to answer, so it's off.
  vi.spyOn(prisma.article, "findFirst").mockRejectedValueOnce(new Error("database blip"));
  await mail();
  expect(await state()).toMatchObject({ handledBy: "TEAM", due: false });
  expect(await handovers()).toEqual(["ai_off"]);
  expect(teamEmails(owner.email)).toBe(1);

  // The handoff itself failing (toAi's lock on the conversation), once the checks said the AI answers it.
  type Run = (tx: Prisma.TransactionClient) => Promise<unknown>;
  const transaction = prisma.$transaction.bind(prisma) as unknown as (fn: unknown) => Promise<unknown>;
  const failHandoff = () =>
    vi.spyOn(prisma, "$transaction").mockImplementation(((fn: Run | unknown[]) =>
      typeof fn !== "function"
        ? transaction(fn)
        : transaction((tx: Prisma.TransactionClient) =>
            fn(
              new Proxy(tx, {
                get: (target, key) => {
                  const value = Reflect.get(target, key) as unknown;
                  if (key === "$queryRaw") {
                    return (strings: TemplateStringsArray, ...values: unknown[]) =>
                      strings.join("?").includes('"emailVerified" FROM "conversation"') ? Promise.reject(new Error("database blip")) : target.$queryRaw(strings, ...values);
                  }
                  return typeof value === "function" ? value.bind(target) : value;
                },
              }),
            ),
          )) as never);
  const failing = failHandoff();
  await mail("Another question");
  failing.mockRestore();
  expect(await state(2)).toMatchObject({ handledBy: "TEAM", due: false });
  expect(await handovers()).toEqual(["ai_off", "answer_failed"]);
  expect(teamEmails(owner.email)).toBe(2);

  await mail("A third question");
  model.decide({ person: 0.05, reply: 0.9 }, "A third question");
  model.reply("They ask a third question.", undefined, "askedBefore");
  await turn(3);
  // Handed over for no answer; given back to the AI over the API, its next reply fails to reach the AI.
  await prisma.conversation.update({ where: { projectId_number: { projectId, number: 3 } }, data: { handledBy: "AI" } });
  const again = failHandoff();
  await reply("Hello?", 3);
  again.mockRestore();
  expect(await state(3)).toMatchObject({ handledBy: "TEAM", due: false });
  expect(await handovers()).toEqual(["ai_off", "answer_failed", "no_answer", "answer_failed"]);
});

test("past the automated replies' cap the turn hands over without asking anything", async () => {
  const { conversation, mail, reply, turn, handovers } = await setup();
  await mail();
  const { id, projectId } = await conversation();
  await prisma.conversationMessage.createMany({
    data: Array.from({ length: AUTOMATED_REPLIES_PER_HOUR }, (_, i) => ({ projectId, conversationId: id, author: "AI" as const, body: `Reply ${i}`, channel: "EMAIL" as const, requestId: `r${i}` })),
  });
  await reply("Still there?");
  expect(await turn()).toBe("handed_over");
  expect(await handovers()).toEqual(["too_many_replies"]);
});

test("a turn its request never ran is run by the inbox-due job, and handed over once it's 10 minutes old", async () => {
  const { conversation, mail, state, handovers } = await setup();
  await mail();
  const { id } = await conversation();
  // Not due yet: left alone.
  expect(await runDueInbox()).toEqual({ checked: 0 });
  await prisma.conversation.update({ where: { id }, data: { pathDueAt: new Date(Date.now() - 1000) } });
  await prisma.conversationMessage.updateMany({ where: { conversationId: id }, data: { createdAt: new Date(Date.now() - AI_TURN_GIVE_UP_MS - 1000) } });
  model.reply("They ask how to export.", undefined, "askedBefore");
  // Run once the job's request has answered: its model calls never hold the job up.
  expect(await runDueInbox()).toEqual({ checked: 1 });
  expect(await state()).toMatchObject({ handledBy: "AI" });
  await later.at(-1)!();
  expect(await state()).toMatchObject({ handledBy: "TEAM", due: false });
  expect(await handovers()).toEqual(["answer_failed"]);
  expect(await runDueInbox()).toEqual({ checked: 0 });
});

test("the inbox-due job runs only a few leftover turns a minute; the rest stay due for the next", async () => {
  const { projectId, mail } = await setup({ aiFirst: true });
  for (const body of ["One", "Two", "Three", "Four"]) {
    await mail(body);
  }
  await prisma.conversation.updateMany({ where: { projectId }, data: { pathDueAt: new Date(Date.now() - 1000) } });
  expect(await runDueInbox()).toEqual({ checked: 3 });
  // The rest are still due; the three taken are left to their queued turn by the next run.
  expect(await runDueInbox()).toEqual({ checked: 1 });
  expect(await runDueInbox()).toEqual({ checked: 0 });
  // Each queued turn still runs (and claims) its conversations.
  model.otherwiseDecide({ person: 0.05, reply: 0.9 }, '"message"');
  model.otherwise("They ask something.", "askedBefore");
  expect(await (later.at(-2) as () => Promise<number>)()).toBe(3);
});

test("a backlog of older AI turns never delays releasing a spam hold that's due", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ spam: { decisions: { model: "acme/decider" } } }));
  const { projectId, mail, state } = await setup();
  // More turns left behind than a run reads, all older than the hold below (an outage's backlog).
  const hourAgo = new Date(Date.now() - 60 * 60_000);
  await prisma.conversation.createMany({
    data: Array.from({ length: 100 }, (_, i) => ({ projectId, number: 1000 + i, subject: "Left behind", origin: "EMAIL" as const, handledBy: "AI" as const, pathDueAt: hourAgo, createdAt: hourAgo })),
  });
  await prisma.project.update({ where: { id: projectId }, data: { spamGuidance: "SEO pitches are spam" } });
  await mail("A new one");
  expect(await state(1)).toMatchObject({ due: true });
  // Its 2 minutes are up, the models never answered.
  await prisma.conversation.update({ where: { projectId_number: { projectId, number: 1 } }, data: { spamHeldAt: new Date(Date.now() - 3 * 60_000), pathDueAt: new Date(Date.now() - 1000) } });
  // Three turns and the hold, in one run.
  expect(await runDueInbox()).toEqual({ checked: 4 });
  expect(await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId, number: 1 } }, select: { spam: true, spamHeldAt: true } })).toEqual({ spam: false, spamHeldAt: null });
});

test("Straight to a person: a new conversation and a reply to one the AI has go to the team without the AI or “About to go to a person”, counted in Reporting as passed to the team", async () => {
  const { admin, conversation, mail, reply, turn, state, handovers } = await setup();
  await call(createWorkflow, admin, { name: "Billing to a person", trigger: "user_replied", conditions: [], actions: [{ kind: "straight_to_person" }] });
  await call(createWorkflow, admin, { name: "Keep", trigger: "about_to_hand_over", conditions: [], actions: [{ kind: "dont_hand_over" }] });
  await mail();
  model.decide({ person: 0.05, reply: 0.9 }, QUESTION);
  model.reply(answer("Go to Settings → Export."), undefined, QUESTION);
  await turn();
  await reply("About my invoice");
  expect(await state()).toMatchObject({ handledBy: "TEAM", due: false });
  expect(await handovers()).toEqual(["straight_to_person"]);
  // Passed to the team, as Reporting counts it: the question the AI answered before is its thread's.
  expect(await prisma.docsQuestion.findMany({ where: { projectId: (await conversation()).projectId }, select: { escalatedAt: true } })).toEqual([{ escalatedAt: expect.any(Date) }]);

  await call(createWorkflow, admin, { name: "Everyone to a person", trigger: "conversation_started", conditions: [], actions: [{ kind: "straight_to_person" }] });
  await mail("Another question");
  expect(await state(2)).toMatchObject({ handledBy: "TEAM", due: false });
  expect((await handovers()).at(-1)).toBe("straight_to_person");
});
