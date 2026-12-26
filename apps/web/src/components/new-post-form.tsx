"use client";

import type { MediaUrls } from "@tuti/content";
import { LightbulbIcon } from "lucide-react";
import Link from "@/components/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { startTransition, useActionState, useEffect, useEffectEvent, useRef, useState } from "react";
import { toast } from "sonner";

import { keepingFields } from "@/lib/forms";
import { BARE_TITLE } from "@/components/article-editor-layout";
import { RichEditorOnDemand } from "@/components/rich-editor-on-demand";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldError, FieldGroup } from "@/components/ui/field";
import { boardPath, postPath } from "@/lib/post-urls";
import type { FormState } from "@/server/form-state";
import type { SimilarPost } from "@/server/operations/similar-posts";
import { usePortalHere, usePortalHref } from "@/components/portal-base";
import { errorMessage, useTRPCClient, widgetCall } from "@/components/trpc";
import { Card } from "@/components/ui/card";
import { ScreenshotAttach, type Shot } from "@/components/screenshot-attach";
import { uploadImage } from "@/lib/upload-image";
import { GuestFields, guestDetailsOf } from "@/components/guest-details";

const SUGGEST_DELAY_MS = 300;

/**
 * The posts like `title` (posts.similar), as the widget's person where it has one (widgetCall), else its guest (their
 * visitor token), else whoever's reading the portal. None when the call fails or is refused (a title too long to search, a reader no longer let in), as before.
 */
const similarTo = (client: ReturnType<typeof useTRPCClient>, project: string, title: string, widgetToken: string | null | undefined, guestToken: string | null): Promise<SimilarPost[]> =>
  client.posts.similar.mutate({ project, title }, widgetCall(widgetToken, guestToken)).then(
    ({ posts }) => posts,
    () => [],
  );

type Placeholders = { titlePlaceholder?: string; detailsPlaceholder?: string };

/**
 * "Share an idea" at the top of a board, for everyone: the title first, the details once it's
 * clicked or typed in. Signed out, the similar ideas show as they type, and "Sign in to post"
 * brings them back to the board with the title they typed.
 */
export function ShareIdeaBox({ signedIn, ...form }: { signedIn: boolean } & Omit<React.ComponentProps<typeof NewPostForm>, "collapsible" | "signedOut">) {
  return (
    <Card role="region" aria-labelledby="share-idea" className="gap-2 px-5">
      {/* What the box is for, then the box: its title first, the details once it's opened. */}
      <h2 id="share-idea" className="flex items-center gap-2 font-semibold">
        <LightbulbIcon aria-hidden className="size-4 text-soft-foreground" />
        {useTranslations("feedback")("shareIdea")}
      </h2>
      <NewPostForm {...form} collapsible signedOut={!signedIn} />
    </Card>
  );
}

/** A post's title and details, with the similar posts already there as the title is typed. */
export function NewPostForm({
  projectSlug,
  boardSlug,
  mediaUrls,
  linkTarget,
  defaultTitle,
  titlePlaceholder,
  detailsPlaceholder,
  postButton,
  collapsible = false,
  signedOut = false,
  onPosted,
  similarVote,
  widgetToken,
  onSimilar,
  screenshots = false,
  guest,
  widgetGuest,
  widgetGuestToken,
  boxed = false,
  footStart,
}: Placeholders & {
  projectSlug: string;
  boardSlug: string;
  /** Where uploaded images are served from; null when uploads are off. */
  mediaUrls: MediaUrls | null;
  /** "_blank" in the widget: suggested posts open on the portal, not in the panel, and so does signing in (coming back to the board). */
  linkTarget?: "_blank";
  /** A title to start the first post with (the question from the docs' "Post feedback"). */
  defaultTitle?: string;
  /** The submit button's words (the board's own). */
  postButton?: string;
  /** Just the title until it's clicked or typed in (a board's box). */
  collapsible?: boolean;
  /** No details or posting: "Sign in to post" instead, coming back with the title (the widget's, `boxed`: the same words, its button in its row). */
  signedOut?: boolean;
  /** After each post. */
  onPosted?: () => void;
  /** A vote button for each similar post, in place of its count (the widget's). */
  similarVote?: (post: SimilarPost) => React.ReactNode;
  /** Who the widget's signed in (its token): they post as themselves, and whether they voted for the similar posts says so. */
  widgetToken?: string | null;
  /** Each answer of similar posts (the widget keeps their votes with its lists'). */
  /** `sent`: when its search was sent (performance.now()), for a caller that keeps the newest of overlapping answers. */
  onSimilar?: (posts: SimilarPost[], sent: number) => void;
  /** "Attach a screenshot" (the widget's, where uploads are set up): uploaded as the widget's person, at the end of the post. */
  screenshots?: boolean;
  /**
   * Signed out on a portal that takes guests (server/guests.ts): posted as a guest. `ask`: their first time here, so with
   * their name and email (both optional); `known`: as the guest they are.
   */
  guest?: "ask" | "known";
  /** In the widget, as a guest: their visitor token (server/guests.ts), made on first use; posted and uploaded with it. */
  widgetGuest?: () => Promise<string | null>;
  /** That token, once they have one: similar posts say whether the guest voted for them. */
  widgetGuestToken?: string | null;
  /**
   * The widget panel's: the title on one line over the details, which fill the panel, its button in a row at the bottom.
   * Signed out, the title and that row, its button "Sign in to post" (a new tab, back to the board with the title).
   */
  boxed?: boolean;
  /** At the start of that row (the widget's boards). */
  footStart?: React.ReactNode;
}) {
  const at = usePortalHref();
  // In the page's language: signing in comes back to it.
  const path = usePortalHere();
  const t = useTranslations("feedback");
  const router = useRouter();
  const client = useTRPCClient();
  const searchParams = useSearchParams();
  const [expanded, setExpanded] = useState(!collapsible || !!defaultTitle);
  const formRef = useRef<HTMLFormElement>(null);
  // Bumped after each post, to start the next one with an empty editor.
  const [submitted, setSubmitted] = useState(0);
  const [similar, setSimilar] = useState<SimilarPost[]>([]);
  const [shot, setShot] = useState<Shot | null>(null);
  const [editingShot, setEditingShot] = useState(false);
  // The shot's upload, kept for a retry after a post that didn't go (one upload per screenshot, within the hourly limit).
  const uploadedShot = useRef<{ shot: Shot; mediaId: string } | null>(null);
  // Each preview's address goes once it's replaced or removed (kept while the form is, whatever it shows meanwhile).
  useEffect(() => () => void (shot && URL.revokeObjectURL(shot.url)), [shot]);
  const widget = useTranslations("widget");
  const latestQuery = useRef(0);
  // The title last looked for (prefilled, or typed).
  const searched = useRef(defaultTitle ?? "");
  const guestToken = widgetToken ? null : (widgetGuestToken ?? null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Back to this page after signing in, its filters kept and the title in the box (read when it's sent,
  // so one typed before the page's script ran counts too; without the script, sign-in adds it). From
  // the widget, to the board on the portal, in a new tab: the panel's own sign-in is the customer's page's.
  const withoutTitle = new URLSearchParams(searchParams);
  withoutTitle.delete("title");
  const returnTo = linkTarget ? boardPath({ slug: boardSlug }) : withoutTitle.size ? `${path}?${withoutTitle}` : path;
  const signInFor = (title: string) => {
    const back = new URLSearchParams(withoutTitle);
    if (title) {
      back.set("title", title);
    }
    return at(`/sign-in?${new URLSearchParams({ next: back.size ? `${path}?${back}` : path })}`);
  };

  // Posted through /api/trpc (posts.create): as the widget's person where the panel has their token, else whoever's
  // signed in here (the page's cookie).
  const [state, action, pending] = useActionState<FormState, FormData>(async (_prev, formData) => {
    // Enter in the title while a screenshot's being taken or marked up: it waits (Submit post says so, disabled).
    if (editingShot) {
      return _prev;
    }
    const value = (name: string) => {
      const field = formData.get(name);
      return typeof field === "string" ? field : undefined;
    };
    // As the widget's guest (their guest token), else its person's token or the page's session. No token (it couldn't be
    // made): not sent, rather than as whoever the panel's cookie is.
    const guestNow = guest && widgetGuest && !widgetToken ? await widgetGuest() : undefined;
    if (guestNow === null) {
      return { error: widget("couldntSend") };
    }
    const as = widgetCall(widgetToken, guestNow);
    let content = value("content") || undefined;
    if (shot) {
      const file = new File([shot.blob], `screenshot.${shot.blob.type.split("/")[1]}`, { type: shot.blob.type });
      const uploaded =
        uploadedShot.current?.shot === shot
          ? uploadedShot.current
          : await uploadImage(client, projectSlug, file, as).catch(() => ({ error: "", reason: "failed" as const }));
      if ("error" in uploaded) {
        // The server's refusal (a limit) in its words; anything else, ours.
        return { error: uploaded.reason ? widget("couldntUpload") : uploaded.error };
      }
      uploadedShot.current = { shot, mediaId: uploaded.mediaId };
      // At the end of the post: after its details, or the post's only content.
      const doc = content ? (JSON.parse(content) as { type: string; content?: unknown[] }) : { type: "doc", content: [] };
      doc.content = [...(doc.content ?? []), { type: "image", attrs: { mediaId: uploaded.mediaId, alt: widget("screenshot") } }];
      content = JSON.stringify(doc);
    }
    const result: FormState & { held?: boolean } = await client.posts.create
      .mutate(
        { project: projectSlug, board: boardSlug, title: value("title") ?? "", content, body: value("body"), ...(guest && { guest: guestDetailsOf(formData) }) },
        as,
      )
      .then(
        ({ held }) => ({ held }),
        (error: unknown) => ({ error: errorMessage(error) }),
      );
    if (!result.error) {
      searched.current = "";
      latestQuery.current++;
      toast.success(t(result.held ? "postHeld" : "feedbackPosted"));
      // The board again with the post on it, and the form emptied, in one commit (never an empty box before the post shows).
      startTransition(() => {
        setSubmitted((n) => n + 1);
        setSimilar([]);
        setShot(null);
        onPosted?.();
        router.refresh();
      });
    }
    return result;
  }, {});

  useEffect(() => () => clearTimeout(timer.current), []);
  // Emptied once a post's commit lands (with the refresh that shows it), not before.
  useEffect(() => {
    if (submitted > 0) {
      formRef.current?.reset();
    }
  }, [submitted]);

  const [initialTitle] = useState(defaultTitle);
  const found = useEffectEvent((posts: SimilarPost[], sent: number) => {
    setSimilar(posts);
    onSimilar?.(posts, sent);
  });

  // A prefilled title gets its similar posts too; and the one in the box, again, for whoever the widget
  // signs in (whether they voted for each); replies for before are ignored.
  useEffect(() => {
    const title = searched.current;
    if (title.trim().length < 3) {
      return;
    }
    clearTimeout(timer.current);
    const query = ++latestQuery.current;
    const sent = performance.now();
    void similarTo(client, projectSlug, title, widgetToken, guestToken).then((posts) => {
      if (query === latestQuery.current) {
        found(posts, sent);
      }
    });
  }, [client, projectSlug, widgetToken, guestToken]);

  // Look for similar posts once typing pauses; ignore replies to older queries.
  const suggest = (title: string) => {
    clearTimeout(timer.current);
    searched.current = title;
    const query = ++latestQuery.current;
    if (title.trim().length < 3) {
      setSimilar([]);
      return;
    }
    timer.current = setTimeout(async () => {
      const sent = performance.now();
      const posts = await similarTo(client, projectSlug, title, widgetToken, guestToken);
      if (query === latestQuery.current) {
        setSimilar(posts);
        onSimilar?.(posts, sent);
      }
    }, SUGGEST_DELAY_MS);
  };

  // A board's box before it's opened (and always signed out): the title and its button on one line.
  const oneLine = collapsible && (signedOut || !expanded);
  // Ideas like the one typed. Opened, under the title; on one line, after its button (in the page's order too, so the
  // keyboard goes from the title to the button).
  const similarList = similar.length > 0 && (
    <div className={cn("flex flex-col gap-1 rounded-lg border bg-muted/50 p-3", oneLine && "basis-full")} role="status">
      <p className="text-sm font-medium">
        {t("alreadyPosted")}
      </p>
      <ul className="flex flex-col">
        {similar.map((post) => (
          <li key={post.id} className="flex items-center gap-2">
            {similarVote?.(post)}
            <Link
              href={at(postPath({ ...post, board: { slug: post.boardSlug } }))}
              target={linkTarget}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-muted"
            >
              {!similarVote && (
                <span className="w-12 shrink-0 text-xs text-muted-foreground tabular-nums">
                  {t("votes", { count: post.voteCount })}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate">{post.title}</span>
              <span lang={post.boardLang} className="shrink-0 text-xs text-muted-foreground">
                {post.boardName}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <form
      ref={formRef}
      data-expanded={collapsible && !oneLine ? true : undefined}
      className={cn(boxed && "flex flex-1 flex-col")}
      // Signed out, sending it (Enter, or "Sign in to post") signs in rather than posting; before the page's
      // script runs, as a plain GET to sign-in, which brings the title back to this board.
      {...(signedOut
        ? {
            action: at("/sign-in"),
            method: "get",
            target: linkTarget,
            onSubmit: (event: React.FormEvent<HTMLFormElement>) => {
              const title = String(new FormData(event.currentTarget).get("title") ?? "").trim();
              if (linkTarget && boxed) {
                // Its title only, as the GET would send without the details (sign-in brings back the title alone).
                event.preventDefault();
                window.open(at(`/sign-in?${new URLSearchParams({ next: returnTo, ...(title && { title }) })}`), linkTarget);
                return;
              }
              if (linkTarget) {
                return;
              }
              event.preventDefault();
              router.push(signInFor(title));
            },
          }
        : keepingFields(action))}
    >
      {signedOut ? (
        <input type="hidden" name="next" value={returnTo} />
      ) : (
        <>
        </>
      )}
      <FieldGroup className={cn(oneLine && "flex-row flex-wrap items-center gap-2", boxed && "flex-1 gap-3")}>
        {/* No boxes: a title and the details, as they're published. */}
        <Field data-invalid={state.error ? true : undefined} className={cn(oneLine && "w-auto min-w-0 flex-1 basis-24")}>
          {/* One element throughout (swapping it as the box opens would lose the focus and what's typed): the design
              system's field on one line; opened (and the widget's), a title with no box, set as it's published. */}
          <Input
            key={submitted}
            id="post-title"
            name="title"
            aria-label={t("titleField")}
            defaultValue={submitted === 0 ? initialTitle : undefined}
            placeholder={titlePlaceholder ?? t("titlePlaceholder")}
            required
            autoComplete="off"
            onFocus={() => setExpanded(true)}
            onChange={(e) => suggest(e.target.value)}
            aria-invalid={state.error ? true : undefined}
            className={
              oneLine
                ? "text-base md:text-base"
                : cn(
                    "h-auto rounded-none border-0 bg-transparent px-0 py-0 shadow-none focus-visible:ring-0 dark:bg-transparent",
                    BARE_TITLE,
                    boxed ? "text-base font-semibold md:text-base" : collapsible ? "text-lg md:text-lg" : "text-xl md:text-xl",
                  )
            }
          />
          {state.error && <FieldError>{state.error}</FieldError>}
        </Field>

        {!oneLine && similarList}

        {signedOut && !boxed ? (
          // Submits the form (its sign-in GET, or the push above), so a title typed before the script ran goes too;
          // an empty title may sign in as well.
          <Button type="submit" formNoValidate className={cn(!oneLine && "self-end")}>
            {t("signInToPost")}
          </Button>
        ) : (
          <>
            {/* Signed out, not in the widget either: sign-in brings back the title alone, so what's typed in it would be lost. */}
            {expanded && !signedOut && (
              <div
                // The widget's: the rest of the panel, a press anywhere in it writing.
                className={cn(boxed && "flex-1 cursor-text")}
                onPointerDown={
                  boxed
                    ? (event) => {
                        if (event.target === event.currentTarget) {
                          event.preventDefault();
                          event.currentTarget.querySelector<HTMLElement>("[contenteditable], textarea")?.focus();
                        }
                      }
                    : undefined
                }
              >
                <RichEditorOnDemand
                  key={submitted}
                  bare
                  profile="post"
                  // Written as the post's page shows it: the reading style, the widget's in the compact one (16px on a
                  // touch screen, where iOS zooms in on focus under it, as the comment box).
                  textClassName={boxed ? "compact-text break-words pointer-coarse:text-base" : "article-text gap-4 break-words text-reading"}
                  name="content"
                  label={t("details")}
                  placeholder={detailsPlaceholder ?? t("detailsPlaceholder")}
                  uploads={mediaUrls ? { projectSlug, mediaUrls } : undefined}
                />
              </div>
            )}
            {expanded && guest === "ask" && !signedOut && <GuestFields />}
            {expanded && screenshots && !signedOut && <ScreenshotAttach shot={shot} onShot={setShot} onEditing={setEditingShot} busy={pending} />}
            {boxed ? (
              // At the panel's bottom while the text is short (the details fill the rest); after the text once it's longer, never over it.
              <div className="mt-auto flex items-center gap-3 border-t pt-3">
                {footStart}
                <Button type="submit" size="sm" formNoValidate={signedOut} disabled={pending || editingShot} focusableWhenDisabled className="ml-auto font-semibold">
                  {signedOut ? t("signInToPost") : pending ? t("posting") : (postButton ?? t("submitPost"))}
                </Button>
              </div>
            ) : (
              <Button type="submit" disabled={pending || editingShot} focusableWhenDisabled className={cn(!oneLine && "self-end")}>
                {pending ? t("posting") : (postButton ?? t("submitPost"))}
              </Button>
            )}
          </>
        )}
        {oneLine && similarList}
      </FieldGroup>
    </form>
  );
}
