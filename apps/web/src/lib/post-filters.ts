import type { PostStatus, Prisma } from "@tuti/db";

/** URL query values for post lists (?status=planned&sort=new&board=bugs). */
export const STATUS_PARAMS: Record<string, PostStatus> = {
  open: "OPEN",
  "under-review": "UNDER_REVIEW",
  planned: "PLANNED",
  "in-progress": "IN_PROGRESS",
  completed: "COMPLETED",
  closed: "CLOSED",
};

/** The status a `?status=` names, if any. */
export const statusNamed = (param: string | null | undefined) => (param && Object.hasOwn(STATUS_PARAMS, param) ? STATUS_PARAMS[param] : undefined);

/** Lists show this many posts, and this many more with each "Load more" (`?page=`). */
export const POSTS_PER_PAGE = 50;

/** What a portal board lists unless asked for a status, or for all of them: the ideas not done yet. */
export const ACTIVE_STATUSES: PostStatus[] = ["OPEN", "UNDER_REVIEW", "PLANNED", "IN_PROGRESS"];

/** The statuses a portal board lists: the one asked for, every one with `?status=all`, else the active ones. */
export function boardStatuses(searchParams: Record<string, string | string[] | undefined>): PostStatus[] | undefined {
  const { status } = parsePostFilters(searchParams);
  return status ? [status] : first(searchParams.status) === "all" ? undefined : ACTIVE_STATUSES;
}

export const SORTS = { top: "Most votes", new: "Newest" } as const;
/** The team's Feedback also sorts by Trending: votes in the last 7 days. */
export const TEAM_SORTS = { ...SORTS, trending: "Trending" } as const;
export type Sort = keyof typeof TEAM_SORTS;

/** The most of a search the widget's Feedback takes (widgetIdeas.list's `q`). */
export const MAX_SEARCH = 255;

/** A search's words as widgetIdeas.list takes them: no NUL (Postgres' text can't hold one), as much as it takes. */
export const searchWords = (q: string | null | undefined) => (q ?? "").replaceAll("\0", "").trim().slice(0, MAX_SEARCH);

/** The widget's orders for its ideas, as the portal's board page has them (Trending first). */
export const WIDGET_SORTS = ["trending", "top", "new"] as const satisfies readonly Sort[];

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** `sorts`: the ones the list offers (the team's Feedback also has Trending); any other, or none, is `fallback`. */
export function parsePostFilters(searchParams: Record<string, string | string[] | undefined>, sorts: Record<string, string> = SORTS, fallback: Sort = "top") {
  const param = first(searchParams.status);
  const statusParam = param && Object.hasOwn(STATUS_PARAMS, param) ? param : undefined;
  const sortParam = first(searchParams.sort);
  const page = Number(first(searchParams.page));
  return {
    statusParam: statusParam ?? "all",
    status: statusParam ? STATUS_PARAMS[statusParam] : undefined,
    sort: (sortParam && Object.hasOwn(sorts, sortParam) ? sortParam : fallback) as Sort,
    board: first(searchParams.board),
    /** How many pages are shown: a list grows by a page each "Load more", from the first. */
    page: Number.isSafeInteger(page) && page > 1 ? page : 1,
  };
}

export type PostFilters = ReturnType<typeof parsePostFilters>;

/** The same list, one page longer. */
export function nextPageHref(searchParams: Record<string, string | string[] | undefined>, filters: PostFilters) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(searchParams)) {
    for (const one of [value ?? []].flat()) {
      params.append(name, one);
    }
  }
  params.set("page", String(filters.page + 1));
  return `?${params}`;
}

/** Trending orders by a count Prisma can't (see teamPosts); elsewhere it's Most votes. */
export function postOrderBy(sort: Sort): Prisma.PostOrderByWithRelationInput[] {
  // `id` last: posts created together keep one order, so pages neither repeat nor skip them.
  return sort === "new"
    ? [{ createdAt: "desc" }, { id: "desc" }]
    : [{ voteCount: "desc" }, { createdAt: "desc" }, { id: "desc" }];
}
