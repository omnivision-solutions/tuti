import { z } from "zod";

import {
  widgetAskPerson,
  widgetConversation,
  widgetConfirmCard,
  widgetConversations,
  widgetHere,
  widgetMarkSeen,
  widgetSendMessage,
  widgetStartConversation,
  widgetUploadAttachment,
} from "../widget-inbox";
import { languageOfPage } from "../portal-language";
import { messagesPerson, type WidgetPerson } from "../widget-person";
import { type Context, defineOperation, OperationError } from "./define";
import { answerSource } from "./docs-ask";

/**
 * The widget's Messages (docs/plan.md, Support inbox), for whoever's here: the widget's person by their token, the
 * portal's own signed-in reader, or a signed-out visitor by their token (messagesPerson); on a private portal only its
 * readers (`access: "messages"`). Internal: the panel's own reads and saves. Refused while the project's Messages are off.
 */

/** What widget-inbox.ts says of a conversation that isn't one of theirs. */
const NOT_FOUND = "Conversation not found";

const signInFirst = () => new OperationError(401, "unauthorized", "Sign in to message the team");

/** Who's here; someone signed out with no visitor token (or one that's no good) is asked to sign in. */
async function here(context: Context): Promise<WidgetPerson> {
  const who = await messagesPerson(context);
  if (!who) {
    throw signInFirst();
  }
  return who;
}

/** What it answers, or its refusal (a limit, a missing conversation, what was typed). */
function answered<T extends object>(result: T | { error: string }): T {
  if ("error" in result && typeof result.error === "string") {
    // Not one of theirs (or not there): missing, as to anyone else.
    throw result.error === NOT_FOUND ? new OperationError(404, "not_found", result.error) : new OperationError(400, "refused", result.error);
  }
  return result as T;
}

const number = z.number().int().positive();
const text = z.string().max(100_000);
const attachments = z.array(z.string().max(64)).max(50).default([]);
const date = z.string();

export const widgetMessagesHere = defineOperation({
  internal: true,
  access: "messages",
  errors: [404],
  name: "widgetMessages.here",
  title: "Say they're here",
  summary: "Their Messages is on screen: they're online for the team while the panel says so.",
  method: "POST",
  scope: "write",
  input: z.object({}),
  output: z.object({}),
  run: async (context) => {
    await widgetHere(await here(context));
    return {};
  },
});

export const listWidgetMessages = defineOperation({
  internal: true,
  access: "messages",
  errors: [404],
  name: "widgetMessages.list",
  title: "List their conversations",
  summary: "Their latest conversations with the team, newest first, and how many of the team's replies they haven't seen.",
  method: "GET",
  scope: "read",
  input: z.object({}),
  output: z.object({
    conversations: z.array(
      z.object({
        number: z.number().int(),
        subject: z.string(),
        line: z.string().optional(),
        yours: z.boolean(),
        replied: z.boolean(),
        closed: z.boolean(),
        lastMessageAt: date,
        unseen: z.number().int(),
        /** Who last answered: a team member (their name and photo) or the AI; none yet, null. */
        by: z.object({ name: z.string().nullable(), image: z.string().nullable(), ai: z.boolean() }).nullable(),
      }),
    ),
    unseen: z.number().int(),
  }),
  run: async (context) => {
    const { conversations, unseen } = await widgetConversations(await here(context));
    return { conversations: conversations.map((c) => ({ ...c, lastMessageAt: c.lastMessageAt.toISOString() })), unseen };
  },
});

export const getWidgetMessages = defineOperation({
  internal: true,
  access: "messages",
  errors: [404],
  name: "widgetMessages.get",
  title: "Open a conversation",
  summary: "One of their conversations' messages, oldest first. Reading them marks nothing seen (widgetMessages.seen does).",
  method: "GET",
  scope: "read",
  input: z.object({ number }),
  output: z.object({
    subject: z.string(),
    awaitingReply: z.boolean(),
    emailedTo: z.string().nullable(),
    replyMs: z.number().nullable(),
    // Outside office hours, when the team is back (ISO 8601); null while it's in.
    backAt: z.string().nullable(),
    withAi: z.boolean(),
    answering: z.boolean(),
    askPerson: z.boolean(),
    teamLanguage: z.string(),
    messages: z.array(
      z.object({
        id: z.string(),
        fromTeam: z.boolean(),
        name: z.string().nullable(),
        body: z.string(),
        original: z.string().nullable(),
        language: z.string().nullable(),
        ai: z.boolean(),
        answer: z
          .object({
            questionId: z.string(),
            sources: z.array(answerSource),
            helpful: z.boolean().nullable(),
          })
          .nullable(),
        card: z.object({ kind: z.enum(["vote", "post"]), title: z.string(), board: z.string(), done: z.boolean(), gone: z.boolean(), path: z.string().nullable() }).nullable(),
        attachments: z.array(z.object({ id: z.string(), filename: z.string(), contentType: z.string(), size: z.number().int(), image: z.boolean(), url: z.string().nullable(), previewUrl: z.string().nullable(), width: z.number().int().nullable(), height: z.number().int().nullable() })),
        dropped: z.number().int(),
        createdAt: date,
      }),
    ),
  }),
  run: async (context, { number }) => {
    const opened = answered(await widgetConversation(await here(context), number));
    return { ...opened, messages: opened.messages.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })) };
  },
});

export const markWidgetMessagesSeen = defineOperation({
  internal: true,
  access: "messages",
  errors: [404],
  name: "widgetMessages.seen",
  title: "Mark replies seen",
  summary: "The team's replies in one of their conversations, seen now the panel shows them: they aren't emailed.",
  method: "POST",
  scope: "write",
  input: z.object({ number }),
  output: z.object({}),
  run: async (context, { number }) => answered(await widgetMarkSeen(await here(context), number)),
});

export const startWidgetMessages = defineOperation({
  internal: true,
  access: "messages",
  errors: [404],
  name: "widgetMessages.start",
  title: "Start a conversation",
  summary:
    "Starts a conversation with the team. Someone signed out gives their email first and gets a visitor token back (`visitor`), which shows them their conversations from then on.",
  method: "POST",
  scope: "write",
  input: z.object({ text, email: z.string().max(400).optional(), attachments }),
  output: z.object({ number: z.number().int(), visitor: z.string().optional() }),
  run: async (context, { text, email, attachments }) =>
    answered(await widgetStartConversation(context.projectId, await messagesPerson(context), text, email, attachments, await languageOfPage(context.projectId, context.pageLanguage))),
});

export const uploadWidgetAttachment = defineOperation({
  internal: true,
  access: "messages",
  errors: [404],
  name: "widgetMessages.upload",
  title: "Start an attachment's upload",
  summary: "Starts uploading a file they're attaching: where the panel PUTs it, and its id to send with their message.",
  method: "POST",
  scope: "write",
  input: z.object({ filename: z.string().max(1000), contentType: z.string().max(200), size: z.number().int() }),
  output: z.object({ id: z.string(), contentType: z.string(), uploadUrl: z.string() }),
  run: async (context, file) => answered(await widgetUploadAttachment(await here(context), file)),
});

export const sendWidgetMessage = defineOperation({
  internal: true,
  access: "messages",
  errors: [404],
  name: "widgetMessages.send",
  title: "Send a message",
  summary: "Adds their message to one of their conversations (opening it again if it was waiting or closed).",
  method: "POST",
  scope: "write",
  input: z.object({ number, text, attachments }),
  output: z.object({}),
  run: async (context, { number, text, attachments }) => answered(await widgetSendMessage(await here(context), number, text, attachments, await languageOfPage(context.projectId, context.pageLanguage))),
});

export const askWidgetPerson = defineOperation({
  internal: true,
  access: "messages",
  errors: [404],
  name: "widgetMessages.askPerson",
  title: "Ask a person",
  summary: "\"Ask a person\" under the AI's answers in one of their conversations: the team has it from then on.",
  method: "POST",
  scope: "write",
  input: z.object({ number }),
  output: z.object({}),
  run: async (context, { number }) => answered(await widgetAskPerson(await here(context), number)),
});

export const confirmWidgetCard = defineOperation({
  internal: true,
  access: "messages",
  errors: [404, 409, 429],
  name: "widgetMessages.confirm",
  title: "Confirm the AI's card",
  summary:
    "\"Add my vote\" or \"Post it\" on the AI's card in one of their conversations: their vote or post, as on the portal, linked to the conversation. Done once, however often it's pressed.",
  method: "POST",
  scope: "write",
  input: z.object({ number, message: z.string().min(1).max(64) }),
  // Null where the post is gone, or they may no longer see it (merged into a private one, say).
  output: z.object({ postNumber: z.number().int().nullable() }),
  run: async (context, { number, message }) => answered(await widgetConfirmCard(context, await here(context), number, message)),
});
