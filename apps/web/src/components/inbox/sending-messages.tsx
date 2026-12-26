"use client";

import { createContext, type ReactNode, useContext, useOptimistic } from "react";

import { type InboxMessage, MessageItem, runsOn } from "@/components/inbox/message-item";
import type { Sent } from "@/components/inbox/reply-drafts";
import { ScrollToEnd } from "@/components/scroll-to-end";
import { conversationDayKey } from "@/lib/format";

/** A reply or a note on its way. */
type Sending = Sent & { at: Date };
type Shown = { saved: string[]; sending: Sending[] };
/** A message to show, or the id of one to take away (it failed). */
type Change = Sending | string;

const SendingContext = createContext<Shown & { change: (change: Change) => void }>({ saved: [], sending: [], change: () => {} });

/**
 * Around a conversation's messages and its reply box: what the box sends shows among the messages at once (useSending), till
 * the save it's shown in ends, its refresh with it: React then drops it in the same render that brings the page's own copy.
 * `saved`: the ids (`requestId`) of those the page has already, which a refresh asked for before the save, and answered after
 * it, can bring first: they aren't shown twice.
 */
export function SendingReplies({ saved, children }: { saved: string[]; children: ReactNode }) {
  const [shown, change] = useOptimistic<Shown, Change>({ saved, sending: [] }, (current, change) =>
    typeof change === "string"
      ? { ...current, sending: current.sending.filter((message) => message.id !== change) }
      : current.saved.includes(change.id)
        ? current
        : { ...current, sending: [...current.sending, change] },
  );
  return <SendingContext.Provider value={{ ...shown, change }}>{children}</SendingContext.Provider>;
}

/** `show`s a message as sent, till the transition it's called in ends, or what it returns is called (in one too); `saved`: see SendingReplies. */
export function useSending() {
  const { saved, change } = useContext(SendingContext);
  return {
    saved,
    show: (sent: Sent) => {
      change({ ...sent, at: new Date() });
      return () => change(sent.id);
    },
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
    ({ id, kind, text, at }): InboxMessage => ({
      id,
      requestId: id,
      author: "TEAM",
      authorId: me.id,
      name: me.name,
      status: kind === "note" ? null : (wait?.status ?? null),
      via: kind === "note" || !wait ? null : "email",
      body: text,
      note: kind === "note",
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
        sending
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
