import { createHash } from "node:crypto";

import { hasTextToTranslate, translateText } from "@tuti/content";
import { INBOX_CHANNEL, prisma } from "@tuti/db";
import { aiEnabled, complete, config, decide, decisionsAvailable, type DecisionQuestion, type JobInput, log as serverLog, providerDidNotAnswer, providerRefused } from "@tuti/shared";

import { aiFor } from "./ai-usage";
import { OutOfCredits } from "./credits";
import { AI_TURN_TRANSLATION_WAIT_MS, AI_TURN_WAIT_MS, inboxDue } from "./inbox-due";
import { enqueue, type JobLogger, type JobResult, type JobRun } from "./index";

/**
 * Inbox in the team's language (docs/plan.md L22): with "Translate conversations" on, a customer's message in another
 * language is translated into the team's, in the same request that says which language it's in, and the team's replies
 * go out in the customer's. The `translation` AI role, charged like any other. The original is always kept: a message's
 * `body` is the customer's side, its `teamText` the team's.
 */

/** The team's language where neither it nor the project's default language is set. */
export const DEFAULT_TEAM_LANGUAGE = "en";

/** A language code as stored: a BCP 47 tag, canonical ("pt-BR"), or null for one Intl doesn't take. */
export function languageCode(value: string): string | null {
  try {
    const [code] = Intl.getCanonicalLocales(value);
    return code && /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$/i.test(code) ? code : null;
  } catch {
    return null;
  }
}

/** A language's name in English ("German" for de), for the model. */
export const languageName = (code: string) => new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code;

/** Whether two codes are the same language: en-US and en are, pt-BR and pt are (a translation between them isn't worth asking). */
export const sameLanguage = (a: string, b: string) => a.split("-")[0]!.toLowerCase() === b.split("-")[0]!.toLowerCase();

/**
 * Too short for the model to tell its language ("Danke!", "ok", "Merci beaucoup"): fewer letters than this.
 * ponytail: a letter count, not a per-script rule; a short CJK sentence counts as short too, and takes the conversation's language.
 */
const SHORT_LETTERS = 15;
const isShort = (text: string) => (text.match(/\p{L}/gu) ?? []).length < SHORT_LETTERS;

const ABOUT_MESSAGE = "a customer's message to a support team";
const ABOUT_REPLY = "a support team's reply to a customer";
const ABOUT_AI_REPLY = "a support AI's reply to a customer";

/**
 * Whether a message's `teamText` is what its writer wrote, `body` its translation (a teammate's reply, and a workflow's set
 * reply, which carries its conversation's id as its requestId: inbox-path.ts), rather than a translation of `body` (a
 * customer's message, the AI's own reply): only that one is the customer's to see as the original.
 */
export const teamTextIsOriginal = (message: { author: string; requestId: string | null; conversationId: string }) =>
  message.author === "TEAM" || (message.author === "AI" && message.requestId === message.conversationId);

/**
 * The AI's reply (`messageId`, just written), translated into the team's language in the background, as a customer's
 * message is, so the team reads what it told them. Never throws: one not queued stays as written.
 */
export async function translateAiReply(messageId: string, projectId: string) {
  await enqueue("translateMessage", { messageId, projectId }).catch((error: unknown) => serverLog.error("Enqueueing the AI's reply's translation failed", { messageId, error }));
}

/**
 * How long one translation request may take, and how much it may write: a message is one request, and a long one (up
 * to 10,000 characters, more tokens still in Japanese or Chinese, wrapped in the reply's JSON) takes minutes and more
 * than the usual 4,000 tokens to write out, so both grow with what's sent.
 */
const translationTimeout = (user: string) => Math.min(30_000 + user.length * 20, 300_000);
const DEFAULT_TOKENS = 4_000;
/** The least time worth asking again with the smaller limit in. */
const MIN_SMALLER_ASK_MS = 5_000;
const translationTokens = (user: string) => Math.max(DEFAULT_TOKENS, Math.min(Math.ceil(user.length * 1.5), 16_000));

/**
 * A reply's translation runs inside the team's request (its preview, or on send), which the proxy in front of the app
 * ends after about 100 seconds. translateText may ask twice (a request that timed out or failed its checks is asked
 * again), so each request gets at most 45: 90 together, and the team hears the provider didn't answer rather than the proxy's error.
 */
const REPLY_TIMEOUT_MS = 45_000;
/**
 * A workflow's set reply is translated while the user's message is handed over, which their request (the widget's send)
 * waits for: a provider that's slow or down holds it up for two of these at most, then the reply goes as written. A new
 * conversation's first message is translated first, to learn the user's language, within one more (translateBeforeSetReply).
 */
const SET_REPLY_TIMEOUT_MS = 10_000;
/**
 * The longest first message translated within that (translateBeforeSetReply): a longer one's set reply goes in its page's
 * language, or as written. ponytail: a guess at what a translation writes out in 10 seconds; ask the language alone (a
 * smaller request) if long first messages' set replies matter.
 */
const SET_REPLY_MESSAGE_CHARS = 1_500;

/**
 * Before a message is translated, a decision model says whether the customer's own text needs it: most messages are in
 * the team's language already, and a decision costs a small part of a translation. It also judges only what the
 * customer wrote now, so an English reply over a quoted German email, or under a foreign signature, isn't "translated".
 * The model (the config file's `ai.translationCheck`, `off` for none) and the cut-off were chosen by an evaluation on a
 * labelled set of messages.
 */
const GATE_CUT = 0.25;
/**
 * What the decision model reads of a message: all of it up to this, else its start and end with a marker between, so
 * text a customer wrote after a long paste (a stack trace, a log) is judged too.
 */
const GATE_CHARS = 4_000;
const gateText = (body: string) => (body.length <= GATE_CHARS ? body : `${body.slice(0, GATE_CHARS / 2)}\n[…]\n${body.slice(-GATE_CHARS / 2)}`);

function gateQuestion(team: string): Record<string, DecisionQuestion> {
  return {
    needs_translation: {
      type: "noul",
      instructions: `A customer's message to a support team whose members read ${team}. Does the customer's own new text need translating into ${team} for the team to read it? Judge only what the customer wrote now: ignore quoted earlier emails, reply headers ("On … wrote:", "From: … Sent: …", in any language), signatures, legal disclaimers, "Sent from my phone" lines, logs, code, URLs and names. ${team} with a few foreign words or a foreign greeting needs no translation.`,
      criteria: {
        true: `The customer's own new text is mostly in a language other than ${team} (romanised text, such as Hinglish or romaji, counts as that language).`,
        false: `The customer's own new text is in ${team}, or has no words to translate.`,
      },
    },
    // "No" above covers two cases: written in the team's language (the conversation's language follows) and nothing of
    // their own (a pasted log, a forwarded email: the conversation keeps its language). Asked in the same request.
    own_words: {
      type: "noul",
      instructions: "Did the customer write any words of their own in this message, beyond quoted earlier emails, reply headers, signatures, legal disclaimers, \"Sent from my phone\" lines, logs, code, URLs and names?",
      criteria: {
        true: "The customer wrote at least a sentence or a few words of their own.",
        false: "The message is only quoted or pasted material, with nothing the customer wrote now.",
      },
    },
  };
}

/** The decision model's verdict: whether to translate, and whether the customer wrote words of their own (when it doesn't). */
type Check = { translate: boolean; ownWords: boolean };

/**
 * Whether a message needs translating into the team's language, by the decision model (charged as Translation). Where
 * the server can't ask one (no OpenRouter), or it fails, the message is translated, as before: a foreign message is
 * never left untranslated to save a request.
 */
async function checkMessage(projectId: string, body: string, teamLanguage: string, until = Infinity): Promise<Check> {
  const model = config().ai.translationCheck;
  if (model === "off" || !decisionsAvailable()) {
    return { translate: true, ownWords: true };
  }
  const team = languageName(teamLanguage);
  try {
    const { meter } = await aiFor(projectId, "translation");
    const answers = await decide({ team_language: team, customer_message: gateText(body) }, gateQuestion(team), { meter, model, timeoutMs: Math.max(Math.min(15_000, until - Date.now()), 1) });
    const [needs, own] = [answers.needs_translation, answers.own_words];
    return { translate: needs?.type !== "noul" || needs.noul >= GATE_CUT, ownWords: own?.type !== "noul" || own.noul >= 0.5 };
  } catch (error) {
    serverLog.warn("Asking whether a message needs translating failed: translating it", { projectId, error });
    return { translate: true, ownWords: true };
  }
}

/** The model, for translateText: one request in the `translation` role, given up to `maxMs`, and none past `until`. */
async function asker(projectId: string, maxMs = Infinity, until = Infinity) {
  const ai = await aiFor(projectId, "translation");
  return async (system: string, user: string) => {
    // One time limit for the request and the smaller ask after it, so a refusal that came slowly doesn't double it.
    const deadline = Math.min(Date.now() + Math.min(translationTimeout(user), maxMs), until);
    const ask = (maxTokens: number) => complete({ system, user, timeoutMs: Math.max(deadline - Date.now(), 1), maxTokens, ...ai });
    const maxTokens = translationTokens(user);
    try {
      return await ask(maxTokens);
    } catch (error) {
      // A model whose output (or context) is smaller than a long message's ask refuses it (a 400 on OpenRouter, vLLM,
      // OpenAI): asked again with what every request asked before, which a short enough translation fits.
      // A provider that didn't answer (a timeout, 408, 429) would refuse the smaller ask too: that's for the retry.
      // Too little time left for it (the refusal came slowly): the refusal itself is the answer.
      if (maxTokens > DEFAULT_TOKENS && deadline - Date.now() > MIN_SMALLER_ASK_MS && !providerDidNotAnswer(error) && error instanceof Error && /^AI request failed \(4\d\d\)/.test(error.message)) {
        return ask(DEFAULT_TOKENS);
      }
      throw error;
    }
  };
}

/**
 * What the conversation screen's composer translates replies into (its preview, and "Send in English"): the customer's
 * language, where the project translates conversations, the server has AI, and their language is known and isn't the
 * team's; undefined where replies go as written.
 */
export function composerTranslation(settings: { teamLanguage: string; translate: boolean }, language: string | null, ai: boolean) {
  return settings.translate && ai && language && !sameLanguage(language, settings.teamLanguage) ? { language, teamLanguage: settings.teamLanguage } : undefined;
}

/** A project's team language and whether it translates conversations. */
export async function translationSettings(projectId: string) {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { language: true, teamLanguage: true, translateConversations: true } });
  // Unset: the project's default language.
  return { teamLanguage: project.teamLanguage ?? project.language ?? DEFAULT_TEAM_LANGUAGE, translate: project.translateConversations };
}

/**
 * A customer's message into the team's language (the translate-message job): its language from the model, or, too
 * short to tell, the conversation's last known one, else its widget page's (else it isn't translated). The conversation keeps the customer's
 * language. A failure is kept on the message (`translationError`), never thrown past the last try: the message is in.
 * With `tellTeam` (tellTeam in apps/web conversations.ts, for a message whose translation was still to come), the team's
 * email and push are queued once it's settled, so they show it.
 */
export async function translateMessage(input: JobInput<"translateMessage">, log: JobLogger, run: JobRun = { lastTry: true }): Promise<JobResult> {
  let result: JobResult;
  try {
    result = await translateOne(input, log, run);
    if ("skipped" in result) {
      // Nothing to translate after all (the team's language, too short, spam, no AI): a mark from a queue that failed goes.
      await prisma.conversationMessage.updateMany({ where: { id: input.messageId, teamText: null, translationError: { not: null } }, data: { translationError: null } });
    }
  } catch (error) {
    if (!run.lastTry) {
      throw error;
    }
    // Out of tries, whatever went wrong: the message says so, so the team can try again (L22b), never left looking untranslatable.
    log.warn(`Translating message ${input.messageId} failed: ${String(error).slice(0, 300)}`);
    await translationFailed(input.messageId, "Couldn't translate it");
    result = { failed: "error" };
  }
  await startAiTurn(input.messageId);
  if (input.tellTeam) {
    await tellTeamAfter(input.messageId);
  }
  return result;
}

/**
 * The team's email and push about a message the job just settled (translateMessage's `tellTeam`). Never throws: an email
 * not queued is found by conversation-notices-resubmit; a push isn't queued again (a notification is for now).
 */
async function tellTeamAfter(messageId: string) {
  const message = await prisma.conversationMessage
    .findUnique({ where: { id: messageId }, select: { createdAt: true, conversation: { select: { notifiedAt: true, waitingSince: true } } } })
    .catch((error: unknown) => {
      serverLog.warn("Reading a translated message to tell the team failed: the notices crons tell them", { messageId, error });
      return null;
    });
  // Unread: nothing queued that might be about an answered message. Its mark stays, and the crons (which check it's
  // still waited on) tell them.
  if (!message) {
    return;
  }
  // Nothing left to tell: the mark goes, so the notices cron doesn't push it. Otherwise it stays till the push settles the
  // message (`pushedAt`, or conversationPush clearing it where it tells nobody on purpose): a push that fails every try
  // is still the cron's.
  const done = () =>
    prisma.conversationMessage
      .updateMany({ where: { id: messageId }, data: { noticesDeferredAt: null } })
      .catch((error: unknown) => serverLog.warn("Clearing a message's notices mark failed", { messageId, error }));
  // Answered since it came in (`waitingSince`, as the notices cron has it): nothing left to tell them.
  const waitingSince = message.conversation.waitingSince;
  if (!waitingSince || waitingSince > message.createdAt) {
    await done();
    return;
  }
  // Emailed about since it came in (its translation slow, the notices cron told them as written): only the push, which
  // its claim keeps to once.
  const notifiedAt = message.conversation.notifiedAt;
  const emailed = !!notifiedAt && notifiedAt >= message.createdAt;
  const keys = emailed ? (["conversationPush"] as const) : (["conversationMessage", "conversationPush"] as const);
  await Promise.all(
    keys.map((key) =>
      enqueue(key, { messageId }).catch((error: unknown) => serverLog.error("Queuing the team's notice about a translated message failed", { key, messageId, error })),
    ),
  );
}

/**
 * The AI's turn on a message the job just settled, which stepped aside while its translation was coming (apps/web
 * ai-turn.ts): started where the AI has the conversation with a turn due, not held by the spam filter, nothing else it
 * answers is still to be translated, and the user's latest message is past the turn's wait for more (AI_TURN_WAIT_MS):
 * before it, the turn the request that wrote it queued runs after the wait, and finds the translation in. The web app runs turns, so it's asked as the worker's minute asks (inboxDue).
 * Inline (JOBS_DRIVER=inline) nothing is asked: the job ran inside the request that wrote the message, whose own turn
 * runs once it has answered. Never throws: a turn not started is the inbox's minute's (`pathDueAt`).
 */
async function startAiTurn(messageId: string) {
  if (process.env.JOBS_DRIVER === "inline") {
    return;
  }
  try {
    const message = await prisma.conversationMessage.findUnique({
      where: { id: messageId },
      select: {
        author: true,
        conversation: {
          select: {
            id: true,
            handledBy: true,
            pathDueAt: true,
            spamHeldAt: true,
            messages: { where: { author: "USER", note: false }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1, select: { createdAt: true } },
          },
        },
      },
    });
    const conversation = message?.conversation;
    const latest = conversation?.messages[0];
    if (
      message?.author !== "USER" ||
      conversation?.handledBy !== "AI" ||
      !conversation.pathDueAt ||
      conversation.spamHeldAt ||
      !latest ||
      Date.now() - latest.createdAt.getTime() < AI_TURN_WAIT_MS ||
      (await questionTranslating(conversation.id))
    ) {
      return;
    }
    await inboxDue(conversation.id);
  } catch (error) {
    serverLog.warn("Starting the AI's turn after a message's translation failed: the inbox's minute runs it", { messageId, error });
  }
}

/**
 * Whether a message the AI's turn answers (the user's since the conversation's latest reply, the team's or the AI's),
 * written within AI_TURN_TRANSLATION_WAIT_MS, is still to be translated (translationPending): the turn steps aside for
 * it, and the job starts the turn once none is. Older ones aren't counted on: one written before translation was on, or
 * whose job was dropped, would never settle.
 * ponytail: a translation the job leaves unchanged with no language (the model gave the text back as it was, rare) stores
 * nothing, so its turn waits out AI_TURN_TRANSLATION_WAIT_MS; mark such messages settled if it's seen.
 */
export async function questionTranslating(conversationId: string): Promise<boolean> {
  // As the turn reads its messages: not notes, nor the AI's line saying a card was done.
  const reply = await prisma.conversationMessage.findFirst({
    where: { conversationId, note: false, followsCard: false, author: { in: ["TEAM", "AI"] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { createdAt: true },
  });
  const asked = await prisma.conversationMessage.findMany({
    where: {
      conversationId,
      author: "USER",
      note: false,
      AND: [{ createdAt: { gt: new Date(Date.now() - AI_TURN_TRANSLATION_WAIT_MS) } }, ...(reply ? [{ createdAt: { gt: reply.createdAt } }] : [])],
    },
    select: PENDING_SELECT,
  });
  return asked.some(translationPending);
}

/** What translationPending reads of a message. */
const PENDING_SELECT = {
  author: true,
  note: true,
  body: true,
  teamText: true,
  language: true,
  translationError: true,
  pageLanguage: true,
  conversation: { select: { spam: true, language: true, project: { select: { language: true, teamLanguage: true, translateConversations: true } } } },
} as const;

/**
 * Whether a message's translation is still to come (translationPending): tellTeam leaves the team's email and push about
 * it to the translate-message job then.
 */
export async function translationComing(messageId: string) {
  return (await translationState(messageId)).coming;
}

/**
 * translationComing, and whether the message is settled already (translated, its language known, or why it failed kept):
 * one translated in its request (translateBeforeSetReply) needs no translate-message job.
 */
export async function translationState(messageId: string) {
  const message = await prisma.conversationMessage.findUniqueOrThrow({ where: { id: messageId }, select: PENDING_SELECT });
  return { coming: translationPending(message), settled: message.teamText !== null || message.language !== null || message.translationError !== null };
}

/**
 * A user's message translated in the request that handed it over, where a set reply translated into their language waits
 * on it (setReplyTranslations in apps/web inbox-path.ts): a new conversation's language isn't known before its first
 * message is translated. The translate-message job's work, all of it within SET_REPLY_TIMEOUT_MS. Only a message whose
 * translation is still to come (translationPending) and that nobody was told of yet (no job left with its notices,
 * `noticesDeferredAt`): tellTeam then finds it settled, tells the team at once, translated, and queues no job for it.
 * Not settled in time (the provider slow or not answering): nothing kept, and the job translates it as before. Nor one
 * longer than SET_REPLY_MESSAGE_CHARS, whose translation wouldn't be written out in time. The conversation's language
 * after, null where it's still not known. Never throws.
 */
export async function translateBeforeSetReply(messageId: string): Promise<string | null> {
  try {
    const message = await prisma.conversationMessage.findUniqueOrThrow({ where: { id: messageId }, select: { ...PENDING_SELECT, projectId: true, conversationId: true, noticesDeferredAt: true } });
    if (message.noticesDeferredAt !== null || message.body.length > SET_REPLY_MESSAGE_CHARS || !translationPending(message)) {
      return null;
    }
    await translateOne({ messageId, projectId: message.projectId }, serverLog, { lastTry: false }, Date.now() + SET_REPLY_TIMEOUT_MS);
    return (await prisma.conversation.findUniqueOrThrow({ where: { id: message.conversationId }, select: { language: true } })).language;
  } catch (error) {
    serverLog.warn("Translating a message for its set reply failed: its job translates it", { messageId, error });
    return null;
  }
}

/**
 * A customer's message as the team's email and push tell it (docs/plan.md L22): its translation into the team's language,
 * where it has one, else the text as it is. Read as it is: where a translation was still to come, the translate-message
 * job queued them once it was in (tellTeam).
 */
export async function noticeText(messageId: string): Promise<{ text: string; translated: boolean; translatedFrom: string | null }> {
  const message = await prisma.conversationMessage.findUniqueOrThrow({ where: { id: messageId }, select: { body: true, teamText: true, language: true } });
  // Translated: as the Inbox shows it, its language named where it's known.
  return message.teamText !== null ? { text: message.teamText, translated: true, translatedFrom: message.language } : { text: message.body, translated: false, translatedFrom: null };
}

/**
 * How recent an earlier message must be for a later one's email to step aside for it (its email is queued once its
 * translation is in, which can take minutes: a long message, the project's queue backed up, retries). As long as
 * conversation-notices-resubmit leaves a translation to its job, after which it emails the earlier message as written.
 * Older, it isn't counted on: a translation that never settles (the model gave the text back as it was) or history
 * from before translation was on would hold the team's emails back for good.
 */
export const STEP_ASIDE_MS = 15 * 60 * 1000;

/**
 * Whether one of a conversation's customer messages before `before`, sent since `since` (when an email about it could
 * claim the conversation's turn) and within STEP_ASIDE_MS, is still to be translated (translationPending): its email is
 * on its way, queued by the translate-message job (or, its job lost, by conversation-notices-resubmit).
 */
export async function translationsPendingBefore(conversationId: string, before: { id: string; createdAt: Date }, since: Date | null) {
  // Only what the team hasn't answered (`waitingSince`, as conversation-notices-resubmit has it): an answered one whose
  // translation job was lost has nothing left to tell them, and would hold this one's email back for good.
  const { waitingSince } = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId }, select: { waitingSince: true } });
  if (!waitingSince) {
    return false;
  }
  // Written shortly before this message (not before now: a queue backed up past STEP_ASIDE_MS mustn't change the order).
  const recent = new Date(before.createdAt.getTime() - STEP_ASIDE_MS);
  const after = since && since > recent ? since : recent;
  // Earlier: written before it, or in the same millisecond and added first (ids order within one).
  const earlier = { OR: [{ createdAt: { lt: before.createdAt } }, { createdAt: before.createdAt, id: { lt: before.id } }] };
  const messages = await prisma.conversationMessage.findMany({
    where: {
      conversationId,
      author: "USER",
      note: false,
      teamText: null,
      translationError: null,
      language: null,
      // Its window from when its notices were left to its job (one announced late: released from Spam), as the cron's.
      AND: [{ OR: [{ noticesDeferredAt: { gt: after } }, { noticesDeferredAt: null, createdAt: { gt: after } }] }, { createdAt: { gte: waitingSince } }],
      ...earlier,
    },
    select: { ...PENDING_SELECT },
  });
  return messages.some(translationPending);
}

/**
 * Whether the translate-message job is still to settle this message: it translates it, or says why it couldn't, or that
 * it's in the team's language (its `language`). Not one it skips without a word (as translateOne does): too short to tell
 * with no language known for the conversation or its page, or in the team's; spam; translation off or no AI.
 */
export function translationPending(message: {
  author: string;
  note: boolean;
  body: string;
  teamText: string | null;
  language: string | null;
  translationError: string | null;
  pageLanguage: string | null;
  conversation: { spam: boolean; language: string | null; project: { language: string | null; teamLanguage: string | null; translateConversations: boolean } };
}) {
  const { conversation } = message;
  // As translationSettings has it: unset, the project's default language.
  const teamLanguage = conversation.project.teamLanguage ?? conversation.project.language ?? DEFAULT_TEAM_LANGUAGE;
  if (message.author !== "USER" || message.note || conversation.spam || !conversation.project.translateConversations || !aiEnabled()) {
    return false;
  }
  if (message.teamText !== null || message.translationError !== null || message.language !== null || !hasTextToTranslate(message.body)) {
    return false;
  }
  const known = conversation.language ?? message.pageLanguage;
  return !isShort(message.body) || (!!known && !sameLanguage(known, teamLanguage));
}

/** Marks a message's translation as failed, where nothing else is stored for it yet (logged, never thrown). */
export async function translationFailed(messageId: string, why: string) {
  await prisma.conversationMessage
    .updateMany({ where: { id: messageId, teamText: null, translationError: null }, data: { translationError: why } })
    .catch((error: unknown) => serverLog.error("Saving a message's translation failure failed", { messageId, error }));
}

async function translateOne({ messageId }: JobInput<"translateMessage">, log: JobLogger, { lastTry }: JobRun, until = Infinity): Promise<JobResult> {
  const message = await prisma.conversationMessage.findUnique({
    where: { id: messageId },
    select: {
      author: true,
      note: true,
      body: true,
      teamText: true,
      pageLanguage: true,
      projectId: true,
      createdAt: true,
      requestId: true,
      conversationId: true,
      language: true,
      conversation: { select: { id: true, number: true, language: true, spam: true, userId: true, visitorHash: true, email: true } },
    },
  });
  // Spam isn't worth credits, as nobody's told about it either. A set reply's teamText is the team's own already.
  if (!message || (message.author !== "USER" && message.author !== "AI") || message.note || message.teamText !== null || message.conversation.spam || teamTextIsOriginal(message)) {
    return { skipped: "nothing to translate" };
  }
  const { teamLanguage, translate } = await translationSettings(message.projectId);
  if (!translate) {
    return { skipped: "translation off" };
  }
  // Turned off on the server since it was switched on: nothing to ask, and nothing a Try again would change.
  if (!aiEnabled()) {
    return { skipped: "AI isn't set up" };
  }
  const { conversation } = message;
  if (message.author === "AI") {
    return translateAiOne(messageId, message, teamLanguage, log, lastTry, until);
  }
  // Too short to tell: the conversation's language, else the widget page's it was written on, said to the model; neither
  // known, it stays as it is.
  const from = isShort(message.body) ? (conversation.language ?? message.pageLanguage) : null;
  if (isShort(message.body) && !from) {
    return { skipped: "too short to tell its language" };
  }
  if (from && sameLanguage(from, teamLanguage)) {
    return { skipped: "in the team's language" };
  }
  const settle = async (data: { teamText?: string | null; language?: string | null; translationError?: string | null; ownWords?: false }, language?: string) => {
    await prisma.$transaction([
      prisma.conversationMessage.update({ where: { id: messageId }, data }),
      // The customer's language is their newest message's: a retry of an older one finishing late doesn't take it back.
      ...(language
        ? [
            prisma.conversation.updateMany({
              where: { id: conversation.id, messages: { none: { author: "USER", createdAt: { gt: message.createdAt }, language: { not: null }, OR: [{ ownWords: null }, { ownWords: true }] } } },
              data: { language },
            }),
          ]
        : []),
      inboxNotice(message.projectId, conversation),
    ]);
  };
  let ask;
  try {
    ask = await asker(message.projectId, Infinity, until);
  } catch (error) {
    if (error instanceof OutOfCredits) {
      // Even one whose language isn't known (the decision model would say): it says why, so Try again can translate it
      // once there are credits, and the team's notices about it don't wait for a translation that isn't coming.
      await settle({ translationError: "Out of credits" });
      // A failure, so the reason stays for Try again (a skip would clear it).
      return { failed: "out of credits" };
    }
    throw error;
  }
  // Its language unknown (long enough to tell): the decision model says first whether there's anything to translate.
  const check = from ? null : await checkMessage(message.projectId, message.body, teamLanguage, until);
  if (check?.ownWords && !check.translate) {
    // Written in the team's language: the customer's language is the team's now, so replies go out as written.
    await settle({ language: teamLanguage, translationError: null }, teamLanguage);
    return { skipped: "in the team's language" };
  }
  const result = await translateText(message.body, { ...(from && { from: languageName(from) }), to: languageName(teamLanguage), about: ABOUT_MESSAGE, ask });
  // Nothing of their own (a forwarded email, a pasted log): translated as before (a foreign one is still read in the
  // team's language), and its language kept (so it's settled), but marked as not the customer's: it never sets the
  // conversation's, nor stops an older message's settling later from setting it.
  const language = from ?? (result.detected ? languageCode(result.detected) : null);
  const notTheirs = check && !check.ownWords ? ({ ownWords: false } as const) : {};
  const theirs = (code: string | null) => (check && !check.ownWords ? undefined : (code ?? undefined));
  if (language && sameLanguage(language, teamLanguage)) {
    // Already the team's: nothing to show, but the conversation now knows its customer's language.
    await settle({ language, translationError: null, ...notTheirs }, theirs(language));
    return { skipped: "in the team's language" };
  }
  // A refusal (its terms, a budget) would come again: kept now, with what the provider said, not retried.
  const refused = result.providerError && providerRefused(result.providerError);
  if (result.providerError && !refused && !lastTry) {
    // Hatchet tries again; the last try keeps the reason for Try again (L22b).
    throw new Error(`The translation provider didn't answer: ${result.providerError}`);
  }
  if (result.problem || result.providerError) {
    const why = result.providerError ? refused || "The translation provider didn't answer" : `The translation failed its checks: ${result.problem!.reason}`;
    log.warn(`Translating message ${messageId}: ${why}`);
    await settle({ language, translationError: why.slice(0, 500), ...notTheirs }, theirs(language));
    return { failed: why };
  }
  // A message that was only links, code or numbers comes back as it was: nothing to translate, but its language (where
  // the model said) is kept, so a page waiting on Try again sees it settled.
  if (result.text === message.body) {
    if (language) {
      await settle({ language, translationError: null, ...notTheirs }, theirs(language));
    }
    return { skipped: "nothing to translate" };
  }
  await settle({ teamText: result.text, language, translationError: null, ...notTheirs }, theirs(language));
  return { translated: language ?? "unknown" };
}

/** Open Inbox pages show a conversation as it is now (apps/web/src/server/live.ts). */
const inboxNotice = (projectId: string, conversation: { id: string; number: number; userId: string | null; visitorHash: string | null; email: string | null }) =>
  prisma.$executeRaw`SELECT pg_notify(${INBOX_CHANNEL}, ${JSON.stringify({ projectId, conversationId: conversation.id, number: conversation.number, userId: conversation.userId, visitorHash: conversation.visitorHash, email: conversation.email })})`;

/**
 * The AI's reply into the team's language (translateOne for author AI), from the language it's in: its own where it was
 * written in one of the widget's (a line, a card's offer: `language`, as messagesLanguage picked it), else the
 * conversation's, which the AI answers in. Not known (their messages too short to tell, or not translated), or the team's,
 * it's not asked: no request on every reply in a conversation that may be in the team's language anyway. One not translated (no credits, the
 * provider, the checks) stays as written, with no reason kept (Try again is for customers' messages).
 */
async function translateAiOne(
  messageId: string,
  message: { body: string; projectId: string; language: string | null; conversation: Parameters<typeof inboxNotice>[1] & { language: string | null } },
  teamLanguage: string,
  log: JobLogger,
  lastTry: boolean,
  until: number,
): Promise<JobResult> {
  const from = message.language ?? message.conversation.language;
  if (!from || sameLanguage(from, teamLanguage) || !hasTextToTranslate(message.body)) {
    return { skipped: "in the team's language, or not known" };
  }
  let ask;
  try {
    ask = await asker(message.projectId, Infinity, until);
  } catch (error) {
    if (error instanceof OutOfCredits) {
      return { skipped: "out of credits" };
    }
    throw error;
  }
  const result = await translateText(message.body, { from: languageName(from), to: languageName(teamLanguage), about: ABOUT_AI_REPLY, ask });
  if (result.providerError && !providerRefused(result.providerError) && !lastTry) {
    throw new Error(`The translation provider didn't answer: ${result.providerError}`);
  }
  if (result.problem || result.providerError) {
    log.warn(`Translating the AI's reply: ${result.providerError ?? result.problem!.reason}`);
    return { failed: "not translated" };
  }
  // Only links, code or numbers: nothing to show.
  if (result.text === message.body) {
    return { skipped: "nothing to translate" };
  }
  // `body` stays what they got, in `from`; `teamText` the team's, as a customer's message's translation is.
  await prisma.$transaction([
    prisma.conversationMessage.updateMany({ where: { id: messageId, teamText: null }, data: { teamText: result.text, language: from } }),
    inboxNotice(message.projectId, message.conversation),
  ]);
  return { translated: from };
}

/**
 * A reply as the customer will get it: the team's text in the conversation's language, when the project translates
 * conversations and the customer's language is known and isn't the team's; null when it goes as written.
 * `error`: why it couldn't be translated (sending it then takes the team choosing to send it untranslated).
 */
export async function replyTranslation(
  projectId: string,
  conversationId: string,
  text: string,
  /**
   * The translation the team already saw (conversations.translateReply) and the language it's in: taken as it is,
   * nothing asked again, while that's still the customer's language (`outdated` otherwise: preview it again).
   */
  seen?: { text: string; language: string },
): Promise<null | { text: string; language: string } | { error: string; language: string } | { outdated: true }> {
  const [{ teamLanguage, translate }, conversation] = await Promise.all([
    translationSettings(projectId),
    prisma.conversation.findUniqueOrThrow({ where: { id: conversationId }, select: { language: true } }),
  ]);
  const language = conversation.language;
  const translated = translate && language && !sameLanguage(language, teamLanguage) ? language : null;
  if (seen) {
    return translated === seen.language ? { text: seen.text, language: translated } : { outdated: true };
  }
  if (!translated || !language) {
    return null;
  }
  return replyInto(projectId, text, language, teamLanguage, REPLY_TIMEOUT_MS);
}

/** The team's text in `language` (replyTranslation's request): null where it goes as written. */
async function replyInto(projectId: string, text: string, language: string, teamLanguage: string, maxMs: number): Promise<null | { text: string; language: string } | { error: string; language: string }> {
  // No AI on the server: replies go as written, as customers' messages stay (nothing a Try again would change).
  if (!aiEnabled()) {
    return null;
  }
  let ask;
  try {
    ask = await asker(projectId, maxMs);
  } catch (error) {
    if (error instanceof OutOfCredits) {
      return { error: "The project is out of credits", language };
    }
    throw error;
  }
  const result = await translateText(text, { from: languageName(teamLanguage), to: languageName(language), about: ABOUT_REPLY, ask });
  if (result.providerError) {
    return { error: providerRefused(result.providerError) ?? "The translation provider didn't answer. Try again in a moment.", language };
  }
  if (result.problem) {
    return { error: `The translation failed its checks: ${result.problem.reason}`, language };
  }
  // Nothing to translate (a link, an emoji, a number): it goes as written.
  return result.text === text ? null : { text: result.text, language };
}

/**
 * A workflow's set reply as a user gets it in `language` (Reply with set text, "Translate into the user's language"):
 * translated as replyTranslation translates a team's reply where the project translates conversations and `language`
 * isn't the team's, but once per language: kept by the text's hash (setReplyTranslation), so later sends in that language
 * reuse it with no request and no credits, and an edited reply misses. Null where it goes as written: not translated
 * here, nothing to translate (kept too), or the translation failed (out of credits too), so the user still gets an answer.
 * Never throws.
 */
export async function setReplyTranslation(projectId: string, text: string, language: string): Promise<{ text: string; language: string } | null> {
  try {
    const { teamLanguage, translate } = await translationSettings(projectId);
    if (!translate || sameLanguage(language, teamLanguage) || !aiEnabled()) {
      return null;
    }
    const textHash = createHash("sha256").update(text).digest("hex");
    const kept = await prisma.setReplyTranslation.findUnique({ where: { projectId_textHash_language: { projectId, textHash, language } }, select: { text: true } });
    if (kept) {
      return kept.text === text ? null : { text: kept.text, language };
    }
    const translated = await replyInto(projectId, text, language, teamLanguage, SET_REPLY_TIMEOUT_MS);
    if (translated && "error" in translated) {
      serverLog.warn("Translating a workflow's set reply failed: it goes as written", { projectId, error: translated.error });
      return null;
    }
    // Two sends at once: the first kept wins. Nothing to translate is kept as the text itself.
    await prisma.setReplyTranslation.createMany({ data: { projectId, textHash, language, text: translated?.text ?? text }, skipDuplicates: true });
    return translated;
  } catch (error) {
    serverLog.warn("Translating a workflow's set reply failed: it goes as written", { projectId, error });
    return null;
  }
}
