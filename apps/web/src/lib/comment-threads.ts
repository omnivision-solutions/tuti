/** How a post's thread is ordered: by its top-level comments' dates (replies are always oldest first, under their parent). */
export const COMMENT_SORTS = ["oldest", "newest"] as const;
export type CommentSort = (typeof COMMENT_SORTS)[number];

/** The sort a page's `?sort=` asks for; anything else is the default, oldest first. */
export const commentSort = (value: unknown): CommentSort => (value === "newest" ? "newest" : "oldest");

/**
 * A thread's top-level items (comments, notes, status changes) in `sort`'s order, each with its replies oldest first.
 * A reply whose parent isn't among them stands on its own. Items written in the same millisecond keep the order they
 * come in (read them by date, then id), and Newest first turns that round too. The pinned one (posts.pinComment) comes
 * first, whichever the sort.
 */
export function threads<T extends { id: string; createdAt: Date; parentId?: string | null; pinned?: boolean }>(items: T[], sort: CommentSort) {
  const ids = new Set(items.map((item) => item.id));
  const byDate = [...items].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const replies = new Map<string, T[]>();
  const top: T[] = [];
  for (const item of byDate) {
    if (item.parentId && ids.has(item.parentId)) {
      replies.set(item.parentId, [...(replies.get(item.parentId) ?? []), item]);
    } else {
      top.push(item);
    }
  }
  if (sort === "newest") {
    top.reverse();
  }
  const pinned = top.findIndex((item) => item.pinned);
  if (pinned > 0) {
    top.unshift(...top.splice(pinned, 1));
  }
  return top.map((item) => ({ item, replies: replies.get(item.id) ?? [] }));
}

/**
 * A changelog entry's comments' heading's id: focus goes there once a comment is deleted (its Delete is gone with it).
 * With an underscore, which no heading's id has (docHeadings): a section of the entry called "Entry comments" doesn't share it.
 */
export const COMMENTS_HEADING = "entry_comments";
