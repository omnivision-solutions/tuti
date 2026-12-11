import { PostStatus, prisma } from "@tuti/db";
import { SignJWT } from "jose";
import { cookies } from "next/headers";
import { z } from "zod";

import { appWidgetProject } from "@/lib/app-portal";

import { ACTIVE_STATUSES, MAX_SEARCH, POSTS_PER_PAGE, parsePostFilters, TEAM_SORTS, WIDGET_SORTS } from "@/lib/post-filters";
import { REACTIONS, type Reaction } from "@/lib/reactions";

import { WIDGET_READER_COOKIE } from "../auth/portal-readers";
import { verifySsoToken } from "../auth/sso";
import { newGuestToken } from "../auth/visitor-session";
import { widgetToken } from "../auth/widget-session";
import { guestKnown, guestsOn, handOverGuests } from "../guests";
import { entryAt } from "../changelog-queries";
import { canActIn } from "../membership";
import { boardPosts } from "../post-lists";
import { actorPostViewer, canSeePost, postViewer, seesBoard } from "../post-visibility";
import { ideaNews } from "../widget-home";
import { numberOrSlug } from "./changelog";
import { type Actor, actingUserId, defineOperation } from "./define";

/**
 * The widget's panel on customers' sites (server/auth/widget-session.ts for its tokens): signing the page's person in and
 * out, and what its Feedback, Home and What's new read for whoever's calling (the widget's person, by widgetCall's
 * token; else the portal's session, on the portal's own site).
 */

// Lets the panel's pages show a private portal to whoever the page signed in (see portal-access.ts).
// Partitioned: kept per embedding site, never shared across sites; gone when the browser closes or the token expires.
const readerCookie = { httpOnly: true, sameSite: "none", secure: true, partitioned: true, path: "/" } as const;

/** One of the widget's ideas: what its Feedback list shows, with whether the caller voted for it. */
const idea = z.object({
  id: z.string(),
  number: z.number().int(),
  title: z.string(),
  status: z.enum(["OPEN", "UNDER_REVIEW", "PLANNED", "IN_PROGRESS", "COMPLETED", "CLOSED"]),
  voteCount: z.number().int(),
  board: z.object({ slug: z.string() }),
  /** Its text's start, as one line under the title shows it. */
  body: z.string().optional(),
  commentCount: z.number().int().optional(),
  voted: z.boolean(),
  /** Held for the team's approval: only its author (and the team) sees it. */
  held: z.boolean(),
  /** Sample content (server/sample-content.ts): labelled Sample wherever it's shown. */
  sample: z.boolean().optional(),
  /** Only its author and the team see it (PRIVATE). */
  private: z.boolean().optional(),
  /** Who posted it (the list's row: their face and name). */
  author: z.object({ name: z.string(), image: z.string().nullable() }).optional(),
  /** When it was posted (ISO). */
  createdAt: z.string().optional(),
});
export type WidgetIdea = z.infer<typeof idea>;

const person = z.object({ id: z.string(), token: z.string(), name: z.string(), named: z.boolean(), email: z.string().nullable() });

/**
 * Trades an SSO token from the project's own app for a widget token, and says who signed in (`person`), or why not
 * (`refused`). On the portal the request came to (the panel's), whose reader cookie it sets: whoever the page signed in
 * before isn't who's here now unless this token says so.
 */
export const widgetSignIn = defineOperation({
  name: "widgetSession.signIn",
  title: "Sign in to the widget",
  summary: "Trade a single sign-on token from the project's app for a widget token, on the portal the request came to.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "public",
  input: z.object({ token: z.string().max(8192) }),
  output: z.object({ person: person.nullable(), refused: z.string().nullable() }),
  run: async ({ actor, projectId }, { token: ssoToken }) => {
    const jar = await cookies();
    jar.set(WIDGET_READER_COOKIE, "", { ...readerCookie, maxAge: 0 });
    const project = projectId ? await prisma.project.findUnique({ where: { id: projectId }, select: { id: true, ssoSecret: true } }) : null;
    if (!project?.ssoSecret) {
      return { person: null, refused: "Single sign-on isn't set up for this project" };
    }
    const verified = await verifySsoToken({ id: project.id, ssoSecret: project.ssoSecret }, ssoToken, "IDENTIFY");
    if ("error" in verified) {
      return { person: null, refused: "Couldn't sign you in" };
    }
    // Signed in from the browser a guest was in (its reader cookie, and the widget's guest or visitor token where it sent one):
    // what the guest did becomes theirs. Only that browser's: the cookie and the token are its own.
    if (actor.kind === "visitor") {
      for (const key of new Set([actor.guest, actor.cookieGuest, actor.visitorHash ?? undefined])) {
        await handOverGuests(key, verified.userId, { projectId: project.id });
      }
    }
    const user = await prisma.user.findUniqueOrThrow({ where: { id: verified.userId }, select: { name: true, ssoIdentity: { select: { email: true } } } });
    const token = widgetToken(project.id, verified.userId);
    jar.set(WIDGET_READER_COOKIE, token, readerCookie);
    // Their account's id (whose conversation the docs' assistant shows), and the email the customer's app gave, if any
    // (what "Ask a person" starts with). `named`: their app gave their name this time (Home greets them by it).
    return { person: { id: verified.userId, token, name: user.name, named: verified.named, email: user.ssoIdentity?.email ?? null }, refused: null };
  },
});

/** The page has nobody signed in now: the panel's pages stop showing a private portal to whoever was. */
export const widgetSignOut = defineOperation({
  name: "widgetSession.signOut",
  title: "Sign out of the widget",
  summary: "Forget who the page signed in to the widget, on the portal the request came to.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "public",
  input: z.object({}),
  output: z.object({}),
  run: async () => {
    (await cookies()).set(WIDGET_READER_COOKIE, "", { ...readerCookie, maxAge: 0 });
    return {};
  },
});

/**
 * A guest's key in the widget (server/guests.ts): a new guest token (never a visitor's in Messages), which the panel keeps in its own storage and sends
 * with what it does as a guest (a cookie in its frame is third-party, blocked or partitioned). None where the project
 * doesn't take guests. It's only who they'd be: nothing exists until they act, within the guests' limits.
 */
export const widgetGuest = defineOperation({
  name: "widgetSession.guest",
  title: "Start as a guest in the widget",
  summary: "A visitor token for someone acting as a guest in the widget, on the portal the request came to, where it takes guests.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "public",
  input: z.object({}),
  output: z.object({ token: z.string().nullable() }),
  run: async ({ projectId }) => ({ token: projectId && (await guestsOn(projectId)) ? newGuestToken(projectId) : null }),
});

type WidgetSort = (typeof WIDGET_SORTS)[number];

/**
 * The widget's ideas, across the project's boards (or `board`'s alone): those not done yet in `sort`'s order (Trending
 * unless asked), or `mine`, those its caller posted or voted for, every status, newest first; with `q`'s words only; with
 * whether they voted for each. A board they may not see has none. Someone who may not act in the project (a token outlives a reader's access to
 * a private portal) reads as nobody.
 */
export const listWidgetIdeas = defineOperation({
  name: "widgetIdeas.list",
  title: "List the widget's ideas",
  summary: "The project's trending ideas not done yet, or the caller's own and those they voted for, for the widget's Feedback.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({
    mine: z.boolean().default(false),
    board: z.string().max(200).optional(),
    sort: z.enum(WIDGET_SORTS).optional(),
    /** Words each idea has in its title or text (the portal board's search). */
    q: z.string().max(MAX_SEARCH).refine((text) => !text.includes("\0")).optional(),
    /** That status alone, in place of every one not done yet (Home's In progress); not with `mine`. */
    status: z.enum(PostStatus).optional(),
    /** Only the first this many, no pages (`more` false): Home's sections show three. At most a page's. */
    limit: z.number().int().min(1).max(POSTS_PER_PAGE).optional(),
    /** One post's number: that idea alone (any status), for the panel's post view, if they may see it (as its portal page). */
    post: z.number().int().min(1).max(2_147_483_647).optional(),
  }),
  output: z.object({
    ideas: z.array(idea),
    /** More ideas match than the list holds (its first page): a search says "50+". */
    more: z.boolean(),
    /** Signed out where the project takes guests (server/guests.ts): they may vote and post as one. */
    guests: z.boolean(),
    /** They've been a guest here already: their name and email aren't asked for again. */
    guest: z.boolean(),
  }),
  run: async (context, { mine, board, sort, q, status, limit, post }) => {
    const { actor, projectId } = context;
    // Not by their guest key: a first visit's panel has no token yet (widgetSession.guest makes it on their first action).
    const guests = actor.kind === "visitor" && !actor.staleWidget && (await guestsOn(projectId));
    // As the widget's guest token's guest only: the panel says it's the panel (WIDGET_PANEL), so never the cookie's.
    const { ideas, more } = post === undefined ? await ideasFor(actor, projectId, mine, board, sort, q, status, limit) : { ideas: await ideaFor(actor, projectId, post), more: false };
    return { ideas, more, guests, guest: guests && (await guestKnown(context)) };
  },
});

/**
 * Who's reading the widget's ideas and boards: the widget's person, a reader whatever their role (Actor's viaWidget); a
 * visitor as the guest they've been here, if any (by the widget's token: their own posts, held ones too, and their votes).
 * Someone who may not act in the project reads as nobody.
 */
export async function widgetViewer(actor: Actor, projectId: string) {
  if (actor.kind === "visitor") {
    return actorPostViewer(actor, projectId);
  }
  const userId = actor.kind === "user" && (await canActIn(actor.userId, projectId)) ? actor.userId : null;
  return postViewer(projectId, userId, actor.kind === "user" && !!actor.viaWidget);
}

/** One idea, as the list has it, where `actor` may see it (canSeePost: as its portal page, feedback.portalPost); merged, none. */
async function ideaFor(actor: Actor, projectId: string, number: number): Promise<WidgetIdea[]> {
  const viewer = await widgetViewer(actor, projectId);
  const post = await prisma.post.findFirst({
    where: { projectId, number, duplicateOfId: null },
    select: {
      id: true,
      number: true,
      title: true,
      status: true,
      voteCount: true,
      body: true,
      commentCount: true,
      visibility: true,
      authorId: true,
      heldAt: true,
      sample: true,
      createdAt: true,
      author: { select: { name: true, image: true } },
      board: { select: { slug: true, off: true } },
      votes: { where: { userId: viewer.userId ?? "" }, select: { userId: true } },
    },
  });
  if (!post || !canSeePost(viewer, post)) {
    return [];
  }
  return [
    {
      id: post.id,
      number: post.number,
      title: post.title,
      status: post.status,
      voteCount: post.voteCount,
      board: { slug: post.board.slug },
      body: post.body.slice(0, 200),
      commentCount: post.commentCount,
      voted: post.votes.length > 0,
      held: !!post.heldAt,
      sample: post.sample,
      private: post.visibility === "PRIVATE",
      author: post.author,
      createdAt: post.createdAt.toISOString(),
    },
  ];
}

async function ideasFor(actor: Actor, projectId: string, mine: boolean, boardSlug?: string, sort?: WidgetSort, q?: string, status?: PostStatus, limit?: number): Promise<{ ideas: WidgetIdea[]; more: boolean }> {
  const viewer = await widgetViewer(actor, projectId);
  if (mine && !viewer.userId) {
    return { ideas: [], more: false };
  }
  // One board: only one they may see (a Team only board, or one turned off, has none for them).
  const board = boardSlug ? await prisma.board.findFirst({ where: { projectId, slug: boardSlug }, select: { slug: true, postVisibility: true, off: true } }) : null;
  if (boardSlug && !(board && seesBoard(viewer, board))) {
    return { ideas: [], more: false };
  }
  const filters = parsePostFilters(mine ? {} : { sort }, TEAM_SORTS, mine ? "new" : "trending");
  const { posts, more } = await boardPosts({ projectId, slug: board?.slug }, filters, viewer, { statuses: mine ? undefined : status ? [status] : ACTIVE_STATUSES, q, mine, take: limit });
  const ideas = posts.map((post) => ({
    id: post.id,
    number: post.number,
    title: post.title,
    status: post.status,
    voteCount: post.voteCount,
    board: { slug: post.board.slug },
    // One line of it is all the list shows.
    body: post.body.slice(0, 200),
    commentCount: post.commentCount,
    voted: post.votes.length > 0,
    held: !!post.heldAt,
    sample: post.sample,
    private: post.visibility === "PRIVATE",
    author: post.author,
    createdAt: post.createdAt.toISOString(),
  }));
  return { ideas, more };
}

/**
 * The news of the caller's ideas (Home's "Your ideas"): posts they posted or voted on that moved to a roadmap status. For
 * whoever may read the portal, as widgetIdeas.list; someone who may not act in the project (a token outlives a reader's
 * access to a private portal) has none.
 */
export const getWidgetIdeaNews = defineOperation({
  name: "widgetIdeas.news",
  title: "Read the widget's idea news",
  summary: "The caller's ideas that moved to a roadmap status lately, for the widget's Home.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({}),
  output: z.object({ news: z.array(z.object({ title: z.string(), number: z.number(), status: z.string(), voteCount: z.number(), href: z.string(), at: z.string() })) }),
  run: async ({ actor, projectId }) => {
    const userId = actor.kind === "user" && (await canActIn(actor.userId, projectId)) ? actor.userId : null;
    return { news: userId ? await ideaNews(projectId, userId, undefined, true) : [] };
  },
});

/** The reactions the caller left on a published entry (What's new in the widget): none on one that isn't. */
export const myChangelogReactions = defineOperation({
  name: "changelog.myReactions",
  title: "Your reactions to an entry",
  summary: "The reactions the caller left on a published changelog entry.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "anyone",
  // By its slug, or a number that was its address (readers' ways: entryAt).
  input: z.object({ number: z.number().int().min(1).max(2_147_483_647).optional(), slug: z.string().max(100).optional() }).refine(numberOrSlug),
  output: z.object({ reactions: z.array(z.enum(REACTIONS)) }),
  run: async ({ actor, projectId }, { number, slug }) => {
    const reactions = await prisma.changelogReaction.findMany({
      where: { userId: actingUserId(actor), entry: { projectId, ...(entryAt(slug ?? String(number)) ?? { id: "" }), publishedAt: { not: null } } },
      select: { kind: true },
    });
    return { reactions: reactions.map((reaction) => reaction.kind.toLowerCase() as Reaction) };
  },
});

/**
 * A sign-in token for Tuti's own widget in the team app (ownPortal.widgetProject; components/app-widget.tsx), made as any
 * app signs its users in to its widget (docs/sso.md): signed with that project's SSO secret, the account's id as `sub`.
 * None while that project has SSO off: the widget is signed out. A POST: it hands out a credential.
 */
export const appWidgetToken = defineOperation({
  name: "appWidget.token",
  title: "Sign in to Tuti's widget",
  summary: "A short-lived sign-in token for Tuti's own widget in the team app, for the signed-in account.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "account",
  input: z.object({}),
  output: z.object({ token: z.string().nullable() }),
  run: async ({ actor }) => {
    const slug = appWidgetProject();
    const project = slug ? await prisma.project.findUnique({ where: { slug }, select: { ssoSecret: true } }) : null;
    if (!project?.ssoSecret) {
      return { token: null };
    }
    const user = await prisma.user.findUniqueOrThrow({ where: { id: actingUserId(actor) }, select: { id: true, name: true, email: true, emailVerified: true, image: true } });
    const token = await new SignJWT({
      name: user.name,
      // Only a verified address gets the project's emails.
      ...(user.emailVerified && { email: user.email }),
      ...(user.image?.startsWith("https://") && { avatar: user.image }),
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(user.id)
      .setJti(crypto.randomUUID())
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode(project.ssoSecret));
    return { token };
  },
});
