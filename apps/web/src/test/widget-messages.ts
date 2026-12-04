import type { WidgetAuth } from "@/server/widget-person";

import { request } from "./next-headers";

/**
 * The widget's Messages calls as its panel sends them (components/widget-messages-calls.ts): widgetMessages.* through
 * /api/trpc's context, as the widget's person (`Authorization: Widget <token>`) or a visitor (`Visitor <token>`), else
 * the request's own cookie (actAs, onPortal), from the portal's host. Each answers what it did, or `{ error }` with the
 * refusal's message (and, for the list, the code the browser gets), with dates as dates.
 */

async function caller(projectSlug: string, auth: WidgetAuth) {
  const [{ createCaller }, { requestContext }] = await Promise.all([import("@/server/trpc/server"), import("@/server/trpc/context")]);
  const headers = new Headers({
    ...request.headers,
    host: request.host || `${projectSlug}.localhost:3100`,
    // From the panel's own page: the browser says so.
    "sec-fetch-site": "same-origin",
    ...(request.cookie && { cookie: request.cookie }),
    ...(auth.token ? { authorization: `Widget ${auth.token}` } : auth.visitor ? { authorization: `Visitor ${auth.visitor}` } : {}),
  });
  return createCaller(await requestContext(headers)).widgetMessages;
}

/** The refusal as the browser gets it: its message, and the operation's own code where it has one (init.ts's errorFormatter). */
const refused = (error: unknown): { error: string; code?: string } => {
  const { message, code, cause } = error as { message: string; code?: string; cause?: { code?: unknown } };
  return { error: message, code: typeof cause?.code === "string" ? cause.code : code };
};
const bare = ({ error }: { error: string }) => ({ error });

export async function widgetHere(projectSlug: string, auth: WidgetAuth) {
  return (await caller(projectSlug, auth)).here({ project: projectSlug }).catch((error) => bare(refused(error)));
}

export async function widgetConversations(projectSlug: string, auth: WidgetAuth) {
  return (await caller(projectSlug, auth))
    .list({ project: projectSlug })
    .then(({ conversations, unseen }) => ({ conversations: conversations.map((c) => ({ ...c, lastMessageAt: new Date(c.lastMessageAt) })), unseen }))
    // With the operation's code, as the browser gets it: the panel decides from it whether a visitor token has expired
    // (components/widget-messages-calls.ts, tested in its DOM test).
    .catch((error) => refused(error));
}

export async function widgetConversation(projectSlug: string, auth: WidgetAuth, number: number, markSeen = true) {
  const messages = await caller(projectSlug, auth);
  // As the panel does: shown, its replies are seen first (a save of its own), then read.
  if (markSeen) {
    await messages.seen({ project: projectSlug, number: Number(number) }).catch(() => {});
  }
  return messages
    .get({ project: projectSlug, number: Number(number) })
    .then((opened) => ({ ...opened, messages: opened.messages.map((m) => ({ ...m, createdAt: new Date(m.createdAt) })) }))
    .catch((error) => bare(refused(error)));
}

export async function widgetStartConversation(projectSlug: string, auth: WidgetAuth, text: string, email?: string, attachments: string[] = []) {
  return (await caller(projectSlug, auth)).start({ project: projectSlug, text, email, attachments }).catch((error) => bare(refused(error)));
}

export async function widgetUploadAttachment(projectSlug: string, auth: WidgetAuth, file: { filename: string; contentType: string; size: number }) {
  return (await caller(projectSlug, auth)).upload({ project: projectSlug, ...file }).catch((error) => bare(refused(error)));
}

export async function widgetSendMessage(projectSlug: string, auth: WidgetAuth, number: number, text: string, attachments: string[] = []) {
  return (await caller(projectSlug, auth)).send({ project: projectSlug, number: Number(number), text, attachments }).catch((error) => bare(refused(error)));
}

export async function widgetAskPerson(projectSlug: string, auth: WidgetAuth, number: number) {
  return (await caller(projectSlug, auth)).askPerson({ project: projectSlug, number: Number(number) }).catch((error) => bare(refused(error)));
}

export async function widgetConfirmCard(projectSlug: string, auth: WidgetAuth, number: number, message: string) {
  return (await caller(projectSlug, auth)).confirm({ project: projectSlug, number: Number(number), message }).catch((error) => bare(refused(error)));
}
