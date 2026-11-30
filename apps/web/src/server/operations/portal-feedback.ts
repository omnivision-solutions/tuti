import { prisma } from "@tuti/db";
import { z } from "zod";

import { ACTIVE_STATUSES, boardStatuses, parsePostFilters, TEAM_SORTS } from "@/lib/post-filters";

import { mediaUrls } from "../media-urls";
import { canActIn } from "../membership";
import { currentPostViewer } from "../portal-access";
import { boardNames } from "../portal-labels";
import { boardPosts, boardStatusCounts, boardsWithCounts, emailReach, recentlyShipped } from "../post-lists";
import { seesBoard } from "../post-visibility";
import { getSession } from "../session";
import { type Context, defineOperation } from "./define";

/** The portal's Feedback (its boards' overview, and a board's page), for whoever may read the portal: each page's reads. */

/** A page's own parts, by name, as it shows them: an internal read, in no spec and no MCP tool, so each is the page's type. */
const parts = (keys: string[]) => z.object(Object.fromEntries(keys.map((key) => [key, z.unknown()])));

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
 * Who's reading: signed in or not, their address (Get updates' confirm link), and their id where they may vote here (not
 * someone a project's single sign-on signed in elsewhere), with whether the shipped email would reach them (Get updates).
 */
async function reader({ projectId }: Context) {
  const session = await getSession();
  const voter = session && (await canActIn(session.user.id, projectId)) ? session.user.id : null;
  return {
    you: session ? { id: session.user.id, email: session.user.email } : null,
    voter,
    reach: voter ? ((await emailReach(projectId, voter)) ?? null) : null,
  };
}

/** Boards' names and descriptions in the page's language where they're translated (docs/plan.md L14). */
async function names({ projectId, pageLanguage }: Context) {
  const { language } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { language: true } });
  return boardNames({ language: pageLanguage ?? language, defaultLanguage: language });
}

/**
 * A board as the page shows it: its name and description in the page's language (boardNames), never its translations,
 * whose other languages (one not live yet, the team's unpublished draft) aren't the reader's.
 */
function shown<T extends { translations: unknown }>(board: T): Omit<T, "translations"> {
  const { translations, ...rest } = board;
  void translations;
  return rest;
}

const project = (projectId: string) => prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { id: true, name: true, slug: true, portalAccess: true } });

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
  output: parts(["project", "boards", "results", "tops", "shipped", "you", "voter", "reach"]),
  run: async (context, input) => {
    const { projectId } = context;
    const viewer = await currentPostViewer(projectId);
    const [boards, who, portal] = await Promise.all([boardsWithCounts(projectId, viewer), reader(context), project(projectId)]);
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
    return { project: portal, boards: boards.map(shown), results, tops, shipped, ...who };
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
  output: parts(["project", "board", "moved", "posts", "more", "shipped", "boards", "counts", "you", "voter", "reach", "uploads", "tab"]),
  run: async (context, input) => {
    const { projectId } = context;
    const viewer = await currentPostViewer(projectId);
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
        project: { select: { id: true, name: true, slug: true, portalAccess: true } },
      },
    });
    // A Team only board, or one turned off, is the team's: not on the portal for anyone else (post-visibility.ts).
    const board = found && seesBoard(viewer, found) ? found : null;
    const empty = { project: null, board: null, moved: null, posts: [], more: false, shipped: [], boards: [], counts: {}, you: null, voter: null, reach: null, uploads: null, tab: null };
    if (!board) {
      // An old address of a board that has since moved? Not to the team's own board, but for the team: its new address is the team's too.
      const moved = !found && (await prisma.boardRedirect.findFirst({ where: { projectId, slug: input.board }, select: { board: { select: { slug: true, postVisibility: true, off: true, projectId: true } } } }));
      return { ...empty, moved: moved && seesBoard(viewer, moved.board) ? moved.board.slug : null };
    }
    const [who, named] = await Promise.all([reader(context), names(context)]);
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
    const { project: owner, postVisibility, off, ...row } = named(board);
    void postVisibility;
    void off;
    return { ...empty, project: owner, board: shown(row), posts, more, shipped, boards: boards.map(shown), counts, uploads, tab: mine ? "mine" : filters.sort, ...who };
  },
});
