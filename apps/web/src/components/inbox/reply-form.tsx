"use client";

import { ChevronDownIcon, FileTextIcon, SparklesIcon, LockKeyholeIcon, ArrowRightIcon, LanguagesIcon, MailIcon } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { flushSync } from "react-dom";
import Link from "@/components/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { cn } from "cn";

import { AttachButton, type Upload, UploadList, useUploads } from "@/components/attachment-uploads";
import { actOn, pageAhead, refreshAfterAction } from "@/components/inbox/list-keys";
import { InsertArticleDialog, type InsertableArticle } from "@/components/inbox/insert-article";
import { MessageText } from "@/components/inbox/message-text";
import { useShowSending } from "@/components/inbox/sending-messages";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldError } from "@/components/ui/field";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { insertAt, linkToInsert, type Opened } from "@/lib/insert-link";
import { listKeyDown, listPaste } from "@/lib/list-typing";
import { useShortcutLabel } from "@/lib/shortcut-keys";
import { nativeLanguageName } from "@/lib/language-name";
import { previewAfter, previewToShow, type ReplyPreview, wantsPreview, withoutAdvice } from "@/lib/reply-preview";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { TRPCClientError } from "@trpc/client";

type Kind = "reply" | "note";

/**
 * What's sent, one after another: each waits for the one before (`last`), so they arrive in the order written. `unsaved`:
 * those already shown in the conversation, out of the box, and not saved yet. One `failed`: none after it goes.
 */
type Line = { last: Promise<unknown>; unsaved: { kind: Kind; text: string }[]; failed: boolean };
const newLine = (): Line => ({ last: Promise.resolve(), unsaved: [], failed: false });

/** Reply and Internal note: tabs underlined across the top of the box. */
const TAB =
  "-mb-px inline-flex items-center gap-1.25 rounded-none border-b-2 border-transparent px-0.5 py-2 text-xs leading-5 data-active:border-primary data-active:bg-transparent data-active:font-semibold data-active:shadow-none dark:data-active:bg-transparent";

/** How long typing stops before the reply's translation is previewed. */
const PREVIEW_AFTER_MS = 800;

/** How long after a preview was asked for a send still waits for it: past it, the reply is translated as it's sent. */
const PREVIEW_WAIT_MS = 20_000;

/** Why Draft with AI is off, while the project is out of credits. */
const PAUSED = "This project is out of credits";

/**
 * What's written in each conversation's reply and note, the files attached that had uploaded (and the names of those
 * still uploading, which aren't kept), and what the team had seen as the reply was started: kept in the tab as another
 * conversation opens beside the list. By who's signed in: someone signing in after them in the same tab doesn't get them.
 */
const kept = new Map<string, { drafts: Record<Kind, string>; files: Upload[]; unfinished: string[]; seen?: string }>();

/**
 * The team's reply box, or a note only the team sees (never sent); ⌘/Ctrl+Enter sends. Each keeps its
 * own draft, there again when the conversation is (with its files). Files attached upload straight to the media
 * storage and go with what's sent. "Insert article" (⌘/Ctrl+K in the reply) puts a link to a help article where the cursor is.
 */
export function ReplyForm({
  projectSlug,
  recipient,
  emailed = false,
  number,
  userId,
  filesLastFor,
  draftWithAi = "off",
  articles = false,
  seen,
  emailWaits,
  translated,
}: {
  projectSlug: string;
  recipient?: string;
  emailed?: boolean;
  /** Who's signed in: their drafts are theirs. */
  userId: string;
  /** How long a file attached can still be sent (ms): unsent, the server deletes it after a while. */
  filesLastFor: number;
  number: number;
  /** When the latest message on the page was written (ISO): the user writing after it keeps the conversation open. */
  seen?: string;
  /** "Draft with AI": shown when the server has AI and docs search ("on"), disabled while the project is out of credits ("paused"). */
  draftWithAi?: "on" | "paused" | "off";
  /** "Insert article": shown when the project has published articles a link can go to. */
  articles?: boolean;
  /**
   * While a reply sent now isn't emailed yet (the project's email paused, capped for today, or its plan's emails for the month
   * used): said over the reply box before Send (with where to see more, for owners and admins), and why as it's sent.
   */
  emailWaits?: { why: string; warning: string; link?: { label: string; href: string } };
  /**
   * Where the conversation is translated (docs/plan.md L22): the customer's language, which replies go out in (previewed
   * under the reply as it's written), and the team's, which "Send in English" sends one in when it can't be translated.
   */
  translated?: { language: string; teamLanguage: string };
}) {
  const router = useRouter();
  const trpc = useTRPCClient();
  const [kind, setKind] = useState<Kind>("reply");
  // The tab they're on now, for a draft that finishes after they've moved.
  const current = useRef<Kind>("reply");
  const key = `${userId}/${projectSlug}/${number}`;
  const [drafts, setDrafts] = useState<Record<Kind, string>>(() => kept.get(key)?.drafts ?? { reply: "", note: "" });
  // A kept draft's files, but those attached too long ago to send (the server has deleted them, or is about to), and
  // those that hadn't finished uploading: named instead, to be attached again.
  const [restored] = useState(() => {
    const files = kept.get(key)?.files ?? [];
    const now = Date.now();
    const gone = files.filter((file) => now - file.startedAt >= filesLastFor).map((file) => file.name);
    const unfinished = kept.get(key)?.unfinished ?? [];
    const again = (names: string[], why: string) =>
      names.length > 0 ? [`${names.join(", ")} ${why}: attach ${names.length === 1 ? "it" : "them"} again.`] : [];
    return {
      files: files.filter((file) => now - file.startedAt < filesLastFor),
      notice: [...again(gone, "attached too long ago to send"), ...again(unfinished, "didn't finish uploading")].join(" ") || undefined,
    };
  });
  // Uploaded straight to storage, from where conversations.upload says (it's the reply's, until it's sent).
  const files = useUploads(
    // The server's refusal in its words; one that didn't reach it is the uploads' own "Couldn't upload it".
    (file) =>
      trpc.conversations.upload.mutate({ project: projectSlug, ...file }).catch((error: unknown) => {
        if (error instanceof TRPCClientError && error.shape) {
          return { error: error.message };
        }
        throw error;
      }),
    restored.files,
  );
  const [error, setError] = useState<string>();
  // Saving with what's sent still in the box (`pending`), or shown in the conversation already (`sending`).
  const [pending, startTransition] = useTransition();
  const [sending, startSending] = useTransition();
  const showSending = useShowSending();
  const line = useRef<Line>(newLine());
  const [drafting, startDrafting] = useTransition();
  const [notice, setNotice] = useState(restored.notice);
  // The other tab, once what was sent from it couldn't be and is back there: said till they go to it.
  const [backIn, setBackIn] = useState<string>();
  const form = useRef<HTMLFormElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [inserting, setInserting] = useState(false);
  // "⌘K" on a Mac, "Ctrl K" elsewhere.
  const shortcut = useShortcutLabel("K");
  // The reply and what was selected in it as the picker opened: where the link goes (see insertAt).
  const opened = useRef<Opened>({ text: "", start: 0, end: 0 });
  const openPicker = () => {
    const end = drafts.reply.length;
    // Not in the reply (a kept draft never clicked into has its cursor at the start): at its end.
    const box = textarea.current && document.activeElement === textarea.current ? textarea.current : null;
    opened.current = { text: drafts.reply, start: box?.selectionStart ?? end, end: box?.selectionEnd ?? end };
    setInserting(true);
  };
  // Where the cursor goes once an article's link is in: at its end.
  const caret = useRef<number>(undefined);
  useLayoutEffect(() => {
    if (caret.current !== undefined) {
      textarea.current?.setSelectionRange(caret.current, caret.current);
      caret.current = undefined;
    }
  }, [drafts]);
  // The reply in the customer's language, for the text it was made from: what Send sends while that's still the reply.
  // `failed`: why it couldn't be translated, with "Send in English" beside it.
  const [preview, setPreview] = useState<ReplyPreview>();
  // Asked for again (the customer's language changed since): the preview is made afresh for the same text.
  const [previewAgain, setPreviewAgain] = useState(0);
  // The latest preview asked for, its answer in or on its way: a reply sent before it shows waits for it (each is a paid translation).
  const onItsWay = useRef<{ for: string; language: string; at: number; answer: Promise<ReplyPreview> }>(undefined);
  const toTranslate = translated && drafts.reply.trim();
  const shownPreview = previewToShow(preview, toTranslate || undefined, translated?.language);
  // Asked for once they stop typing, but not while this text's failure shows (with "Send in English"), nor while it sends
  // (a timer started before Send would pay for a second translation, or overwrite the send's outcome).
  // Only on the Reply tab: switching to Note cancels a timer already started.
  const askForPreview = wantsPreview(shownPreview, toTranslate || undefined, pending, kind === "reply");
  useEffect(() => {
    if (!askForPreview || !toTranslate) {
      return;
    }
    // Written on since (or sent): that text's preview, if any, comes next.
    let stale = false;
    // Once they stop typing for a moment: each preview is a model call (the project's credits).
    const timer = setTimeout(async () => {
      const failed = (why: string): ReplyPreview => ({ for: toTranslate, failed: why, language: translated.language });
      const answer = trpc.conversations.translateReply.mutate({ project: projectSlug, number, body: toTranslate }).then(
        (preview): ReplyPreview =>
          preview.status === "translated"
            ? { for: toTranslate, text: preview.text!, language: preview.language! }
            : preview.status === "failed"
              ? failed(preview.error!)
              : // Nothing in it to translate (a link, a number): it goes as written.
                { for: toTranslate, asWritten: true },
        (error: unknown) => failed(error instanceof TRPCClientError && error.shape ? error.message : "The translation couldn't be fetched"),
      );
      onItsWay.current = { for: toTranslate, language: translated.language, at: Date.now(), answer };
      const result = await answer;
      // Cancelled (stale) once a send starts; a failure that still replaces a failed send's keeps its Send and close.
      if (!stale) {
        setPreview((shown) => previewAfter(shown, result));
      }
    }, PREVIEW_AFTER_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [projectSlug, number, toTranslate, translated?.language, previewAgain, askForPreview, trpc]);
  const errorId = useId();
  const shortcutId = useId();
  const pausedId = useId();
  // Draft with AI drafts from what's written in the reply (the team's notes), and replaces it.
  const notesId = useId();
  const fromNotes = kind === "reply" && Boolean(drafts.reply.trim());
  const waitsId = useId();
  const note = kind === "note";
  // Nothing to send but what's on its way (Enter pressed twice): once they've written on, it can be sent.
  const busy = pending || (sending && !drafts[kind].trim() && files.ids.length === 0);
  // What the team saw as they started this reply: held while it's being written or has files attached (a message arriving
  // meanwhile, which the page's live refresh shows above, may go unread), the page's latest again once the box is empty
  // (a file that couldn't upload, left in the list, isn't going anywhere: it doesn't hold it).
  // A reply kept from before another conversation opened holds what was seen as it was started.
  const [replySeen, setReplySeen] = useState(() => {
    const draft = kept.get(key);
    return draft && (draft.drafts.reply || draft.files.length > 0 || draft.unfinished.length > 0) ? draft.seen : seen;
  });
  if (!drafts.reply && files.uploads.every((upload) => upload.error) && replySeen !== seen) {
    setReplySeen(seen);
  }
  useEffect(() => {
    kept.set(key, {
      drafts,
      files: files.uploads.filter((upload) => upload.id),
      unfinished: files.uploads.filter((upload) => !upload.id && !upload.error).map((upload) => upload.name),
      seen: replySeen,
    });
  }, [key, drafts, files.uploads, replySeen]);
  // Closing the tab on a message shown but not saved yet: the browser asks first.
  useEffect(() => {
    if (!sending) {
      return;
    }
    const ask = (event: BeforeUnloadEvent) => {
      if (line.current.unsaved.length > 0) {
        event.preventDefault();
      }
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [sending]);

  // A reply drafted from the docs, into the reply box, to edit and send. What's written in the reply is the team's notes on what
  // it should say: the draft takes its place (⌘Z brings them back), unless they've typed since, when it goes below.
  const draft = () =>
    startDrafting(async () => {
      setNotice(undefined);
      const written = drafts.reply;
      // Only from the Reply tab, where they see what it drafts from (fromNotes): on the Note tab, from the docs alone.
      const notes = fromNotes ? written.trim() : "";
      // Where focus was as they asked (the button; the page, where clicking doesn't focus a button, as in Safari).
      const asked = document.activeElement;
      const result = await trpc.conversations.suggestReply.mutate({ project: projectSlug, number, ...(notes && { instructions: notes }) }).then(
        (suggested) =>
          suggested.status === "suggested"
            ? { draft: suggested.draft! }
            : {
                draft: null,
                reason:
                  suggested.status === "no_answer"
                    ? "Your docs don't cover this. Write what to say in the reply, then Draft with AI"
                    : suggested.status === "unavailable"
                      ? "This project is out of credits"
                      : "The AI couldn't draft a reply: try again",
              },
        (error: unknown) => ({ error: errorMessage(error, "The AI couldn't draft a reply: try again") }),
      );
      if ("error" in result) {
        setNotice(result.error);
      } else if (result.draft === null) {
        setNotice(result.reason);
      } else {
        // Into the reply's draft, whichever tab they're on now: they choose what to send (and hear where it went).
        const text = result.draft;
        const box = textarea.current;
        // In place of their notes, typed in as if by them so ⌘Z brings the notes back (onChange keeps the draft): only while
        // the Reply tab shows them unchanged and they're still in the reply box (focus not taken from elsewhere on the page).
        const focused = document.activeElement;
        const here = focused === asked || (focused instanceof Node && !!form.current?.contains(focused));
        if (notes && box && here && current.current === "reply" && box.value === written) {
          box.focus();
          box.select();
          if (document.activeElement === box && document.execCommand("insertText", false, text)) {
            return;
          }
        }
        // Anywhere it couldn't be undone, below what's there: nothing they wrote is lost.
        setDrafts((drafts) => ({ ...drafts, reply: drafts.reply.trim() ? `${drafts.reply.trimEnd()}\n\n${text}` : text }));
        if (current.current !== "reply") {
          setNotice("Your draft is ready in the Reply tab");
        }
      }
    });

  // In place of what was selected as the picker opened (see insertAt and linkToInsert). Typed in as if by them, so ⌘Z takes it out
  // again (onChange keeps the draft); where the browser can't, the draft is set instead.
  const insert = (article: InsertableArticle) => {
    const text = drafts.reply;
    const [start, end] = insertAt(opened.current, text);
    const { insert, caret: at } = linkToInsert(text, start, end, article);
    const box = textarea.current;
    box?.focus();
    box?.setSelectionRange(start, end);
    if (box && document.activeElement === box && document.execCommand("insertText", false, insert)) {
      box.setSelectionRange(at, at);
      return;
    }
    caret.current = at;
    setDrafts((drafts) => ({ ...drafts, reply: `${text.slice(0, start)}${insert}${text.slice(end)}` }));
  };

  /**
   * Sends it (conversations.reply): `{ error }`, or what the composer says after. Kept open (they wrote again since);
   * not translated, which the composer answers with a new preview (their language changed) or "Send in English", in the
   * language the conversation has now (the page may have been loaded before the project translated).
   */
  const reply = async ({ text, note, attached, close, translation }: { text: string; note: boolean; attached: string[]; close: boolean; translation?: { text: string; language: string } | "untranslated" }) => {
    try {
      const sent = await trpc.conversations.reply.mutate({
        project: projectSlug,
        number,
        body: text,
        note,
        ...(attached.length > 0 && { attachments: attached }),
        ...(close && { close: true }),
        ...(replySeen && { seen: replySeen }),
        ...(translation === "untranslated" ? { untranslated: true } : translation && { translation: translation.text, language: translation.language }),
      });
      return { notice: "keptOpen" in sent && sent.keptOpen === true ? "Sent, and kept open: they wrote again since" : undefined };
    } catch (error) {
      const code = error instanceof TRPCClientError ? (error.data as { code?: string } | undefined)?.code : undefined;
      if (code !== "translation_outdated" && code !== "translation_failed") {
        return { error: errorMessage(error, "Couldn't reach Tuti. Try again.") };
      }
      const why = withoutAdvice(errorMessage(error));
      if (code === "translation_outdated") {
        return { error: why, translation: "outdated" as const };
      }
      const language = await trpc.inbox.language.query({ project: projectSlug, number }).then(
        (found) => found.language ?? undefined,
        () => undefined,
      );
      return { error: why, translation: "failed" as const, language };
    }
  };

  const send = (close = false, untranslated = false) => {
    const text = drafts[kind];
    // The preview they saw, sent as it is; none yet (or out of date): translated as it's sent.
    const translation =
      kind === "note" ? undefined : untranslated ? ("untranslated" as const) : shownPreview && "text" in shownPreview ? { text: shownPreview.text, language: shownPreview.language } : undefined;
    // Not in yet, but asked for, for this very text and language: waited for, rather than translated a second time.
    const asked = onItsWay.current;
    const coming = !note && !untranslated && !shownPreview && asked && asked.for === toTranslate && asked.language === translated?.language ? asked : undefined;
    const attached = files.ids;
    const message = { kind, text };
    const queue = line.current;
    // In the conversation at once, and out of the box: a reply or note as it's written. With files, translated (both look
    // different once sent) or closing it (the next one opens), it stays in the box till it's saved.
    const shows = !!text.trim() && !close && attached.length === 0 && (note || !translated);
    if (shows) {
      queue.unsaved.push(message);
      setDrafts((current) => ({ ...current, [kind]: "" }));
      setError(undefined);
    }
    (shows ? startSending : startTransition)(async () => {
      const unshow = shows ? showSending({ text, note }) : () => {};
      // Closed with it, it's done with: out of the view, the next one opens. Only answered (waiting on them now), it stays
      // open, the reply there to read, though it's left the view (Needs reply), as Featurebase and Intercom do.
      const moved = close && !note ? actOn(number, true) : () => {};
      const saving = queue.last.then(async () => {
        if (queue.failed) {
          return null;
        }
        const ready = coming && (await Promise.race([coming.answer, new Promise<undefined>((late) => setTimeout(late, coming.at + PREVIEW_WAIT_MS - Date.now()))]));
        const came = ready && "text" in ready ? ready : undefined;
        if (came) {
          // Shown, and there to send again should this fail.
          setPreview(came);
        }
        const result = await reply({ text, note, attached, close: close && !note, translation: translation ?? (came && { text: came.text, language: came.language }) });
        queue.failed = !!result.error;
        return result;
      });
      queue.last = saving;
      const result = await saving;
      if (shows && (!result || result.error)) {
        // Now, not as this ends: that can wait for another's refresh.
        startSending(unshow);
      }
      if (!result) {
        // The one before it failed, and put this one back in the box too.
        return;
      }
      if (result.error) {
        line.current = newLine();
      }
      if (result.error && shows) {
        // Back in the box, those waiting behind it too, before anything written since. At once (flushSync): a key pressed
        // before the box shows it would save the box as it was, without it.
        flushSync(() => {
          setDrafts((current) =>
            queue.unsaved.reduceRight((drafts, { kind, text }) => ({ ...drafts, [kind]: drafts[kind] ? `${text.trimEnd()}\n\n${drafts[kind]}` : text }), current),
          );
          setReplySeen(replySeen);
        });
        if (!pageAhead().endsWith(`/${projectSlug}/inbox/${number}`)) {
          // They've opened something else, which shows once this ends.
          toast.error(`Not sent: it's back in #${number}'s ${note ? "Internal note" : "Reply"} tab`);
        }
      } else if (shows) {
        queue.unsaved.shift();
      }
      // Which tabs have something back: the one they're on says why it wasn't sent, and of the other that it's there,
      // without moving what they're writing to it.
      const back = shows && result.error ? queue.unsaved.map((message) => message.kind) : [];
      if (back.some((kind) => kind !== current.current)) {
        setBackIn(current.current === "note" ? "Reply" : "Internal note");
      }
      const elsewhere = back.length > 0 && !back.includes(current.current);
      // Not translated: said in the preview, beside "Send in English".
      setError(
        elsewhere ? undefined : result.translation === "outdated" ? "Their language changed since this preview: check the new one, then send again." : result.translation === "failed" ? undefined : result.error,
      );
      setNotice(result.notice);
      if (result.translation) {
        // The page as it is now: the customer's new language (outdated), or translated at all, where it was loaded before
        // the project translated (the preview box, with "Send in English", needs it). A refused send doesn't refresh it.
        router.refresh();
      }
      if (result.translation === "outdated") {
        setPreview(undefined);
        onItsWay.current = undefined;
        setPreviewAgain((n) => n + 1);
      }
      if (result.translation === "failed") {
        // "Send in English" then sends it as they chose: closing it too, from Send and close.
        setPreview({ for: text.trim(), failed: result.error ?? "The translation failed", language: result.language ?? translated?.language, close });
        toast.error("Not sent: it couldn't be translated");
      }
      if (!result.error) {
        // The page with the reply in it, as the server action's refresh did, numbered so a refresh asked for before it
        // isn't taken for its answer (Send and close moves on at its own). Another conversation opened meanwhile waits for
        // this transition (React finishes them together), so it's still this page.
        refreshAfterAction(router);
        if (!shows) {
          // Only what was sent: anything added meanwhile stays. (Still here: a row opened meanwhile waits for the reply.)
          setDrafts((current) => ({ ...current, [kind]: current[kind] === text ? "" : current[kind] }));
          files.sent(attached);
        }
        // Sent from "Send in English", whose box goes with the reply: back to the reply.
        if (untranslated) {
          textarea.current?.focus();
        }
        // Said as it goes: closed, the next conversation opens in its place (with why it isn't emailed yet, which its
        // message says too).
        if (!note) {
          toast.success("Sent", { description: emailWaits?.why });
        }
        moved();
      }
    });
  };

  return (
    <>
      <form
        ref={form}
        // One surface: the box lights up as a whole while it's written in, and turns red when a send fails (the text field has no
        // border or ring of its own),
        // in the note's colours on Note, so a note doesn't look like a reply before it's added.
        className={cn(
          "inbox-composer flex flex-col gap-0 rounded-2xl border border-input bg-card p-2.5 shadow-[0_2px_7px] shadow-black/3.5 transition-[border-color,box-shadow] has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-3 has-[textarea:focus-visible]:ring-ring/50 has-[textarea[aria-invalid=true]]:border-destructive has-[textarea[aria-invalid=true]]:ring-3 has-[textarea[aria-invalid=true]]:ring-destructive/20 @max-[57rem]/app:p-2",
          note && "border-highlight-foreground/40 bg-inbox-note has-[textarea:focus-visible]:border-highlight-foreground/60 has-[textarea:focus-visible]:ring-highlight-foreground/20",
          "[&_button[type=submit]]:h-8 [&_button[type=submit]]:text-xs [&_button[aria-label='More_ways_to_send']]:h-8 [&_button[aria-label='More_ways_to_send']]:text-xs",
        )}
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        {/* Reply and Internal note as the box's own header, edge to edge. */}
        <div className="inbox-composer-top -mx-2.5 -mt-2.5 mb-1 flex items-center gap-3 border-b px-3 @max-[57rem]/app:-mx-2 @max-[57rem]/app:-mt-2">
          <Tabs
            value={kind}
            onValueChange={(value) => {
              setKind(value as Kind);
              current.current = value as Kind;
              setError(undefined);
              setBackIn(undefined);
            }}
          >
            <TabsList className="h-auto gap-4 overflow-visible rounded-none bg-transparent p-0">
              <TabsTrigger value="reply" className={TAB}>Reply</TabsTrigger>
              <TabsTrigger value="note" className={cn(TAB, "data-active:border-highlight-foreground [&>svg]:size-3.25")}>
                <LockKeyholeIcon aria-hidden />
                Internal note
              </TabsTrigger>
            </TabsList>
          </Tabs>
          {!note && recipient && <span className="inbox-composer-to ml-auto truncate text-xs leading-normal text-muted-foreground">To {recipient}</span>}
        </div>
        {!note && emailWaits && (
          <p id={waitsId} className="inbox-email-waits -mx-2.5 -mt-1 mb-1 flex gap-1.5 border-b border-highlight-foreground/20 bg-highlight px-3 py-1.5 text-xs leading-normal text-highlight-foreground @max-[57rem]/app:-mx-2 [&>svg]:mt-0.75 [&>svg]:size-3.25 [&>svg]:flex-none">
            <MailIcon aria-hidden />
            <span>
              {emailWaits.warning}
              {emailWaits.link && (
                <>
                  {" "}
                  <Link href={emailWaits.link.href} className="font-semibold underline underline-offset-2">
                    {emailWaits.link.label}
                  </Link>
                </>
              )}
            </span>
          </p>
        )}
        <Field data-invalid={error ? true : undefined}>
          <Textarea
            ref={textarea}
            aria-label={note ? "Internal note" : "Reply"}
            placeholder={note ? "Write a note only your team sees…" : draftWithAi === "on" ? "Write a reply, or notes for Draft with AI…" : "Write a reply…"}
            value={drafts[kind]}
            onChange={(event) => setDrafts((current) => ({ ...current, [kind]: event.target.value }))}
            onKeyDown={(event) => {
              // As in the docs editor, ⌘/Ctrl+K puts in a link (⌘K's search stays shut).
              if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey) && !note && articles && !pending) {
                event.preventDefault();
                openPicker();
              }
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !busy && !drafting && !files.uploading) {
                event.preventDefault();
                form.current?.requestSubmit();
              }
              listKeyDown(event);
            }}
            onPaste={listPaste}
            rows={2}
            // While it's sending, what's there is what's sent: nothing to add that the send would then clear or repeat.
            readOnly={pending}
            className={cn("inbox-reply-text min-h-10 border-0 bg-transparent px-1 py-0.75 text-sm shadow-none focus-visible:ring-0 aria-invalid:ring-0 dark:bg-transparent dark:aria-invalid:ring-0", note && "inbox-reply-note")}
            aria-invalid={error ? true : undefined}
            // The warning too: heard in the reply box, where Tab from the tabs goes (a member's has no link to stop at first).
            aria-describedby={[error && errorId, !note && emailWaits && waitsId].filter(Boolean).join(" ") || undefined}
          />
          {error && <FieldError id={errorId}>{error}</FieldError>}
        </Field>
        {!note && toTranslate && translated && !(shownPreview && "asWritten" in shownPreview) && (
          // The reply as the customer will get it, under what the team wrote (docs/plan.md L22).
          <div className="inbox-reply-translation mx-1 mt-1 mb-1.5 rounded-lg bg-muted px-2.5 py-1.5 text-xs leading-normal">
            {/* Only the status is announced: the translation itself would be read out at every pause in typing. */}
            <p aria-live="polite" className="flex items-center gap-1 font-medium text-muted-foreground [&>svg]:size-3.25 [&>svg]:flex-none">
              <LanguagesIcon aria-hidden />
              {shownPreview && "failed" in shownPreview
                ? `Couldn't translate it into ${nativeLanguageName(translated.language)}`
                : `They'll get it in ${nativeLanguageName(translated.language)}`}
            </p>
            {!shownPreview ? (
              <p className="mt-0.5 text-muted-foreground">Translating…</p>
            ) : "failed" in shownPreview ? (
              <div className="mt-0.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <p className="text-muted-foreground">{shownPreview.failed}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="text-xs"
                  disabled={pending || drafting || files.uploading}
                  // It keeps the keyboard's focus while the reply sends.
                  focusableWhenDisabled
                  onClick={() => send(shownPreview.close ?? false, true)}
                >
                  Send in {nativeLanguageName(translated.teamLanguage)}
                </Button>
              </div>
            ) : (
              // Held to a third of the screen, so the reply box stays in view above it (a phone with its keyboard open);
              // scrolled inside, from the keyboard too.
              <div lang={shownPreview.language} tabIndex={0} className="mt-0.5 max-h-[30vh] overflow-y-auto text-sm break-words whitespace-pre-wrap">
                <MessageText text={shownPreview.text} ugc={false} />
              </div>
            )}
          </div>
        )}
        <UploadList uploads={files.uploads} remove={files.remove} />
        {notice && <p className="text-sm text-muted-foreground">{notice}</p>}
        {backIn && (
          <p role="alert" className="text-sm text-muted-foreground">
            Not sent: it&apos;s back in the {backIn} tab
          </p>
        )}
        {/* On a phone, the send buttons go to a row of their own (on the right) rather than past the screen's edge. */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <AttachButton attach={files.attach} iconOnly />
            {!note && articles && (
              <>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={pending}
                        aria-label="Insert article"
                        // Its shortcut to screen readers too, as the tooltip shows it.
                        aria-describedby={shortcutId}
                        // A click from the reply leaves the focus there, so its cursor is where the link goes.
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={openPicker}
                      />
                    }
                  >
                    <FileTextIcon />
                    <span id={shortcutId} className="sr-only">
                      {shortcut}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>{`Insert article (${shortcut})`}</TooltipContent>
                </Tooltip>
                <InsertArticleDialog
                  projectSlug={projectSlug}
                  number={number}
                  open={inserting}
                  onOpenChange={setInserting}
                  onPick={insert}
                  finalFocus={textarea}
                />
              </>
            )}
            {draftWithAi !== "off" && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="inbox-ai-draft px-1.75 text-xs leading-5 text-muted-foreground @max-[77rem]/app:[&>span:not(.sr-only)]:hidden"
                      disabled={drafting || pending || sending || draftWithAi === "paused"}
                      // Out of credits, still reached from the keyboard, where its tooltip says why it's off.
                      focusableWhenDisabled
                      aria-label={drafting ? undefined : "Draft with AI"}
                      // Why it's off, to screen readers too, as the tooltip shows it.
                      aria-describedby={draftWithAi === "paused" ? pausedId : fromNotes && !drafting ? notesId : undefined}
                      onClick={draft}
                    />
                  }
                >
                  <SparklesIcon />
                  {/* Said while it works: it takes a few seconds. */}
                  {drafting ? "Drafting…" : <span>Draft with AI</span>}
                  {draftWithAi === "paused" && (
                    <span id={pausedId} className="sr-only">
                      {PAUSED}
                    </span>
                  )}
                  {/* That it replaces what's written, to screen readers too, as the tooltip says it drafts from it. Not while it
                      drafts: the button's name is then its text ("Drafting…"), which this would join. */}
                  {fromNotes && !drafting && (
                    <span id={notesId} className="sr-only">
                      From what you wrote, which it replaces
                    </span>
                  )}
                </TooltipTrigger>
                <TooltipContent>
                  {draftWithAi === "paused" ? "Draft with AI: this project is out of credits" : fromNotes ? "Draft with AI from what you wrote" : "Draft with AI"}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
          {/* Send, the one button in words, and in its menu Send and close: answered, and done with, closed with the reply (not
            left waiting on them). Both keep the keyboard's focus while it sends: a plain Send leaves the conversation open, with
            nothing else to take it. Off (sending, a file still uploading), the pair is one flat faded pill: no shadow, and no
            line between them. */}
          <div className={note ? "ml-auto flex items-center" : "ml-auto inline-flex items-center gap-0 rounded-lg shadow-xs has-[[aria-disabled=true]]:shadow-none"}>
            <Button type="submit" className={note ? undefined : "rounded-r-none border-r-0 bg-clip-border shadow-none"} disabled={busy || drafting || files.uploading} focusableWhenDisabled>
              {busy ? (
                "Sending…"
              ) : note ? (
                "Add note"
              ) : (
                <>
                  Send <ArrowRightIcon aria-hidden />
                </>
              )}
            </Button>
            {!note && (
              <DropdownMenu>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <DropdownMenuTrigger
                        render={
                          <Button
                            type="button"
                            size="icon"
                            className="rounded-l-none border-l border-l-primary-foreground/25 bg-clip-border shadow-none"
                            aria-label="More ways to send"
                            disabled={busy || drafting || files.uploading}
                            focusableWhenDisabled
                          />
                        }
                      />
                    }
                  >
                    <ChevronDownIcon />
                  </TooltipTrigger>
                  <TooltipContent>More ways to send</TooltipContent>
                </Tooltip>
                <DropdownMenuContent align="end" className="w-max">
                  <DropdownMenuItem onClick={() => send(true)}>Send and close</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      </form>
      {emailed && !note && (
        <p className="inbox-composer-hint leading-normal mt-1.5 flex items-center justify-center gap-1.25 text-center text-xs text-muted-foreground [&>svg]:size-3.25">
          <MailIcon aria-hidden />
          Replies are emailed to {recipient?.split(" ")[0] ?? "them"}.
        </p>
      )}
    </>
  );
}
