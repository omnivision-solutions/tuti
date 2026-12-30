import { type ConversationOrigin, type Prisma, prisma } from "@tuti/db";
import { enqueue, sameLanguage, setReplyTranslation, translateBeforeSetReply } from "@tuti/jobs";
import { isLanguage, isOpen, type Language, LANGUAGE_CODES, log, storedOfficeHours } from "@tuti/shared";
import { MESSAGES } from "@tuti/shared/messages";
import { createTranslator } from "next-intl";

import { describeSpamRule, type SpamRule, type SpamRuleInput, spamRuleMatcher } from "@/lib/spam-rules";
import { ACTIONS, AUTOMATED_REPLIES_PER_HOUR, type HandoverReason, type MatchField, storedWorkflow, type WorkflowAction, type WorkflowTrigger } from "@/lib/workflows";

import { aiAnswersFirst, newestFromUser, teamRepliedSince, toAi } from "./ai-turn";
import { logEvents } from "./conversation-events";
import { emitEvent } from "./events";
import { groupsOf } from "./groups-of";
import { notifyInbox } from "./live";
import { announceConversation, announceUserMessage, conversationSelect, messageSelect, messageView, tellTeam } from "./operations/conversations";
import { conversationSender } from "./spam";
import { type SpamJudgement, spamChecksAfter } from "./spam-models";

/**
 * The path a user's message takes once it's written (docs/plan.md, Inbox automation, "The path"): the spam filter has
 * answered where the conversation started (server/spam.ts), then the team's workflows for "A conversation starts" (the
 * first message) or "A user replies" (any later one), then whoever has it: the AI's turn (server/ai-turn.ts) where it
 * answers (a new email conversation where "AI answers first" is on for email, or one the AI has), else it's about to go
 * to a person (handOver: "the AI is off", or "the user asked" for "Ask a person"; a workflow's Straight to a person
 * hands it over without the list), and unless a workflow keeps it with the AI the team is told (its email and push, the
 * webhooks). Called
 * wherever a user's message arrives: email, the widget, "Ask a person", the API, and Not spam on what the filter filed.
 * A conversation in Spam runs nothing and tells nobody. One the free checks left to the models is held (`spamHeldAt`, as
 * spam) while they check it once the request has answered (server/spam-models.ts); settleHold files or releases it.
 */

/** A conversation a user started, with its first message. */
type Started = { started: Parameters<typeof announceConversation>[1]; message: Parameters<typeof announceConversation>[2] };
/** A later message from the user, as addMessage wrote it. */
type Replied = { conversation: { id: string; number: number }; message: Parameters<typeof announceUserMessage>[2] };

/**
 * `ownerChosen`: a teammate set who has it in the same act (Not spam with `handledBy`): no handover overrides them, and
 * the conversation is told as they left it (the team's notices only when it's the team's).
 */
type PathOptions = { ownerChosen?: boolean };

export function inboxPath(projectId: string, arrival: Started, options?: PathOptions): ReturnType<typeof announceConversation>;
export function inboxPath(projectId: string, arrival: Replied, options?: PathOptions): ReturnType<typeof announceUserMessage>;
export async function inboxPath(projectId: string, arrival: Started | Replied, { ownerChosen = false }: PathOptions = {}) {
  if ("started" in arrival) {
    const { started, message } = arrival;
    if (started.spamHeldAt) {
      // Held for the spam filter's models: they're asked once the request has answered, and nothing runs, is handed over
      // or told till their verdict releases it (settleHold).
      spamChecksAfter(started.id);
    }
    if (started.spam) {
      return announceConversation(projectId, started, message);
    }
    const { straight, ...changed } = await runWorkflows(projectId, started.id, message.id, "conversation_started");
    const handed: Handed = ownerChosen ? { handedOver: null, changed: {} } : await firstOwner(projectId, started, message.id, !!straight);
    // Told as the workflows left it (marked priority, kept with the AI). The team's email and push skip one the AI has.
    const told = await announceConversation(projectId, { ...started, ...changed, ...handed.changed }, message);
    await handedOverEvent(projectId, started.number, handed);
    return told;
  }
  const { conversation, message } = arrival;
  if (message.inSpam) {
    return announceUserMessage(projectId, conversation.number, message);
  }
  const { straight } = await runWorkflows(projectId, conversation.id, message.id, "user_replied");
  // With the AI: its turn where it can answer, else about to go to a person again, as it's off. One the team has stays theirs.
  const turn = straight
    ? null
    : await toAi(projectId, conversation.id, message.id).catch((error: unknown) => {
        log.error("Giving a reply to the AI failed: it's handed over", { projectId, conversationId: conversation.id, error });
        return null;
      });
  const handed: Handed = straight
    ? await handOver(projectId, conversation.id, message.id, "straight_to_person", { onlyFromAi: true, skipWorkflows: true })
    : turn === "due"
      ? { handedOver: null, changed: {} }
      : await handOver(projectId, conversation.id, message.id, turn === "files" ? "unreadable_file" : turn === "failed" ? "answer_failed" : "ai_off", { onlyFromAi: true });
  const told = await announceUserMessage(projectId, conversation.number, message);
  await handedOverEvent(projectId, conversation.number, handed);
  return told;
}

/** Why a new conversation is about to go to a person: "Ask a person" because the user asked, the rest as the AI is off. */
const handoverReason = (conversation: { origin: string }): HandoverReason => (conversation.origin === "ESCALATION" ? "user_asked" : "ai_off");

/**
 * Who has a new conversation once "A conversation starts" has run: the team, straight (a workflow's Straight to a person);
 * the AI, whose turn it is, where it answers first for the conversation's channel and can answer now; else it's about to
 * go to a person ("Ask a person" because the user asked, giving it to the AI failing once it would answer as the AI's answer
 * failed, the rest as the AI is off). Where the AI would have answered
 * but the widget message has files it can't read, it hands over as the AI for that reason, telling them it has (`fromAi`).
 */
async function firstOwner(projectId: string, conversation: { id: string; origin: ConversationOrigin }, messageId: string, straight: boolean): Promise<Handed> {
  if (straight) {
    return handOver(projectId, conversation.id, messageId, "straight_to_person", { skipWorkflows: true });
  }
  const turn = await (async () => ((await aiAnswersFirst(projectId, conversation.origin)) ? toAi(projectId, conversation.id, messageId, { start: true }) : null))().catch(
    (error: unknown) => {
      log.error("Giving a new conversation to the AI failed: it's handed over", { projectId, conversationId: conversation.id, error });
      return null;
    },
  );
  return turn === "due"
    ? { handedOver: null, changed: { handledBy: "AI" } }
    : turn === "files"
      ? handOver(projectId, conversation.id, messageId, "unreadable_file", { fromAi: true })
      : handOver(projectId, conversation.id, messageId, turn === "failed" ? "answer_failed" : handoverReason(conversation));
}

/**
 * handOver for the AI's turn (server/ai-turn.ts), after the user's message was told: then the team (its email and push)
 * and `conversation.handed_over`, where it went to them. Null where a newer message from the user dropped it (`onlyIfLatest`).
 */
export async function handOverAndTell(projectId: string, conversation: { id: string; number: number }, messageId: string, reason: HandoverReason, options: HandOverOptions): Promise<Handed | null> {
  const handed = await handOver(projectId, conversation.id, messageId, reason, options);
  if (handed?.handedOver) {
    await tellTeam(projectId, messageId);
    await handedOverEvent(projectId, conversation.number, handed);
  }
  return handed;
}

/**
 * Handed to the team while closed ("Ask a person" on one the `close-answered` job closed): open again and waiting on the
 * team, so it's in their views. Whether it was.
 */
async function reopenForTeam(tx: Prisma.TransactionClient, conversationId: string, now: Date) {
  const reopened = await tx.$executeRaw`UPDATE "conversation" SET "status" = 'OPEN', "waitingSince" = COALESCE("waitingSince", ${now}), "activeAt" = ${now}, "updatedAt" = ${now}
    WHERE "id" = ${conversationId} AND "status" = 'CLOSED'`;
  return reopened > 0;
}

/** `conversation.handed_over`, once the conversation's own news (`conversation.created`, the message) has gone. */
async function handedOverEvent(projectId: string, number: number, handed: Handed) {
  if (handed.handedOver) {
    await emitEvent(projectId, "conversation.handed_over", { conversation: number, reason: handed.handedOver });
  }
}

/**
 * The conversation a list runs on, as it is while the list holds it: an action reads and changes it here too, for the
 * next. For "About to go to a person": `capped`, past the automated replies' cap (nothing replies or keeps it then);
 * `replied`, it has had its set reply (once per conversation); `reply`, the set reply this run sends; `keep`, kept with the AI.
 */
type Held = {
  id: string;
  priority: boolean;
  capped?: boolean;
  replied?: boolean;
  reply?: string;
  keep?: boolean;
  straight?: boolean;
  /** Set replies to send translated, by their text (setReplyTranslations), and the one this run sends. */
  translations?: Map<string, { text: string; language: string }>;
  translated?: { text: string; language: string };
};

/** What each action does to the conversation; whether it changed anything (the run's Activity row says what did). */
const RUN: { [Kind in WorkflowAction["kind"]]: (tx: Prisma.TransactionClient, held: Held, action: Extract<WorkflowAction, { kind: Kind }>) => Promise<boolean> } = {
  mark_priority: async (tx, held) => {
    if (held.priority) {
      return false;
    }
    await tx.conversation.update({ where: { id: held.id }, data: { priority: true } });
    held.priority = true;
    return true;
  },
  // The first workflow that replies, and only once per conversation: written once the list has run.
  reply_text: async (_tx, held, action) => {
    if (held.capped || held.replied) {
      return false;
    }
    held.reply = action.text;
    held.translated = action.translate ? held.translations?.get(action.text) : undefined;
    held.replied = true;
    return true;
  },
  // Handed over by the caller, once the list has run (handOver, without the AI or "About to go to a person").
  straight_to_person: async (_tx, held) => {
    held.straight = true;
    return true;
  },
  dont_hand_over: async (_tx, held) => {
    if (held.capped) {
      return false;
    }
    held.keep = true;
    return true;
  },
};

type Checked = { name: string; matched: boolean; notIn?: string; unmet?: string; did: string[] }[];

/**
 * What a list's `match` conditions read of the conversation, as the spam filter reads a new one (server/spam.ts,
 * Arrival): its sender's address and domain only where proven (conversationSender), the name they go by, its subject,
 * the user's message the list runs for, and the To and Cc of the email that started it. Only the fields in `needs`.
 */
async function textsOf(tx: Prisma.TransactionClient, projectId: string, conversationId: string, messageId: string, needs: Set<MatchField>): Promise<SpamRuleInput> {
  const has = (...fields: MatchField[]) => fields.some((field) => needs.has(field));
  const conversation = await tx.conversation.findUniqueOrThrow({
    where: { id: conversationId },
    select: { origin: true, userId: true, visitorHash: true, subject: true, name: true, user: { select: { name: true } } },
  });
  const [address, message, first] = await Promise.all([
    has("sender_address", "sender_domain") ? conversationSender(tx, { id: conversationId, projectId, ...conversation }) : null,
    has("body", "subject_or_body") ? tx.conversationMessage.findUnique({ where: { id: messageId }, select: { body: true } }) : null,
    // The email that started it: the first received into it.
    has("sent_to") ? tx.inboundEmail.findFirst({ where: { projectId, conversationId }, orderBy: { createdAt: "asc" }, select: { sentTo: true } }) : null,
  ]);
  return {
    address,
    domain: address && address.slice(address.lastIndexOf("@") + 1),
    // The signed-in account's, else their email's From name.
    name: conversation.user?.name || conversation.name,
    subject: conversation.subject,
    text: message?.body ?? null,
    sentTo: first?.sentTo ?? [],
  };
}

/**
 * The groups of a conversation's person, each looked up once, as a workflow reads them: their own, or, for a workflow
 * that includes signed-out visitors (`signedOut`), with no user, those of the address they gave, which nobody verified.
 */
function groupsReader(tx: Prisma.TransactionClient, projectId: string, person: { userId: string | null; email: string | null }) {
  let own: ReturnType<typeof groupsOf> | undefined;
  let typed: ReturnType<typeof groupsOf> | undefined;
  return (signedOut: boolean) => (signedOut && !person.userId && person.email ? (typed ??= groupsOf(tx, projectId, null, person.email)) : (own ??= groupsOf(tx, projectId, person.userId)));
}

/**
 * A trigger's list, top to bottom, in the transaction that holds the conversation: the workflows that are on and all of
 * whose conditions match now (its person's groups, its texts for the user's message `messageId`). A marking action lets
 * the next workflow run; a deciding one ends the list. Returns every workflow it checked, what each did or the first
 * condition that didn't match, for the run's Activity row.
 */
async function runList(
  tx: Prisma.TransactionClient,
  projectId: string,
  messageId: string,
  person: { userId: string | null; email: string | null },
  trigger: WorkflowTrigger,
  held: Held,
): Promise<Checked> {
  const rows = await tx.workflow.findMany({
    where: { projectId, trigger, enabled: true },
    orderBy: [{ position: "asc" }, { id: "asc" }],
    select: { name: true, trigger: true, conditions: true, actions: true, signedOut: true },
  });
  const workflows = rows.flatMap((row) => {
    const stored = storedWorkflow(row);
    return stored ? [{ name: row.name, ...stored }] : [];
  });
  // Each asked once, and only when a workflow's conditions read it.
  const groupsFor = groupsReader(tx, projectId, person);
  let matches: ((condition: SpamRule) => boolean) | undefined;
  const needs = new Set(workflows.flatMap((workflow) => workflow.conditions.flatMap((condition) => (condition.kind === "match" ? [condition.field] : []))));
  const checked: Checked = [];
  for (const workflow of workflows) {
    let unmatched: { notIn: string } | { unmet: string } | undefined;
    for (const condition of workflow.conditions) {
      if (condition.kind === "in_group") {
        const group = (await groupsFor(workflow.signedOut)).get(condition.group);
        if (!group?.in) {
          unmatched = { notIn: group?.name ?? condition.group };
        }
      } else {
        matches ??= spamRuleMatcher(await textsOf(tx, projectId, held.id, messageId, needs));
        if (!matches(condition)) {
          unmatched = { unmet: describeSpamRule(condition) };
        }
      }
      if (unmatched) {
        break;
      }
    }
    if (unmatched) {
      checked.push({ name: workflow.name, matched: false, ...unmatched, did: [] });
      continue;
    }
    const did: string[] = [];
    for (const action of workflow.actions) {
      if (await RUN[action.kind](tx, held, action as never)) {
        did.push(action.kind);
      }
    }
    checked.push({ name: workflow.name, matched: true, did });
    if (workflow.actions.some((action) => ACTIONS[action.kind].deciding)) {
      break;
    }
  }
  return checked;
}

/**
 * Runs a trigger's list for a user's message: once, top to bottom, the workflows that are on and whose conditions the
 * conversation's person matches now. A marking action lets the next workflow run; a deciding one ends the list. The run
 * is one row of the conversation's Activity (W16): every workflow it checked, what it did or why it didn't match, a run
 * that matched nothing too. Nothing here starts another workflow: only a user's message does.
 *
 * One transaction, holding the conversation: what the workflows changed, the Activity row and the fact that they ran for
 * this message (`workflowsRanAt`) are written together, so running it again changes nothing and writes no second row,
 * whatever the team changed in its workflows meanwhile. A conversation in Spam runs nothing, and its message isn't
 * marked: Not spam on what the filter filed runs its first message's list then.
 *
 * Returns the conversation's priority as it is now, for whoever tells of it. Never throws: the message is in, and the team is
 * told of it whatever happens here. ponytail: a run that failed isn't tried again; `pathDueAt` (W3) is where it would be.
 */
export async function runWorkflows(projectId: string, conversationId: string, messageId: string, trigger: WorkflowTrigger): Promise<Ran> {
  try {
    return await prisma.$transaction((tx) => workflowsIn(tx, projectId, conversationId, messageId, trigger));
  } catch (error) {
    log.error("Running a conversation's workflows failed", { projectId, conversationId, messageId, trigger, error });
    return {};
  }
}

/**
 * The set replies "About to go to a person" may send translated (Reply with set text, "Translate into the user's
 * language"), in the user's language, by their text: the conversation's; not known yet (a new conversation's first
 * message), the message is translated first (translateBeforeSetReply) to learn it, and where that can't be done in time,
 * the widget page's the message was written on, as the AI's own handover line goes. None where no set reply can go: the
 * team's (`onlyFromAi`), or it's had its set reply (handOver's transaction reads both again, and the rest). Each
 * translated once per language and kept
 * (setReplyTranslation), so this asks the model only for a text and language it hasn't seen.
 * Only the one the list would send as it starts (read again in the transaction, which decides).
 */
async function setReplyTranslations(projectId: string, conversationId: string, messageId: string, onlyFromAi: boolean) {
  try {
    const rows = await prisma.workflow.findMany({
      where: { projectId, trigger: "about_to_hand_over", enabled: true },
      orderBy: [{ position: "asc" }, { id: "asc" }],
      select: { trigger: true, conditions: true, actions: true, signedOut: true },
    });
    const workflows = rows.flatMap((row) => storedWorkflow(row) ?? []);
    if (!workflows.some((workflow) => workflow.actions.some((action) => action.kind === "reply_text" && action.translate))) {
      return undefined;
    }
    const [conversation, message, replied] = await Promise.all([
      prisma.conversation.findUniqueOrThrow({ where: { id: conversationId }, select: { handledBy: true, language: true, userId: true, email: true } }),
      prisma.conversationMessage.findUniqueOrThrow({ where: { id: messageId }, select: { pageLanguage: true } }),
      prisma.conversationMessage.count({ where: { conversationId, author: "AI", requestId: conversationId } }),
    ]);
    if ((onlyFromAi && conversation.handledBy !== "AI") || replied > 0) {
      return undefined;
    }
    // The set reply the list would send, read as runList reads it (outside its transaction): the first workflow whose
    // conditions match and that replies, unless a deciding one comes first. Only that one, if it translates, waits on the
    // message's translation or has its own; the transaction reads it all again and decides.
    const needs = new Set(workflows.flatMap((workflow) => workflow.conditions.flatMap((condition) => (condition.kind === "match" ? [condition.field] : []))));
    const groupsFor = groupsReader(prisma, projectId, conversation);
    let matches: ((condition: SpamRule) => boolean) | undefined;
    let text: string | undefined;
    for (const workflow of workflows) {
      let matched = true;
      for (const condition of workflow.conditions) {
        if (condition.kind === "in_group") {
          matched = !!(await groupsFor(workflow.signedOut)).get(condition.group)?.in;
        } else {
          matches ??= spamRuleMatcher(await textsOf(prisma, projectId, conversationId, messageId, needs));
          matched = matches(condition);
        }
        if (!matched) {
          break;
        }
      }
      if (!matched) {
        continue;
      }
      const reply = workflow.actions.find((action) => action.kind === "reply_text");
      if (reply) {
        text = reply.translate ? reply.text : undefined;
        break;
      }
      if (workflow.actions.some((action) => ACTIONS[action.kind].deciding)) {
        break;
      }
    }
    if (!text) {
      return undefined;
    }
    const texts = [text];
    const language = conversation.language ?? (await translateBeforeSetReply(messageId)) ?? message.pageLanguage;
    if (!language) {
      return undefined;
    }
    const translated = await Promise.all(texts.map((text) => setReplyTranslation(projectId, text, language)));
    return new Map(texts.flatMap((text, at) => (translated[at] ? [[text, translated[at]] as const] : [])));
  } catch (error) {
    log.error("Translating a conversation's set replies failed: they go as written", { projectId, conversationId, error });
    return undefined;
  }
}

/**
 * What a handover did: `handedOver`, why, where it went to the team (null where a workflow kept it with the AI, it was the
 * team's already, or nothing ran); `changed`, the conversation's fields as it left them, for whoever tells of it.
 */
type Handed = { handedOver: HandoverReason | null; changed: { priority?: boolean; handledBy?: "AI" | "TEAM" } };

/**
 * `onlyFromAi`: only while the AI has it. `skipWorkflows`: no list (Straight to a person). `onlyIfLatest`: nothing (null)
 * where a newer message from the user has come since `messageId`, whose own turn hands over or answers all of it (the
 * AI's turn). `note`: for the team, where it goes to them (the AI's summary).
 */
/** `fromAi`: the AI hands over a new conversation it would have answered (one it never had), so it tells them as its own. */
type HandOverOptions = { onlyFromAi?: boolean; skipWorkflows?: boolean; onlyIfLatest?: boolean; note?: string | null; fromAi?: boolean };

/**
 * "About to go to a person" (docs/plan.md, Inbox automation, W11): the conversation would go to the team for `reason`, for
 * the user's message `messageId`. The trigger's workflows run (Reply with set text, Don't hand over), then unless one
 * kept it with the AI it's the team's, with a row in its Activity saying why. Past AUTOMATED_REPLIES_PER_HOUR (the AI's
 * replies and the set ones together) the reason is "too many automated replies", and nothing replies or keeps it: it goes
 * to the team. `onlyFromAi`: only while the AI has it (a user's later message; one the team has stays the team's).
 *
 * One transaction holding the conversation, as runWorkflows: the workflows' changes, the set reply, its owner, the
 * Activity rows and the fact that it ran for this message (`handedOverAt`), so running it again does nothing. The caller
 * tells the team (whose email and push skip one the AI has) and the webhooks. Never throws: a handover that fails gives
 * the conversation to the team (a new one is the team's already), so it's never left with nobody told.
 */
export function handOver(projectId: string, conversationId: string, messageId: string, reason: HandoverReason, options: HandOverOptions & { onlyIfLatest: true }): Promise<Handed | null>;
export function handOver(projectId: string, conversationId: string, messageId: string, reason: HandoverReason, options?: HandOverOptions): Promise<Handed>;
export async function handOver(
  projectId: string,
  conversationId: string,
  messageId: string,
  reason: HandoverReason,
  { onlyFromAi = false, skipWorkflows = false, onlyIfLatest = false, note = null, fromAi = false }: HandOverOptions = {},
): Promise<Handed | null> {
  // Asked before the transaction: a translation is a request to the model.
  const translations = skipWorkflows ? undefined : await setReplyTranslations(projectId, conversationId, messageId, onlyFromAi);
  // The AI's line telling the user, once it's in: translated for the team (translateAiReply).
  let told: string | null = null;
  try {
    const handed = await prisma.$transaction(async (tx): Promise<Handed | null> => {
      told = null;
      const [conversation] = await tx.$queryRaw<
        {
          spam: boolean;
          spamHeldAt: Date | null;
          pathDueAt: Date | null;
          priority: boolean;
          handledBy: "AI" | "TEAM";
          number: number;
          userId: string | null;
          visitorHash: string | null;
          email: string | null;
          language: string | null;
        }[]
      >`
        SELECT "spam", "spamHeldAt", "pathDueAt", "priority", "handledBy", "number", "userId", "visitorHash", "email", "language" FROM "conversation"
        WHERE "id" = ${conversationId} AND "projectId" = ${projectId} FOR NO KEY UPDATE`;
      if (!conversation) {
        return { handedOver: null, changed: {} };
      }
      if (onlyIfLatest) {
        const newest = await newestFromUser(tx, conversationId);
        if (newest?.id !== messageId) {
          return null;
        }
        // A teammate answered it meanwhile (taken over, replied to, maybe handed back): the turn is over, with nothing due.
        if (await teamRepliedSince(tx, conversationId, newest)) {
          if (!conversation.spamHeldAt) {
            await tx.conversation.update({ where: { id: conversationId }, data: { pathDueAt: null } });
          }
          return null;
        }
      }
      // The AI's turn, if one was due, is settled by this handover (the spam filter's hold keeps its own).
      if (conversation.pathDueAt && !conversation.spamHeldAt) {
        await tx.conversation.update({ where: { id: conversationId }, data: { pathDueAt: null } });
      }
      if (conversation.spam || (onlyFromAi && conversation.handledBy !== "AI")) {
        return { handedOver: null, changed: {} };
      }
      const now = new Date();
      const { count } = await tx.conversationMessage.updateMany({
        where: { id: messageId, conversationId, author: "USER", note: false, handedOverAt: null },
        data: { handedOverAt: now },
      });
      if (count === 0) {
        return { handedOver: null, changed: { priority: conversation.priority, handledBy: conversation.handledBy } };
      }
      const [automated, replied] = await Promise.all([
        // Not the AI's line saying a card was done (chat-votes.ts): it answers their press, not a message.
        tx.conversationMessage.count({ where: { conversationId, author: "AI", note: false, followsCard: false, createdAt: { gt: new Date(now.getTime() - 60 * 60_000) } } }),
        // The set reply carries its conversation as its requestId: once per conversation.
        tx.conversationMessage.count({ where: { conversationId, author: "AI", requestId: conversationId } }),
      ]);
      const capped = automated >= AUTOMATED_REPLIES_PER_HOUR;
      const why: HandoverReason = capped && !skipWorkflows ? "too_many_replies" : reason;
      // A translation made for a language the conversation has left meanwhile (its next message translated as it was
      // asked) isn't sent: that reply goes as written.
      const current = conversation.language;
      const fresh = translations && current ? new Map([...translations].filter(([, translation]) => sameLanguage(translation.language, current))) : translations;
      const held: Held = { id: conversationId, priority: conversation.priority, capped, replied: replied > 0, translations: fresh };
      const checked = skipWorkflows ? [] : await runList(tx, projectId, messageId, conversation, "about_to_hand_over", held);
      if (held.reply !== undefined) {
        const { channel } = await tx.conversationMessage.findUniqueOrThrow({ where: { id: messageId }, select: { channel: true } });
        // After the conversation's latest, as addMessage times messages. It answers nobody on the team's side: the
        // conversation's status and wait stay as the user's message left them.
        const [{ latest }] = await tx.$queryRaw<[{ latest: Date | null }]>`
          SELECT MAX("createdAt") AS latest FROM "conversation_message" WHERE "conversationId" = ${conversationId}`;
        const at = new Date(Math.max(Date.now(), latest ? latest.getTime() + 1 : 0));
        // Translated, as a team's reply is: `body` what the user gets, `teamText` as the team wrote it.
        const { translated } = held;
        await tx.conversationMessage.create({
          data: {
            projectId,
            conversationId,
            author: "AI",
            authorId: null,
            channel,
            body: translated?.text ?? held.reply,
            ...(translated && { teamText: held.reply, language: translated.language }),
            requestId: conversationId,
            createdAt: at,
          },
        });
        await tx.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: at, activeAt: at } });
      }
      // The AI hands it over, with no set reply of the team's (and not past the automated replies' cap): it tells them.
      // Outside office hours, that the team replies once back; in hours, in the widget, that it's passed it to them (that
      // they asked, or that it found no answer; the widget's line under it says when). Email gets no line in hours.
      // It carries their message as its requestId, as the AI's answers do, so it's emailed as theirs are, and it counts
      // towards the automated replies' cap as they do (unlike a card's line, which answers a press, it's sent to them).
      let said = false;
      if ((conversation.handledBy === "AI" || fromAi) && !held.keep && !capped && held.reply === undefined) {
        const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { officeHours: true, language: true } });
        const { channel, pageLanguage } = await tx.conversationMessage.findUniqueOrThrow({ where: { id: messageId }, select: { channel: true, pageLanguage: true } });
        const line = !isOpen(storedOfficeHours(project.officeHours), now)
          ? "teamAway"
          : channel !== "WIDGET"
            ? null
            : why === "user_asked"
              ? "handedOverAsked"
              : why === "no_answer"
                ? "handedOverNoAnswer"
                : "handedOver";
        if (line) {
          const language = messagesLanguage([conversation.language, pageLanguage, project.language]);
          const body = createTranslator({ locale: language, messages: MESSAGES[language], namespace: "widget" })(line);
          const [{ latest }] = await tx.$queryRaw<[{ latest: Date | null }]>`
            SELECT MAX("createdAt") AS latest FROM "conversation_message" WHERE "conversationId" = ${conversationId}`;
          const at = new Date(Math.max(Date.now(), latest ? latest.getTime() + 1 : 0));
          // Its language kept: the widget's, which may not be the conversation's (translateAiReply translates from it).
          ({ id: told } = await tx.conversationMessage.create({
            data: { projectId, conversationId, author: "AI", authorId: null, channel, body, language, requestId: messageId, createdAt: at },
            select: { id: true },
          }));
          await tx.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: at, activeAt: at } });
          said = true;
        }
      }
      if (note && !held.keep) {
        // For the team, after everything in it, as "Ask a person"'s summary is.
        const [{ last }] = await tx.$queryRaw<[{ last: Date | null }]>`
          SELECT MAX("createdAt") AS last FROM "conversation_message" WHERE "conversationId" = ${conversationId}`;
        const at = new Date(Math.max(Date.now(), last ? last.getTime() + 1 : 0));
        const { channel } = await tx.conversationMessage.findUniqueOrThrow({ where: { id: messageId }, select: { channel: true } });
        await tx.conversationMessage.create({ data: { projectId, conversationId, author: "AI", authorId: null, channel, body: `Summary: ${note}`, note: true, createdAt: at } });
      }
      const handledBy = held.keep ? "AI" : "TEAM";
      if (handledBy !== conversation.handledBy || held.priority !== conversation.priority) {
        await tx.conversation.update({ where: { id: conversationId }, data: { handledBy, priority: held.priority } });
      }
      if (conversation.handledBy === "AI" && handledBy === "TEAM") {
        await escalateAsked(tx, projectId, conversationId);
      }
      const reopened = handledBy === "TEAM" && (await reopenForTeam(tx, conversationId, now));
      await logEvents(tx, conversationId, [
        ...(reopened ? [{ kind: "status" as const, actor: "user" as const, details: { status: "open" as const } }] : []),
        ...(checked.length > 0 ? [{ kind: "workflows_ran" as const, actor: "workflow" as const, details: { trigger: "about_to_hand_over", reason: why, workflows: checked } }] : []),
        ...(held.keep ? [] : [{ kind: "handed_over" as const, actor: "workflow" as const, details: { reason: why } }]),
      ]);
      // Open pages hear of what they show changing: a workflow's run, a reply or the AI's line, a new owner. A conversation
      // that was the team's and stays so with nothing said (every new one with no workflows) changed nothing a list shows.
      if (checked.length > 0 || held.reply !== undefined || said || handledBy !== conversation.handledBy || reopened) {
        await notifyInbox(tx, { projectId, conversationId, number: conversation.number, userId: conversation.userId, visitorHash: conversation.visitorHash, email: conversation.email });
      }
      return { handedOver: held.keep ? null : why, changed: { priority: held.priority, handledBy } };
    });
    if (told) {
      await translateAiReply(told, projectId);
    }
    return handed;
  } catch (error) {
    log.error("Handing a conversation over failed", { projectId, conversationId, messageId, reason, error });
    // To the team all the same, so its user's message is never left with nobody told (nothing answers for the AI). In a
    // transaction of its own, under the conversation's lock and claiming the message as the main path does: a retry or a
    // run at once finds it handed over (or kept) already, and changes and tells nothing twice.
    return prisma
      .$transaction(async (tx): Promise<Handed | null> => {
        const [conversation] = await tx.$queryRaw<{ spam: boolean; spamHeldAt: Date | null; handledBy: "AI" | "TEAM" }[]>`
          SELECT "spam", "spamHeldAt", "handledBy" FROM "conversation"
          WHERE "id" = ${conversationId} AND "projectId" = ${projectId} FOR NO KEY UPDATE`;
        if (!conversation || conversation.spam || (onlyFromAi && conversation.handledBy !== "AI")) {
          return { handedOver: null, changed: {} };
        }
        if (onlyIfLatest) {
          const newest = await newestFromUser(tx, conversationId);
          if (newest?.id !== messageId || (await teamRepliedSince(tx, conversationId, newest))) {
            return null;
          }
        }
        const { count } = await tx.conversationMessage.updateMany({
          where: { id: messageId, conversationId, author: "USER", note: false, handedOverAt: null },
          data: { handedOverAt: new Date() },
        });
        if (count === 0) {
          // Decided already, by whichever run claimed it: as it left it.
          return { handedOver: null, changed: { handledBy: conversation.handledBy } };
        }
        await tx.conversation.update({ where: { id: conversationId }, data: { handledBy: "TEAM", ...(!conversation.spamHeldAt && { pathDueAt: null }) } });
        if (conversation.handledBy === "AI") {
          await escalateAsked(tx, projectId, conversationId);
        }
        const reopened = await reopenForTeam(tx, conversationId, new Date());
        await logEvents(tx, conversationId, [
          ...(reopened ? [{ kind: "status" as const, actor: "user" as const, details: { status: "open" as const } }] : []),
          { kind: "handed_over", actor: "workflow", details: { reason } },
        ]);
        return { handedOver: reason, changed: { handledBy: "TEAM" } };
      })
      .catch((fallbackError: unknown): Handed | null => {
        log.error("Handing a conversation over to the team after a failure failed too", { projectId, conversationId, messageId, error: fallbackError });
        // A new conversation is the team's already, and the caller tells the team of it: so are the webhooks.
        return onlyFromAi ? { handedOver: null, changed: {} } : { handedOver: reason, changed: { handledBy: "TEAM" } };
      });
  }
}

/**
 * The AI's reply (`messageId`, just written: its answer or card offer, its handover line, a card's done line), translated
 * into the team's language in the background, as a customer's message is, so the team reads what it told them (the
 * translate-message job). Never throws: one not queued stays as written.
 */
export async function translateAiReply(messageId: string, projectId: string) {
  await enqueue("translateMessage", { messageId, projectId, ai: true }).catch((error: unknown) => log.error("Enqueueing the AI's reply's translation failed", { messageId, error }));
}

/** The first of `codes` (BCP 47) the portal's messages are written in, by its language where the region isn't ("pt" is pt-BR); else English. */
export function messagesLanguage(codes: (string | null)[]): Language {
  for (const code of codes) {
    const found = code && (isLanguage(code) ? code : LANGUAGE_CODES.find((one) => one.split("-")[0] === code.split("-")[0]!.toLowerCase()));
    if (found) {
      return found;
    }
  }
  return "en";
}

/**
 * A conversation the AI had, handed to the team (whatever the route: its turn, Straight to a person, the inbox-due job's
 * give-up): its latest question to the docs, if it asked any, is passed to the team, as Reporting counts it.
 */
async function escalateAsked(tx: Prisma.TransactionClient, projectId: string, conversationId: string) {
  const asked = await tx.docsQuestion.findFirst({ where: { projectId, conversationId, source: "INBOX" }, orderBy: { createdAt: "desc" }, select: { id: true } });
  if (asked) {
    await tx.docsQuestion.updateMany({ where: { id: asked.id, escalatedAt: null }, data: { escalatedAt: new Date() } });
  }
}

/** runWorkflows in a transaction that holds the conversation, or will: the release's (settleHold). Throws. */
/** What a list left for its caller: the conversation's priority as it is now, and whether a workflow sent it straight to a person. */
type Ran = { priority?: boolean; straight?: boolean };

async function workflowsIn(tx: Prisma.TransactionClient, projectId: string, conversationId: string, messageId: string, trigger: WorkflowTrigger): Promise<Ran> {
  const [conversation] = await tx.$queryRaw<{ spam: boolean; priority: boolean; number: number; userId: string | null; visitorHash: string | null; email: string | null }[]>`
    SELECT "spam", "priority", "number", "userId", "visitorHash", "email" FROM "conversation"
    WHERE "id" = ${conversationId} AND "projectId" = ${projectId} FOR NO KEY UPDATE`;
  if (!conversation || conversation.spam) {
    return {};
  }
  const { count } = await tx.conversationMessage.updateMany({
    where: { id: messageId, conversationId, author: "USER", note: false, workflowsRanAt: null },
    data: { workflowsRanAt: new Date() },
  });
  if (count === 0) {
    // Ran for this message already: the conversation as it is now, whatever ran it.
    return { priority: conversation.priority };
  }
  const held: Held = { id: conversationId, priority: conversation.priority };
  const checked = await runList(tx, projectId, messageId, conversation, trigger, held);
  // A trigger with no workflow to check (none on, or none this release can read) ran nothing to tell of.
  if (checked.length > 0) {
    await logEvents(tx, conversationId, [{ kind: "workflows_ran", actor: "workflow", details: { trigger, workflows: checked } }]);
    await notifyInbox(tx, { projectId, conversationId, number: conversation.number, userId: conversation.userId, visitorHash: conversation.visitorHash, email: conversation.email });
  }
  // As it is once this commits, changed here or not: a reply's workflows may have marked it before this ran.
  return { priority: held.priority, ...(held.straight && { straight: true }) };
}

/**
 * Settles a held conversation (`spamHeldAt`) with the spam filter's models' verdict, under its lock, once: only while
 * it's still due (`pathDueAt`) and held, so a teammate's mark meanwhile wins and a second run does nothing. Spam is filed
 * with its reason ("model"); anything else (under the band, or no answer: it fails open) is released, with "A
 * conversation starts" for its first message in the same transaction, then told as a new conversation is (its webhook
 * and the team's notices), and what its user wrote during the hold after it, to webhooks, never before it and firing no
 * trigger of its own. A release whose workflows fail is made again without them: the team is told all the same.
 * Returns whether this run settled it.
 */
export async function settleHold(conversationId: string, judgement: SpamJudgement): Promise<boolean> {
  const settle = (workflows: boolean) =>
    prisma.$transaction(async (tx) => {
      const [held] = await tx.$queryRaw<
        {
          projectId: string;
          pathDueAt: Date | null;
          spamHeldAt: Date | null;
          spam: boolean;
          spamMarkedAt: Date | null;
          handledBy: "AI" | "TEAM";
          number: number;
          userId: string | null;
          visitorHash: string | null;
          email: string | null;
        }[]
      >`
        SELECT "projectId", "pathDueAt", "spamHeldAt", "spam", "spamMarkedAt", "handledBy", "number", "userId", "visitorHash", "email" FROM "conversation" WHERE "id" = ${conversationId} FOR NO KEY UPDATE`;
      // Not held, with the AI: its `pathDueAt` is the AI's turn (server/ai-turn.ts), nothing of the spam filter's.
      if (held && !held.spamHeldAt && held.handledBy === "AI") {
        return null;
      }
      // Still held, or its checks still due (one from before the hold: W3's). A release from before, running beside this
      // one during a deploy, may clear `pathDueAt` alone: the hold itself is what's settled.
      if (!held || (!held.pathDueAt && (!held.spamHeldAt || (held.spam && held.spamMarkedAt)))) {
        return null;
      }
      // Kept for the models alone (a sign): read, it goes, as it may be another of the sender's addresses.
      // By its project too, whose index finds them: the conversation alone has none.
      await tx.inboundEmail.updateMany({ where: { projectId: held.projectId, conversationId, replyTo: { not: null } }, data: { replyTo: null } });
      const spam = !!judgement?.spam;
      // Marked during the hold by a release from before that doesn't know of it (it leaves `spamHeldAt`): Mark as spam
      // has decided, nothing to settle; its Not spam unmarked it but told nobody (it had no reason), so it's released
      // here, as it would have been, without the model's verdict.
      const unmarked = !!held.spamHeldAt && !held.spam;
      // Marked as spam by a teammate (this release or the one before): its `spamHeldAt` stays, for a later Not spam to tell of it.
      const markedSpam = held.spam && !!held.spamMarkedAt;
      const decided = !held.spamHeldAt || markedSpam;
      await tx.conversation.update({
        where: { id: conversationId },
        // Released: how old it is for a plan's history starts now, as a new conversation's does.
        data: { pathDueAt: null, ...(!markedSpam && { spamHeldAt: null }), ...(!decided && !unmarked && (spam ? { spamReason: "model" } : { spam: false, activeAt: new Date() })) },
      });
      if (decided) {
        return { projectId: held.projectId, release: null };
      }
      if (!unmarked) {
        // The verdict in its Activity (W16): how sure the model was, never its own words, which a sender could steer.
        const by = judgement && { by: "decision" as const, probability: judgement.probability };
        await logEvents(tx, conversationId, [{ kind: "spam_filter", actor: "spam_filter", details: { spam, reason: spam ? "model" : null, check: judgement ? "model" : "model_unanswered", ...by } }]);
        await notifyInbox(tx, { projectId: held.projectId, conversationId, number: held.number, userId: held.userId, visitorHash: held.visitorHash, email: held.email });
        if (spam) {
          return { projectId: held.projectId, release: null };
        }
      }
      // ponytail: the first 100, as Not spam tells.
      const [first, ...during] = await tx.conversationMessage.findMany({
        where: { conversationId, author: "USER", note: false },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 100,
        select: messageSelect,
      });
      const ran = first && workflows ? await workflowsIn(tx, held.projectId, conversationId, first.id, "conversation_started") : {};
      const conversation = await tx.conversation.findUniqueOrThrow({ where: { id: conversationId }, select: conversationSelect });
      return { projectId: held.projectId, release: first ? { conversation, first, during, straight: !!ran.straight } : null };
    });
  const settled = await settle(true).catch((error: unknown) => {
    log.error("Releasing a held conversation with its workflows failed: released without them", { conversationId, error });
    return settle(false);
  });
  if (!settled) {
    return false;
  }
  if (settled.release) {
    const { projectId } = settled;
    const { conversation, first, during, straight } = settled.release;
    try {
      // Whoever has it, as any new conversation once "A conversation starts" has run: never while held.
      const handed = await firstOwner(projectId, conversation, first.id, straight);
      await announceConversation(projectId, { ...conversation, ...handed.changed }, first);
      await handedOverEvent(projectId, conversation.number, handed);
      for (const message of during) {
        await emitEvent(projectId, "conversation.message_created", { conversation: conversation.number, message: messageView(message) });
      }
    } catch (error) {
      // Released whatever happens here: the team's email is queued again by conversation-notices-resubmit.
      log.error("Announcing a released conversation failed", { projectId, conversationId, error });
    }
  }
  return true;
}
