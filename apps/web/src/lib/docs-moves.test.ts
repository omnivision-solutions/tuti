import { expect, test } from "vitest";

import { moved } from "./docs-moves";

const article = (slug: string) => ({ slug, title: slug, published: true });
const collection = (slug: string, { parent = null, tab = null, articles = [] }: { parent?: string | null; tab?: string | null; articles?: string[] } = {}) => ({ slug, name: slug, icon: null, parent, tab, articles: articles.map(article) });
const tree = {
  tabs: [{ slug: "guides", name: "Guides" }, { slug: "api", name: "API" }],
  collections: [
    collection("start", { tab: "guides", articles: ["invite", "board", "import"] }),
    collection("billing", { tab: "guides", articles: ["cards"] }),
    collection("invoices", { parent: "billing", articles: [] }),
    collection("taxes", { parent: "billing" }),
    collection("rest", { tab: "api" }),
  ],
  uncollected: [article("faq")],
};
type Tree = Parameters<typeof moved>[0];
/** What the tree shows: each collection, under what it's in, with its articles. */
const shown = (now: Pick<Tree, "collections" | "uncollected">) => [
  ...now.collections.map((c) => `${c.parent ?? c.tab}/${c.slug}: ${c.articles.map((a) => a.slug).join(" ")}`.trim()),
  `none: ${now.uncollected.map((a) => a.slug).join(" ")}`.trim(),
];
const under = (now: Pick<Tree, "collections">, place: string) => now.collections.filter((c) => (c.parent ?? c.tab) === place).map((c) => c.slug);

test("an article goes to its position in its collection, another or none, last without one", () => {
  expect(shown(moved(tree, { kind: "article", slug: "invite", into: "start", position: 1 }))[0]).toBe("guides/start: board invite import");
  expect(shown(moved(tree, { kind: "article", slug: "invite", into: "billing" })).slice(0, 2)).toEqual(["guides/start: board import", "guides/billing: cards invite"]);
  expect(shown(moved(tree, { kind: "article", slug: "invite", into: null, position: 0 })).at(-1)).toBe("none: invite faq");
  expect(shown(moved(tree, { kind: "article", slug: "faq", into: "invoices" })).slice(2)).toEqual(["billing/invoices: faq", "billing/taxes:", "api/rest:", "none:"]);
});

test("a collection goes among its siblings, into another, to another tab, or to the top of the tab it was in through the one it leaves", () => {
  expect(under(moved(tree, { kind: "collection", slug: "billing", into: null, tab: "guides", position: 0 }), "guides")).toEqual(["billing", "start"]);
  expect(under(moved(tree, { kind: "collection", slug: "taxes", into: "billing", position: 0 }), "billing")).toEqual(["taxes", "invoices"]);
  expect(under(moved(tree, { kind: "collection", slug: "start", into: "billing" }), "billing")).toEqual(["invoices", "taxes", "start"]);
  expect(under(moved(tree, { kind: "collection", slug: "start", into: null, tab: "api", position: 0 }), "api")).toEqual(["start", "rest"]);
  expect(under(moved(tree, { kind: "collection", slug: "taxes", into: null }), "guides")).toEqual(["start", "billing", "taxes"]);
});

test("a tab goes among the tabs", () => {
  expect(moved(tree, { kind: "tab", slug: "api", into: null, position: 0 }).tabs.map((t) => t.slug)).toEqual(["api", "guides"]);
});

test("a tree that has the move already is the same after it; one the move can't be made in (a row or its goal deleted by a teammate, a collection inside itself) is left as it is", () => {
  const move = { kind: "article", slug: "invite", into: "billing", position: 0 } as const;
  const once = moved(tree, move);
  expect(moved(once, move)).toEqual(once);
  for (const kind of ["article", "collection", "tab"] as const) expect(moved(tree, { kind, slug: "gone", into: null })).toBe(tree);
  for (const [kind, slug] of [["article", "invite"], ["collection", "taxes"]] as const) expect(moved(tree, { kind, slug, into: "gone" })).toBe(tree);
  expect(moved(tree, { kind: "collection", slug: "billing", into: null, tab: "gone" })).toBe(tree);
  for (const into of ["billing", "invoices"]) expect(moved(tree, { kind: "collection", slug: "billing", into })).toBe(tree);
});

test("a collection that would end up too deep, with the ones in it, is left where it is; one that just fits goes in", () => {
  const deep = { ...tree, collections: [...tree.collections, collection("vat", { parent: "taxes" }), collection("eu", { parent: "vat" })] };
  // Billing and what's in it take four levels: in one collection that's five, in two it would be six.
  expect(under(moved(deep, { kind: "collection", slug: "billing", into: "start" }), "start")).toEqual(["billing"]);
  const deeper = { ...deep, collections: [...deep.collections, collection("teams", { parent: "start" })] };
  expect(moved(deeper, { kind: "collection", slug: "billing", into: "teams" })).toBe(deeper);
});
