import { prisma } from "@tuti/db";
import { handlers, noticeText, translateMessage, translationSettings } from "@tuti/jobs";
import { configFile, creditsOn, type ModelFake, startExpoPushFake, startModelFake } from "@tuti/testkit";
import { TRPCError } from "@trpc/server";
import { afterAll, afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from "vitest";

import { call } from "@/test/call";
import { actAs as signIn, callerAs, callerNow, createProject, signUp, type TestUser } from "@/test/helpers";
import { postEmail, rawEmail } from "@/test/inbound";
import { mailbox } from "@/test/mailbox";
import { request } from "@/test/next-headers";
import { widgetSendMessage, widgetStartConversation } from "@/test/widget-messages";
import { PAGE_LANGUAGE_HEADER } from "@/lib/language-addresses";
import { widgetToken } from "@/server/auth/widget-session";

import { mailSubdomain, supportAddress } from "./inbound";
import { handOver, translateAiReply } from "./inbox-path";
import { upsertProjectUser } from "./project-users";
import { addMessage, announceUserMessage, createConversation, getConversation, listConversations, replyToConversation, translateReply } from "./operations/conversations";
import { OperationError } from "./operations/define";
import { listening, notifyInboxNow, subscribeInbox } from "./live";
import { getSupportSettings, updateSupportSettings } from "./operations/support";
import { summarizeConversation } from "./operations/support-ai";
import { createWorkflow, updateWorkflow } from "./operations/workflows";

/** Settings → Inbox › General's Translate conversations and Team language (support.update), as the person acting: `{}`, or why not. */
async function setTranslation(project: string, change: { translate?: boolean; teamLanguage?: string }) {
  try {
    await (await callerNow()).support.update({ project, ...change });
    return {};
  } catch (error) {
    if (error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR") {
      return { error: error.message };
    }
    throw error;
  }
}

/** Who the app's calls below act as: `actAs` signs them in for server actions, and tRPC calls go as them too. */
let acting: TestUser | null = null;
const actAs = (user: TestUser | null) => {
  acting = user;
  signIn(user);
};

/** A call from the Inbox through tRPC, as an action's was: `{}`, the refusal's message, or what went wrong thrown. */
async function fromInbox(run: (caller: Awaited<ReturnType<typeof callerAs>>) => Promise<unknown>) {
  try {
    await run(await callerAs(acting));
    return {};
  } catch (error) {
    if (error instanceof TRPCError && error.cause instanceof OperationError) {
      return { error: error.message };
    }
    throw error instanceof TRPCError && error.cause ? error.cause : error;
  }
}
const retryTranslation = (slug: string, number: number) => fromInbox((caller) => caller.conversations.retryTranslation({ project: slug, number }));

/**
 * Queuing a job fails for the keys in `failing` (Hatchet unreachable), and for the `failingNth` key's call of that number
 * (counted in `queued`, from 1); everything else is queued as it is.
 */
const jobs = vi.hoisted(() => ({ failing: new Set<string>(), failingNth: null as { key: string; n: number } | null, queued: new Map<string, number>(), inputs: [] as { key: string; input: unknown }[] }));
vi.mock("@tuti/jobs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tuti/jobs")>();
  return {
    ...actual,
    enqueue: ((key, input) => {
      const n = (jobs.queued.get(key) ?? 0) + 1;
      jobs.queued.set(key, n);
      jobs.inputs.push({ key, input });
      return jobs.failing.has(key) || (jobs.failingNth?.key === key && jobs.failingNth.n === n) ? Promise.reject(new Error("Hatchet unreachable")) : actual.enqueue(key, input);
    }) as typeof actual.enqueue,
  };
});

/** Inbox in the team's language (docs/plan.md L22): customers' messages into the team's, replies into the customer's. */

let model: ModelFake;
beforeAll(async () => {
  model = await startModelFake();
});
afterAll(() => model.close());
beforeEach(() => {
  for (const [name, value] of Object.entries(model.env)) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("TUTI_CONFIG", "");
  // The decision model asked first says a message needs translating, unless a test says otherwise.
  model.otherwiseDecide({ needs_translation: 0.99, own_words: 0.99 }, '"team_language"');
});
afterEach(() => {
  vi.unstubAllEnvs();
  model.requests.length = 0;
  model.done();
});

/** The model's answer to a translation request: the language it says (when asked) and the one segment's text. */
const translated = (text: string, language?: string) => JSON.stringify({ ...(language && { language }), segments: { "1": text } });

const GERMAN = "Der Export-Knopf auf der Berichtsseite tut nichts.";
const ENGLISH = "The export button on the reports page does nothing.";

async function setup({ translate = true } = {}) {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  await call(updateSupportSettings, team, { translate });
  return { owner, project, team };
}

/** A conversation in German, its first message translated. */
async function german() {
  const context = await setup();
  model.reply(translated(ENGLISH, "de"));
  await call(createConversation, context.team, { email: `e2e-kai-${context.project.slug}@example.com`, body: GERMAN });
  const conversation = await prisma.conversation.findFirstOrThrow({ where: { projectId: context.project.id } });
  return { ...context, conversation };
}

/** The customer writes again (as the widget and email do: the message is in, then announced). */
async function customerWrites(projectId: string, conversationId: string, body: string) {
  const message = await addMessage(conversationId, projectId, { author: "USER", authorId: null, channel: "WIDGET", body });
  await announceUserMessage(projectId, 1, message);
  return prisma.conversationMessage.findUniqueOrThrow({ where: { id: message.id } });
}

test("the team language defaults to English and Translate conversations to on; both are saved", async () => {
  const owner = await signUp("Olive Owner");
  // As a project is made, without the test helper's off.
  const project = await prisma.project.create({ data: { slug: `p-${owner.id.slice(-8).toLowerCase()}`, name: "Acme", team: { create: { userId: owner.id, role: "OWNER" } } } });
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  expect(await call(getSupportSettings, team, {})).toMatchObject({ teamLanguage: "en", translate: true });
  await call(updateSupportSettings, team, { translate: false });
  expect(await call(updateSupportSettings, team, { teamLanguage: "pt-br", translate: true })).toMatchObject({ teamLanguage: "pt-BR", translate: true });
  expect(await call(getSupportSettings, team, {})).toMatchObject({ teamLanguage: "pt-BR", translate: true });
  await expect(call(updateSupportSettings, team, { teamLanguage: "not a language" })).rejects.toThrow();
});

test("unset, the team language is the project's default language", async () => {
  const { project, team } = await setup({ translate: false });
  await prisma.project.update({ where: { id: project.id }, data: { language: "de" } });
  expect(await call(getSupportSettings, team, {})).toMatchObject({ teamLanguage: "de" });
  expect(await translationSettings(project.id)).toMatchObject({ teamLanguage: "de" });
});

test("Settings → Inbox: the switch and the team language are saved; without AI on the server the switch can't turn on", async () => {
  const { owner, project, team } = await setup({ translate: false });
  actAs(owner);
  expect(await setTranslation(project.slug, { translate: true })).toEqual({});
  expect(await setTranslation(project.slug, { teamLanguage: "de" })).toEqual({});
  expect(await call(getSupportSettings, team, {})).toMatchObject({ teamLanguage: "de", translate: true });

  vi.stubEnv("OPENAI_API_KEY", "");
  // Off still turns off; on says why it can't.
  expect(await setTranslation(project.slug, { translate: false })).toEqual({});
  expect(await setTranslation(project.slug, { translate: true })).toEqual({ error: "AI isn't set up on this server, so conversations can't be translated" });
  expect(await call(getSupportSettings, team, {})).toMatchObject({ translate: false });
});

test("incoming, de → en: translated in the request that detects its language, the original kept, charged as Translation", async () => {
  const { project, team, conversation } = await german();
  expect(model.requests).toHaveLength(1);
  expect(model.requests[0]!.model).toBe("openai/gpt-6.1-terra");
  expect(model.requests[0]!.system).toContain("into English");
  expect(JSON.stringify(model.requests).toLowerCase()).not.toContain(`e2e-kai-${project.slug}@example.com`);
  // The model says which language: it isn't told.
  expect(model.requests[0]!.system).toContain('"language"');
  expect(conversation.language).toBe("de");
  const shown = await call(getConversation, team, { number: 1 });
  expect(shown.messages[0]).toMatchObject({ body: GERMAN, teamText: ENGLISH, language: "de", translationError: null });
  // The decision that it needs translating, then the translation: both Translation.
  expect(await prisma.aiUsage.findMany({ where: { projectId: project.id }, select: { feature: true } })).toEqual([{ feature: "translation" }, { feature: "translation" }]);
  // Search reads the translation beside the original.
  // Found by either, the snippet from the text that has it.
  expect((await call(listConversations, team, { q: "export button" })).conversations.map((c) => [c.number, c.match?.snippet])).toEqual([[1, ENGLISH]]);
  expect((await call(listConversations, team, { q: "Berichtsseite" })).conversations.map((c) => [c.number, c.match?.snippet])).toEqual([[1, GERMAN]]);

  // A summary reads the translation beside the original.
  model.reply("They can't export reports.");
  await call(summarizeConversation, team, { number: 1 });
  const sent = JSON.parse(model.requests.at(-1)!.user.slice(model.requests.at(-1)!.user.indexOf("{"))) as { messages: { text: string; translation?: string }[] };
  expect(sent.messages[0]).toMatchObject({ text: GERMAN, translation: ENGLISH });
});

test("a new conversation in the team's language: nothing translated, and the conversation takes the team's language", async () => {
  const { project, team } = await setup();
  model.decide({ needs_translation: 0.03, own_words: 0.99 }, "export button");
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: ENGLISH });
  expect(model.requests).toHaveLength(0);
  expect(await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } })).toMatchObject({ language: "en" });
});

test("a message the decision model finds in the team's language isn't translated: only its language is kept, the decision charged as Translation", async () => {
  const { project, team, conversation } = await german();
  const calls = model.requests.length;
  // An English reply over a quoted German email: the customer's own text is the team's language.
  model.decide({ needs_translation: 0.04, own_words: 0.99 }, "Thanks, that worked");
  const message = await customerWrites(project.id, conversation.id, "Thanks, that worked perfectly!\n\nAm Montag schrieb Support:\n> Der Export-Knopf ist repariert.");
  expect(model.requests).toHaveLength(calls);
  expect(model.decisions.at(-1)).toMatchObject({ model: "typesafe/jev-1.14", state: { team_language: "English" } });
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: message.id } })).toMatchObject({ teamText: null, language: "en", translationError: null });
  // Written in the team's language: the customer's language follows, and replies go out as written.
  expect(await prisma.conversation.findUniqueOrThrow({ where: { id: conversation.id } })).toMatchObject({ language: "en" });
  expect(await call(translateReply, team, { number: 1, body: "Glad to hear it!" })).toMatchObject({ status: "not_translated" });
  // The first message's decision and translation, then this one's decision.
  expect(await prisma.aiUsage.count({ where: { projectId: project.id, feature: "translation" } })).toBe(3);
});

test("a message with nothing of the customer's own (a pasted log) goes to the translation model as before, and doesn't change the conversation's language", async () => {
  const { team, project, conversation } = await german();
  const log = "TypeError: Cannot read properties of undefined (reading 'export') at ReportPage.render (reports.js:42)";
  model.decide({ needs_translation: 0.02, own_words: 0.03 }, "TypeError");
  // The model gives it back as it was, in English.
  model.reply(translated(log, "en"));
  const pasted = await customerWrites(project.id, conversation.id, log);
  expect(await prisma.conversation.findUniqueOrThrow({ where: { id: conversation.id } })).toMatchObject({ language: "de" });
  // Settled (its language kept, so nothing waits on it), but marked as not the customer's.
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: pasted.id } })).toMatchObject({ teamText: null, language: "en", ownWords: false });
  model.reply(translated("Danke, wir sehen es uns an."));
  expect(await call(translateReply, team, { number: 1, body: "Thanks, we're looking into it." })).toMatchObject({ status: "translated", language: "de" });
});

test("a forwarded email in another language, with nothing of the customer's own, is still translated", async () => {
  const { project, team } = await setup();
  // Only the bank's German email, forwarded: the decision model finds no words of the customer's own.
  model.decide({ needs_translation: 0.01, own_words: 0.02 }, "Berichtsseite");
  model.reply(translated(ENGLISH, "de"));
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: GERMAN });
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id } })).toMatchObject({ teamText: ENGLISH, language: "de", ownWords: false });
  // Not what the customer writes in: the conversation's language isn't taken from it.
  expect(await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } })).toMatchObject({ language: null });
});

test("a pasted log settled before an older German message doesn't stop that one setting the conversation's language", async () => {
  const { project, team } = await setup({ translate: false });
  await call(createConversation, team, { email: "e2e-kai@example.com", body: GERMAN });
  const conversation = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
  const older = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: conversation.id } });
  const log = "TypeError: Cannot read properties of undefined (reading 'export') at ReportPage.render (reports.js:42)";
  const newer = await addMessage(conversation.id, project.id, { author: "USER", authorId: null, channel: "EMAIL", body: log });
  await prisma.project.update({ where: { id: project.id }, data: { translateConversations: true } });
  const quiet = { info: () => {}, warn: () => {} };
  model.decide({ needs_translation: 0.02, own_words: 0.03 }, "TypeError");
  model.reply(translated(log, "en"));
  await translateMessage({ messageId: newer.id }, quiet);
  model.reply(translated(ENGLISH, "de"));
  await translateMessage({ messageId: older.id }, quiet);
  expect(await prisma.conversation.findUniqueOrThrow({ where: { id: conversation.id } })).toMatchObject({ language: "de" });
});

test("a customer's message and Try again queue its translation with its project and conversation, whose messages the worker translates in order", async () => {
  const { owner, project, team } = await setup();
  model.reply(translated(ENGLISH, "de"));
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: GERMAN });
  const { id, conversationId } = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id } });
  expect(jobs.inputs.filter(({ key }) => key === "translateMessage").at(-1)?.input).toEqual({ messageId: id, projectId: project.id, conversationId, tellTeam: true });
  // As a translation that failed leaves it.
  await prisma.conversationMessage.update({ where: { id }, data: { teamText: null, translationError: "The translation provider didn't answer" } });
  model.reply(translated(ENGLISH, "de"));
  actAs(owner);
  expect(await retryTranslation(project.slug, 1)).toEqual({});
  expect(jobs.inputs.filter(({ key }) => key === "translateMessage").at(-1)?.input).toEqual({ messageId: id, projectId: project.id, conversationId });
});

test("a question written after a long pasted log is in what the decision model reads", async () => {
  const { project, team } = await setup();
  const question = "Der Export funktioniert seit dem Update nicht mehr. Was kann ich tun?";
  const body = `${"at ReportPage.render (reports.js:42)\n".repeat(200)}\n${question}`;
  // Only what it reads matters here: its answer keeps the translation model out of it.
  model.decide({ needs_translation: 0.02, own_words: 0.99 }, "Was kann ich tun");
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body });
  const state = model.decisions.at(-1)!.state as { customer_message: string };
  expect(state.customer_message).toContain(question);
  expect(state.customer_message.length).toBeLessThan(4_100);
});

test("a decision that fails doesn't keep a message from being translated", async () => {
  const { project, team } = await setup();
  // An answer decide can't take (not a probability): the request fails.
  model.decide({ needs_translation: 2, own_words: 0.99 }, "Berichtsseite");
  model.reply(translated(ENGLISH, "de"));
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: GERMAN });
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id } })).toMatchObject({ teamText: ENGLISH, language: "de" });
});

test("without AI on the server, a project saved as translating reads off, and its customers' messages queue no translation", async () => {
  const { project, team } = await setup();
  vi.stubEnv("OPENAI_API_KEY", "");
  expect(await call(getSupportSettings, team, {})).toMatchObject({ translate: false });
  const queued = jobs.queued.get("translateMessage") ?? 0;
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: GERMAN });
  expect(jobs.queued.get("translateMessage") ?? 0).toBe(queued);
});

test("spam isn't translated, and an older message translated late doesn't take back the customer's language", async () => {
  const { project, conversation } = await german();
  // A newer message in French, then the German one's retry finishing: the conversation stays French.
  model.reply(translated("I'd like a refund for last month, please.", "fr"));
  await customerWrites(project.id, conversation.id, "Je voudrais un remboursement pour le mois dernier, s'il vous plaît.");
  const first = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: conversation.id }, orderBy: { createdAt: "asc" } });
  await prisma.conversationMessage.update({ where: { id: first.id }, data: { teamText: null } });
  model.reply(translated(ENGLISH, "de"));
  await translateMessage({ messageId: first.id }, { info: () => {}, warn: () => {} });
  expect((await prisma.conversation.findUniqueOrThrow({ where: { id: conversation.id } })).language).toBe("fr");

  await prisma.conversation.update({ where: { id: conversation.id }, data: { spam: true } });
  const spam = await customerWrites(project.id, conversation.id, "Buy cheap watches today from our wonderful shop!");
  expect(model.requests).toHaveLength(3);
  expect(spam).toMatchObject({ teamText: null, translationError: null });
});

test("a message in the team's language isn't translated, but the conversation knows its language", async () => {
  const { project, team } = await setup();
  model.reply(translated(ENGLISH, "en"));
  await call(createConversation, team, { email: "e2e-kai@example.com", body: ENGLISH });
  expect((await call(getConversation, team, { number: 1 })).messages[0]).toMatchObject({ teamText: null, language: "en" });
  expect((await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } })).language).toBe("en");
  // Replies go as written: nothing asked.
  await call(replyToConversation, team, { number: 1, body: "Thanks!" });
  expect(model.requests).toHaveLength(1);
});

test("too short to tell: the conversation's last known language; none known, not translated", async () => {
  const { project, conversation } = await german();
  model.reply(translated("Thanks!"));
  const thanks = await customerWrites(project.id, conversation.id, "Danke!");
  expect(model.requests[1]!.system).toContain("from German into English");
  expect(thanks).toMatchObject({ body: "Danke!", teamText: "Thanks!", language: "de" });

  const other = await setup();
  await call(createConversation, other.team, { email: "e2e-ok@example.com", body: "ok" });
  expect(model.requests).toHaveLength(2);
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: other.project.id } })).toMatchObject({ teamText: null, language: null, translationError: null });
});

test("too short to tell, in a new widget conversation: the language of the widget page it was written on (its address's, else the default)", async () => {
  const { project } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "de", live: true } });
  const userId = await upsertProjectUser(project.id, "user-42", { name: "Kai", email: `e2e-kai-${project.slug}@example.com` });
  const auth = { token: widgetToken(project.id, userId) };
  actAs(null);
  // From the panel at /de/widget: its calls say the page's language.
  request.headers = { [PAGE_LANGUAGE_HEADER]: "de" };
  onTestFinished(() => {
    request.headers = {};
  });
  model.reply(translated("Thanks!"));
  expect(await widgetStartConversation(project.slug, auth, "Danke!")).toEqual({ number: 1 });
  expect(model.requests[0]!.system).toContain("from German into English");
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id } })).toMatchObject({ body: "Danke!", teamText: "Thanks!", language: "de" });
  // The conversation takes it, so the team's replies go out in German.
  expect((await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } })).language).toBe("de");

  // The conversation's own language comes first: a message long enough to tell said English, so "ok" stays as it is.
  await prisma.conversation.updateMany({ where: { projectId: project.id }, data: { language: "en" } });
  expect(await widgetSendMessage(project.slug, auth, 1, "ok")).toEqual({});
  expect(model.requests).toHaveLength(1);
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, body: "ok" } })).toMatchObject({ teamText: null, pageLanguage: "de" });

  // At the panel's own address (/widget), its language is the project's default.
  const other = await setup();
  await prisma.project.update({ where: { id: other.project.id }, data: { supportInbox: true, language: "de" } });
  await call(updateSupportSettings, other.team, { teamLanguage: "en" });
  const otherUser = await upsertProjectUser(other.project.id, "user-43", { name: "Kai", email: `e2e-kai-${other.project.slug}@example.com` });
  actAs(null);
  request.headers = {};
  model.reply(translated("Thanks!"));
  expect(await widgetStartConversation(other.project.slug, { token: widgetToken(other.project.id, otherUser) }, "Danke!")).toEqual({ number: 1 });
  expect(model.requests[1]!.system).toContain("from German into English");
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: other.project.id } })).toMatchObject({ teamText: "Thanks!", language: "de", pageLanguage: "de" });
});

test("reply, en → de: previewed, then sent with the preview; the customer gets the German, the team's English kept", async () => {
  const { project, team } = await german();
  model.reply(translated("Danke! Eine Lösung ist unterwegs."));
  const preview = await call(translateReply, team, { number: 1, body: "Thanks! A fix is on its way." });
  expect(preview).toEqual({ status: "translated", text: "Danke! Eine Lösung ist unterwegs.", language: "de", error: null });
  expect(model.requests[1]!.system).toContain("from English into German");

  const reply = { number: 1, body: "Thanks! A fix is on its way.", translation: preview.text!, language: preview.language!, requestId: "reply-1" };
  const sent = await call(replyToConversation, team, reply);
  // The preview is what's sent: not asked again.
  expect(model.requests).toHaveLength(2);
  expect(sent).toMatchObject({ body: "Danke! Eine Lösung ist unterwegs.", teamText: "Thanks! A fix is on its way.", language: "de" });
  // Sent again (its answer lost): the reply already sent, by the team's own text, nothing translated or written again.
  expect(await call(replyToConversation, team, { ...reply, translation: undefined, language: undefined })).toMatchObject({ id: sent.id });
  expect(model.requests).toHaveLength(2);

  // Emailed: the German, with the team's English quoted below it.
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email");
  await mailSubdomain(project.id);
  await prisma.conversation.updateMany({ where: { projectId: project.id }, data: { emailVerified: true } });
  await prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '2 minutes' WHERE "projectId" = ${project.id}`;
  await handlers.sendConversationReplies({}, { info: () => {}, warn: () => {} });
  const { text } = await mailbox.latestTo(`e2e-kai-${project.slug}@example.com`);
  expect(text.indexOf("Danke! Eine Lösung ist unterwegs.")).toBeGreaterThan(-1);
  expect(text.indexOf("Danke! Eine Lösung ist unterwegs.")).toBeLessThan(text.indexOf("Original: Thanks! A fix is on its way."));

  // Without a preview, it's translated as it's sent.
  model.reply(translated("Noch etwas?"));
  expect(await call(replyToConversation, team, { number: 1, body: "Anything else?" })).toMatchObject({ body: "Noch etwas?", teamText: "Anything else?" });
  // The first message's decision and translation, then the two replies' translations.
  expect(await prisma.aiUsage.count({ where: { projectId: project.id, feature: "translation" } })).toBe(4);
});

test("the AI's reply is translated for the team from the customer's language; they get it, and its email, as written", async () => {
  const { project, conversation } = await german();
  const log = { info: () => {}, warn: () => {} };
  // An answer to the customer's message, as the AI's turn writes it (emailed: it carries what it answers).
  const { id: asked } = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: conversation.id, author: "USER" } });
  const aiReply = (body: string, data: { teamText?: string; language?: string; requestId?: string } = {}) =>
    prisma.conversationMessage.create({ data: { projectId: project.id, conversationId: conversation.id, author: "AI", channel: "API", body, requestId: asked, ...data } });
  const translate = (messageId: string) => handlers.translateMessage({ messageId, projectId: project.id }, log);
  const reply = await aiReply("Gehen Sie zu Einstellungen → Export.");
  model.reply(translated("Go to Settings → Export."));
  await translateAiReply(reply.id, project.id);
  // Queued in a lane of its own: customers' messages never wait behind it.
  expect(jobs.inputs.at(-1)).toEqual({ key: "translateMessage", input: { messageId: reply.id, projectId: project.id, ai: true } });
  expect(model.requests.at(-1)!.system).toContain("from German into English");
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: reply.id }, select: { body: true, teamText: true, language: true } })).toEqual({
    body: "Gehen Sie zu Einstellungen → Export.",
    teamText: "Go to Settings → Export.",
    language: "de",
  });

  // Emailed as written: the team's translation isn't an original to quote.
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email");
  await mailSubdomain(project.id);
  await prisma.conversation.updateMany({ where: { projectId: project.id }, data: { emailVerified: true } });
  await prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '2 minutes' WHERE "projectId" = ${project.id}`;
  await handlers.sendConversationReplies({}, log);
  const { text } = await mailbox.latestTo(`e2e-kai-${project.slug}@example.com`);
  expect(text).toContain("Gehen Sie zu Einstellungen → Export.");
  expect(text).not.toContain("Go to Settings");

  // A line written in one of the widget's languages, not the conversation's (Swedish has no widget text): from its own,
  // and in the team's, nothing asked.
  await prisma.conversation.update({ where: { id: conversation.id }, data: { language: "sv" } });
  const french = await aiReply("Je l'ai transmis à notre équipe.", { language: "fr" });
  model.reply(translated("I've passed it on to our team."));
  expect(await translate(french.id)).toEqual({ translated: "fr" });
  expect(model.requests.at(-1)!.system).toContain("from French into English");
  expect(await translate((await aiReply("I've passed it on to our team.", { language: "en" })).id)).toEqual({ skipped: "in the team's language, or not known" });

  // A set reply is the team's own words: left as it is, translated for the customer or sent as written (in the team's
  // language, its translation not back in time).
  const set = await aiReply("Hallo!", { teamText: "Hello!", language: "de", requestId: conversation.id });
  expect(await translate(set.id)).toEqual({ skipped: "nothing to translate" });
  expect(await translate((await aiReply("Hello!", { requestId: conversation.id })).id)).toEqual({ skipped: "nothing to translate" });
  // The customer's language not known, or the team's: nothing asked (none is scripted).
  for (const language of [null, "en-GB"]) {
    await prisma.conversation.update({ where: { id: conversation.id }, data: { language } });
    expect(await translate((await aiReply("Go to Settings → Export.")).id)).toEqual({ skipped: "in the team's language, or not known" });
  }
});

test("the AI's line handing a widget conversation to the team is translated for them, from the widget language it's in", async () => {
  const { project } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  const userId = await upsertProjectUser(project.id, "user-42", { name: "Kai", email: `e2e-kai-${project.slug}@example.com` });
  actAs(null);
  model.reply(translated(ENGLISH, "de"), undefined, "Export-Knopf");
  expect(await widgetStartConversation(project.slug, { token: widgetToken(project.id, userId) }, GERMAN)).toEqual({ number: 1 });
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, author: "USER" } });
  // The AI had it, and hands it over as they asked: its line in German, the conversation's language.
  await prisma.conversationMessage.update({ where: { id: message.id }, data: { handedOverAt: null } });
  await prisma.conversation.update({ where: { id: message.conversationId }, data: { handledBy: "AI" } });
  model.reply(translated("Sure, I've passed this on to our team."));
  await handOver(project.id, message.conversationId, message.id, "user_asked");
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, author: "AI", note: false }, select: { teamText: true, language: true } })).toEqual({
    teamText: "Sure, I've passed this on to our team.",
    language: "de",
  });
  expect(model.requests.at(-1)!.system).toContain("from German into English");
});

test("a long message gets minutes and room to translate, and a long reply as long as the team's request can wait", async () => {
  const { team, conversation } = await german();
  const timeouts = vi.spyOn(AbortSignal, "timeout");
  onTestFinished(() => timeouts.mockRestore());
  // The longest message there is: a short request's 30 seconds and 4,000 tokens would cut it off on every try.
  model.reply(translated(ENGLISH));
  await customerWrites(conversation.projectId, conversation.id, "Der Export-Knopf tut nichts. ".repeat(340));
  expect(Math.max(...timeouts.mock.calls.map(([ms]) => ms))).toBeGreaterThan(200_000);
  expect(model.requests.at(-1)!.maxTokens).toBeGreaterThan(10_000);
  // A model whose output is smaller refuses that ask: asked again with the usual 4,000, which a short enough translation
  // fits.
  model.fail(400);
  model.reply(translated(ENGLISH));
  const refused = await customerWrites(conversation.projectId, conversation.id, "Der Export-Knopf tut nichts. ".repeat(200));
  expect(model.requests.slice(-2).map((request) => request.maxTokens)).toEqual([expect.any(Number), 4_000]);
  expect(model.requests.at(-2)!.maxTokens).toBeGreaterThan(4_000);
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: refused.id } })).toMatchObject({ teamText: ENGLISH, translationError: null });
  // A reply's translation runs inside the team's request: never past the proxy's limit.
  model.reply(translated("Danke!"));
  timeouts.mockClear();
  await call(translateReply, team, { number: 1, body: "Thanks! ".repeat(1_200) });
  // 45 seconds from when the request starts: a few milliseconds may have passed by the time it's sent.
  const replyLimit = Math.max(...timeouts.mock.calls.map(([ms]) => ms));
  expect(replyLimit).toBeLessThanOrEqual(45_000);
  expect(replyLimit).toBeGreaterThan(44_000);
});

test("a long message the provider didn't answer (408, 429) isn't asked again with a smaller limit: that's the job's retry", async () => {
  const { project, team } = await setup({ translate: false });
  await call(createConversation, team, { email: "e2e-kai@example.com", body: "Der Export-Knopf tut nichts. ".repeat(200) });
  await prisma.project.update({ where: { id: project.id }, data: { translateConversations: true } });
  const { id } = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id } });
  for (const status of [408, 429]) {
    // The request, and translateText's second ask: both the larger limit, nothing more.
    model.fail(status);
    model.fail(status);
    const before = model.requests.length;
    expect(await translateMessage({ messageId: id }, { info: () => {}, warn: () => {} }, { lastTry: true })).toMatchObject({ failed: expect.any(String) });
    expect(model.requests.slice(before).map((request) => request.maxTokens! > 4_000)).toEqual([true, true]);
    await prisma.conversationMessage.update({ where: { id }, data: { translationError: null } });
  }
});

test("a message the model gives back as it was keeps the language it said, so a page waiting on Try again sees it settled", async () => {
  const { project, team } = await setup({ translate: false });
  await call(createConversation, team, { email: "e2e-kai@example.com", body: GERMAN });
  await prisma.project.update({ where: { id: project.id }, data: { translateConversations: true } });
  const { id } = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id } });
  model.reply(translated(GERMAN, "de"));
  expect(await translateMessage({ messageId: id }, { info: () => {}, warn: () => {} }, { lastTry: true })).toEqual({ skipped: "nothing to translate" });
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id } })).toMatchObject({ teamText: null, language: "de", translationError: null });
});

test("a user's message sent again with its requestId (an API key writing as them) gets the one already in, translated", async () => {
  const { project } = await setup();
  const owner = await prisma.user.findFirstOrThrow({ where: { teamMemberships: { some: { projectId: project.id } } } });
  const key = { projectId: project.id, actor: { kind: "apiKey" as const, keyId: "key", projectId: project.id, scope: "write" as const, createdById: owner.id } };
  model.reply(translated(ENGLISH, "de"));
  await call(createConversation, key, { user: { id: "kai", name: "Kai", email: "e2e-kai@example.com" }, body: GERMAN });
  const theirs = { number: 1, body: "Ich habe noch eine Frage zu meiner Rechnung.", author: { id: "kai" }, requestId: "theirs-1" };
  model.reply(translated("I have another question about my invoice."));
  const first = await call(replyToConversation, key, theirs);
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ teamText: "I have another question about my invoice." });
  // Its teamText is its translation: the retry is compared with what they sent.
  expect(await call(replyToConversation, key, theirs)).toMatchObject({ id: first.id });
  expect(model.requests).toHaveLength(2);
});

test("a preview is sent only while it's in the customer's language: changed since, it's previewed again", async () => {
  const { project, team, conversation } = await german();
  model.reply(translated("Danke!"));
  const preview = await call(translateReply, team, { number: 1, body: "Thanks!" });
  // The customer writes in French meanwhile.
  model.reply(translated("I'd like a refund for last month, please.", "fr"));
  await customerWrites(project.id, conversation.id, "Je voudrais un remboursement pour le mois dernier, s'il vous plaît.");
  await expect(call(replyToConversation, team, { number: 1, body: "Thanks!", translation: preview.text!, language: preview.language! })).rejects.toMatchObject({
    status: 409,
    code: "translation_outdated",
  });
  expect(await prisma.conversationMessage.count({ where: { projectId: project.id, author: "TEAM" } })).toBe(0);
});

test("without AI on the server, a project that translates is left alone: messages and replies go as written", async () => {
  const { project, team } = await setup();
  vi.stubEnv("OPENAI_API_KEY", "");
  await call(createConversation, team, { email: "e2e-kai@example.com", body: GERMAN });
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id } })).toMatchObject({ teamText: null, translationError: null });
  // Even where the customer's language is known: the reply isn't refused.
  await prisma.conversation.updateMany({ where: { projectId: project.id }, data: { language: "de" } });
  expect(await call(replyToConversation, team, { number: 1, body: "Thanks!" })).toMatchObject({ body: "Thanks!", teamText: null, language: null });
  expect(model.requests).toHaveLength(0);
});

test("nothing to translate (only a link): a message and a reply go as written, and the model isn't asked", async () => {
  const { project, team, conversation } = await german();
  const url = "https://acme.test/export";
  expect(await customerWrites(project.id, conversation.id, url)).toMatchObject({ body: url, teamText: null, translationError: null });
  expect(await call(replyToConversation, team, { number: 1, body: url })).toMatchObject({ body: url, teamText: null, language: null });
  expect(model.requests).toHaveLength(1);
});

test("on its last try, any error marks the message as failed; earlier, it's thrown for the retry", async () => {
  const { project, team } = await setup({ translate: false });
  await call(createConversation, team, { email: "e2e-kai@example.com", body: GERMAN });
  await prisma.project.update({ where: { id: project.id }, data: { translateConversations: true } });
  const { id } = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id } });
  const log = { info: () => {}, warn: () => {} };
  // Saving the translation fails (the database went away), not the provider.
  vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("The database went away"));
  model.reply(translated(ENGLISH, "de"));
  await expect(translateMessage({ messageId: id }, log, { lastTry: false })).rejects.toThrow("The database went away");
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id } })).toMatchObject({ teamText: null, translationError: null });

  vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("The database went away"));
  model.reply(translated(ENGLISH, "de"));
  expect(await translateMessage({ messageId: id }, log, { lastTry: true })).toEqual({ failed: "error" });
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id } })).toMatchObject({ teamText: null, translationError: "Couldn't translate it" });

  // The AI's reply stays as written, with no reason kept: there's no Try again for it.
  const reply = await prisma.conversationMessage.create({ data: { projectId: project.id, conversationId: (await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } })).id, author: "AI", channel: "API", body: "Gehen Sie zu Einstellungen.", language: "de" } });
  vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("The database went away"));
  model.reply(translated("Go to Settings."));
  expect(await translateMessage({ messageId: reply.id, projectId: project.id, ai: true }, log, { lastTry: true })).toEqual({ failed: "error" });
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: reply.id } })).toMatchObject({ teamText: null, translationError: null });
});

test("a provider's refusal (its terms, a budget) is kept on the first try with what it said, not retried as no answer", async () => {
  const { project, team } = await setup({ translate: false });
  await call(createConversation, team, { email: "e2e-kai@example.com", body: GERMAN });
  await prisma.project.update({ where: { id: project.id }, data: { translateConversations: true } });
  const { id } = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id } });
  model.fail(403);
  model.fail(403);
  expect(await translateMessage({ messageId: id }, { info: () => {}, warn: () => {} }, { lastTry: false })).toEqual({ failed: "The AI provider refused it: fake failure" });
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id } })).toMatchObject({ teamText: null, translationError: "The AI provider refused it: fake failure" });
});

test("a reply's translation the provider refuses says what it said; one it doesn't answer says to try again", async () => {
  const { team } = await german();
  model.fail(403);
  model.fail(403);
  expect(await call(translateReply, team, { number: 1, body: "Thanks, we're looking into it." })).toMatchObject({ status: "failed", error: "The AI provider refused it: fake failure" });
  model.fail(503);
  model.fail(503);
  expect(await call(translateReply, team, { number: 1, body: "Thanks, we're looking into it." })).toMatchObject({ status: "failed", error: "The translation provider didn't answer. Try again in a moment." });
});

test("a foreign message whose translation can't be queued is told about at once, as written", async () => {
  const { owner, project, team } = await setup();
  const expo = await phone(owner.id);
  jobs.failing.add("translateMessage");
  try {
    await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: GERMAN });
  } finally {
    jobs.failing.clear();
  }
  expect((await mailbox.latestTo(owner.email)).text).toContain(GERMAN);
  expect(expo.sent.map((sent) => sent.body)).toEqual([GERMAN]);
});

test("a translation that can't be queued is marked as failed, not left looking untranslatable", async () => {
  const { project, team } = await setup();
  jobs.failing.add("translateMessage");
  try {
    await call(createConversation, team, { email: "e2e-kai@example.com", body: GERMAN });
  } finally {
    jobs.failing.clear();
  }
  expect(model.requests).toHaveLength(0);
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id } });
  expect(message).toMatchObject({ teamText: null, translationError: "Couldn't queue its translation" });

  // Tried again, it turns out to be in the team's language: the mark goes.
  model.reply(translated(GERMAN, "en"));
  await translateMessage({ messageId: message.id }, { info: () => {}, warn: () => {} });
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: message.id } })).toMatchObject({ teamText: null, translationError: null });
});

test("a failed translation: the message shows as written with why; a reply is never sent untranslated unless the team says so", async () => {
  const { project, team, conversation } = await german();
  // Asked, and asked again once: the provider doesn't answer either.
  model.fail(500);
  model.fail(500);
  const message = await customerWrites(project.id, conversation.id, "Ich kann mich seit gestern nicht mehr anmelden.");
  expect(message).toMatchObject({ teamText: null, translationError: "The translation provider didn't answer" });

  model.fail(500);
  model.fail(500);
  const refused = await call(replyToConversation, team, { number: 1, body: "Could you try again?" }).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(OperationError);
  expect(refused).toMatchObject({ status: 502, code: "translation_failed" });
  expect(await prisma.conversationMessage.count({ where: { projectId: project.id, author: "TEAM" } })).toBe(0);

  // Sent as written: the model isn't asked again.
  expect(await call(replyToConversation, team, { number: 1, body: "Could you try again?", untranslated: true })).toMatchObject({
    body: "Could you try again?",
    teamText: null,
    language: null,
  });
});

test("internal notes are never translated, and with Translate conversations off nothing is", async () => {
  const { team } = await german();
  const note = await call(replyToConversation, team, { number: 1, body: "Checking with the billing team", note: true });
  expect(note).toMatchObject({ body: "Checking with the billing team", teamText: null });
  expect(model.requests).toHaveLength(1);

  const off = await setup({ translate: false });
  await call(createConversation, off.team, { email: "e2e-kai@example.com", body: GERMAN });
  await call(replyToConversation, off.team, { number: 1, body: "Thanks!" });
  expect(model.requests).toHaveLength(1);
  await expect(call(replyToConversation, off.team, { number: 1, body: "Thanks!", translation: "Danke!" })).rejects.toMatchObject({ status: 400 });
});

test("out of credits: the message keeps why, and the model isn't asked", async () => {
  const { project, team } = await setup({ translate: false });
  await call(createConversation, team, { email: "e2e-kai@example.com", body: GERMAN });
  await prisma.project.update({ where: { id: project.id }, data: { translateConversations: true } });
  const { id } = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id } });
  vi.stubEnv("TUTI_CONFIG", creditsOn());
  const decided = model.decisions.length;
  expect(await translateMessage({ messageId: id }, { info: () => {}, warn: () => {} })).toEqual({ failed: "out of credits" });
  expect(model.requests).toHaveLength(0);
  expect(model.decisions).toHaveLength(decided);
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id } })).toMatchObject({ teamText: null, translationError: "Out of credits" });
});

test("the translation check's model is the config file's ai.translationCheck; off, every message is translated", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ ai: { translationCheck: "acme/checker" } }));
  const { project, team } = await setup();
  model.reply(translated(ENGLISH, "de"));
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: GERMAN });
  expect(model.decisions.at(-1)).toMatchObject({ model: "acme/checker" });
  vi.stubEnv("TUTI_CONFIG", configFile({ ai: { translationCheck: "off" } }));
  const asked = model.decisions.length;
  model.reply(translated(ENGLISH, "de"));
  const conversation = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
  expect(await customerWrites(project.id, conversation.id, GERMAN)).toMatchObject({ teamText: ENGLISH });
  expect(model.decisions).toHaveLength(asked);
});

test("the app: Try again translates a failed message again; the composer hears why a reply wasn't sent, then sends it as written", async () => {
  const { owner, project, conversation } = await german();
  actAs(owner);
  model.fail(500);
  model.fail(500);
  const failed = await customerWrites(project.id, conversation.id, "Ich kann mich seit gestern nicht mehr anmelden.");
  expect(failed.translationError).not.toBeNull();

  // Try again: open Inbox pages (other teammates' too) hear of it at once, before its job runs (held back here).
  await listening();
  const heard: number[] = [];
  const last: number[] = [];
  const stops = [
    subscribeInbox((change) => change.projectId === project.id && change.conversationId === conversation.id, () => heard.push(1)),
    subscribeInbox((change) => change.projectId === project.id && change.conversationId === "last", () => last.push(1)),
  ];
  const held = vi.spyOn(handlers, "translateMessage").mockResolvedValueOnce({ skipped: "held" } as never);
  try {
    expect(await retryTranslation(project.slug, 1)).toEqual({});
    // NOTIFYs arrive in order: once the marker's heard, so is the retry's.
    await notifyInboxNow({ projectId: project.id, conversationId: "last", userId: null, visitorHash: null });
    await vi.waitFor(() => expect(last).toHaveLength(1));
    expect(heard.length).toBeGreaterThan(0);
  } finally {
    held.mockRestore();
    stops.forEach((stop) => stop());
  }
  // Then translated, asked again.
  model.reply(translated("I haven't been able to sign in since yesterday."));
  await prisma.conversationMessage.update({ where: { id: failed.id }, data: { translationError: "The translation provider didn't answer" } });
  expect(await retryTranslation(project.slug, 1)).toEqual({});
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: failed.id } })).toMatchObject({
    teamText: "I haven't been able to sign in since yesterday.",
    translationError: null,
  });
  // Nothing failed now: nothing is asked.
  expect(await retryTranslation(project.slug, 1)).toEqual({});
  expect(model.requests).toHaveLength(4);

  // The reply box's calls, through tRPC.
  const app = await callerAs(owner);
  const reply = (body: string, more: { translation?: string; language?: string; untranslated?: boolean } = {}) => app.conversations.reply({ project: project.slug, number: 1, body, ...more });

  // A preview in a language that's no longer theirs: refused (translation_outdated), for a new preview.
  await expect(reply("Merci!", { translation: "Merci !", language: "fr" })).rejects.toMatchObject({ cause: { code: "translation_outdated" } });

  // Can't be translated: not sent (translation_failed, its why first), the reply box reads their language for its
  // "Send in English" (inbox.language), which sends it as written.
  model.fail(500);
  model.fail(500);
  await expect(reply("Anything else?")).rejects.toMatchObject({
    cause: { code: "translation_failed", message: expect.stringMatching(/^The translation provider didn't answer\. Try again in a moment\. Send it untranslated/) },
  });
  expect(await app.inbox.language({ project: project.slug, number: 1 })).toEqual({ language: "de" });
  await reply("Anything else?", { untranslated: true });
  expect(await prisma.conversationMessage.count({ where: { projectId: project.id, author: "TEAM" } })).toBe(1);
});

test("Try again twice at once translates the message once", async () => {
  const { owner, project, conversation } = await german();
  actAs(owner);
  model.fail(500);
  model.fail(500);
  const failed = await customerWrites(project.id, conversation.id, "Ich kann mich seit gestern nicht mehr anmelden.");
  model.reply(translated("I haven't been able to sign in since yesterday."));
  expect(await Promise.all([retryTranslation(project.slug, 1), retryTranslation(project.slug, 1)])).toEqual([{}, {}]);
  // German's, the two failed asks, and one translation: the second Try again found it claimed.
  expect(model.requests).toHaveLength(4);
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: failed.id } })).toMatchObject({ teamText: "I haven't been able to sign in since yesterday.", translationError: null });
});

test("Try again is refused with translation off or without AI, and the message keeps why it failed; conversations.get says when it can run", async () => {
  const { owner, project, team, conversation } = await german();
  const canRetry = async () => (await call(getConversation, team, { number: 1 })).canRetryTranslation;
  actAs(owner);
  model.fail(500);
  model.fail(500);
  const failed = await customerWrites(project.id, conversation.id, "Ich kann mich seit gestern nicht mehr anmelden.");
  const why = failed.translationError;
  expect(why).not.toBeNull();
  expect(await canRetry()).toBe(true);

  await call(updateSupportSettings, team, { translate: false });
  expect(await canRetry()).toBe(false);
  expect(await retryTranslation(project.slug, 1)).toEqual({ error: "This project doesn't translate conversations" });
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: failed.id } })).toMatchObject({ translationError: why });

  await prisma.project.update({ where: { id: project.id }, data: { translateConversations: true } });
  vi.stubEnv("OPENAI_API_KEY", "");
  expect(await canRetry()).toBe(false);
  expect(await retryTranslation(project.slug, 1)).toEqual({ error: "AI isn't set up on this server, so conversations can't be translated" });
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: failed.id } })).toMatchObject({ translationError: why });
  expect(model.requests).toHaveLength(3);
});

test("Try again that can't be queued gives the message back its reason, so it shows Try again again", async () => {
  const { owner, project, conversation } = await german();
  actAs(owner);
  model.fail(500);
  model.fail(500);
  const failed = await customerWrites(project.id, conversation.id, "Ich kann mich seit gestern nicht mehr anmelden.");
  const why = failed.translationError;
  expect(why).not.toBeNull();
  jobs.failing.add("translateMessage");
  try {
    await expect(retryTranslation(project.slug, 1)).rejects.toThrow("Hatchet unreachable");
  } finally {
    jobs.failing.clear();
  }
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: failed.id } })).toMatchObject({ teamText: null, translationError: why });
  expect(model.requests).toHaveLength(3);
});

test("Try again tells open Inbox pages even when a later message couldn't be queued, and that one shows its failure again", async () => {
  const { owner, project, team } = await setup({ translate: false });
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: "Hello" });
  const conversation = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
  const [first, second] = await Promise.all(
    ["Ich kann mich nicht anmelden.", "Und mein Passwort geht auch nicht."].map((body, i) =>
      prisma.conversationMessage.create({
        data: { projectId: project.id, conversationId: conversation.id, author: "USER", channel: "EMAIL", body, translationError: "Out of credits", createdAt: new Date(Date.now() + i) },
      }),
    ),
  );
  await prisma.project.update({ where: { id: project.id }, data: { translateConversations: true } });
  actAs(owner);
  await listening();
  // Earlier notices (creating the conversation) heard first, so only the retry's count: NOTIFYs arrive in order.
  const before: number[] = [];
  const stopBefore = subscribeInbox((change) => change.projectId === project.id && change.conversationId === "before", () => before.push(1));
  await notifyInboxNow({ projectId: project.id, conversationId: "before", userId: null, visitorHash: null });
  await vi.waitFor(() => expect(before).toHaveLength(1));
  stopBefore();
  const heard: number[] = [];
  const last: number[] = [];
  const stops = [
    subscribeInbox((change) => change.projectId === project.id && change.conversationId === conversation.id, () => heard.push(1)),
    subscribeInbox((change) => change.projectId === project.id && change.conversationId === "last", () => last.push(1)),
  ];
  // The first is queued (its job held back), the second can't be.
  const held = vi.spyOn(handlers, "translateMessage").mockResolvedValue({ skipped: "held" } as never);
  jobs.queued.clear();
  jobs.failingNth = { key: "translateMessage", n: 2 };
  try {
    await expect(retryTranslation(project.slug, 1)).rejects.toThrow("Hatchet unreachable");
    // NOTIFYs arrive in order: once the marker's heard, so is the retry's.
    await notifyInboxNow({ projectId: project.id, conversationId: "last", userId: null, visitorHash: null });
    await vi.waitFor(() => expect(last).toHaveLength(1));
    expect(heard.length).toBeGreaterThan(0);
  } finally {
    jobs.failingNth = null;
    held.mockRestore();
    stops.forEach((stop) => stop());
  }
  // The first is on its way; the second has its reason back, so its Try again shows.
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: first!.id } })).toMatchObject({ translationError: null });
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: second!.id } })).toMatchObject({ translationError: "Out of credits" });
});

/** The emails `address` got in this file, by subject. */
const emailsTo = (address: string) => mailbox.emails.filter((email) => email.to.includes(address)).map((email) => email.subject);

/** The owner's phone, on Expo's push fake: what it was sent. */
async function phone(ownerId: string) {
  const expo = await startExpoPushFake();
  onTestFinished(() => expo.close());
  vi.stubEnv("EXPO_PUSH_URL", expo.env.EXPO_PUSH_URL);
  vi.stubEnv("EXPO_ACCESS_TOKEN", "");
  const session = await prisma.session.findFirstOrThrow({ where: { userId: ownerId } });
  await prisma.device.create({ data: { userId: ownerId, deviceId: "phone", token: "ExponentPushToken[phone]", platform: "ios", sessionId: session.id } });
  return expo;
}

/** The translate-message job held (as one still queued, or lost): it does nothing until restored. */
function holdTranslations() {
  const held = vi.spyOn(handlers, "translateMessage").mockResolvedValue({ skipped: "held" } as never);
  onTestFinished(() => held.mockRestore());
  return held;
}

test("the team's email and push about a message are queued by its translation once it's in, and show it with the language named; Try again tells nobody again", async () => {
  const expo = await startExpoPushFake();
  try {
    vi.stubEnv("EXPO_PUSH_URL", expo.env.EXPO_PUSH_URL);
    vi.stubEnv("EXPO_ACCESS_TOKEN", "");
    const { owner, project, team } = await setup();
    const session = await prisma.session.findFirstOrThrow({ where: { userId: owner.id } });
    await prisma.device.create({ data: { userId: owner.id, deviceId: "phone", token: "ExponentPushToken[phone]", platform: "ios", sessionId: session.id } });
    // While its translation is still to come, nobody is told.
    const held = holdTranslations();
    await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: GERMAN });
    expect(emailsTo(owner.email)).toEqual([]);
    expect(expo.sent).toEqual([]);
    const queued = jobs.inputs.filter(({ key }) => key === "translateMessage").at(-1)!.input as { messageId: string; projectId: string; tellTeam: true };
    expect(queued).toMatchObject({ tellTeam: true });
    held.mockRestore();
    // Its job, done, tells them, translated.
    model.reply(translated(ENGLISH, "de"));
    await handlers.translateMessage(queued, quiet);
    const email = await mailbox.latestTo(owner.email);
    expect(email.subject).toMatch(/^New conversation: /);
    expect(email.text).toContain(ENGLISH);
    expect(email.text).toContain("Translated from Deutsch");
    expect(expo.sent.map((message) => message.body)).toEqual([`Translated from Deutsch: ${ENGLISH}`]);

    // A message whose translation fails is told about as written, once its tries are over.
    model.fail(500);
    model.fail(500);
    const conversation = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
    const failed = await customerWrites(project.id, conversation.id, "Ich kann mich seit gestern nicht mehr anmelden.");
    expect(failed.translationError).not.toBeNull();
    expect(expo.sent.at(-1)!.body).toBe("Ich kann mich seit gestern nicht mehr anmelden.");
    const told = expo.sent.length;
    // Try again translates it, and nobody is told about it a second time.
    actAs(owner);
    model.reply(translated("I haven't been able to sign in since yesterday."));
    await retryTranslation(project.slug, 1);
    expect(expo.sent).toHaveLength(told);
  } finally {
    await expo.close();
  }
});

/** A conversation whose customer's messages are added as the database has them, no job run: translation pending. */
async function pending(...bodies: string[]) {
  const { owner, project, team } = await setup({ translate: false });
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: "Hello" });
  const conversation = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
  // Told about its first message long ago, so the next can be emailed; waiting on the team since (unanswered).
  await prisma.conversation.update({ where: { id: conversation.id }, data: { notifiedAt: new Date(Date.now() - 24 * 60 * 60_000), waitingSince: new Date(Date.now() - 60 * 60_000) } });
  await prisma.project.update({ where: { id: project.id }, data: { translateConversations: true } });
  const messages = [];
  for (const body of bodies) {
    messages.push(await prisma.conversationMessage.create({ data: { projectId: project.id, conversationId: conversation.id, author: "USER", channel: "EMAIL", body } }));
  }
  return { owner, project, conversation, messages };
}

const quiet = { info: () => {}, warn: () => {} };

test("the team's notices read a message as it is: its translation where it has one, with its language where known", async () => {
  const { messages } = await pending(GERMAN);
  expect(await noticeText(messages[0]!.id)).toEqual({ text: GERMAN, translated: false, translatedFrom: null });
  await prisma.conversationMessage.update({ where: { id: messages[0]!.id }, data: { teamText: ENGLISH, language: "de" } });
  expect(await noticeText(messages[0]!.id)).toEqual({ text: ENGLISH, translated: true, translatedFrom: "de" });
  // A translation saved without a language (the model named none it could be read as): still the translation.
  await prisma.conversationMessage.update({ where: { id: messages[0]!.id }, data: { language: null } });
  expect(await noticeText(messages[0]!.id)).toEqual({ text: ENGLISH, translated: true, translatedFrom: null });
});

test("a translation failing on its last try still tells the team, with the message as written; an earlier try tells nobody", async () => {
  const { owner, messages } = await pending(GERMAN);
  const expo = await phone(owner.id);
  const told = emailsTo(owner.email).length;
  const input = { messageId: messages[0]!.id, tellTeam: true };
  model.fail(500);
  model.fail(500);
  await expect(translateMessage(input, quiet, { lastTry: false })).rejects.toThrow();
  expect(emailsTo(owner.email)).toHaveLength(told);
  expect(expo.sent).toEqual([]);
  model.fail(500);
  model.fail(500);
  expect(await translateMessage(input, quiet, { lastTry: true })).toEqual({ failed: "The translation provider didn't answer" });
  expect((await mailbox.latestTo(owner.email)).text).toContain(GERMAN);
  expect(expo.sent.map((message) => message.body)).toEqual([GERMAN]);
});

test("a message with no translation to come is told about at once, its translation not waited for", async () => {
  const { owner, project, team } = await setup();
  const expo = await phone(owner.id);
  holdTranslations();
  // Too short to tell its language, with none known: nothing will be translated.
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: "Thanks!" });
  expect(jobs.inputs.filter(({ key }) => key === "translateMessage").at(-1)?.input).not.toHaveProperty("tellTeam");
  expect(emailsTo(owner.email)).toHaveLength(1);
  expect(expo.sent.map((message) => message.body)).toEqual(["Thanks!"]);
});

test("a message whose translation is still coming is left to its job by conversation-notices-resubmit, which tells the team translated", async () => {
  const { owner, project, team } = await setup();
  const expo = await phone(owner.id);
  holdTranslations();
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: GERMAN });
  // Three minutes on, past the cron's grace: a slow translation (a long message, the project's queue backed up).
  const ago = new Date(Date.now() - 3 * 60_000);
  const conversation = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
  await prisma.conversationMessage.updateMany({ where: { conversationId: conversation.id }, data: { createdAt: ago } });
  await prisma.conversation.update({ where: { id: conversation.id }, data: { waitingSince: ago } });
  expect(await handlers.resubmitConversationNotices({}, quiet)).toEqual({ found: 1, queued: 0 });
  expect(emailsTo(owner.email)).toEqual([]);
  expect(expo.sent).toEqual([]);
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: conversation.id } });
  model.reply(translated(ENGLISH, "de"));
  await translateMessage({ messageId: message.id, tellTeam: true }, quiet);
  expect((await mailbox.latestTo(owner.email)).text).toContain(ENGLISH);
  expect(expo.sent.map((sent) => sent.body)).toEqual([`Translated from Deutsch: ${ENGLISH}`]);
});

test("a message whose translation job never tells the team (lost) is emailed and pushed by conversation-notices-resubmit, as written", async () => {
  const { owner, project, team } = await setup();
  const expo = await phone(owner.id);
  holdTranslations();
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: GERMAN });
  expect(emailsTo(owner.email)).toEqual([]);
  // Sixteen minutes on, past the wait for its translation: its job is taken as lost.
  const ago = new Date(Date.now() - 16 * 60_000);
  const conversation = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
  await prisma.conversationMessage.updateMany({ where: { conversationId: conversation.id }, data: { createdAt: ago } });
  await prisma.conversationMessage.updateMany({ where: { conversationId: conversation.id, noticesDeferredAt: { not: null } }, data: { noticesDeferredAt: ago } });
  await prisma.conversation.update({ where: { id: conversation.id }, data: { waitingSince: ago } });
  expect(await handlers.resubmitConversationNotices({}, quiet)).toEqual({ found: 1, queued: 1, pushed: 1 });
  expect((await mailbox.latestTo(owner.email)).text).toContain(GERMAN);
  expect(expo.sent.map((sent) => sent.body)).toEqual([GERMAN]);
});

/** A message whose translation job never told the team, its translation still to come, `minutes` old. */
async function lost(minutes: number) {
  const { owner, project, team } = await setup();
  const expo = await phone(owner.id);
  holdTranslations();
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: GERMAN });
  const ago = new Date(Date.now() - minutes * 60_000);
  const conversation = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
  await prisma.conversationMessage.updateMany({ where: { conversationId: conversation.id }, data: { createdAt: ago } });
  // Its notices left to its translation job as it came.
  await prisma.conversationMessage.updateMany({ where: { conversationId: conversation.id, noticesDeferredAt: { not: null } }, data: { noticesDeferredAt: ago } });
  await prisma.conversation.update({ where: { id: conversation.id }, data: { waitingSince: ago } });
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: conversation.id } });
  return { owner, expo, message };
}

test("a message is pushed once, however many runs of conversation-notices-resubmit find it while its email fails", async () => {
  const { owner, expo } = await lost(16);
  for (let run = 0; run < 2; run++) {
    mailbox.refuseNext(owner.email, { code: 554 });
    await handlers.resubmitConversationNotices({}, quiet);
  }
  expect(emailsTo(owner.email)).toEqual([]);
  expect(expo.sent.map((sent) => sent.body)).toEqual([GERMAN]);
});

test("on a server without email, conversation-notices-resubmit still pushes a message whose translation job was lost, once", async () => {
  const { expo } = await lost(16);
  vi.stubEnv("SMTP_HOST", "");
  await handlers.resubmitConversationNotices({}, quiet);
  await handlers.resubmitConversationNotices({}, quiet);
  expect(expo.sent.map((sent) => sent.body)).toEqual([GERMAN]);
});

test("conversation-notices-resubmit emails a message hours old, but no longer pushes it (a push is for now)", async () => {
  const { owner, expo } = await lost(3 * 60);
  await handlers.resubmitConversationNotices({}, quiet);
  expect((await mailbox.latestTo(owner.email)).text).toContain(GERMAN);
  expect(expo.sent).toEqual([]);
});

test("on a server without email, a message whose team has no phones is settled by its push, so the cron leaves it after", async () => {
  const { owner, project, team } = await setup();
  holdTranslations();
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: GERMAN });
  const conversation = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
  const ago = new Date(Date.now() - 16 * 60_000);
  await prisma.conversationMessage.updateMany({ where: { conversationId: conversation.id }, data: { createdAt: ago } });
  await prisma.conversationMessage.updateMany({ where: { conversationId: conversation.id, noticesDeferredAt: { not: null } }, data: { noticesDeferredAt: ago } });
  await prisma.conversation.update({ where: { id: conversation.id }, data: { waitingSince: ago } });
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: conversation.id } });
  vi.stubEnv("SMTP_HOST", "");
  await handlers.resubmitConversationNotices({}, quiet);
  // Nobody to push it to: settled, so the next runs (which pick only messages not yet pushed) leave it.
  expect((await prisma.conversationMessage.findUniqueOrThrow({ where: { id: message.id } })).pushedAt).not.toBeNull();
  expect(emailsTo(owner.email)).toEqual([]);
});

test("conversation-notices-resubmit doesn't push a message whose translation settled (one pushed as it came, by the previous release say)", async () => {
  const { owner, project, team } = await setup();
  const expo = await phone(owner.id);
  vi.stubEnv("SMTP_HOST", "");
  model.reply(translated(ENGLISH, "de"));
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: GERMAN });
  expect(expo.sent).toHaveLength(1);
  // Twenty minutes on, its push not recorded (the previous release didn't know to).
  const ago = new Date(Date.now() - 20 * 60_000);
  const conversation = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
  await prisma.conversationMessage.updateMany({ where: { conversationId: conversation.id }, data: { createdAt: ago, pushedAt: null, noticesDeferredAt: null } });
  await prisma.conversation.update({ where: { id: conversation.id }, data: { waitingSince: ago } });
  await handlers.resubmitConversationNotices({}, quiet);
  expect(expo.sent).toHaveLength(1);
});

test("a lost translation job's push is sent by conversation-notices-resubmit even where the email isn't due (told minutes before)", async () => {
  const { owner, expo, message } = await lost(16);
  // The team was emailed about the conversation five minutes before this message: its email waits out the spacing.
  await prisma.conversation.update({ where: { id: message.conversationId }, data: { notifiedAt: new Date(message.createdAt.getTime() - 5 * 60_000) } });
  await handlers.resubmitConversationNotices({}, quiet);
  expect(expo.sent.map((sent) => sent.body)).toEqual([GERMAN]);
  expect(emailsTo(owner.email)).toEqual([]);
});

test("a translation settling long after conversation-notices-resubmit emailed its message as written doesn't email it again", async () => {
  const { owner, message } = await lost(16);
  await handlers.resubmitConversationNotices({}, quiet);
  expect(emailsTo(owner.email)).toHaveLength(1);
  // Eleven minutes on, past the email's spacing.
  await prisma.conversation.update({ where: { id: message.conversationId }, data: { notifiedAt: new Date(Date.now() - 11 * 60_000) } });
  model.reply(translated(ENGLISH, "de"));
  await translateMessage({ messageId: message.id, tellTeam: true }, quiet);
  expect(emailsTo(owner.email)).toHaveLength(1);
});

test("conversation-notices-resubmit doesn't push a lost translation job's message the team has answered since", async () => {
  const { expo, message } = await lost(16);
  await prisma.conversation.update({ where: { id: message.conversationId }, data: { waitingSince: null } });
  await handlers.resubmitConversationNotices({}, quiet);
  expect(expo.sent).toEqual([]);
});

test("conversation-notices-resubmit doesn't push a message whose notices were never left to a translation job (imported, sent in Spam)", async () => {
  const { expo, message } = await lost(16);
  await prisma.conversationMessage.update({ where: { id: message.id }, data: { noticesDeferredAt: null } });
  await handlers.resubmitConversationNotices({}, quiet);
  expect(expo.sent).toEqual([]);
});

test("a message announced late (released from Spam) is left to its translation job for the wait from then, not from when it was written", async () => {
  const { owner, expo, message } = await lost(20);
  // Its notices left to its translation job only now.
  await prisma.conversationMessage.update({ where: { id: message.id }, data: { noticesDeferredAt: new Date() } });
  await handlers.resubmitConversationNotices({}, quiet);
  expect(expo.sent).toEqual([]);
  expect(emailsTo(owner.email)).toEqual([]);
});

test("where its notices can't be marked as left to the translation job, the team is told at once and the job tells nobody", async () => {
  const { owner, project, team } = await setup();
  const expo = await phone(owner.id);
  holdTranslations();
  const update = prisma.conversationMessage.update.bind(prisma.conversationMessage);
  const spy = vi.spyOn(prisma.conversationMessage, "update").mockImplementation(((args: Parameters<typeof update>[0]) =>
    "noticesDeferredAt" in (args.data as object) ? Promise.reject(new Error("The database went away")) : update(args)) as unknown as typeof update);
  onTestFinished(() => spy.mockRestore());
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: GERMAN });
  expect(emailsTo(owner.email)).toHaveLength(1);
  expect(expo.sent.map((sent) => sent.body)).toEqual([GERMAN]);
  expect(jobs.inputs.filter(({ key }) => key === "translateMessage").at(-1)?.input).not.toHaveProperty("tellTeam");
});

test("a translation job that died after saving the translation, before telling the team, still gets its push from conversation-notices-resubmit", async () => {
  const { expo, message } = await lost(16);
  // Translated, but nobody told.
  await prisma.conversationMessage.update({ where: { id: message.id }, data: { teamText: ENGLISH, language: "de" } });
  await handlers.resubmitConversationNotices({}, quiet);
  expect(expo.sent.map((sent) => sent.body)).toEqual([`Translated from Deutsch: ${ENGLISH}`]);
});

test("a push skipped on purpose when the job told the team (the AI had the conversation) isn't sent by conversation-notices-resubmit after a handover", async () => {
  const { expo, message } = await lost(16);
  // The AI has the conversation when the translation settles: its notices tell nobody.
  await prisma.conversation.update({ where: { id: message.conversationId }, data: { handledBy: "AI" } });
  model.reply(translated(ENGLISH, "de"));
  await translateMessage({ messageId: message.id, tellTeam: true }, quiet);
  expect(expo.sent).toEqual([]);
  // Handed over to the team later, still waiting since this message.
  await prisma.conversation.update({ where: { id: message.conversationId }, data: { handledBy: "TEAM" } });
  await handlers.resubmitConversationNotices({}, quiet);
  expect(expo.sent).toEqual([]);
});

test("a push the translation job queued that failed every try is still sent by conversation-notices-resubmit", async () => {
  const { expo, message } = await lost(16);
  model.reply(translated(ENGLISH, "de"));
  // Queued fine, as on the worker, where the enqueue resolves before the push runs...
  await translateMessage({ messageId: message.id, tellTeam: true }, quiet);
  expect(expo.sent).toHaveLength(1);
  // ...which then failed every try, its claim given back (push.ts), its phone never told.
  await prisma.conversationMessage.update({ where: { id: message.id }, data: { pushedAt: null } });
  expo.sent = [];
  await handlers.resubmitConversationNotices({}, quiet);
  expect(expo.sent.map((sent) => sent.body)).toEqual([`Translated from Deutsch: ${ENGLISH}`]);
});

test("a message written over a day ago, released from Spam with its translation job lost, is still emailed by conversation-notices-resubmit", async () => {
  const { owner, message } = await lost(25 * 60);
  // Its notices left to its job sixteen minutes ago (released from Spam then), the job lost.
  await prisma.conversationMessage.update({ where: { id: message.id }, data: { noticesDeferredAt: new Date(Date.now() - 16 * 60_000) } });
  await handlers.resubmitConversationNotices({}, quiet);
  expect((await mailbox.latestTo(owner.email)).text).toContain(GERMAN);
});

test("a translated message the job can't read back tells nobody from the job (the crons check it's still waited on)", async () => {
  const { owner, messages } = await pending(GERMAN);
  const expo = await phone(owner.id);
  const told = emailsTo(owner.email).length;
  const findUnique = prisma.conversationMessage.findUnique.bind(prisma.conversationMessage);
  const spy = vi.spyOn(prisma.conversationMessage, "findUnique").mockImplementation(((args: Parameters<typeof findUnique>[0]) =>
    (args.select as { conversation?: { select?: { waitingSince?: boolean } } } | undefined)?.conversation?.select?.waitingSince
      ? Promise.reject(new Error("The database went away"))
      : findUnique(args)) as unknown as typeof findUnique);
  onTestFinished(() => spy.mockRestore());
  model.reply(translated(ENGLISH, "de"));
  await translateMessage({ messageId: messages[0]!.id, tellTeam: true }, quiet);
  expect(emailsTo(owner.email)).toHaveLength(told);
  expect(expo.sent).toEqual([]);
});

test("a translation that was only slow, settled after conversation-notices-resubmit told the team as written, pushes nothing more", async () => {
  const { owner, expo, message } = await lost(16);
  await handlers.resubmitConversationNotices({}, quiet);
  expect(expo.sent.map((sent) => sent.body)).toEqual([GERMAN]);
  model.reply(translated(ENGLISH, "de"));
  await translateMessage({ messageId: message.id, tellTeam: true }, quiet);
  expect(expo.sent).toHaveLength(1);
  expect(emailsTo(owner.email)).toHaveLength(1);
});

test("a follow-up minutes after a question whose translation is still coming leaves the email to it", async () => {
  const { owner, messages } = await pending(GERMAN, "Any update?");
  const [question, followUp] = messages;
  // The question five minutes ago, the follow-up two minutes after it: the question's translation is slow.
  await prisma.conversationMessage.update({ where: { id: question!.id }, data: { createdAt: new Date(Date.now() - 5 * 60_000) } });
  await prisma.conversationMessage.update({ where: { id: followUp!.id }, data: { createdAt: new Date(Date.now() - 3 * 60_000) } });
  expect(await handlers.conversationMessage({ messageId: followUp!.id }, quiet)).toEqual({ skipped: "an earlier message's email tells them" });
  model.reply(translated(ENGLISH, "de"));
  await translateMessage({ messageId: question!.id, tellTeam: true }, quiet);
  expect((await mailbox.latestTo(owner.email)).text).toContain(ENGLISH);
});

test("a follow-up after the team answered a message whose translation job was lost is emailed, not held back by it", async () => {
  const { owner, conversation, messages } = await pending(GERMAN, "Any update?");
  const [question, followUp] = messages;
  // The team answered the German message (its job lost, its translation still to come) before the follow-up came.
  await prisma.conversationMessage.update({ where: { id: question!.id }, data: { createdAt: new Date(Date.now() - 5 * 60_000) } });
  await prisma.conversationMessage.update({ where: { id: followUp!.id }, data: { createdAt: new Date(Date.now() - 2 * 60_000) } });
  await prisma.conversation.update({ where: { id: conversation.id }, data: { waitingSince: new Date(Date.now() - 2 * 60_000) } });
  expect(await handlers.conversationMessage({ messageId: followUp!.id }, quiet)).toEqual({ emailed: 1 });
  expect((await mailbox.latestTo(owner.email)).text).toContain("Any update?");
});

test("a translation settling after the team answered its message tells them nothing", async () => {
  const { owner, conversation, messages } = await pending(GERMAN);
  const expo = await phone(owner.id);
  const told = emailsTo(owner.email).length;
  await prisma.conversation.update({ where: { id: conversation.id }, data: { waitingSince: null } });
  model.reply(translated(ENGLISH, "de"));
  await translateMessage({ messageId: messages[0]!.id, tellTeam: true }, quiet);
  expect(emailsTo(owner.email)).toHaveLength(told);
  expect(expo.sent).toEqual([]);
});

test("a follow-up to a message announced late (released from Spam) leaves the email to it, whose job sends it translated", async () => {
  const { owner, messages } = await pending(GERMAN, "?");
  const [announced, followUp] = messages;
  // Written twenty minutes ago, its notices left to its job only a minute ago.
  await prisma.conversationMessage.update({ where: { id: announced!.id }, data: { createdAt: new Date(Date.now() - 20 * 60_000), noticesDeferredAt: new Date(Date.now() - 60_000) } });
  expect(await handlers.conversationMessage({ messageId: followUp!.id }, quiet)).toEqual({ skipped: "an earlier message's email tells them" });
  model.reply(translated(ENGLISH, "de"));
  await translateMessage({ messageId: announced!.id, tellTeam: true }, quiet);
  expect((await mailbox.latestTo(owner.email)).text).toContain(ENGLISH);
});

test("a quick message after one whose translation is coming leaves the email to it; its translation sends it, translated", async () => {
  const { owner, conversation, messages } = await pending(GERMAN, "hallo?");
  const [question, hello] = messages;
  // Written in the same millisecond, as a quick follow-up can be (still the question first), and two minutes ago: the
  // capped queue backed up, so both jobs run long after the messages came.
  const written = new Date(Date.now() - 2 * 60_000);
  await prisma.conversationMessage.updateMany({ where: { id: { in: [question!.id, hello!.id] } }, data: { createdAt: written } });
  const { notifiedAt: before } = await prisma.conversation.findUniqueOrThrow({ where: { id: conversation.id } });
  // "hallo?", with no translation to come, leaves the email to the question's, nothing claimed.
  expect(await handlers.conversationMessage({ messageId: hello!.id }, quiet)).toEqual({ skipped: "an earlier message's email tells them" });
  expect((await prisma.conversation.findUniqueOrThrow({ where: { id: conversation.id } })).notifiedAt).toEqual(before);
  // The question's translation, in, sends its email, translated, which claims the turn.
  model.reply(translated(ENGLISH, "de"));
  await translateMessage({ messageId: question!.id, tellTeam: true }, quiet);
  expect((await prisma.conversation.findUniqueOrThrow({ where: { id: conversation.id } })).notifiedAt!.getTime()).toBeGreaterThan(before!.getTime());
  const email = await mailbox.latestTo(owner.email);
  expect(email.text).toContain(ENGLISH);
  expect(email.text).toContain("Translated from Deutsch");
});

test("a push to phones that show no message text has only a title", async () => {
  const expo = await startExpoPushFake();
  try {
    vi.stubEnv("EXPO_PUSH_URL", expo.env.EXPO_PUSH_URL);
    vi.stubEnv("EXPO_ACCESS_TOKEN", "");
    const { owner, messages } = await pending(GERMAN);
    await prisma.user.update({ where: { id: owner.id }, data: { pushShowsText: false } });
    const session = await prisma.session.findFirstOrThrow({ where: { userId: owner.id } });
    await prisma.device.create({ data: { userId: owner.id, deviceId: "phone", token: "ExponentPushToken[phone]", platform: "ios", sessionId: session.id } });
    await handlers.conversationPush({ messageId: messages[0]!.id }, quiet);
    expect(expo.sent).toHaveLength(1);
    expect(expo.sent[0]).not.toHaveProperty("body");
  } finally {
    await expo.close();
  }
});

test("a retry of the email for some addresses emails them", async () => {
  const { owner, messages } = await pending(GERMAN);
  expect(await handlers.conversationMessage({ messageId: messages[0]!.id, only: [owner.email] }, quiet)).toEqual({ emailed: 1 });
  expect((await mailbox.latestTo(owner.email)).text).toContain(GERMAN);
});

/** A conversation told about `notifiedAgo` ms ago, with translation on and customer messages `agoMs` old, as the database has them (no job run). */
async function history(notifiedAgo: number, ...messages: { body: string; agoMs: number }[]) {
  const { owner, project, team } = await setup({ translate: false });
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: "Hello" });
  const conversation = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
  const now = Date.now();
  await prisma.conversationMessage.updateMany({ where: { conversationId: conversation.id }, data: { createdAt: new Date(now - notifiedAgo - 60_000) } });
  await prisma.conversation.update({ where: { id: conversation.id }, data: { notifiedAt: new Date(now - notifiedAgo) } });
  await prisma.project.update({ where: { id: project.id }, data: { translateConversations: true } });
  const rows = [];
  for (const { body, agoMs } of messages) {
    rows.push(await prisma.conversationMessage.create({ data: { projectId: project.id, conversationId: conversation.id, author: "USER", channel: "EMAIL", body, createdAt: new Date(now - agoMs) } }));
  }
  return { owner, conversation, messages: rows };
}

test("an earlier message whose email was held back (sent inside the last email's wait) doesn't hold back the next one's after it", async () => {
  // Told 10 minutes and 20 seconds ago: a German message 40 seconds ago came inside the wait (its email was "told
  // recently"), and its translation came back unchanged, so nothing on it ever settles. The next message, after the wait, is emailed.
  const { owner, messages } = await history(10 * 60_000 + 20_000, { body: GERMAN, agoMs: 40_000 }, { body: "Is anyone there? I still can't export my reports.", agoMs: 0 });
  expect(await handlers.conversationMessage({ messageId: messages[1]!.id }, quiet)).toMatchObject({ emailed: 1 });
  expect((await mailbox.latestTo(owner.email)).text).toContain("I still can't export my reports.");
});

test("translation turned on with untranslated history: its old messages don't hold back the team's next email", async () => {
  // Messages from before translation was on, long after the last email (its emails held back), never get translated.
  const { owner, messages } = await history(3 * 24 * 60 * 60_000, { body: GERMAN, agoMs: 2 * 24 * 60 * 60_000 }, { body: "Hallo, ist da jemand? Ich warte noch.", agoMs: 0 });
  expect(await handlers.conversationMessage({ messageId: messages[1]!.id }, quiet)).toMatchObject({ emailed: 1 });
  expect((await mailbox.latestTo(owner.email)).text).toContain("Hallo, ist da jemand?");
});

type Team = Awaited<ReturnType<typeof setup>>["team"];

/** A new German conversation (its first message translated, so its language is known): its id. */
async function germanConversation(team: Team, n: number) {
  model.reply(translated(ENGLISH, "de"));
  const { number } = await call(createConversation, team, { email: `e2e-kai-${n}@example.com`, body: GERMAN });
  return (await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId: team.projectId, number } } })).id;
}

/** The user writes again and it's about to go to a person ("About to go to a person"'s list): the set reply it got. */
async function setReply(projectId: string, conversationId: string, options?: { onlyFromAi: true }) {
  const message = await addMessage(conversationId, projectId, { author: "USER", authorId: null, channel: "WIDGET", body: "Hallo, ist da jemand?" });
  await handOver(projectId, conversationId, message.id, "ai_off", options);
  return prisma.conversationMessage.findFirst({ where: { conversationId, author: "AI" }, select: { body: true, teamText: true, language: true } });
}

const sayHello = (team: Team, text: string, translate?: boolean) =>
  call(createWorkflow, team, { name: "Say hello", trigger: "about_to_hand_over", actions: [{ kind: "reply_text", text, ...(translate !== undefined && { translate }) }] });

const HELLO = "Thanks! Someone will be with you shortly.";
const HELLO_DE = "Danke! Gleich ist jemand für Sie da.";

test("a set reply translated for a language the conversation leaves while it's translated goes as written", async () => {
  const { project, team } = await setup();
  const conversation = await germanConversation(team, 1);
  await sayHello(team, HELLO, true);
  // Its next message is found to be in French while the reply's German translation is asked.
  model.reply(translated(HELLO_DE), () => prisma.conversation.update({ where: { id: conversation }, data: { language: "fr" } }));
  expect(await setReply(project.id, conversation)).toEqual({ body: HELLO, teamText: null, language: null });
});

test("a set reply translated as only the conversation's region becomes known (de, then de-AT) still goes translated", async () => {
  const { project, team } = await setup();
  const conversation = await germanConversation(team, 1);
  await sayHello(team, HELLO, true);
  model.reply(translated(HELLO_DE), () => prisma.conversation.update({ where: { id: conversation }, data: { language: "de-AT" } }));
  expect(await setReply(project.id, conversation)).toMatchObject({ body: HELLO_DE, teamText: HELLO });
});

test("a set reply with Translate goes in the user's language, translated once per language and kept until its text changes", async () => {
  const { project, team } = await setup();
  // Started before the workflow: a new conversation's language is known once its first message is translated.
  const [first, second, third] = [await germanConversation(team, 1), await germanConversation(team, 2), await germanConversation(team, 3)];
  const { id } = await sayHello(team, HELLO, true);

  const timeouts = vi.spyOn(AbortSignal, "timeout");
  // The clock held while it's sent, so the limit (a deadline less the time now) comes out exact.
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  onTestFinished(() => void (timeouts.mockRestore(), now.mockRestore()));
  model.reply(translated(HELLO_DE));
  expect(await setReply(project.id, first)).toEqual({ body: HELLO_DE, teamText: HELLO, language: "de" });
  now.mockRestore();
  expect(model.requests.at(-1)!.system).toContain("from English into German");
  // The user's send waits for it: 10 seconds a request, not a team reply's 45.
  expect(Math.max(...timeouts.mock.calls.map(([ms]) => ms))).toBe(10_000);

  // Another conversation in German: the kept translation, with no request (one would fail: none is scripted).
  const asked = model.requests.length;
  expect(await setReply(project.id, second)).toEqual({ body: HELLO_DE, teamText: HELLO, language: "de" });
  expect(model.requests).toHaveLength(asked);

  // Its text changed: translated afresh.
  await call(updateWorkflow, team, { id, actions: [{ kind: "reply_text", text: "Thanks! We'll answer within the hour.", translate: true }] });
  // One that's had its set reply gets none again: nothing's asked for the new text in it.
  expect(await setReply(project.id, first)).toEqual({ body: HELLO_DE, teamText: HELLO, language: "de" });
  expect(model.requests).toHaveLength(asked);
  model.reply(translated("Danke! Wir antworten innerhalb einer Stunde."));
  expect(await setReply(project.id, third)).toEqual({ body: "Danke! Wir antworten innerhalb einer Stunde.", teamText: "Thanks! We'll answer within the hour.", language: "de" });
  expect(model.requests).toHaveLength(asked + 1);
});

test("a set reply with Translate for a group that includes signed-out visitors goes translated to one who gave a member's address", async () => {
  const { project, team } = await setup();
  await prisma.readerGroup.create({ data: { projectId: project.id, key: "vip", name: "VIP", conditions: [{ property: "plan", op: "is", value: "vip" }] } });
  await upsertProjectUser(project.id, "vip-1", { name: "Kai", email: "e2e-kai-1@example.com", properties: { plan: "vip" } });
  // An address alone, no user: the one the group's member has. Started before the workflow, so its language is known.
  const conversation = await germanConversation(team, 1);
  await call(createWorkflow, team, {
    name: "VIPs self-serve",
    trigger: "about_to_hand_over",
    conditions: [{ kind: "in_group", group: "vip" }],
    actions: [{ kind: "reply_text", text: HELLO, translate: true }],
    signedOut: true,
  });
  model.reply(translated(HELLO_DE));
  expect(await setReply(project.id, conversation)).toEqual({ body: HELLO_DE, teamText: HELLO, language: "de" });
});

test("a set reply the model gives back as it was goes as written, and is kept so: not asked again", async () => {
  const { project, team } = await setup();
  const [first, second] = [await germanConversation(team, 1), await germanConversation(team, 2)];
  await sayHello(team, "OK, Kai!", true);
  const asked = model.requests.length;
  model.reply(translated("OK, Kai!"));
  expect(await setReply(project.id, first)).toEqual({ body: "OK, Kai!", teamText: null, language: null });
  expect(await setReply(project.id, second)).toEqual({ body: "OK, Kai!", teamText: null, language: null });
  expect(model.requests).toHaveLength(asked + 1);
});

test("a set reply goes as written without Translate, in the team's language, and when its translation fails (kept for no later send); nothing is translated for one the team has", async () => {
  const { project, team } = await setup();
  const german = await germanConversation(team, 1);
  // One in the team's language, as the decision model finds it.
  model.decide({ needs_translation: 0.03, own_words: 0.99 }, "export button");
  await call(createConversation, team, { email: "e2e-kai-2@example.com", body: ENGLISH });
  const english = (await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: 2 } } })).id;
  const failing = await germanConversation(team, 3);
  const later = await germanConversation(team, 4);
  const teams = await germanConversation(team, 5);
  const asWritten = { body: HELLO, teamText: null, language: null };

  const { id } = await sayHello(team, HELLO);
  // Saved before set replies were translated unless turned off: stored without `translate`, it still goes as written.
  await prisma.workflow.update({ where: { id }, data: { actions: [{ kind: "reply_text", text: HELLO }] } });
  expect(await setReply(project.id, german)).toEqual(asWritten);
  await call(updateWorkflow, team, { id, actions: [{ kind: "reply_text", text: HELLO, translate: true }] });
  // In the team's language: nothing asked.
  const before = model.requests.length;
  expect(await setReply(project.id, english)).toEqual(asWritten);
  expect(model.requests).toHaveLength(before);
  const asked = model.requests.length;
  // The team's (a later message while the team has it): no set reply can go, so nothing is translated.
  expect(await setReply(project.id, teams, { onlyFromAi: true })).toBeNull();
  // Asked, and asked again once: the provider doesn't answer either. The user still gets an answer.
  model.fail(500);
  model.fail(500);
  expect(await setReply(project.id, failing)).toEqual(asWritten);
  model.reply(translated(HELLO_DE));
  expect(await setReply(project.id, later)).toEqual({ body: HELLO_DE, teamText: HELLO, language: "de" });
  expect(model.requests).toHaveLength(asked + 3);
});

test("with Translate conversations off, a set reply with Translate goes as written, with nothing asked", async () => {
  const { project, team } = await setup({ translate: false });
  const { number } = await call(createConversation, team, { email: "e2e-kai-1@example.com", body: GERMAN });
  const conversation = (await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number } } })).id;
  // Its language known (from before translation was turned off).
  await prisma.conversation.update({ where: { id: conversation }, data: { language: "de" } });
  await sayHello(team, HELLO, true);
  const asked = model.requests.length;
  expect(await setReply(project.id, conversation)).toEqual({ body: HELLO, teamText: null, language: null });
  expect(model.requests).toHaveLength(asked);
});

test("a new widget conversation's set reply goes in its page's language: the conversation's isn't known before its first message is translated", async () => {
  const { project, team } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "de", live: true } });
  const userId = await upsertProjectUser(project.id, "user-42", { name: "Kai", email: `e2e-kai-${project.slug}@example.com` });
  await sayHello(team, HELLO, true);
  actAs(null);
  // From the panel at /de/widget.
  request.headers = { [PAGE_LANGUAGE_HEADER]: "de" };
  onTestFinished(() => {
    request.headers = {};
  });
  model.reply(translated(HELLO_DE), undefined, "Someone will be with you");
  model.reply(translated(ENGLISH, "de"), undefined, "Export-Knopf");
  expect(await widgetStartConversation(project.slug, { token: widgetToken(project.id, userId) }, GERMAN)).toEqual({ number: 1 });
  expect(await prisma.conversationMessage.findFirst({ where: { projectId: project.id, author: "AI" }, select: { body: true, teamText: true, language: true } })).toEqual({
    body: HELLO_DE,
    teamText: HELLO,
    language: "de",
  });
});

const ITALIAN = "Il pulsante di esportazione nella pagina dei report non fa nulla.";
const HELLO_IT = "Grazie! Qualcuno sarà da te a breve.";

/** A widget user starts a conversation from the panel on a page in `page`: its first message's id, and the set reply it got. */
async function widgetFirst(project: { id: string; slug: string }, page: string, body: string) {
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  const userId = await upsertProjectUser(project.id, "user-42", { name: "Kai", email: `e2e-kai-${project.slug}@example.com` });
  actAs(null);
  request.headers = { [PAGE_LANGUAGE_HEADER]: page };
  onTestFinished(() => {
    request.headers = {};
  });
  expect(await widgetStartConversation(project.slug, { token: widgetToken(project.id, userId) }, body)).toEqual({ number: 1 });
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, author: "USER" }, select: { id: true, pageLanguage: true } });
  const reply = await prisma.conversationMessage.findFirst({ where: { projectId: project.id, author: "AI" }, select: { body: true, teamText: true, language: true } });
  return { message, reply };
}

const translationsQueued = () => jobs.inputs.filter(({ key }) => key === "translateMessage").length;

test("a new conversation's first message, in Italian from an English page, gets its set reply in Italian: translated in the request, once, and the team told once, translated", async () => {
  const { owner, project, team } = await setup();
  await sayHello(team, HELLO, true);
  const expo = await phone(owner.id);
  const [queued, decided] = [translationsQueued(), model.decisions.length];
  model.reply(translated(ENGLISH, "it"), undefined, "esportazione");
  model.reply(translated(HELLO_IT), undefined, "Someone will be with you");
  const { message, reply } = await widgetFirst(project, "en", ITALIAN);
  expect(message.pageLanguage).toBe("en");
  expect(reply).toEqual({ body: HELLO_IT, teamText: HELLO, language: "it" });
  // The message's translation asked once (its decision too): no translate-message job asks it again.
  expect(model.requests.filter((asked) => asked.user.includes("esportazione"))).toHaveLength(1);
  expect(model.decisions).toHaveLength(decided + 1);
  expect(translationsQueued()).toBe(queued);
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: message.id }, select: { teamText: true, language: true, noticesDeferredAt: true } })).toEqual({
    teamText: ENGLISH,
    language: "it",
    noticesDeferredAt: null,
  });
  // Told at once, translated, once each.
  expect(emailsTo(owner.email)).toHaveLength(1);
  expect((await mailbox.latestTo(owner.email)).text).toContain(ENGLISH);
  expect(expo.sent.map((sent) => sent.body)).toEqual([`Translated from Italiano: ${ENGLISH}`]);
});

test("a first message no translated set reply's workflow matches (its conditions) isn't translated in the request, nor that reply", async () => {
  const { project, team } = await setup();
  await call(createWorkflow, team, {
    name: "Refunds",
    trigger: "about_to_hand_over",
    conditions: [{ kind: "match", field: "body", matcher: "contains", value: "refund" }],
    actions: [{ kind: "reply_text", text: HELLO, translate: true }],
  });
  const [asked, queued] = [model.requests.length, translationsQueued()];
  holdTranslations();
  const { reply } = await widgetFirst(project, "en", ITALIAN);
  // Nothing went: the workflow didn't match. Nothing asked in the request; the message is left to its job.
  expect(reply).toBeNull();
  expect(model.requests).toHaveLength(asked);
  expect(translationsQueued()).toBe(queued + 1);
});

test("a first message whose list sends an untranslated set reply first (one with Translate further down never goes) isn't translated in the request", async () => {
  const { project, team } = await setup();
  await sayHello(team, "Hi! We'll be with you soon.");
  await sayHello(team, HELLO, true);
  const [asked, queued] = [model.requests.length, translationsQueued()];
  holdTranslations();
  const { reply } = await widgetFirst(project, "en", ITALIAN);
  expect(reply).toMatchObject({ body: "Hi! We'll be with you soon.", teamText: null });
  expect(model.requests).toHaveLength(asked);
  expect(translationsQueued()).toBe(queued + 1);
});

test("a new conversation's first email, in German, gets its set reply in German (an email has no page language), its translation asked within the set reply's time", async () => {
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email");
  vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
  const { project, team } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  const to = supportAddress(await mailSubdomain(project.id), "tuti.email");
  await sayHello(team, HELLO, true);
  model.reply(translated(ENGLISH, "de"), undefined, "Export-Knopf");
  model.reply(translated(HELLO_DE), undefined, "Someone will be with you");
  const timeouts = vi.spyOn(AbortSignal, "timeout");
  onTestFinished(() => timeouts.mockRestore());
  expect(await postEmail(rawEmail({ from: `e2e-kai-${project.slug}@example.com`, to, body: GERMAN }), { recipient: to })).toEqual({ status: 200, body: { outcome: "added" } });
  expect(await prisma.conversationMessage.findFirst({ where: { projectId: project.id, author: "AI" }, select: { body: true, teamText: true, language: true } })).toEqual({
    body: HELLO_DE,
    teamText: HELLO,
    language: "de",
  });
  // The sender's request waits for it: the message's decision and translation within 10 seconds, not the job's minutes.
  expect(model.decisions.at(-1)!.state).toMatchObject({ customer_message: GERMAN });
  expect(Math.max(...timeouts.mock.calls.map(([ms]) => ms))).toBeLessThanOrEqual(10_000);
});

test("a first message whose translation the provider doesn't answer in time gets its set reply in its page's language, and its job translates it and tells the team", async () => {
  const { owner, project, team } = await setup();
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "de", live: true } });
  await sayHello(team, HELLO, true);
  const held = holdTranslations();
  // Asked, and asked again once.
  model.fail(500);
  model.fail(500);
  model.reply(translated(HELLO_DE), undefined, "Someone will be with you");
  const { message, reply } = await widgetFirst(project, "de", ITALIAN);
  expect(reply).toEqual({ body: HELLO_DE, teamText: HELLO, language: "de" });
  // Nothing kept: its job translates it, and tells the team once it has.
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: message.id }, select: { teamText: true, language: true, translationError: true } })).toEqual({
    teamText: null,
    language: null,
    translationError: null,
  });
  expect(held).toHaveBeenCalledWith(expect.objectContaining({ messageId: message.id, tellTeam: true }), expect.anything());
  expect(emailsTo(owner.email)).toEqual([]);
});

test.each([
  ["no set reply to translate", ITALIAN, false],
  ["one too long to translate in time", `${ITALIAN} `.repeat(30), true],
])("a first message with %s asks nothing in its request: its job translates it", async (_, body, translate) => {
  const { project, team } = await setup();
  await sayHello(team, HELLO, translate);
  const held = holdTranslations();
  const decided = model.decisions.length;
  const { message, reply } = await widgetFirst(project, "en", body);
  expect(reply).toEqual({ body: HELLO, teamText: null, language: null });
  expect(model.requests).toEqual([]);
  expect(model.decisions).toHaveLength(decided);
  expect(held).toHaveBeenCalledWith(expect.objectContaining({ messageId: message.id, tellTeam: true }), expect.anything());
});

test("a message whose notices were left to its translation job (the AI's turn handing it over later) isn't translated again in the request", async () => {
  const { owner, project, team } = await setup();
  const held = holdTranslations();
  await call(createConversation, team, { email: `e2e-kai-${project.slug}@example.com`, body: GERMAN });
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, author: "USER" }, select: { id: true, conversationId: true, noticesDeferredAt: true } });
  expect(message.noticesDeferredAt).not.toBeNull();
  expect(held).toHaveBeenCalledTimes(1);
  // A set reply to translate by the time it's handed over again: its job, still to come, translates it and tells the team.
  await sayHello(team, HELLO, true);
  const decided = model.decisions.length;
  await handOver(project.id, message.conversationId, message.id, "answer_failed");
  expect(model.requests).toEqual([]);
  expect(model.decisions).toHaveLength(decided);
  expect(emailsTo(owner.email)).toEqual([]);
});
