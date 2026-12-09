"use client";

import type { Doc } from "@tuti/content";
import type { MediaUrls } from "@tuti/content/media";
import { MessageCircleIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, startTransition, use, useEffect, useState } from "react";

import { ChangelogComment } from "@/components/changelog-comment";
import { CommentForm } from "@/components/comment-form";
import { usePortalHref } from "@/components/portal-base";
import type { EditorUploads } from "@/components/rich-editor";
import { buttonVariants } from "@/components/ui/button";
import { signInTo, useWidgetSignIn } from "@/components/widget-feedback";
import { errorMessage, useTRPCClient, widgetCall } from "@/components/trpc";
import type { FormState } from "@/server/form-state";
import { useTranslations } from "next-intl";

const NONE = new Set<string>();

/** A comment's text as the editor sends it. */
const commentText = (formData: FormData) => {
  const field = (name: string) => {
    const value = formData.get(name);
    return typeof value === "string" ? value : undefined;
  };
  return { content: field("content") || undefined, body: field("body") };
};

/**
 * What a save answers while the page trades a token: without one the server would act for the portal's session, which may
 * be someone else's. Nothing's sent; what's typed stays, to send once they're signed in.
 */

const Commenter = createContext<{
  projectSlug: string;
  /** The entry's slug (readers know it by it). */
  slug: string;
  token: string | null;
  person: string | null;
  /** The portal's signed-in reader, whose actions take no token. */
  portal?: boolean;
  mine: Set<string>;
  uploads?: EditorUploads;
  mediaUrls?: MediaUrls | null;
}>({ projectSlug: "", slug: "", token: null, person: null, mine: NONE });

/**
 * An entry's comments in the widget's panel (`children`: the list the page rendered, each comment's text in a
 * WidgetComment), with the box above them: for the portal's signed-in reader on its own site (whose own comments the page
 * knows, `portalMine`), else for whoever the customer's page signs in (Tuti.identify), whose own are asked for once their
 * token is in; signed out, the way to sign in on the portal, as Feedback's votes.
 */
export function WidgetComments({
  projectSlug,
  slug,
  portalSignedIn,
  portalMine,
  uploads,
  mediaUrls,
  children,
}: {
  projectSlug: string;
  /** The entry's slug: readers know it by it, and its portal page (where signing in comes back to) is at it. */
  slug: string;
  portalSignedIn: boolean;
  portalMine: string[];
  /** Images, for the portal's signed-in reader (uploads need its session). */
  uploads?: EditorUploads;
  /** The comments' images' signed URLs, for their editors without uploads. */
  mediaUrls?: MediaUrls | null;
  children: React.ReactNode;
}) {
  const t = useTranslations("widget");
  // Shown in the box while the page is still signing them in.
  const SIGNING_IN = { error: t("signingInRetry"), waiting: true };
  const { signedIn, known, pending, signingOut } = useWidgetSignIn(projectSlug, !portalSignedIn);
  const link = usePortalHref();
  // While the page switches people or signs them out, nobody: never the last person's token.
  const token = pending || signingOut ? null : (signedIn?.token ?? null);
  // Who's here: the same person while the page trades a token (each trade makes a new one, for them or someone else), so
  // their box, an open edit or Delete's dialog stay, waiting (no token: nothing's sent, see SIGNING_IN). Signing out, they're
  // leaving: nobody's box, and their open edits close.
  const person = portalSignedIn ? "portal" : signingOut ? null : (signedIn?.id ?? null);
  // Whose own comments these are; anyone else's are none until theirs are read, never the last person's.
  const [mine, setMine] = useState<{ for: string | null; ids: Set<string> }>({ for: null, ids: NONE });
  const read = !portalSignedIn && !!person && mine.for === person;
  const own = portalSignedIn ? new Set(portalMine) : read ? mine.ids : NONE;
  const client = useTRPCClient();
  const router = useRouter();

  useEffect(() => {
    if (!token || !person) {
      return;
    }
    let current = true;
    client.changelogComments.mine.query({ project: projectSlug, slug }, widgetCall(token)).then(
      (result) => current && setMine({ for: person, ids: new Set(result.ids) }),
      // Unread, none are theirs to edit: they can still comment.
      () => current && setMine({ for: person, ids: NONE }),
    );
    return () => {
      current = false;
    };
  }, [client, projectSlug, token, person, slug]);

  const box = portalSignedIn ? (
    <CommentForm postId={`entry:${projectSlug}:${slug}:portal`} entry={{ project: projectSlug, slug }} signedIn uploads={uploads} />
  ) : read ? (
    <CommentForm
      // Theirs: one person's draft is never another's box.
      key={person}
      postId={`entry:${projectSlug}:${slug}:${person}`}
      waiting={!token}
      action={async (_prev, formData) => {
        if (!token) {
          return SIGNING_IN;
        }
        return client.changelogComments.create.mutate({ project: projectSlug, slug, ...commentText(formData) }, widgetCall(token)).then(
          ({ id }) => {
            // Theirs from now on, and the panel's list again, committed together. Only while they're still who's here: a
            // comment saved after the page switched people is nobody else's.
            startTransition(() => {
              setMine((m) => (m.for !== person ? m : { for: person, ids: new Set([...m.ids, id]) }));
              router.refresh();
            });
            return {};
          },
          (error: unknown) => ({ error: errorMessage(error) }),
        );
      }}
      signedIn
    />
  ) : (
    known &&
    !pending &&
    !signingOut &&
    !signedIn && (
      <div className="flex items-center gap-3 rounded-xl bg-muted p-4">
        <MessageCircleIcon aria-hidden className="size-[1.125rem] shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">{t("signInToComment")}</p>
        <a
          href={link(signInTo(`/changelog/${slug}`))}
          target="_blank"
          rel="noreferrer"
          className={buttonVariants({ variant: "outline", className: "font-semibold portal:bg-card portal:hover:bg-card/70" })}
        >
          {t("signIn")}
        </a>
      </div>
    )
  );

  return (
    <Commenter value={{ projectSlug, slug, token, person, portal: portalSignedIn, mine: own, uploads, mediaUrls }}>
      {read && !token && <p className="text-sm text-muted-foreground">{t("signingIn")}</p>}
      {box}
      {children}
    </Commenter>
  );
}

/** A comment's text in the widget, with Edit and Delete when it's its person's own (WidgetComments). */
export function WidgetComment({ commentId, author, doc, children }: { commentId: string; author: string; doc: Doc; children: React.ReactNode }) {
  const t = useTranslations("widget");
  const SIGNING_IN = { error: t("signingInRetry"), waiting: true };
  const { projectSlug, slug, token, person, portal, mine, uploads, mediaUrls } = use(Commenter);
  // Someone the page signs in acts only with their token: never the portal session's fallback (SIGNING_IN).
  const signingIn = !portal && !token;
  const theirs = mine.has(commentId);
  const client = useTRPCClient();
  const router = useRouter();
  // As the widget's person (their token), or the portal's signed-in reader (its cookie); the panel's list again once done.
  const edit = async (formData: FormData): Promise<FormState> =>
    client.changelogComments.update.mutate({ project: projectSlug, slug, id: commentId, ...commentText(formData) }, widgetCall(token)).then(
      () => (router.refresh(), {}),
      (error: unknown) => ({ error: errorMessage(error) }),
    );
  const remove = async (): Promise<FormState> =>
    client.changelogComments.delete.mutate({ project: projectSlug, slug, id: commentId }, widgetCall(token)).then(
      () => (startTransition(() => router.refresh()), {}),
      (error: unknown) => ({ error: errorMessage(error) }),
    );
  return (
    <ChangelogComment
      // Remounted per person (not per token: the same person's fresh one keeps their edit open): one's edit or delete left
      // open is never another's.
      key={person ?? "nobody"}
      projectSlug={projectSlug}
      entry={{ slug }}
      commentId={commentId}
      author={author}
      doc={doc}
      canEdit={theirs}
      canDelete={theirs}
      uploads={uploads}
      mediaUrls={mediaUrls}
      onEdit={async (_prev, formData) => (signingIn ? SIGNING_IN : edit(formData))}
      onDelete={async () => (signingIn ? SIGNING_IN : remove())}
    >
      {children}
    </ChangelogComment>
  );
}
