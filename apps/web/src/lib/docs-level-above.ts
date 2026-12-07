/** A tab's page: the first is /help itself. */
export const docsTabPath = (docs: { home: string | null }, tab: string) => (tab === docs.home ? "/help" : `/help/${tab}`);

/**
 * The level above a top-level collection or an article in none, for a reader who sees `docs.tabs`: its
 * tab's page with two tabs or more, else the docs' home, "All collections" (/help shows a reader's
 * only tab even when it isn't the first, which they may not read). `all` names that home (in the page's language).
 */
export const allCollections = (
  docs: { home: string | null; tabs: { slug: string }[] },
  tab: { slug: string; name: string } | null | undefined,
  all: string,
): { href: string; label: string; /** It's the tab's name (the team's words), not the portal's. */ tab?: true } =>
  tab && docs.tabs.length > 1 ? { href: docsTabPath(docs, tab.slug), label: tab.name, tab: true } : { href: "/help", label: all };
