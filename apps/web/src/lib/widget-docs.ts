/** The longest question the docs' AI takes (docs.ask); a longer message in Messages goes to the team (AI first). */
export const MAX_QUESTION = 300;

/** Where an article opened from outside the Help center goes back to (`from`): Home, or a conversation in Messages. */
export type DocsFrom = { from: "home" } | { from: "messages"; conversation?: number };

/**
 * A widget Docs URL: the list (with the search, if any, or in a docs tab, or a collection's) or an article (opened from
 * there, or from Home or a conversation: `opener`).
 */
export function docsHref({
  q,
  docsTab,
  collection,
  article,
  opener,
}: {
  q?: string;
  docsTab?: string;
  collection?: string;
  article?: string;
  opener?: DocsFrom;
}) {
  const params = new URLSearchParams({ tab: "docs" });
  const from = opener?.from;
  const conversation = opener?.from === "messages" ? opener.conversation?.toString() : undefined;
  for (const [key, value] of Object.entries({ q, docsTab, collection, article, from, conversation })) {
    if (value) {
      params.set(key, value);
    }
  }
  return `/widget?${params}`;
}

/** Where an AI answer's source opens in the widget: in the panel's Help center, an article or an API reference's operation ("<reference>/<operation>"). */
export function widgetSourceHref(slug: string, opener?: DocsFrom): string {
  return docsHref({ article: slug, opener });
}

/**
 * An article's way back to where it was opened from (`from`, and the conversation's number), or null for the Help
 * center's own. Only these: never an address taken from the URL.
 */
export function docsBack(from: unknown, conversation: unknown): { href: string; label: "home" | "messages" } | null {
  if (from === "home") {
    return { href: "/widget", label: "home" };
  }
  if (from === "messages") {
    const number = typeof conversation === "string" && /^[1-9]\d{0,8}$/.test(conversation) ? conversation : null;
    return { href: number ? `/widget?tab=messages&conversation=${number}` : "/widget?tab=messages", label: "messages" };
  }
  return null;
}

/**
 * The panel's view's key (WidgetScreen's: each view starts at its top, not at the scroll of the one before): an update, an
 * article (`article`, also from a link in another), a collection (`collection`, while one is open, not a search or an
 * article in it), a post, else the tab. Prefixes a tab's name or a slug can't take, so no two kinds of view share one.
 */
export function panelScreenKey({ tab, entry, article, collection, post }: { tab: string; entry?: string; article?: string; collection?: string; post: number | null }) {
  if (tab === "whats-new") {
    return `whats-new-${entry ?? ""}`;
  }
  if (tab === "docs" && article !== undefined) {
    return `article:${article}`;
  }
  if (tab === "docs" && collection) {
    return `collection:${collection}`;
  }
  return post !== null ? `post-${post}` : tab;
}
