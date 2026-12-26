import type { TreeArticle, TreeCollection, TreeTab } from "@/components/docs-tree";
import { ancestry, height, MAX_COLLECTION_DEPTH } from "@/lib/collection-tree";

type Tree = { tabs: TreeTab[]; collections: TreeCollection[]; uncollected: TreeArticle[] };
/** As the tree sends it (Move in docs-tree.tsx): into collection `into` (null: none, or the top level), there in `tab`, at `position` (last, left out). */
export type TreeMove = { kind: "tab" | "collection" | "article"; slug: string; into: string | null; tab?: string; position?: number };

/** `rows` with `row` (one of them or not) at `position` among the others, last without one: as the server places it. */
const placed = <T extends { slug: string }>(rows: T[], row: T, position?: number) => {
  const others = rows.filter((other) => other.slug !== row.slug);
  return others.toSpliced(position ?? others.length, 0, row);
};

/**
 * The docs' tree as it is once `move` is saved, to show it before it is. From the tree as last read, so what a teammate
 * changed meanwhile stays, and one that has the move already comes out the same. A move that can't be made in it (its row
 * or where it goes is gone, a collection would be inside itself, or too deep) leaves it as it is: the server refuses that one.
 */
export function moved(tree: Tree, { kind, slug, into, tab, position }: TreeMove): Tree {
  if (kind === "tab") {
    const row = tree.tabs.find((t) => t.slug === slug);
    return row ? { ...tree, tabs: placed(tree.tabs, row, position) } : tree;
  }
  const collections = tree.collections.map((c) => ({ id: c.slug, parentId: c.parent, tab: c.tab }));
  // What it goes into, up to its top-level one.
  const goal = ancestry(collections, into);
  const gone = into === null ? tab !== undefined && !tree.tabs.some((t) => t.slug === tab) : goal.length === 0;
  if (gone || (kind === "collection" && (goal.some((c) => c.id === slug) || goal.length + height(collections, slug) > MAX_COLLECTION_DEPTH))) {
    return tree;
  }
  if (kind === "article") {
    const row = [...tree.collections.flatMap((c) => c.articles), ...tree.uncollected].find((a) => a.slug === slug);
    if (!row) {
      return tree;
    }
    const list = (articles: TreeArticle[], here: boolean) => (here ? placed(articles, row, position) : articles.filter((a) => a.slug !== slug));
    return { ...tree, collections: tree.collections.map((c) => ({ ...c, articles: list(c.articles, c.slug === into) })), uncollected: list(tree.uncollected, into === null) };
  }
  const row = tree.collections.find((c) => c.slug === slug);
  if (!row) {
    return tree;
  }
  // At the top level without a tab: the one it's in, or was in through the collection it leaves.
  const top = ancestry(collections, slug).at(-1)!;
  const at = { parent: into, tab: into === null ? (tab ?? top.tab) : null };
  const others = tree.collections.filter((c) => c.slug !== slug);
  const siblings = others.filter((c) => c.parent === at.parent && (at.parent !== null || c.tab === at.tab));
  const next = position === undefined ? undefined : siblings[position];
  return { ...tree, collections: others.toSpliced(next ? others.indexOf(next) : others.length, 0, { ...row, ...at }) };
}
