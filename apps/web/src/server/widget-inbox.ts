import { type Prisma, prisma } from "@tuti/db";
import { replyRecipient, teamTextIsOriginal, translationSettings } from "@tuti/jobs";
import { MAX_MESSAGE_LENGTH } from "@tuti/shared";
import { headers } from "next/headers";
import { z } from "zod";

import { rowLine } from "@/lib/format";

import { type AiAnswer, askPerson } from "./ai-turn";
import { confirmCard, type ShownCard, shownCards } from "./chat-votes";
import { attachmentLinks, attachmentSelect, checkUploads, claimUploads, startUpload, type Uploader } from "./attachments";
import { countEmailedLink } from "./email-link-limits";
import { type Context, OperationError } from "./operations/define";
import { inboxPath } from "./inbox-path";
import { addMessage, latestMessages, startConversation } from "./operations/conversations";
import { notifyInboxNow } from "./live";
import { onlineOn, presenceKey, touchPresence } from "./presence";
import { arrivalOf, spamVerdict } from "./spam";
import { backAt, usualReplyMs } from "./widget-home";
import { newWidgetVisitor, unseenReplies, type WidgetPerson } from "./widget-person";

/**
 * Messages in the widget (docs/plan.md, Support inbox): someone's conversations with the
 * project's team, for whoever's here (server/widget-person.ts: messagesPerson, the widgetMessages operations' caller).
 * Someone signed out gives an email address that's never verified and never linked to a user.
 */

const NEW_CONVERSATIONS_PER_DAY = 20;
const MESSAGES_PER_MINUTE = 30;

type Result<T> = T | { error: string };

const body = z.string().trim().min(1, "Write something first").max(MAX_MESSAGE_LENGTH, "That's too long");
const email = z.email("Enter a valid email address").max(320);

type Person = WidgetPerson;

/**
 * Their Messages is on screen: they're online for the team (server/presence.ts). The panel says so
 * when it's shown and every minute while it is; never while it's hidden, so closing it lets them go.
 */
export async function widgetHere(who: Person): Promise<object> {
  if (await touchPresence(who.projectId, presenceKey(who))) {
    await notifyInboxNow({ projectId: who.projectId, conversationId: "", userId: who.userId, visitorHash: who.visitorHash, online: await onlineOn(who) });
  }
  return {};
}

/**
 * Their latest conversations, newest first, each with its latest message's first line (unless it says
 * the subject again), whether they wrote it (`yours`) or it answered them (`replied`: the team, or the AI while it has
 * the conversation; the AI's answer "Ask a person" copies in isn't one), whether the team closed it, and how many of the team's
 * messages they haven't seen; and how many they haven't seen in all (`unseen`, for the launcher's dot, older
 * conversations included).
 */
export async function widgetConversations(who: Person): Promise<{
  conversations: {
    number: number;
    subject: string;
    line: string | undefined;
    yours: boolean;
    replied: boolean;
    closed: boolean;
    lastMessageAt: Date;
    unseen: number;
    by: { name: string | null; image: string | null; ai: boolean } | null;
  }[];
  unseen: number;
}> {
  const [rows, unseenBy] = await Promise.all([
    prisma.conversation.findMany({
      where: { projectId: who.projectId, ...who.where },
      orderBy: { lastMessageAt: "desc" },
      take: 50,
      select: {
        id: true,
        number: true,
        subject: true,
        status: true,
        handledBy: true,
        lastMessageAt: true,
      },
    }),
    // By conversation, from theirs alone: as the rows' _count, Prisma groups every project's messages first.
    prisma.conversationMessage.groupBy({ by: ["conversationId"], where: { ...unseenReplies, conversation: { projectId: who.projectId, ...who.where } }, _count: true }),
  ]);
  const unseen = new Map(unseenBy.map((row) => [row.conversationId, row._count]));
  const ids = rows.map((row) => row.id);
  const [latest, repliers] = await Promise.all([latestMessages(ids), latestRepliers(ids)]);
  return {
    conversations: rows.map(({ id, status, handledBy, ...row }) => {
      const message = latest.get(id);
      return {
        ...row,
        closed: status === "CLOSED",
        line: message && rowLine(row.subject, message.body),
        yours: message?.author === "USER",
        // The AI's answer counts while the AI has it; once handed over, they wait for the team (as for "Ask a person"'s copy).
        replied: message?.author === "TEAM" || (message?.author === "AI" && handledBy === "AI"),
        unseen: unseen.get(id) ?? 0,
        by: repliers.get(id) ?? null,
      };
    }),
    unseen: unseenBy.reduce((sum, row) => sum + row._count, 0),
  };
}

/** Who last answered in each conversation (the team's member, their name and photo, or the AI), by conversation id: none yet, not there. */
async function latestRepliers(ids: string[]) {
  const rows = ids.length
    ? await prisma.$queryRaw<{ conversationId: string; author: "TEAM" | "AI"; name: string | null; image: string | null }[]>`
        SELECT c.id AS "conversationId", m.author, u.name, u.image FROM unnest(${ids}::text[]) AS c(id)
        CROSS JOIN LATERAL (
          SELECT author, "authorId" FROM conversation_message
          WHERE "conversationId" = c.id AND NOT note AND author IN ('TEAM', 'AI') ORDER BY "createdAt" DESC, id DESC LIMIT 1
        ) m
        LEFT JOIN "user" u ON u.id = m."authorId"`
    : [];
  return new Map(rows.map(({ conversationId, author, name, image }) => [conversationId, { name: author === "AI" ? null : name, image: author === "AI" ? null : image, ai: author === "AI" }]));
}


async function theirConversation(who: Person, number: number) {
  return prisma.conversation.findFirst({
    where: { projectId: who.projectId, ...who.where, number: Number(number) || 0 },
    select: { id: true, number: true, subject: true, status: true, spam: true, handledBy: true, pathDueAt: true, spamHeldAt: true },
  });
}

/**
 * One of their conversations' messages, oldest first (reading them marks nothing seen: widgetMarkSeen does, as the panel shows them).
 * With whether it's waiting for the team's reply (`awaitingReply`: not closed, nor marked spam, which it never says), the address its replies are emailed to once they've left (`emailedTo`, replyRecipient's),
 * how long the team usually takes to reply (`replyMs`, usualReplyMs) and, outside its office hours, when it's back (`backAt`). `withAi`: the AI has it (W13), `answering` while
 * its turn is due, and `askPerson` while Ask a person would hand it to the team (not once their latest message was).
 */
export async function widgetConversation(who: Person, number: number): Promise<
  Result<{
    subject: string;
    awaitingReply: boolean;
    emailedTo: string | null;
    replyMs: number | null;
    backAt: string | null;
    withAi: boolean;
    answering: boolean;
    askPerson: boolean;
    /** The language the team writes in: a translated reply's original is in it. */
    teamLanguage: string;
    messages: {
      id: string;
      fromTeam: boolean;
      name: string | null;
      body: string;
      /**
       * The team's reply as they wrote it, where it was translated into the customer's language (docs/plan.md L22):
       * `body` is the translation, `language` its language. Null otherwise (their own messages' translations are the team's).
       */
      original: string | null;
      language: string | null;
      /** The AI's (not a person's on the team). */
      ai: boolean;
      /** The AI's answer from the docs: its sources, and the question its thumbs rate (`helpful`, as they rated it). */
      answer: { questionId: string; sources: AiAnswer["sources"]; helpful: boolean | null } | null;
      /** The AI's card on a feature request (chat-votes.ts): a vote for a post, or a new post, and whether it's done. */
      card: ShownCard | null;
      attachments: { id: string; filename: string; contentType: string; size: number; image: boolean; url: string | null }[];
      /** Imported from another tool, attachments that weren't brought across (shown, so no message is an empty bubble). */
      dropped: number;
      createdAt: Date;
    }[];
  }>
> {
  const conversation = await theirConversation(who, number);
  if (!conversation) {
    return { error: "Conversation not found" };
  }
  const [messages, to, replyMs, away, { teamLanguage }] = await Promise.all([
    prisma.conversationMessage.findMany({
      // The team's notes are theirs alone.
      where: { conversationId: conversation.id, note: false },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        author: true,
        body: true,
        teamText: true,
        language: true,
        requestId: true,
        conversationId: true,
        createdAt: true,
        authorUser: { select: { name: true } },
        attachments: { orderBy: { createdAt: "asc" }, select: attachmentSelect },
        attachmentsDropped: true,
        importId: true,
        aiAnswer: true,
        aiCard: true,
        handedOverAt: true,
      },
    }),
    // Where its replies are emailed: the reply job's own rules (replyRecipient), so it never promises one that won't go.
    replyRecipient(conversation.id).then((recipient) => ("to" in recipient ? recipient.to : null)),
    usualReplyMs(who.projectId),
    backAt(who.projectId),
    translationSettings(who.projectId),
  ]);
  // Their files and the team's, with links signed for a while (images shown, other files saved under their name).
  const answers = new Map(messages.flatMap((m) => (m.aiAnswer ? [[m.id, m.aiAnswer as AiAnswer] as const] : [])));
  const [links, rated, cards] = await Promise.all([
    attachmentLinks(messages.flatMap((m) => m.attachments)).then((all) => new Map(all.map((a) => [a.id, a]))),
    prisma.docsQuestion
      .findMany({ where: { projectId: who.projectId, id: { in: [...answers.values()].map((a) => a.questionId) } }, select: { id: true, helpful: true } })
      .then((all) => new Map(all.map((q) => [q.id, q.helpful]))),
    shownCards(who.projectId, messages.filter((m) => m.author === "AI")),
  ]);
  const withAi = conversation.handledBy === "AI" && !conversation.spam;
  return {
    subject: conversation.subject,
    awaitingReply: conversation.status !== "CLOSED" && !conversation.spam,
    emailedTo: to,
    replyMs,
    backAt: away,
    withAi,
    // Its turn is due (not the spam filter's hold): the AI is writing, or about to.
    answering: withAi && !!conversation.pathDueAt && !conversation.spamHeldAt && messages.at(-1)?.author === "USER",
    askPerson: withAi && messages.findLast((m) => m.author === "USER")?.handedOverAt === null,
    teamLanguage,
    messages: messages.map((m) => ({
      id: m.id,
      fromTeam: m.author !== "USER",
      name: m.author === "USER" ? null : (m.authorUser?.name ?? null),
      // An answer's text without its "Sources: …" line (the email's): the sources are listed under it.
      body: answers.get(m.id)?.text ?? m.body,
      ai: m.author === "AI",
      answer: answers.has(m.id) ? { questionId: answers.get(m.id)!.questionId, sources: answers.get(m.id)!.sources, helpful: rated.get(answers.get(m.id)!.questionId) ?? null } : null,
      card: cards.get(m.id) ?? null,
      // What the team wrote, where they got it translated: not the AI's own reply, whose teamText is the team's translation.
      original: teamTextIsOriginal(m) ? m.teamText : null,
      language: teamTextIsOriginal(m) && m.teamText !== null ? m.language : null,
      attachments: m.attachments.map((a) => links.get(a.id)!),
      // A received email's files dropped for want of storage are the team's to know (its server), not the user's.
      dropped: m.importId ? m.attachmentsDropped : 0,
      createdAt: m.createdAt,
    })),
  };
}

/**
 * The team's replies in one of their conversations, and the AI's (a workflow's set reply), seen now the panel shows them:
 * they aren't emailed. A save of its own (widgetMessages.seen, a POST), never a read's side effect: it holds back emails.
 */
export async function widgetMarkSeen(who: Person, number: number): Promise<Result<object>> {
  const conversation = await theirConversation(who, number);
  if (!conversation) {
    return { error: "Conversation not found" };
  }
  await prisma.conversationMessage.updateMany({
    where: { conversationId: conversation.id, author: { in: ["TEAM", "AI"] }, note: false, seenAt: null },
    data: { seenAt: new Date() },
  });
  return {};
}

/** Their limits: a few new conversations a day, and messages no faster than a person types. */
async function overLimit(who: Person, starting: boolean) {
  const since = (ms: number) => ({ gte: new Date(Date.now() - ms) });
  if (starting) {
    const started = await prisma.conversation.count({ where: { projectId: who.projectId, ...who.where, createdAt: since(24 * 60 * 60_000) } });
    if (started >= NEW_CONVERSATIONS_PER_DAY) {
      return { error: "You've started a lot of conversations today. Try again tomorrow, or add to one you have." };
    }
  }
  const sent = await prisma.conversationMessage.count({
    where: { projectId: who.projectId, author: "USER", createdAt: since(60_000), conversation: who.where },
  });
  return sent >= MESSAGES_PER_MINUTE ? { error: "You're sending messages too fast. Wait a minute and try again." } : null;
}

/**
 * Starts a conversation with the team. Someone signed out gives their email first (so the team can
 * follow up once they've left) and gets a visitor token back, which shows them their conversations
 * from then on (`visitor`, new or the one they had).
 */
export async function widgetStartConversation(
  projectId: string,
  /** Who's here (messagesPerson): null for someone signed out with no visitor token yet, who gets one. */
  here: Person | null,
  text: string,
  address?: string,
  /** Files they uploaded for it (someone already known here: a new visitor gets their token with this message). */
  attachments: string[] = [],
  /** The panel's page language (the context's `pageLanguage`): what a message too short to tell is translated from. */
  pageLanguage?: string,
): Promise<Result<{ number: number; visitor?: string }>> {
  const parsed = body.safeParse(text);
  let who = here;
  let visitor: string | undefined;
  let signedOutEmail: string | null = null;
  if (!who || who.visitorHash) {
    const given = email.safeParse(String(address ?? "").trim());
    if (!given.success) {
      return { error: given.error.issues[0]!.message };
    }
    signedOutEmail = given.data.toLowerCase();
    if (!who) {
      const fresh = newWidgetVisitor(projectId);
      visitor = fresh.token;
      who = fresh.person;
    }
  }
  if (!parsed.success) {
    return { error: parsed.error.issues[0]!.message };
  }
  const limited = await overLimit(who, true);
  if (limited) {
    return limited;
  }
  const files = visitor ? { uploads: [] } : await theirUploads(who, attachments);
  if ("error" in files) {
    return { error: files.error! };
  }
  if (signedOutEmail) {
    // Counted like emailed links (per address here, per visitor's IP and per project), as replies go to it by email.
    const counted = await countEmailedLink(who.projectId, signedOutEmail, await headers(), "team");
    if ("error" in counted || counted.id === null) {
      return { error: "error" in counted ? counted.error : "Too many messages from here in the last hour. Try again later." };
    }
  }
  let started;
  try {
    started = await startConversation(who.projectId, {
      userId: who.userId,
      email: signedOutEmail,
      visitorHash: who.visitorHash,
      body: parsed.data,
      origin: "WIDGET",
      channel: "WIDGET",
      pageLanguage,
      // Checked again under the project's lock: starts at once can't all pass the check above.
      perDay: { where: who.where, max: NEW_CONVERSATIONS_PER_DAY },
      // The spam filter: someone the team blocked is blocked here too. A visitor's typed address proves nothing to it.
      filter: async (tx, first) => spamVerdict(tx, { ...(await arrivalOf(tx, who.projectId, who.userId)), ...first }),
      ...(files.uploads.length > 0 && { alongside: (tx, _conversationId, messageId) => claimUploads(tx, files.uploads, messageId) }),
    });
  } catch (error) {
    if (error instanceof OperationError) {
      return { error: error.message };
    }
    throw error;
  }
  const { conversation, message } = started;
  // Filed as spam: theirs to see as any other (it never says so), and the path stops there: nobody is told.
  await inboxPath(who.projectId, { started: conversation, message });
  return { number: conversation.number, ...(visitor && { visitor }) };
}

/** Whose their uploads are: their account's, or (signed out) their visitor token's. */
const uploader = (who: Person): Uploader => (who.userId ? { userId: who.userId } : { visitorHash: who.visitorHash! });

/** Checks the files they're sending (theirs, uploaded, within the limits); an error to show if not. */
async function theirUploads(who: Person, attachments: unknown) {
  const ids = Array.isArray(attachments) ? attachments.map(String).slice(0, 50) : [];
  if (ids.length === 0) {
    return { uploads: [] };
  }
  try {
    return { uploads: await checkUploads(who.projectId, uploader(who), ids) };
  } catch (error) {
    if (error instanceof OperationError) {
      return { error: error.message };
    }
    throw error;
  }
}

/** Starts uploading a file they're attaching: where the panel PUTs it, and its id to send with their message. */
export async function widgetUploadAttachment(
  who: Person,
  file: { filename: string; contentType: string; size: number },
): Promise<Result<{ id: string; contentType: string; uploadUrl: string }>> {
  const parsed = z.object({ filename: z.string().max(1000), contentType: z.string().max(200), size: z.number().int() }).safeParse(file);
  if (!parsed.success) {
    return { error: "That file can't be attached" };
  }
  try {
    return await startUpload(who.projectId, uploader(who), parsed.data);
  } catch (error) {
    if (error instanceof OperationError) {
      return { error: error.message };
    }
    throw error;
  }
}

/** Adds their message to one of their conversations (opening it again if it was waiting or closed). */
export async function widgetSendMessage(who: Person, number: number, text: string, attachments: string[] = [], pageLanguage?: string): Promise<Result<object>> {
  const conversation = await theirConversation(who, number);
  if (!conversation) {
    return { error: "Conversation not found" };
  }
  const parsed = body.safeParse(text);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]!.message };
  }
  const limited = await overLimit(who, false);
  if (limited) {
    return limited;
  }
  const files = await theirUploads(who, attachments);
  if ("error" in files) {
    return { error: files.error! };
  }
  let message;
  try {
    message = await addMessage(
      conversation.id,
      who.projectId,
      { author: "USER", authorId: who.userId, channel: "WIDGET", body: parsed.data, pageLanguage },
      files.uploads.length > 0 ? (tx, messageId) => claimUploads(tx, files.uploads, messageId) : undefined,
    );
  } catch (error) {
    if (error instanceof OperationError) {
      return { error: error.message };
    }
    throw error;
  }
  await inboxPath(who.projectId, { conversation, message });
  return {};
}

/** "Ask a person" under the AI's answers in one of their conversations (W13): the team has it from then on. */
export async function widgetAskPerson(who: Person, number: number): Promise<Result<object>> {
  const conversation = await theirConversation(who, number);
  if (!conversation) {
    return { error: "Conversation not found" };
  }
  if ((await askPerson(who.projectId, conversation)) === "busy") {
    return { error: "The AI is answering. Try again in a moment." };
  }
  return {};
}

/**
 * They confirm the AI's card (`messageId`) in one of their conversations (chat-votes.ts: confirmCard, as the router's
 * caller, `context`): their vote or post. Anyone else's conversation is missing to them.
 */
export async function widgetConfirmCard(context: Context, who: Person, number: number, messageId: string): Promise<Result<{ postNumber: number | null }>> {
  const conversation = await theirConversation(who, number);
  if (!conversation) {
    return { error: "Conversation not found" };
  }
  return confirmCard(context, conversation.id, messageId);
}
