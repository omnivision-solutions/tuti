/** An entry that may be new to someone (announced lately), by its slug (changelogKey), and when it was published. */
export type Fresh = { slug: string; at: string };

/** The later of two times seen up to (null: never). */
export function laterSeen(a: string | null, b: string | null): string | null {
  return !a || (b && new Date(b) > new Date(a)) ? b : a;
}

/** The fresh entries published after `seen`: unread to whoever has seen up to then (null: never). */
export function unreadSlugs(fresh: Fresh[], seen: string | null): string[] {
  return fresh.filter(({ at }) => !seen || new Date(at) > new Date(seen)).map(({ slug }) => slug);
}

/**
 * Up to when opening one entry (`slug`) marks them seen: its own announcement, when no other unread one went out before it
 * (seen time only moves forward, so marking it would mark those too, never shown); else none (null): Updates marks them.
 */
export function seenByOpening(fresh: Fresh[], seen: string | null, slug: string): string | null {
  const opened = fresh.find((entry) => entry.slug === slug);
  const unread = new Set(unreadSlugs(fresh, seen));
  if (!opened || !unread.has(slug)) {
    return null;
  }
  const earlier = fresh.some((entry) => entry.slug !== slug && unread.has(entry.slug) && new Date(entry.at) <= new Date(opened.at));
  return earlier ? null : opened.at;
}
