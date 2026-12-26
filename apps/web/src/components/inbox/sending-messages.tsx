"use client";

import { createContext, type ReactNode, useContext, useOptimistic } from "react";

import { type InboxMessage, MessageItem, runsOn } from "@/components/inbox/message-item";
import { ScrollToEnd } from "@/components/scroll-to-end";
import { conversationDayKey } from "@/lib/format";

/** One of the teammate's own messages on the page. */
type Mine = { id: string; body: string };
/** A reply or a note on its way. `before`: the teammate's own on the page as it was sent; `ahead`: how many of the same words were still on their way then. */
type Sending = { id: string; text: string; note: boolean; at: Date; before: Mine[]; ahead: number };
type Shown = { mine: Mine[]; sending: Sending[] };
/** A message to show, or the id of one to take away (it failed). */
type Change = Sending | string;

const SendingContext = createContext<Shown & { show: (change: Change) => void }>({ mine: [], sending: [], show: () => {} });

/**
 * Around a conversation's messages and its reply box: what the box sends shows among the messages at once (useShowSending),
 * till the save it's shown in ends, its refresh with it: React then drops it in the same render that brings the page's own
 * copy. `mine`: the teammate's own latest messages on the page. A refresh asked for before the save, and answered after it,
 * already has the message (one of theirs that wasn't there as it was sent, with its text, past those sent `ahead` of it): it
 * isn't shown twice.
 */
export function SendingReplies({ mine, children }: { mine: Mine[]; children: ReactNode }) {
  const [shown, show] = useOptimistic<Shown, Change>({ mine, sending: [] }, (current, change) =>
    typeof change === "string"
      ? { ...current, sending: current.sending.filter((message) => message.id !== change) }
      : current.mine.filter(({ id, body }) => body === change.text && !change.before.some((message) => message.id === id)).length > change.ahead
        ? current
        : { ...current, sending: [...current.sending, change] },
  );
  return <SendingContext.Provider value={{ ...shown, show }}>{children}</SendingContext.Provider>;
}

/** How many were shown as sent, for an id of their own (crypto.randomUUID needs https, which a self-hosted server may not have). */
let shownSoFar = 0;

/** Shows a message as sent, till the transition it's called in ends, or what it returns is called (in one too). */
export function useShowSending() {
  const { mine, sending, show } = useContext(SendingContext);
  return ({ text, note }: { text: string; note: boolean }) => {
    const id = `sending-${++shownSoFar}`;
    // Trimmed, as the server saves it.
    const body = text.trim();
    show({ id, text: body, note, at: new Date(), before: mine, ahead: sending.filter((message) => message.text === body).length });
    return () => show(id);
  };
}

/** The messages on their way, after the page's own (`last`, its last), as they'll look on it. */
export function SendingMessages({
  me,
  last,
  wait,
  projectSlug,
  number,
}: {
  me: { id: string; name: string };
  last?: InboxMessage;
  wait: { status: string; why: string } | null;
  projectSlug: string;
  number: number;
}) {
  const { sending } = useContext(SendingContext);
  const messages = sending.map(
    ({ id, text, note, at }): InboxMessage => ({
      id,
      author: "TEAM",
      authorId: me.id,
      name: me.name,
      status: note ? null : (wait?.status ?? null),
      via: note || !wait ? null : "email",
      body: text,
      note,
      original: null,
      imported: null,
      attachments: [],
      attachmentsDropped: 0,
      teamText: null,
      language: null,
      translationError: null,
      createdAt: at,
    }),
  );
  // Theirs, as MessageDay's: past midnight, its divider ends the run.
  const day = (message: InboxMessage) => conversationDayKey(message.createdAt, Intl.DateTimeFormat().resolvedOptions().timeZone);
  return messages.map((message, i) => {
    const before = messages[i - 1] ?? last;
    return (
      <MessageItem
        key={message.id}
        message={message}
        previous={before?.createdAt}
        runs={runsOn(message, messages[i + 1])}
        joins={!!before && runsOn(before, message) && day(before) === day(message)}
        wait={wait}
        canRetry={false}
        projectSlug={projectSlug}
        number={number}
      />
    );
  });
}

/** Opens at the newest message, and follows new ones (`count`, the page's), those on their way too. */
export function SendingScroll({ count }: { count: number }) {
  return <ScrollToEnd count={count + useContext(SendingContext).sending.length} within="conversation" />;
}
