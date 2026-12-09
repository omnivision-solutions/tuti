"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { createContext, startTransition, use, useEffect, useRef, useState } from "react";

import { CommentForm } from "@/components/comment-form";
import { guestDetailsOf } from "@/components/guest-details";
import { usePortalHref } from "@/components/portal-base";
import type { EditorUploads } from "@/components/rich-editor";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { buttonVariants } from "@/components/ui/button";
import { VoteButton } from "@/components/vote-button";
import { signInTo, useWidgetVoter } from "@/components/widget-feedback";
import type { FormState } from "@/server/form-state";

type Voter = ReturnType<typeof useWidgetVoter>;

const Post = createContext<{ projectSlug: string; number: number; postId: string; path: string; portalSignedIn: boolean; voter: Voter | null; uploads?: EditorUploads }>({
  projectSlug: "",
  number: 0,
  postId: "",
  path: "",
  portalSignedIn: false,
  voter: null,
});

/**
 * A post opened in the widget's panel (`children`: the page's read of it, feedback.portalPost, as the portal's post page
 * has it): who votes and comments on it, as on Feedback's list (useWidgetVoter): the portal's signed-in reader, the person
 * the customer's page signs in, or a guest where the project takes them; anyone else signs in on the portal in a new tab.
 */
export function WidgetPost({
  projectSlug,
  number,
  postId,
  path,
  portalSignedIn,
  guests,
  uploads,
  children,
}: {
  projectSlug: string;
  number: number;
  postId: string;
  /** Its address on the portal (postPath): where signing in comes back to. */
  path: string;
  portalSignedIn: boolean;
  /** As the page was read (feedback.portalPost's `guests` and `guest`). */
  guests?: "ask" | "known";
  /** Images in a comment: the portal's signed-in reader's only (uploads need its session). */
  uploads?: EditorUploads;
  children: React.ReactNode;
}) {
  const voter = useWidgetVoter(projectSlug, portalSignedIn, guests);
  return <Post value={{ projectSlug, number, postId, path, portalSignedIn, voter, uploads }}>{children}</Post>;
}

/**
 * The post's vote box, the portal's square: as the page read it for the portal's signed-in reader (whose vote saves and
 * reads the page again, as on its portal page); for anyone else, as the server answers for them (widgetIdeas.list's
 * `post`: the page's read knows the person the customer's page signs in, by the panel's reader cookie, but never a guest by
 * their token), asked again after each newer read of the page, and as their vote answers.
 */
export function WidgetPostVote({ count, voted }: { count: number; voted: boolean }) {
  const { projectSlug, number, path, voter, portalSignedIn } = use(Post);
  const { known, pending, viewer, guest, identity, sentGuest, as, vote, setGuests } = voter!;
  const client = useTRPCClient();
  const link = usePortalHref();
  const asking = portalSignedIn || (!identity && !sentGuest) ? "" : `${identity}:${sentGuest}`;
  const askingNow = useRef(asking);
  const identityNow = useRef(identity);
  useEffect(() => {
    askingNow.current = asking;
    identityNow.current = identity;
  }, [asking, identity]);
  // The server's latest answer, for whom; each ask or vote one more, so an older ask's answer never undoes a newer.
  const [shown, setShown] = useState<{ for: string; count: number; voted: boolean } | null>(null);
  const latest = useRef(0);
  useEffect(() => {
    if (!asking) {
      return;
    }
    const ask = ++latest.current;
    client.widgetIdeas.list.query({ project: projectSlug, post: number }, as()).then(
      // This post's only (an older server, mid-deploy, would answer with the whole list).
      ({ ideas: [idea], guests: on, guest: been }) => {
        if (ask !== latest.current) {
          return;
        }
        // Whether they're a guest here already, by their token (the page's read knows only the portal's cookie's), as the
        // list does: known stays known once a vote or comment of theirs went through.
        setGuests((before) => (on ? (been || before === "known" ? "known" : "ask") : undefined));
        if (idea?.number === number) {
          setShown({ for: asking, count: idea.voteCount, voted: idea.voted });
        }
      },
      () => {},
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `asking` has who's asking (`as` their tokens); `count` and `voted` are the page's newer read.
  }, [client, projectSlug, number, asking, count, voted]);
  const now = shown?.for === asking ? shown : { count, voted };
  return (
    <VoteButton
      // A fresh box per person: one's vote in flight is never another's (a guest's token made by their vote is the same guest).
      key={identity ?? "nobody"}
      project={projectSlug}
      number={number}
      count={now.count}
      voted={now.voted}
      shape="compact"
      disabled={!known || pending}
      guest={guest}
      vote={
        portalSignedIn
          ? undefined
          : async (next, details) => {
              // Whose vote it is: a guest's token made by it leaves them the same guest (stored under it), but someone
              // else signed in or out meanwhile never sees it as theirs.
              const by = identity;
              const result = await vote(number, next, details);
              if ("error" in result) {
                return result;
              }
              if (identityNow.current === by) {
                latest.current++;
                setShown({ for: askingNow.current, count: result.votes, voted: next });
              }
              return {};
            }
      }
      signInHref={known && !viewer ? link(signInTo(path)) : undefined}
    />
  );
}

/**
 * The docked box's ref: its height as the scroller's bottom scroll padding, while it's there. One function for every render,
 * so React never detaches and attaches it again (which would reset the padding in between).
 */
function dock(element: HTMLDivElement) {
  const scroller = element.closest<HTMLElement>("[data-widget-scroll]");
  if (!scroller) {
    return;
  }
  const observer = new ResizeObserver(() => (scroller.style.scrollPaddingBottom = `${element.offsetHeight}px`));
  observer.observe(element);
  return () => {
    observer.disconnect();
    scroller.style.scrollPaddingBottom = "";
  };
}

/**
 * The post's comment box, docked under it: for the portal's signed-in reader, the person the customer's page signs in
 * (comments.create with their token), or a guest; anyone else writes too, and sending asks them to sign in on the portal (a
 * new tab), what they wrote kept for when they're back signed in (the portal reader's draft).
 */
export function WidgetPostComment() {
  const t = useTranslations("widget");
  const { projectSlug, number, postId, path, portalSignedIn, voter, uploads } = use(Post);
  const { signedIn, known, pending, signingOut, token, guest, widgetGuest, as, setGuests } = voter!;
  const client = useTRPCClient();
  const router = useRouter();
  const link = usePortalHref();
  // Signed out, they've tried to send: the way to sign in, under the box.
  const [asked, setAsked] = useState(false);
  const SIGNING_IN = { error: t("signingInRetry"), waiting: true };
  // As the widget's person (their token), or a guest (their guest's token, made on their first comment).
  const send = async (_prev: FormState, formData: FormData): Promise<FormState & { held?: boolean }> => {
    if (pending || signingOut) {
      return SIGNING_IN;
    }
    const guestNow = guest ? await widgetGuest() : null;
    if (guest && !guestNow) {
      return { error: t("couldntSend") };
    }
    const field = (name: string) => {
      const value = formData.get(name);
      return typeof value === "string" ? value : undefined;
    };
    const details = guest === "ask" ? guestDetailsOf(formData) : undefined;
    return client.comments.create.mutate({ project: projectSlug, number, content: field("content") || undefined, body: field("body"), ...(details && { guest: details }) }, as(guestNow)).then(
      (created) => {
        startTransition(() => {
          if (guest) {
            setGuests("known");
          }
          router.refresh();
        });
        // Held for the team's approval: the box says so, as the portal's.
        return { held: "held" in created && !!created.held };
      },
      (error: unknown) => ({ error: errorMessage(error) }),
    );
  };
  const box = portalSignedIn ? (
    <CommentForm docked postId={`${postId}:portal`} post={{ project: projectSlug, number }} signedIn uploads={uploads} />
  ) : signedIn ? (
    // Theirs: one person's draft is never another's box. What they wrote signed out, before the page signed them in, is
    // theirs to send now.
    <CommentForm docked key={signedIn.id} postId={`${postId}:${signedIn.id}`} draftFrom={`${postId}:portal`} waiting={!token} action={send} signedIn />
  ) : guest ? (
    <CommentForm docked key="guest" postId={`${postId}:guest`} action={send} signedIn guest={guest} />
  ) : (
    known &&
    !signingOut && (
      // Sending asks them to sign in, never sends (stopped before the form's own submit): what they wrote stays in the box,
      // kept in this tab as the portal reader's draft (their box once the panel is read again signed in, or once the page
      // signs them in: kept, waiting, while it does, and taken over by their own box).
      <div
        className="flex flex-col gap-2"
        onSubmitCapture={(event) => {
          // The comment's form only (its child), not the link dialog's inside it.
          if ((event.target as Element).parentElement !== event.currentTarget) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          setAsked(true);
        }}
      >
        <CommentForm docked key="signed-out" postId={`${postId}:portal`} signedIn waiting={pending} action={async () => ({})} />
        {/* Said as it shows (focus stays on the arrow): always there, only out of sight while empty. */}
        <div role="status" className="flex items-center gap-3 empty:sr-only">
          {asked && (
            <>
              <p className="min-w-0 flex-1 text-sm text-muted-foreground">{t("signInToComment")}</p>
              <a
                href={link(signInTo(path))}
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({ variant: "outline", size: "sm", className: "font-semibold portal:bg-card portal:hover:bg-card/70" })}
              >
                {t("signIn")}
              </a>
            </>
          )}
        </div>
      </div>
    )
  );
  // Docked at the bottom of what scrolls, over the comments, as the header is at its top (WidgetBar); what's scrolled to
  // (a focused Like or Reply) lands above it, however tall it is (a long draft, a guest's fields, the sign-in ask). At most
  // 60% of the panel's scroll area, scrolling itself past that, and under the header: on a short screen (a phone turned
  // sideways) a first-time guest's box with a long draft never covers Back or Close.
  return (
    box && (
      <div ref={dock} className="sticky -bottom-4 z-1 -mx-4 mt-auto -mb-4 flex max-h-[60%] shrink-0 flex-col gap-2 overflow-y-auto border-t bg-card px-3.5 py-2.5">
        {box}
      </div>
    )
  );
}
