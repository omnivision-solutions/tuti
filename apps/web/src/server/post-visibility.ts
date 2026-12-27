import { type PostVisibility, Prisma, prisma } from "@tuti/db";

import type { Actor } from "./operations/define";
import { onTeam } from "./session";

/**
 * Private posts (PostVisibility in the schema): who sees a post besides the team. Public: everyone who may read the
 * portal; Private: its author; Team only: nobody. Its comments, votes and voters go with it: whoever can't see the post
 * sees none of them, and isn't emailed about it (postAudience). Every reader of posts outside the team's app narrows
 * by these; the team (and API keys, which act for it) sees every post. A board turned off (Board.off) makes every post
 * on it the team's only, whatever its own visibility. A post or comment held for approval (heldAt) is seen only by its
 * author and the team, and never counted (PUBLISHED).
 *
 * Not a "use server" module: its exports must never be callable from browsers.
 */

/** Who's looking: the project's team (every post), or someone else (`userId`; null signed out). */
export type PostViewer = { team: boolean; userId: string | null };

/** The team, or an API key: every post. */
export const TEAM_VIEWER: PostViewer = { team: true, userId: null };

/** Signed out (search engines, the sitemap, RSS): public posts only. */
export const SIGNED_OUT_VIEWER: PostViewer = { team: false, userId: null };

/** Visibilities as the API and forms spell them. */
export const VISIBILITIES = ["public", "private", "team"] as const;
export type Visibility = (typeof VISIBILITIES)[number];
export const toApiVisibility = (visibility: PostVisibility) => visibility.toLowerCase() as Visibility;
export const fromApiVisibility = (visibility: Visibility) => visibility.toUpperCase() as PostVisibility;

/** The posts `viewer` may see, for a Prisma `where` (use it under `AND` where the query has an `OR` of its own). */
export function visiblePosts(viewer: PostViewer): Prisma.PostWhereInput {
  if (viewer.team) {
    return {};
  }
  // Only an OR, as callers spread it beside their own `board`: never a key of theirs. A held post (heldAt) is its author's.
  const on = { board: { off: false } };
  return {
    OR: [
      { visibility: "PUBLIC", heldAt: null, ...on },
      ...(viewer.userId ? [{ visibility: { in: ["PUBLIC" as const, "PRIVATE" as const] }, authorId: viewer.userId, ...on }] : []),
    ],
  };
}

/** visiblePosts in SQL, for a post aliased `p`. */
export function visiblePostsSql(viewer: PostViewer): Prisma.Sql {
  if (viewer.team) {
    return Prisma.sql`TRUE`;
  }
  const seen = viewer.userId
    ? Prisma.sql`((p.visibility = 'PUBLIC' AND p."heldAt" IS NULL) OR (p.visibility IN ('PUBLIC', 'PRIVATE') AND p."authorId" = ${viewer.userId}))`
    : Prisma.sql`(p.visibility = 'PUBLIC' AND p."heldAt" IS NULL)`;
  // Asked as "on a board that's on", never "on none that's off": for that, where a server's posts are on few boards, Postgres expects
  // no post to be left, and plans the rest of the query for one (Trending went through the week's votes again for each post).
  return Prisma.sql`(${seen} AND EXISTS (SELECT 1 FROM board on_board WHERE on_board.id = p."boardId" AND NOT on_board.off))`;
}

/** Whether `viewer` may see this post (visiblePosts's rule, for one already read). */
export function canSeePost(viewer: PostViewer, post: { visibility: PostVisibility; authorId: string; heldAt: Date | null; board: { off: boolean } }): boolean {
  const author = !!viewer.userId && post.authorId === viewer.userId;
  return viewer.team || (!post.board.off && ((post.visibility === "PUBLIC" && (!post.heldAt || author)) || (post.visibility === "PRIVATE" && author)));
}

/**
 * The comments `viewer` sees on a post they may see: a held one (heldAt) only its author and the team (for a Prisma `where`;
 * only an OR, so under `AND` where the query has one of its own).
 */
export function visibleComments(viewer: PostViewer): Prisma.CommentWhereInput {
  return viewer.team ? {} : { OR: [{ heldAt: null }, ...(viewer.userId ? [{ authorId: viewer.userId }] : [])] };
}

/** Posts and comments that count (every count, email and webhook): not held for approval. */
export const PUBLISHED = { heldAt: null } as const;

/** The boards `viewer` sees on the portal: a Team only board, or one turned off, is the team's (only the team posts there). */
export function shownBoards(viewer: PostViewer): Prisma.BoardWhereInput {
  return viewer.team ? {} : { postVisibility: { not: "TEAM" }, off: false };
}

/** shownBoards's rule, for a board already read. */
export function seesBoard(viewer: PostViewer, board: { postVisibility: PostVisibility; off: boolean }): boolean {
  return viewer.team || (board.postVisibility !== "TEAM" && !board.off);
}

/** The boards the portal lists (its menus, sitemap, llms.txt, the first board, the widget's): never a Team only one or one turned off. */
export const PORTAL_BOARDS = shownBoards(SIGNED_OUT_VIEWER);

/** Someone (null: signed out) as a viewer of the project's posts: the team if they're on it (onTeam: never with a portal's session). */
export async function postViewer(projectId: string, userId: string | null | undefined, asReader = false): Promise<PostViewer> {
  if (!userId) {
    return SIGNED_OUT_VIEWER;
  }
  // `asReader`: never the team (the widget's person: Actor's viaWidget).
  return { team: !asReader && (await onTeam(projectId, userId)), userId };
}

/**
 * An operation's caller as a viewer: API keys act for the team; a visitor views as people signed out do, or as the guest
 * they've been here (server/guests.ts: their own posts, held ones too); the widget's person as a reader.
 */
export async function actorPostViewer(actor: Actor, projectId: string): Promise<PostViewer> {
  if (actor.kind === "visitor") {
    return guestViewer(projectId, actor.guest);
  }
  return actor.kind === "apiKey" ? TEAM_VIEWER : postViewer(projectId, actor.userId, !!actor.viaWidget);
}

/** Someone signed out as a viewer: the guest whose key (server/guests.ts) is `guestKey` in the project, if they've been one; else signed out. */
export async function guestViewer(projectId: string, guestKey: string | undefined): Promise<PostViewer> {
  const guest = guestKey ? await prisma.user.findUnique({ where: { guestProjectId_guestKey: { guestProjectId: projectId, guestKey } }, select: { id: true } }) : null;
  return guest ? { team: false, userId: guest.id } : SIGNED_OUT_VIEWER;
}
