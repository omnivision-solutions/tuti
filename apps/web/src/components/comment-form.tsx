"use client";

import type { Doc } from "@tuti/content";
import { ArrowUpIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { startTransition, useActionState, useId, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { GuestFields, guestDetailsOf, guestEmailTaken } from "@/components/guest-details";
import { emailVotersLabel } from "@/lib/format";
import { keepingFields } from "@/lib/forms";
import type { EditorUploads } from "@/components/rich-editor";
import { RichEditorOnDemand } from "@/components/rich-editor-on-demand";
import { Button } from "@/components/ui/button";
import { Field, FieldError } from "@/components/ui/field";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { FormState } from "@/server/form-state";
import { errorMessage, useTRPCClient } from "@/components/trpc";

/** What's written in a post's portal box, kept in this tab (sessionStorage) till it's sent or emptied; storage off: nothing. */
const drafts = {
  take(key: string): Doc | null {
    try {
      return JSON.parse(window.sessionStorage.getItem(key) ?? "null") as Doc | null;
    } catch {
      return null;
    }
  },
  save(key: string, doc: Doc | null) {
    try {
      if (doc) {
        window.sessionStorage.setItem(key, JSON.stringify(doc));
      } else {
        window.sessionStorage.removeItem(key);
      }
    } catch {}
  },
};

/**
 * `notes`: the team's form, which can write an internal note (only the team sees it) instead, or email the
 * reply to the post's `voters` (how many it would email; "paused" while the project's email is).
 *
 * `signedIn`: the portal's box (the team's forms leave it out; signed out, the portal shows a bar to sign in instead, the
 * widget a box that asks them to sign in as they send).
 * What's written in it is kept in this tab till it's sent or emptied, and is back in the box when it opens again in this tab.
 *
 * `uploads`: images can be added (pasted, dropped or picked), as in a post; without it (signed out, or no media
 * storage), text only.
 *
 * `replyTo`: a reply to that comment (its box opened by Reply, focused, `onDone` once posted, with Cancel: `onCancel`).
 *
 * `guest`: signed out on a portal that takes guests (server/guests.ts), commented as a guest. `ask`: their first time here,
 * so with their name and email (both optional, under the box); `known`: as the guest they are.
 *
 * `post`: the post it comments on (comments.create through /api/trpc), the page refreshed once it's saved; `entry`, a
 * changelog entry's (changelogComments.create). `action`: where it's sent instead (the widget's); `postId` then only keys
 * the kept draft.
 *
 * `docked`: the widget's box under a post, one line until it's focused (then its formatting row and room to write), sent
 * by an arrow inside it.
 */
export function CommentForm({
  postId,
  placeholder,
  notes = false,
  voters = 0,
  signedIn,
  uploads,
  replyTo,
  autoFocus,
  onDone,
  onCancel,
  post,
  entry,
  action: sendTo,
  waiting = false,
  guest,
  docked = false,
  draftFrom,
}: {
  postId: string;
  post?: { project: string; number: number };
  /** A changelog entry it comments on instead (changelogComments.create), the page refreshed once it's saved. */
  entry?: { project: string; slug: string };
  action?: (prev: FormState, formData: FormData) => Promise<FormState>;
  /** It can't be sent yet (the widget's, while the page trades a token): what's typed stays, Comment waits. */
  waiting?: boolean;
  replyTo?: string;
  autoFocus?: boolean;
  onDone?: () => void;
  onCancel?: () => void;
  placeholder?: string;
  notes?: boolean;
  voters?: number | "paused";
  signedIn?: boolean;
  uploads?: EditorUploads;
  guest?: "ask" | "known";
  docked?: boolean;
  /** Another box's draft key (its `postId`) whose words this one takes over when it has none of its own. */
  draftFrom?: string;
}) {
  const portal = signedIn !== undefined;
  const client = useTRPCClient();
  const router = useRouter();
  // The portal's words in the page's language (the app's own, notes and emailing voters, stay English).
  const t = useTranslations("feedback");
  // A post's comment, as the team's or the portal's form says it (an internal note, a reply emailed to the voters: the
  // operation refuses anyone else them).
  const send =
    sendTo ??
    (async (_prev: FormState, formData: FormData): Promise<FormState & { held?: boolean }> => {
      const value = (name: string) => {
        const field = formData.get(name);
        return typeof field === "string" ? field : undefined;
      };
      if (entry) {
        return client.changelogComments.create.mutate({ project: entry.project, slug: entry.slug, content: value("content") || undefined, body: value("body") }).then(
          () => (router.refresh(), {}),
          (error: unknown) => ({ error: errorMessage(error) }),
        );
      }
      const details = guest === "ask" ? guestDetailsOf(formData) : undefined;
      return client.comments.create
        .mutate({
          project: post!.project,
          number: post!.number,
          content: value("content") || undefined,
          body: value("body"),
          ...(value("internal") === "on" && { internal: true }),
          ...(value("emailVoters") === "on" && { emailVoters: true }),
          replyTo: value("replyTo") || undefined,
          ...(details && { guest: details }),
        })
        .then(
          (created) => (router.refresh(), { held: "held" in created && created.held }),
          (error: unknown) => ({ error: errorMessage(error) }),
        );
    });
  const draftKey = `tuti:comment-draft:${postId}${replyTo ? `:${replyTo}` : ""}`;
  // The draft in storage couldn't be read here (onCreate below): it isn't saved over while this page is open.
  // A stored draft this page can't read: kept as it is until a new comment is written here (then that's the draft).
  const draftUnreadable = useRef(false);
  // Posted, and its box not yet made afresh (that waits for the refresh): locked till then, as what's typed meanwhile
  // would be lost with it.
  const [sent, setSent] = useState(false);
  const [draftKept, setDraftKept] = useState(false);
  // Nothing written in it (so before its editor is made too): a docked box's guest fields wait while it's also not in use.
  const [empty, setEmpty] = useState(true);
  // The box can be written in: till then a press of Comment sends nothing. The button itself stays as it is, not off for a
  // moment on every page load; a box that takes long says so (RichEditorOnDemand).
  const made = useRef(false);
  const keptNoteId = useId();
  const [internal, setInternal] = useState(false);
  const [emailVoters, setEmailVoters] = useState(false);
  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  // Bumped after each comment, to start the next one with an empty editor.
  const [submitted, setSubmitted] = useState(0);
  const errorId = useId();
  // Off once nobody's left to email (after a refresh): a disabled switch isn't sent, and a voter
  // coming back later doesn't switch it on again.
  if (emailVoters && (voters === 0 || voters === "paused")) {
    setEmailVoters(false);
  }
  const [state, action, pending] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result: FormState & { held?: boolean } = await send(prev, formData);
    if (!result.error) {
      setSent(true);
      if (portal) {
        drafts.save(draftKey, null);
        // The box is above the thread: a new comment may land out of view, so say it's posted (a reply's is under its box).
        if (!replyTo) {
          // Held for approval: it's not public yet.
          toast.success(t(result.held ? "postHeld" : "commentPosted"));
        }
      }
      // Emptied (and a reply's box closed) with the refresh the save started, in one commit: the comment is never gone from
      // the box before it's in the thread.
      startTransition(() => {
        setSubmitted((n) => n + 1);
        // The next one is a reply again, emailing nobody, unless switched on again.
        setInternal(false);
        setEmailVoters(false);
        onDone?.();
      });
    }
    return result;
  }, {});
  // The team's Internal note tab and Email voters switch: off until the page hydrates (before then a click does nothing,
  // or the switch ticks and then unticks), as the comments' Reply and Like, so an early click waits for them; and while
  // a comment is sent, as its box is, since the reset after it would undo a pick made meanwhile.
  const locked = !hydrated || pending || sent;
  const kept = keepingFields(action);

  return (
    <form
      {...kept}
      onSubmit={(event) => {
        if (!made.current) {
          event.preventDefault();
          return;
        }
        // A guest's email by the server's own check first, on the field: refused there, it would only say so under the box.
        if (guest === "ask" && !guestEmailTaken(guestDetailsOf(new FormData(event.currentTarget)))) {
          event.preventDefault();
          const email = event.currentTarget.elements.namedItem("guestEmail") as HTMLInputElement;
          email.setCustomValidity(t("guestEmailInvalid"));
          email.reportValidity();
          return;
        }
        kept.onSubmit(event);
      }}
      className={cn("flex flex-col gap-2", docked && "relative")}
      // Docked, its buttons (the arrow, the formatting row's) keep the editor's focus when pressed (Safari doesn't focus a
      // clicked button): the box collapsing under the pointer would lose the click.
      onMouseDown={docked ? (event) => (event.target as Element).closest("button") && event.preventDefault() : undefined}
    >
      <input type="hidden" name="postId" value={postId} />
      {replyTo && <input type="hidden" name="replyTo" value={replyTo} />}
      {/* The team's form: a reply (to everyone who sees the post) or an internal note, picked above the box. */}
      {notes && (
        <>
          {internal && <input type="hidden" name="internal" value="on" />}
          <Tabs value={internal ? "note" : "reply"} onValueChange={(value) => setInternal(value === "note")}>
            <TabsList aria-label="Write">
              <TabsTrigger value="reply">Reply</TabsTrigger>
              <TabsTrigger value="note" disabled={locked} className={cn(locked && "opacity-50")}>
                Internal note
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </>
      )}
      <Field
        data-invalid={state.error ? true : undefined}
        className={cn(
          internal && "rounded-lg bg-highlight/25",
          // One line, its formatting row out of the way, until it's written in; room on the right for the arrow.
          // At most a few lines, scrolling past them, so the arrow stays in reach; the text and the formatting row (an
          // image's longer one too) wrap before the arrow. Its text the editor's (compact, as the comments above it), its
          // one 22px line in a 38px box.
          docked &&
            "[&_[role=textbox]]:max-h-40 [&_[role=textbox]]:overflow-y-auto [&_[role=textbox]]:py-[0.4375rem] [&_[role=textbox]]:pr-10 [&_[role=toolbar]]:pr-10 [&:not(:focus-within)_[role=textbox]]:min-h-0 [&:not(:focus-within)_[role=toolbar]]:hidden",
        )}
      >
        <RichEditorOnDemand
          key={submitted}
          // The portal box's draft, read once as it's made (in the browser, so the page renders the same on both sides).
          onCreate={(editor, { readableBy }) => {
            setSent(false);
            made.current = true;
            // Its own draft, else the one it takes over (`draftFrom`), moved to its own key.
            const fromKey = draftFrom && `tuti:comment-draft:${draftFrom}`;
            const own = portal && drafts.take(draftKey);
            const taken = portal && !own && fromKey ? drafts.take(fromKey) : null;
            if (taken) {
              drafts.save(draftKey, taken);
              drafts.save(fromKey!, null);
            }
            const draft = own || taken;
            // A draft written by a newer release (a deploy running both) that this one can't read: left in storage, as it
            // is, rather than restored without what it can't show and saved over.
            // (Set on every editor made: the form makes a new one after each comment.)
            draftUnreadable.current = !!draft && !readableBy(editor.schema, draft);
            setDraftKept(draftUnreadable.current);
            if (draft && !draftUnreadable.current) {
              editor.commands.setContent(draft, { emitUpdate: true });
            }
            setEmpty(editor.isEmpty);
            if (autoFocus) {
              editor.commands.focus("end");
            }
          }}
          onChange={(editor, { isEmptyDoc }) => {
            setEmpty(editor.isEmpty);
            if (!portal) {
              return;
            }
            // Writing here starts a new comment: from then on it's the draft kept (sign-in or a reload keeps it).
            if (draftUnreadable.current) {
              if (editor.isEmpty) {
                return;
              }
              draftUnreadable.current = false;
              setDraftKept(false);
            }
            // Its words only: a restored image would have no link to show it by (they're signed as a page renders).
            // ponytail: an image added before leaving the page is gone from the draft; sign them on restore if that's missed.
            const doc = editor.getJSON() as Doc;
            const words = { ...doc, content: doc.content?.filter((node) => node.type !== "image") };
            drafts.save(draftKey, isEmptyDoc(words) ? null : words);
          }}
          profile="comment"
          // Sent, till its box is made afresh with the refresh: nothing typed meanwhile would be kept.
          readOnly={pending || sent}
          uploads={uploads}
          name="content"
          label={replyTo ? t("reply") : t("comment")}
          placeholder={placeholder ?? t("addComment")}
          invalid={!!state.error}
          describedBy={errorId}
          // Read with the box, before typing replaces the held draft.
          hintId={draftKept ? keptNoteId : undefined}
        />
        {state.error && <FieldError id={errorId}>{state.error}</FieldError>}
        {draftKept && (
          <p id={keptNoteId} className="text-sm text-muted-foreground">
            {t("draftKept")}
          </p>
        )}
      </Field>
      {docked && (
        // The form's, not the box's Field (which stretches its children): at the form's top, where the box is. 4px inside
        // the box's border on every side of its one line (a 38px box), at the end of its formatting row once it's written
        // in; the text and the row keep clear of it (their right padding). After the editor, as it's read and tabbed to.
        <Button type="submit" size="icon-xs" aria-label={pending ? t("posting") : t("comment")} disabled={pending || waiting} focusableWhenDisabled className="absolute top-1.25 right-1.25 z-1">
          <ArrowUpIcon aria-hidden />
        </Button>
      )}
      {guest === "ask" &&
        (docked ? (
          // Docked, only once the box is in use or has their words (never hidden with what they typed in it; hidden too
          // before the editor is made, so the box doesn't jump as it is): the comments keep the panel.
          <div className={cn(empty && "[form:not(:focus-within)_&]:hidden")}>
            <GuestFields />
          </div>
        ) : (
          <GuestFields />
        ))}
      {!docked && <div className="flex flex-wrap items-center justify-end gap-3">
        {notes &&
          (internal ? (
            <p className="mr-auto text-sm text-muted-foreground">Only your team sees it.</p>
          ) : (
            // A note is never emailed.
            // At the left under the box, the button at the right.
            <label className="mr-auto flex items-center gap-2 text-sm">
              <Switch
                name="emailVoters"
                checked={emailVoters}
                disabled={locked || voters === 0 || voters === "paused"}
                onChange={(event) => setEmailVoters(event.target.checked)}
              />
              {emailVotersLabel(voters)}
            </label>
          ))}
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            {t("cancel")}
          </Button>
        )}
        {/* On the portal a secondary: the post's one primary is Upvote. */}
        <Button type="submit" variant={portal ? "outline" : "default"} disabled={pending || waiting} focusableWhenDisabled>
          {pending ? t("posting") : replyTo ? t("reply") : internal ? "Add note" : emailVoters ? "Comment and email" : t("comment")}
        </Button>
      </div>}
    </form>
  );
}
