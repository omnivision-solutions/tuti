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
