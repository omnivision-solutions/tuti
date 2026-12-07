import type { DocsArticleLink, DocsCollection, DocsReferenceLink, DocsTreeCollection } from "@/server/docs-queries";

/** The docs' tree and counts, from what docsContents gave a reader: pure, so pages build them from their read. */

/** What a tab, or the docs without tabs, lists. */
type Listing = { collections: DocsCollection[]; uncollected: DocsArticleLink[]; references: DocsReferenceLink[] };

/**
 * The Docs layout's tree: tab `tab`'s collections (else the first tab with something to read, or all
 * of the docs without tabs) and its articles in none. `at` is the collection the page is, or the
 * article is in: it and the ones it's in are `open`.
 */
export function docsTree(docs: Listing & { tabs: (Listing & { slug: string })[] }, tab: string | null, at: string | null) {
  const { collections, uncollected, references } = docs.tabs.find((t) => t.slug === tab) ?? docs.tabs[0] ?? docs;
  const branch = ({ slug, name, icon, articles, collections, locked, lang }: DocsCollection): DocsTreeCollection => {
    const inside = collections.map(branch);
    return { slug, name, icon, articles, collections: inside, open: slug === at || inside.some((c) => c.open), ...(locked && { locked }), ...(lang && { lang }) };
  };
  return { collections: collections.map(branch), uncollected, references };
}

export type DocsTree = ReturnType<typeof docsTree>;

/** How many articles this reader may open in `collection` and the collections in it (locked ones aren't counted). */
export const articleCount = (collection: DocsCollection): number =>
  collection.articles.filter((article) => !article.locked).length + collection.collections.reduce((sum, inside) => sum + articleCount(inside), 0);

/** Every collection in `collections` and the ones in them, in reading order. */
export const everyCollection = (collections: DocsCollection[]): DocsCollection[] => collections.flatMap((c) => [c, ...everyCollection(c.collections)]);

/** Collection `slug` in `docs` (so, if this reader may read it), with its tab and the one it's in. */
export function findCollection<Tab extends { collections: DocsCollection[] }>(docs: { collections: DocsCollection[]; tabs: Tab[] }, slug: string) {
  const all = everyCollection(docs.collections);
  const collection = all.find((c) => c.slug === slug);
  if (!collection) {
    return null;
  }
  return {
    tab: docs.tabs.find((t) => everyCollection(t.collections).includes(collection)) ?? null,
    parent: all.find((c) => c.collections.includes(collection)) ?? null,
    collection,
  };
}

/** Where an article in a list links: its slug at this address (its own there, else its default-language one). */
export const articleHref = (article: Pick<DocsArticleLink, "slug" | "own">) => `/help/${article.own ?? article.slug}`;
