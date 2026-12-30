import { cn } from "cn";
import { LockKeyholeIcon, MailIcon, MessageSquareIcon, SparklesIcon } from "lucide-react";

import { MessageAttachments } from "@/components/inbox/message-attachments";
import { MessageDay } from "@/components/inbox/message-day";
import { MessageText } from "@/components/inbox/message-text";
import { MessageTranslation } from "@/components/inbox/message-translation";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { initial, timeAgo } from "@/lib/format";

/** A message as inbox.conversation reads it. */
export type InboxMessage = {
  id: string;
  author: "USER" | "TEAM" | "AI" | "TUTI";
  authorId: string | null;
  /** The viewer's own, as it was sent (conversations.reply's `requestId`). */
  requestId: string | null;
  name: string;
  status: string | null;
  via: "widget" | "email" | null;
  body: string;
  note: boolean;
  original: string | null;
  imported: string | null;
  attachments: { id: string; filename: string; size: number; image: boolean; url: string | null }[];
  attachmentsDropped: number;
  teamText: string | null;
  language: string | null;
  translationError: string | null;
  createdAt: Date;
};

/** Messages from one sender this close together read as a run: one avatar, and their name and time once, under the last. */
const RUN_MS = 5 * 60_000;

/**
 * A run from one sender, as in a messaging app: the next message from them within minutes, by the same name with the
 * same email status, carries the avatar and that line for both (this one's line folded to no height, said to screen readers from a copy). A run ends where the
 * next message starts a new day in the viewer's time zone: its divider, shown in the browser, brings them back.
 */
export function runsOn(message: InboxMessage | undefined, next: InboxMessage | undefined) {
  return (
    !!message &&
    !!next &&
    !message.note &&
    !next.note &&
    next.author === message.author &&
    // Two teammates of one name are two senders (a customer's id differs by channel: their name decides).
    (message.author !== "TEAM" || next.authorId === message.authorId) &&
    next.name === message.name &&
    next.createdAt.getTime() - message.createdAt.getTime() < RUN_MS &&
    next.status === message.status &&
    // The line's icon is how it came: one from the widget and one by email are two lines.
    next.via === message.via
  );
}

/** One message of the conversation: the page's, or the browser's while it's being sent (SendingMessages). */
export function MessageItem({
  message,
  previous,
  runs,
  last = false,
  joins = false,
  sending = false,
  wait,
  canRetry,
  projectSlug,
  number,
}: {
  message: InboxMessage;
  /** When the message before it was written. */
  previous?: Date;
  /** The next one goes on from it (runsOn). */
  runs: boolean;
  /** The page's last: it folds as one being sent goes on from it (`joins`), which only the browser knows. */
  last?: boolean;
  joins?: boolean;
  /** On its way: said where the time goes. */
  sending?: boolean;
  wait: { status: string; why: string } | null;
  canRetry: boolean;
  projectSlug: string;
  number: number;
}) {
  const fromTeam = message.author !== "USER";
  const { name, status } = message;
  // How it came or reached them, in words for screen readers (the icon is hidden from them).
  const via = message.via === "widget" ? " in the widget" : message.via === "email" ? " by email" : "";
  const when = sending ? "Sending…" : timeAgo(message.createdAt);
  const folds = last && fromTeam;
  return (
    <li data-message={message.id} data-run={joins || undefined}>
      <MessageDay at={message.createdAt.toISOString()} previous={previous?.toISOString()} />
      <div className={cn("inbox-message flex items-end gap-2", fromTeam && "team flex-row-reverse justify-start", message.note && "note mx-5 flex-row justify-center @max-[57rem]/app:mx-3.75 @min-[77rem]/app:group-data-[details=hidden]/thread:mx-17.5")}>
        <Avatar className={cn("inbox-chat-avatar mb-7.75 size-6.5 flex-none text-xs max-md:size-6", message.note && "hidden", runs && "invisible mb-0 in-[li:has(+li_.inbox-day)]:visible in-[li:has(+li_.inbox-day)]:mb-7.75", folds && "in-[li:has(+li[data-run])]:invisible in-[li:has(+li[data-run])]:mb-0")}>
          {/* The name's no longer under the message: the AI's sparkles tell it from a teammate (Alex and the AI) on any
              screen, and the name is the tooltip where a pointer can show one. */}
          <AvatarFallback title={message.note ? undefined : name}>
            {message.author === "AI" ? <SparklesIcon aria-hidden className="size-3.5" /> : initial(name)}
          </AvatarFallback>
        </Avatar>
        <div className={cn("inbox-message-body min-w-0 max-w-[min(30rem,72%)] max-md:max-w-[82%]", message.note && "max-w-full max-md:max-w-full")}>
          <div className={cn("inbox-bubble rounded-2xl bg-inbox-customer px-3.25 py-2.25 wrap-anywhere max-md:px-2.75 [&_p]:text-sm [&>p:not(.inbox-message-by)]:leading-normal", fromTeam ? (runs ? "in-[li:has(+li_.inbox-day)]:rounded-br-sm" : "rounded-br-sm") : runs ? "in-[li:has(+li_.inbox-day)]:rounded-bl-sm" : "rounded-bl-sm", message.attachments.length === 0 && "w-fit max-w-full", fromTeam && !message.note && "ml-auto bg-primary text-primary-foreground [&_:focus-visible]:outline-primary-foreground [&_[aria-label=Attachments]_:focus-visible]:outline-ring [&_details]:text-primary-foreground [&>div>p.text-muted-foreground]:text-primary-foreground [&_[aria-label=Attachments]>li]:text-card-foreground", message.note && "mx-auto rounded-lg border border-dashed border-highlight-foreground/40 bg-inbox-note px-3 py-2 max-md:px-3 max-md:py-2 [&_.inbox-note-by]:text-xs [&_.inbox-note-by]:leading-4.5", folds && "in-[li:has(+li[data-run])]:rounded-br-2xl")}>
            {message.note && (
              <p className="inbox-note-by mb-0.5 flex items-center gap-1.25 text-xs leading-4.5 font-semibold text-highlight-foreground [&>svg]:size-3.25 [&>svg]:flex-none">
                <LockKeyholeIcon aria-hidden />
                Internal note · {name}
              </p>
            )}
            {message.note ? (
              <div className="text-sm leading-normal break-words whitespace-pre-wrap">
                <MessageText text={message.body} ugc={false} />
              </div>
            ) : (
              <MessageTranslation
                id={message.id}
                body={message.body}
                teamText={message.teamText}
                language={message.language}
                error={message.translationError}
                fromTeam={fromTeam}
                ai={message.author === "AI"}
                canRetry={canRetry}
                projectSlug={projectSlug}
                number={number}
              />
            )}
            <MessageAttachments
              cards
              attachments={message.attachments}
              dropped={message.attachmentsDropped}
              imported={message.imported ?? false}
            />
            {message.original && (
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">Show the whole email</summary>
                <div className="mt-1 text-sm break-words whitespace-pre-wrap">
                  <MessageText text={message.original} ugc={message.author === "USER"} />
                </div>
              </details>
            )}
          </div>
          <p className={cn("inbox-message-by m-0 mb-2 flex flex-wrap items-center gap-x-1.25 px-0.5 pt-0.75 text-xs leading-4.5 text-muted-foreground [&>svg]:size-3.25 [&>svg]:flex-none", fromTeam && "justify-end text-right", message.note && "justify-center text-center", runs && "h-0 overflow-hidden pt-0 mb-0 in-[li:has(+li_.inbox-day)]:h-auto in-[li:has(+li_.inbox-day)]:pt-0.75 in-[li:has(+li_.inbox-day)]:mb-2", folds && "in-[li:has(+li[data-run])]:h-0 in-[li:has(+li[data-run])]:overflow-hidden in-[li:has(+li[data-run])]:pt-0 in-[li:has(+li[data-run])]:mb-0")}
            // Folded, it's said from the copy below instead (a line of no height can be skipped).
            aria-hidden={runs || undefined}
          >
            {/* The icon and when as one, the status after it, wrapping as a whole onto a line of its own where they don't fit. */}
            <span className="inline-flex min-w-0 items-center gap-x-1.25">
              {/* A note's lock; else how it came or reached them: the widget's bubble (Activity's), email's envelope, or nothing yet. */}
              {message.note ? (
                <LockKeyholeIcon aria-hidden className="size-3.25 flex-none" />
              ) : message.via === "widget" ? (
                <MessageSquareIcon aria-hidden className="size-3.25 flex-none" />
              ) : message.via === "email" ? (
                <MailIcon aria-hidden className="size-3.25 flex-none" />
              ) : null}
              <span className="min-w-0">
                {/* Who is the avatar's and the icon's to tell; the name is for screen readers. */}
                {!message.note && <span className="sr-only">{name}{via} · </span>}
                {when}
              </span>
            </span>
            {/* Held: the short status shows whole, and the full reason is its tooltip and what screen readers hear. */}
            {status && (status === wait?.status ? (
              <span className="whitespace-nowrap" title={wait.why}>
                <span aria-hidden>{status}</span>
                <span className="sr-only">{wait.why}</span>
              </span>
            ) : (
              // Others (a bounce's error, a complaint) can be long: they wrap, inside the column.
              <span className="min-w-0 wrap-anywhere">{status}</span>
            ))}
          </p>
          {runs && (
            <p className="sr-only">
              {name}{via} · {when} {wait && status === wait.status ? wait.why : status}
            </p>
          )}
        </div>
      </div>
    </li>
  );
}
