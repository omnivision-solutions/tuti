import { type PostStatus, type PostVisibility, prisma } from "@tuti/db";
import type { Reach } from "@tuti/jobs";
import { z } from "zod";

import { ACTIVE_STATUSES, boardStatuses, parsePostFilters, TEAM_SORTS } from "@/lib/post-filters";

import { mediaUrls } from "../media-urls";
import { canActIn } from "../membership";
import { currentPostViewer } from "../portal-access";
import { boardNames } from "../portal-labels";
import { boardPosts, boardStatusCounts, boardsWithCounts, emailReach, recentlyShipped } from "../post-lists";
import { seesBoard } from "../post-visibility";
import { existingGuest, guestsOn } from "../guests";
import { getSession } from "../session";
import { type Context, defineOperation } from "./define";

/** The portal's Feedback (its boards' overview, and a board's page), for whoever may read the portal: each page's reads. */

/**
 * What the portal's Feedback and roadmap send a reader (signed in or not), piece by piece: only what their pages show,
 * shared by the reads that show it (this file's, the post's page and the roadmap). The pages' types come from the reads'
 * runs; these say, and under the tests check, that nothing else goes out (docs/plan.md, "After one way in", H2).
 */
export const POST_STATUSES = ["OPEN", "UNDER_REVIEW", "PLANNED", "IN_PROGRESS", "COMPLETED", "CLOSED"] as const satisfies readonly PostStatus[];
export const POST_VISIBILITIES = ["PUBLIC", "PRIVATE", "TEAM"] as const satisfies readonly PostVisibility[];
const REACH = ["emailed", "team", "optedOut", "turnedOff", "notReader", "unconfirmed", "noAddress"] as const satisfies readonly Reach["status"][];
/** A date, as JSON has it. */
export const date = z.iso.datetime();
/** Someone as the portal shows them: a name and a face, never an id or an address. */
export const person = z.object({ name: z.string(), image: z.string().nullable() });
/** A board as a portal page names it: its name in the page's language (and that language), and its own words for posting. */
export const portalBoard = z.object({ slug: z.string(), name: z.string(), lang: z.string().optional(), postButton: z.string().nullable() });
/** A board in Feedback's list of them: with its description and how many of its ideas the reader sees aren't done yet. */
const listedBoard = portalBoard.extend({ description: z.string().nullable(), _count: z.object({ posts: z.number() }) });
/** An idea as a line shows it (the overview's top ideas, a search's results): its title, status and votes, and whether the reader voted. */
const idea = z.object({ number: z.number(), title: z.string(), status: z.enum(POST_STATUSES), voteCount: z.number(), voted: z.boolean(), board: z.object({ slug: z.string() }) });
/** An idea as a board's list shows it: a line of it, who posted it and when, its comments' count. */
const card = idea.extend({
  body: z.string(),
  commentCount: z.number(),
  sample: z.boolean(),
  visibility: z.enum(POST_VISIBILITIES),
  createdAt: date,
  author: person,
  /** Waiting for the team's approval (heldAt): only its author and the team see it. */
  held: z.boolean(),
});
/** A shipped idea under the list, and when it shipped. */
const shippedIdea = z.object({ number: z.number(), title: z.string(), shippedAt: date, board: z.object({ slug: z.string() }) });
/** Where the reader stands for Get updates: signed in (their address, to confirm it), may vote, would the shipped email reach them. */
const readerFields = {
  you: z.object({ email: z.string() }).nullable(),
  voter: z.boolean(),
  reach: z.object({ status: z.enum(REACH) }).nullable(),
  /** Signed out where the project takes guests (server/guests.ts): they may vote and post as one. */
  guests: z.boolean(),
  /** They've been a guest here already: their name and email aren't asked for again. */
  guest: z.boolean(),
};

type ListedPost = Awaited<ReturnType<typeof boardPosts>>["posts"][number];
/** A board list's post as an idea's line: whether they voted, never who (the votes' ids). */
const asIdea = ({ number, title, status, voteCount, votes, board }: ListedPost) => ({ number, title, status, voteCount, voted: votes.length > 0, board });
const asCard = (post: ListedPost) => ({
  ...asIdea(post),
  body: post.body,
  commentCount: post.commentCount,
  sample: post.sample,
  visibility: post.visibility,
  createdAt: post.createdAt,
  author: post.author,
  held: !!post.heldAt,
});
type Listed = Awaited<ReturnType<typeof boardsWithCounts>>[number];
/** A board as Feedback lists it (boardsWithCounts): never its id or its translations. */
const asListed = ({ slug, name, lang, postButton, description, _count }: Listed) => ({ slug, name, lang, postButton, description, _count });

/** What a list's address asks for (`?q=`, `?status=`, `?sort=`, `?page=`), as its page reads it (parsePostFilters). */
const listInput = {
  q: z.string().max(255).optional(),
  status: z.string().max(40).optional(),
  sort: z.string().max(40).optional(),
  page: z.number().int().min(1).max(10_000).optional(),
};
type ListInput = { q?: string; status?: string; sort?: string; page?: number };
const asParams = ({ q, status, sort, page }: ListInput) => ({ q, status, sort, page: page === undefined ? undefined : String(page) });

/** How many open ideas each board's card shows on the overview, and how many shipped ones are listed under the cards. */
const TOP_IDEAS = 3;
const SHIPPED_SHOWN = 3;

/**
 * Who's reading: signed in or not, their address (Get updates' confirm link), and whether they may vote here (not
 * someone a project's single sign-on signed in elsewhere), with whether the shipped email would reach them (Get updates).
 */
async function reader({ projectId, actor }: Context, guestId: string | null) {
  const session = await getSession();
  // Not by their guest key: a first visit's page has none yet (proxy.ts sets the cookie as it answers), their first vote has.
  const guests = !session && actor.kind === "visitor" && (await guestsOn(projectId));
  const voter = session && (await canActIn(session.user.id, projectId)) ? session.user.id : null;
  const reach = voter ? await emailReach(projectId, voter) : undefined;
  return {
    you: session ? { email: session.user.email } : null,
    voter: !!voter,
    // Its status only: never the address or unsubscribe token an emailed one carries.
    reach: reach ? { status: reach.status } : null,
    guests,
    guest: !!guestId,
  };
}

/**
 * Who's reading, as a viewer of posts (currentPostViewer); signed out, the guest they've been here (server/guests.ts):
 * their own posts (held ones too) and votes are theirs. With that guest's id (never sent).
 */
async function viewing(context: Context) {
  const viewer = await currentPostViewer(context.projectId);
  const guestId = viewer.team || viewer.userId ? null : await existingGuest(context);
  return { viewer: guestId ? { team: false, userId: guestId } : viewer, guestId };
}

/** Boards' names and descriptions in the page's language where they're translated (docs/plan.md L14). */
async function names({ projectId, pageLanguage }: Context) {
  const { language } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { language: true } });
  return boardNames({ language: pageLanguage ?? language, defaultLanguage: language });
}

const project = (projectId: string) => prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } });

/**
 * Feedback: every board the reader sees, each with its top open ideas (Trending's order) and how many more, and what
 * shipped lately; `q`, a search of every board instead. One board or none: the page opens that board, or is a 404.
 */
export const getPortalFeedback = defineOperation({
  name: "feedback.portalOverview",
  title: "Read the portal's Feedback",
  summary: "The boards the reader sees, each with its top open ideas, what shipped lately, or a search of every board.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object(listInput),
  output: z.object({
    project: z.object({ slug: z.string() }),
    boards: z.array(listedBoard),
    results: z.object({ posts: z.array(idea), more: z.boolean() }).nullable(),
    tops: z.array(z.array(idea)),
    shipped: z.array(shippedIdea),
    ...readerFields,
  }),
  run: async (context, input) => {
    const { projectId } = context;
    const { viewer, guestId } = await viewing(context);
    const [boards, who, portal] = await Promise.all([boardsWithCounts(projectId, viewer), reader(context, guestId), project(projectId)]);
    const q = input.q?.trim().slice(0, 255) || undefined;
    const filters = parsePostFilters(asParams(input), TEAM_SORTS, "trending");
    const several = boards.length > 1;
    const [results, tops, shipped] = await Promise.all([
      // A search: every board's ideas they see, every status (as a board's search), Trending's order; only on the boards shown.
      several && q ? boardPosts({ projectId }, filters, viewer, { q, boardIds: boards.map((board) => board.id) }) : null,
      several && !q
        ? Promise.all(boards.map(async (board) => (await boardPosts({ projectId, slug: board.slug }, filters, viewer, { statuses: ACTIVE_STATUSES, take: TOP_IDEAS, boardIds: [board.id] })).posts))
        : [],
      several && !q ? recentlyShipped(boards.map((board) => board.id), viewer, SHIPPED_SHOWN) : [],
    ]);
    const slugOf = new Map(boards.map((board) => [board.id, board.slug]));
    return {
      project: portal,
      boards: boards.map(asListed),
      results: results && { posts: results.posts.map(asIdea), more: results.more },
      tops: tops.map((posts) => posts.map(asIdea)),
      shipped: shipped.map(({ number, title, shippedAt, boardId }) => ({ number, title, shippedAt, board: { slug: slugOf.get(boardId)! } })),
      ...who,
    };
  },
});

/**
 * A board's page: the board (its name and description in the page's language), its ideas for the address's sort, status
 * and search (Mine: what they posted or voted for, for someone who may vote), the latest shipped idea beside the default
 * list, the boards and each status's count. A board the reader doesn't see is none (`board` null), unless it moved: then
 * where it is now (`moved`), for whoever sees it there.
 */
export const getPortalBoard = defineOperation({
  name: "feedback.portalBoard",
  title: "Read a board's page",
  summary: "A board on the portal with its ideas as its address asks for them, for the board's page.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({ board: z.string().max(200), ...listInput }),
  output: z.object({
    project: z.object({ slug: z.string() }).nullable(),
    board: portalBoard.extend({ description: z.string().nullable(), titlePlaceholder: z.string().nullable(), detailsPlaceholder: z.string().nullable() }).nullable(),
    moved: z.string().nullable(),
    posts: z.array(card),
    more: z.boolean(),
    shipped: z.array(shippedIdea),
    boards: z.array(listedBoard),
    counts: z.partialRecord(z.enum(POST_STATUSES), z.number()),
    uploads: z.record(z.string(), z.string()).nullable(),
    tab: z.string().nullable(),
    ...readerFields,
  }),
  run: async (context, input) => {
    const { projectId } = context;
    const { viewer, guestId } = await viewing(context);
    const found = await prisma.board.findFirst({
      where: { projectId, slug: input.board },
      // What the page shows of it (and what decides who sees it): never its whole row.
      select: {
        id: true,
        slug: true,
        name: true,
        description: true,
        translations: true,
        postButton: true,
        titlePlaceholder: true,
        detailsPlaceholder: true,
        postVisibility: true,
        off: true,
        project: { select: { slug: true } },
      },
    });
    // A Team only board, or one turned off, is the team's: not on the portal for anyone else (post-visibility.ts).
    const board = found && seesBoard(viewer, found) ? found : null;
    const empty = { project: null, board: null, moved: null, posts: [], more: false, shipped: [], boards: [], counts: {}, you: null, voter: false, reach: null, guests: false, guest: false, uploads: null, tab: null };
    if (!board) {
      // An old address of a board that has since moved? Not to the team's own board, but for the team: its new address is the team's too.
      const moved = !found && (await prisma.boardRedirect.findFirst({ where: { projectId, slug: input.board }, select: { board: { select: { slug: true, postVisibility: true, off: true, projectId: true } } } }));
      return { ...empty, moved: moved && seesBoard(viewer, moved.board) ? moved.board.slug : null };
    }
    const [who, named] = await Promise.all([reader(context, guestId), names(context)]);
    const q = input.q?.trim().slice(0, 255) || undefined;
    // Mine (`?sort=mine`): what they posted or voted for, newest first; only for someone who may vote here.
    const mine = !!who.voter && input.sort === "mine";
    const params = asParams(input);
    const filters = parsePostFilters(params, TEAM_SORTS, mine ? "new" : "trending");
    // A search looks through every status (it's for one idea, shipped or not), unless the address asks for one; so does Mine.
    const statuses = (q || mine) && !input.status ? undefined : boardStatuses(params);
    const [{ posts, more }, shipped, boards, counts, uploads] = await Promise.all([
      boardPosts({ projectId, slug: board.slug }, filters, viewer, { statuses, q, mine }),
      // Beside the default list (however it's asked for), which leaves completed ideas out; not beside a search's results.
      !q && statuses && statuses.length > 1 ? recentlyShipped(board.id, viewer) : [],
      boardsWithCounts(projectId, viewer),
      boardStatusCounts(board.id, viewer),
      // For pictures in a new idea: where they're uploaded to (none where uploads aren't set up).
      mediaUrls(),
    ]);
    const { project: owner, slug, name, description, lang, postButton, titlePlaceholder, detailsPlaceholder } = named(board);
    return {
      ...empty,
      project: owner,
      board: { slug, name, description, lang, postButton, titlePlaceholder, detailsPlaceholder },
      posts: posts.map(asCard),
      more,
      shipped: shipped.map(({ number, title, shippedAt }) => ({ number, title, shippedAt, board: { slug } })),
      boards: boards.map(asListed),
      counts,
      uploads,
      tab: mine ? "mine" : filters.sort,
      ...who,
    };
  },
});
