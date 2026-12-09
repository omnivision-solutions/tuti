import { RichText } from "@tuti/content/react";
import { PinIcon } from "lucide-react";
import type { PostStatus } from "@tuti/db";
import type { MediaUrls } from "@tuti/content/media";
import type { Language } from "@tuti/shared/languages";
import { MESSAGES } from "@tuti/shared/messages";
import { createTranslator } from "next-intl";

import { type CommentAbility, CommentActions, CommentPinMenu, ReplyBox, ReplyThread } from "@/components/comment-actions";
import { HeldPostActions } from "@/components/held-post-actions";
import { PortalAvatar } from "@/components/portal-avatar";
import { HeldBadge } from "@/components/sample-badge";
import { PostStatusBadge, StatusDot, StatusIcon, StatusPill } from "@/components/post-status-badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { heldCommentName, timeAgo } from "@/lib/format";
import { type CommentSort, threads } from "@/lib/comment-threads";
import { cn } from "@/lib/utils";
import { displayDoc } from "@/lib/display-doc";

export type CommentView = {
  id: string;
  body: string;
  content: unknown;
  createdAt: Date;
  /** Its author's id: none where the page isn't told it (a portal's changelog entry: `team` says what it's for). */
  author: { id?: string; name: string; image: string | null };
  /** By the project's team, as the server worked it out (in place of `teamUserIds`). */
  team?: boolean;
  /** An internal note: only the team sees it (the team's view only ever has these). */
  internal?: boolean;
  /** Written with a portal's session (server/session.ts, signedInAsReader): not the team's, even if its author is on it. */
  asReader?: boolean;
  /** The top-level comment it replies to (replies are one level deep). */
  parentId?: string | null;
  /** How many like it, and whether the reader does. */
  likes?: number;
  liked?: boolean;
  /** The one the team pinned (posts.pinComment). */
  pinned?: boolean;
  /** Held for approval: the team's view marks it, with Approve and Reject where `pins` is given; the portal's, to its author. */
  held?: boolean;
};

/** A change of the post's status, in its activity; who made it and how many were emailed only in the team's view. */
export type StatusChangeView = { id: string; from: PostStatus; to: PostStatus; by?: string | null; emailed?: number; createdAt: Date };

/**
 * A post's activity: its comments, and with `events`, its status changes between them, in `sort`'s order; each comment's
 * replies under it, indented, oldest first. Comments by the project's team stand out: tinted, with a "Team" badge (on the portal, the accent's soft tint and rule).
 * `mediaUrls`: their images' links (server/media-urls.ts), read by the page. `ability`: Reply and Like under each comment
 * (never a note: only the team sees those). `editable`: what shows a comment's text, given it (a changelog entry's comments
 * add Edit and Delete there). The pinned comment comes first, labelled "Pinned", for everyone; `pins`: Pin or Unpin in each
 * top-level comment's ⋯ menu (the team's post page), and Approve and Reject on a held one.
 */
export function CommentList({
  comments,
  teamUserIds,
  events = [],
  mediaUrls,
  portal = false,
  sort = "oldest",
  language = "en",
  ability,
  editable,
  pins,
  lang,
  widget = false,
}: {
  comments: CommentView[];
  /** The comments' language, where the page around them is in another (teamLanguage). */
  lang?: string;
  editable?: (comment: CommentView, text: React.ReactNode) => React.ReactNode;
  pins?: { project: string; number: number };
  /** The team's ids, whose comments stand out (unless each comment says `team`). */
  teamUserIds?: Set<string>;
  events?: StatusChangeView[];
  mediaUrls?: MediaUrls | null;
  /** The portal's look: bigger text, neutral faces (the team's green), a status change as its pill with its icon. */
  portal?: boolean;
  sort?: CommentSort;
  ability?: CommentAbility;
  /** The portal page's language, for its words and times (the app's and the widget's are English). */
  language?: Language;
  /**
   * The widget's post (with `portal`): smaller, as its panel's type (comments 12.5px, names and times 12px, 24px faces),
   * the team's comment plain, its Team badge saying so.
   */
  widget?: boolean;
}) {
  const t = createTranslator({ locale: language, messages: MESSAGES[language], namespace: "feedback" });
  const pill = (status: PostStatus) => (portal ? <StatusPill status={status} /> : <PostStatusBadge status={status} />);
  const byTeam = (comment: CommentView) => (comment.team ?? (!!comment.author.id && !!teamUserIds?.has(comment.author.id))) && !comment.asReader;
  if (comments.length === 0 && events.length === 0) {
    return (
      <p className={cn("text-muted-foreground", widget ? "text-[0.8125rem]" : "text-sm")}>
        {t("noComments")}
      </p>
    );
  }
  const pinnedId = comments.find((comment) => comment.pinned)?.id ?? null;
  const items = threads<{ id: string; createdAt: Date; parentId?: string | null; comment?: CommentView; event?: StatusChangeView }>(
    [...comments.map((comment) => ({ id: comment.id, createdAt: comment.createdAt, parentId: comment.parentId, pinned: comment.pinned, comment })), ...events.map((event) => ({ id: event.id, createdAt: event.createdAt, event }))],
    sort,
  );

  const text = (comment: CommentView) => (
    <RichText lang={lang} doc={displayDoc(comment)} mediaUrls={mediaUrls} className={cn("rich-text break-words", widget ? "text-[0.78125rem] leading-[1.125rem]" : portal ? "text-[0.96875rem] leading-relaxed" : "text-sm")} />
  );
  const row = (comment: CommentView) => (
    <div
      data-comment={comment.id}
      className={cn(
        // Every one inset by a line's room, so the team's and a note's line down the left (and light tint) keep the
        // avatars in one column: the team's green, a note the highlight's.
        // The portal's: the faces on the page's edge; the team's on the accent's soft tint, inset by its 2px rule.
        widget ? "flex gap-2.5" : portal ? "flex gap-3.5 py-2" : "flex gap-3 border-l-[3px] border-transparent pl-3",
        widget
          ? undefined
          : comment.internal
          ? "rounded-r-lg border-highlight-foreground/60 bg-highlight/35 py-2.5 pr-3"
          : byTeam(comment) &&
              (portal
                ? "rounded-r-xl border-l-2 border-primary bg-soft py-3 pr-4 pl-3.5"
                : "rounded-r-lg border-primary/70 bg-primary/8 py-2.5 pr-3"),
      )}
    >
      {portal ? (
        <PortalAvatar person={comment.author} team={byTeam(comment)} className={widget ? "mt-px size-6 text-[0.75rem]" : "size-[2.125rem] text-[0.8125rem]"} />
      ) : (
        <Avatar className="size-8">
          {comment.author.image && <AvatarImage src={comment.author.image} alt="" />}
          <AvatarFallback>{comment.author.name.slice(0, 1).toUpperCase()}</AvatarFallback>
        </Avatar>
      )}
      <div className={cn("flex min-w-0 flex-1 flex-col", widget ? "gap-0.5" : "gap-1")}>
        <div className={cn("flex flex-wrap items-center", widget ? "gap-1.5 text-[0.75rem]" : "gap-2 text-sm")}>
          <span className={portal ? "font-semibold" : "font-medium"}>{comment.author.name}</span>
          {/* A note is always the team's: its own badge says enough. */}
          {byTeam(comment) && !comment.internal && (
            <Badge className={cn(widget ? "h-auto rounded-full border-transparent bg-soft px-1.5 py-0 text-[0.75rem] leading-4 text-soft-foreground" : portal && "rounded-full bg-card")}>{t("team")}</Badge>
          )}
          {comment.internal && <Badge variant="highlight">Internal note</Badge>}
          {comment.pinned && (
            <Badge variant="outline" className={cn(portal && "rounded-full")}>
              <PinIcon aria-hidden />
              {t("pinned")}
            </Badge>
          )}
          <time dateTime={comment.createdAt.toISOString()} className={cn("text-muted-foreground", widget ? "text-[0.75rem]" : portal ? "text-sm" : "text-xs")}>
            {timeAgo(comment.createdAt, undefined, language)}
          </time>
          {comment.held && (portal ? <HeldBadge /> : <Badge variant="outline">Awaiting approval</Badge>)}
          {pins && !comment.internal && !comment.parentId && !comment.held && (
            <CommentPinMenu project={pins.project} number={pins.number} commentId={comment.id} author={comment.author.name} current={pinnedId} />
          )}
        </div>
        {editable ? editable(comment, text(comment)) : text(comment)}
        {comment.held && pins && (
          <div className="mt-1">
            <HeldPostActions projectSlug={pins.project} number={pins.number} commentId={comment.id} title={heldCommentName(comment.body)} />
          </div>
        )}
        {ability && !comment.internal && !comment.held && <CommentActions ability={ability} commentId={comment.id} author={comment.author.name} likes={comment.likes ?? 0} liked={comment.liked ?? false} />}
      </div>
    </div>
  );

  return (
    <ol className={cn("flex flex-col", widget ? "gap-3" : portal ? "gap-4" : "gap-5")}>
      {items.map(({ item, replies }) =>
        item.event ? (
          // On the avatars' line: the dot centred under them, the words where a comment's start.
          <li
            key={item.event.id}
            className={cn("flex items-center gap-3 text-muted-foreground", portal ? "gap-3.5 py-1 text-sm" : "border-l-[3px] border-transparent pl-3 text-xs")}
          >
            <span className={cn("flex shrink-0 justify-center", portal ? "w-[2.125rem]" : "w-8")}>
              {portal ? <StatusIcon status={item.event.to} /> : <StatusDot status={item.event.to} />}
            </span>
            <span>
              {/* A sentence: who moved it where (its status's pill), how many were emailed, when. */}
              {item.event.by
                ? t.rich("movedBy", {
                    name: item.event.by,
                    who: (chunks) => <span className={cn("text-foreground", portal && "font-semibold")}>{chunks}</span>,
                    status: () => pill(item.event!.to),
                  })
                : t.rich("moved", { status: () => pill(item.event!.to) })}
              {!!item.event.emailed && ` · ${t("emailed", { count: item.event.emailed })}`}
              {" · "}
              <time dateTime={item.event.createdAt.toISOString()}>{timeAgo(item.event.createdAt, undefined, language)}</time>
            </span>
          </li>
        ) : (
          <li key={item.id} className="flex flex-col gap-2">
            <ReplyThread>
              {row(item.comment!)}
              {/* Under the comment, indented to its words (on phones less: room for theirs). */}
              {(replies.length > 0 || ability) && (
                <div className={cn("flex flex-col gap-2 empty:hidden", widget ? "pl-[2.125rem]" : portal ? "pl-6 sm:pl-12" : "pl-14")}>
                  {replies.length > 0 && (
                    <ol aria-label={t("repliesTo", { name: item.comment!.author.name })} className="flex flex-col gap-2">
                      {replies.map((reply) => (
                        <li key={reply.id}>
                          {row(reply.comment!)}
                        </li>
                      ))}
                    </ol>
                  )}
                  {ability && !item.comment!.internal && !item.comment!.held && <ReplyBox ability={ability} replyTo={item.id} />}
                </div>
              )}
            </ReplyThread>
          </li>
        ),
      )}
    </ol>
  );
}
