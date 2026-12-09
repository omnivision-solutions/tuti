/**
 * Post URLs are /feedback/<board>/<title>-<number>: readable, and the per-project number at
 * the end is what identifies the post, so retitling a post or moving it to another board never
 * breaks old links (pages redirect to the current board and title).
 */
export function titleSlug(title: string, fallback = "post"): string {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    // Runs are one dash by now: trimming one at each end is enough (and stays linear on any input).
    .replace(/^-|-$/g, "")
    .slice(0, 60)
    .replace(/-$/, "");
  return slug || fallback;
}

export function postPath(post: { title: string; number: number; board: { slug: string } }): string {
  return `/feedback/${post.board.slug}/${titleSlug(post.title)}-${post.number}`;
}

/**
 * A changelog entry's address's last part, what readers know it by: its slug, given at its first publish (@tuti/jobs
 * claimChangelogSlug); its number only while it has none (published before slugs, until the server's start gives it one).
 */
export function changelogKey(entry: { slug: string | null; number: number }): string {
  return entry.slug ?? String(entry.number);
}

/** A changelog entry's page on the portal: /changelog/<its key> (changelogKey). */
export function changelogPath(entry: { slug: string | null; number: number }): string {
  return `/changelog/${changelogKey(entry)}`;
}

/** Which entry a changelog entry's address (/changelog/<param>) names: by its slug, or by its number (its old address). */
export function changelogEntryParam(param: string): { number: number } | { slug: string } | null {
  return /^[1-9]\d{0,8}$/.test(param) ? { number: Number(param) } : /^[a-z0-9-]{1,100}$/.test(param) ? { slug: param } : null;
}

/** A board's page: /feedback/<board>. */
export function boardPath(board: { slug: string }): string {
  return `/feedback/${board.slug}`;
}

/** The post number from the last part of a post's URL, e.g. "dark-mode-123" → 123; none for "-0" (numbers start at 1). */
export function postNumberFromParam(param: string): number | null {
  const match = /(?:^|-)(\d{1,9})$/.exec(param);
  const number = match ? Number(match[1]) : 0;
  return number >= 1 ? number : null;
}
