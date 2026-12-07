import { type Doc, toMarkdown } from "@tuti/content";
import { type DocsLanding, type NoAccess, type Prisma, prisma } from "@tuti/db";
import { labelIn, translationSource } from "@tuti/jobs";
import { cache } from "react";

import { inArticleOrder } from "@/lib/article-order";
import { ancestry } from "@/lib/collection-tree";
import { describeAccess, type Level, locks, type NamedLevel, readable, type Reader, restricted } from "@/lib/read-access";
import { levelSelect, visibleArticle } from "@/lib/reader-groups";
import { everyCollection, findCollection } from "@/lib/docs-tree";

import { displayDoc } from "./content";
import { portalAddress } from "./custom-domains";
import { mediaUrls } from "./media-urls";
import { currentReader, readableProject } from "./portal-access";
import { portalLanguage } from "@/lib/portal-request";
import { portalLanguages } from "./portal-language";

/** Reads for the docs pages: the team's editor and the portal. */

/**
 * Collections in reading order: each top-level one, then the ones in it (each followed by the ones
 * in it). `sorted` is by order, then name.
 */
export function inTreeOrder<T extends { id: string; parentId: string | null }>(sorted: T[]): T[] {
  const under = (parentId: string | null): T[] => sorted.filter((c) => c.parentId === parentId).flatMap((c) => [c, ...under(c.id)]);
  return under(null);
}

/**
 * Collections sorted for inTreeOrder: by tab (the tabs' order), then by their order there. The
 * ones inside others have no tab of their own, and inTreeOrder only keeps their order among siblings.
 */
export const readingOrder: Prisma.CollectionOrderByWithRelationInput[] = [
  { tab: { order: "asc" } },
  { tab: { name: "asc" } },
  { order: "asc" },
  { name: "asc" },
];

/** A collection's name with the ones it's in ("Billing › Invoices"); `rows` are its project's. */
export const collectionPath = (rows: { id: string; parentId: string | null; name: string }[], id: string) =>
  ancestry(rows, id)
    .map((c) => c.name)
    .reverse()
    .join(" › ");

/** The editor's collection picker: in reading order, a collection in others named with them ("Billing › Invoices"). */
export async function collectionOptions(projectId: string) {
  const collections = await prisma.collection.findMany({ where: { projectId }, orderBy: readingOrder, select: { id: true, parentId: true, slug: true, name: true } });
  return inTreeOrder(collections).map((c) => ({ slug: c.slug, name: collectionPath(collections, c.id) }));
}

/** A level's groups by name (`names`: the project's groups' names by key), for the team. */
export const namedLevel = (level: Level, names: Map<string, string>): NamedLevel => ({
  access: level.access,
  groups: level.groups.map((g) => names.get(g.group.key) ?? g.group.key),
});

/**
 * For the team's "Who can read": the project's groups, and who may read a page that inherits under
 * each tab and collection (with everything above it), in words, by slug (tabs and collections share
 * them; "" is the top level of docs without tabs). Articles in no collection are under the first tab.
 */
export const accessChoices = cache(async (projectId: string) => {
  const [tabs, collections, groups, project] = await Promise.all([
    prisma.docsTab.findMany({ where: { projectId }, orderBy: tabOrder, select: { id: true, slug: true, name: true, ...levelSelect } }),
    prisma.collection.findMany({ where: { projectId }, select: { id: true, parentId: true, tabId: true, slug: true, ...levelSelect } }),
    prisma.readerGroup.findMany({ where: { projectId }, orderBy: [{ name: "asc" }, { key: "asc" }], select: { key: true, name: true } }),
    prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } }),
  ]);
  const names = new Map(groups.map((g) => [g.key, g.name]));
  const tabOf = new Map(tabs.map((tab) => [tab.id, tab]));
  // Each tab's and collection's levels, top down, by slug.
  const chains: [string, ((Level & { noAccess: NoAccess }) | undefined)[]][] = [
    ["", []],
    ...tabs.map((tab): [string, [typeof tab]] => [tab.slug, [tab]]),
    ...collections.map((c): [string, ((typeof tabs)[number] | (typeof c) | undefined)[]] => {
      const up = ancestry(collections, c.id);
      const tabId = up.at(-1)?.tabId;
      return [c.slug, [tabId ? tabOf.get(tabId) : undefined, ...up.toReversed()]];
    }),
  ];
  /** Each tab's and collection's levels with everything above it, its groups by name. */
  const levels: Record<string, NamedLevel[]> = Object.fromEntries(
    chains.map(([slug, chain]) => [slug, chain.flatMap((level) => (level ? [namedLevel(level, names)] : []))]),
  );
  const inherits: Record<string, string> = Object.fromEntries(Object.entries(levels).map(([slug, chain]) => [slug, describeAccess(chain)]));
  /** What the rest see of a page that inherits "People without access" there. */
  const shows: Record<string, "lock" | "hide"> = Object.fromEntries(chains.map(([slug, chain]) => [slug, locks(...chain) ? "lock" : "hide"]));
  return {
    groups,
    levels,
    inherits,
    shows,
    firstTab: tabs[0] ? { slug: tabs[0].slug, name: tabs[0].name } : null,
    /** The portal's address, for "Preview as a reader". */
    portal: await portalAddress(project.slug),
  };
});

export type AccessChoices = Awaited<ReturnType<typeof accessChoices>>;

/**
 * What readers may see: published articles, as far as each one's listing lets them. A deleted
 * article is never published (a check constraint), so `publishedAt` alone would do; `deletedAt`
 * says so where it's read. Raw SQL readers (docs-search.ts, docs-readers.ts, docs-insights.ts)
 * spell the same out.
 */
const published = { publishedAt: { not: null }, deletedAt: null } as const;
/** The order tabs are in: the first is /help, and has the articles in no collection. */
export const tabOrder: Prisma.DocsTabOrderByWithRelationInput[] = [{ order: "asc" }, { name: "asc" }];

/** "Who can read" the project's first tab, which the articles in no collection are under (null without tabs). */
export const firstTabLevel = (projectId: string) =>
  prisma.docsTab.findFirst({ where: { projectId }, orderBy: tabOrder, select: levelSelect });

/** Articles `reader` may read (visibleArticle, with the project's first tab looked up); everything for the team. */
export async function readableArticle(projectId: string, reader: Reader): Promise<Prisma.ArticleWhereInput> {
  return reader === null ? {} : visibleArticle(reader, await firstTabLevel(projectId));
}

/** In the docs' lists, search, the sitemap and llms.txt: listed everywhere. */
export const listedArticle = { ...published, listing: "EVERYWHERE" } satisfies Prisma.ArticleWhereInput;
/** What the docs' AI can answer from (answerSections): published, not hidden (AI-only and unlisted ones too), and not sample content, which is never embedded. */
export const answerableArticle = { ...published, listing: { not: "HIDDEN" }, sample: false } satisfies Prisma.ArticleWhereInput;
/** Readable at its link (its page and .md): listed everywhere, or unlisted. Hidden and AI-only articles have no page. */
export const servedArticle = { ...published, listing: { in: ["EVERYWHERE", "UNLISTED"] } } satisfies Prisma.ArticleWhereInput;

/**
 * An article in a list, by its default-language `slug`: `locked` when this reader may not read it but sees its title with
 * a lock. At another language's address, where it has a current version there (the one its page shows), its `title` is
 * that version's, `lang` its language and `own` its slug there (docs/plan.md, Languages); else the default language's.
 */
export type DocsArticleLink = { slug: string; title: string; locked?: true; lang?: string; own?: string };

/** A published API reference with something on the help center, as the tree and a tab's landing list it. */
export type DocsReferenceLink = { slug: string; name: string };

export type DocsCollection = {
  slug: string;
  name: string;
  /** Empty when it's locked. */
  description: string;
  /** Its Lucide icon's name, or null. */
  icon: string | null;
  articles: DocsArticleLink[];
  /** The collections in it, in order. */
  collections: DocsCollection[];
  /** This reader may not read it, but sees its name with a lock (and nothing in it). */
  locked?: true;
  /** Sample content (server/sample-content.ts): kept from search engines. */
  sample?: true;
  /** The language its name and description are in, where they're translated into the page's (docs/plan.md L9); else the team's. */
  lang?: string;
};

/**
 * A tab of the docs for readers, with its collections and, on the first, the articles in none.
 * `landing`: what its path shows (tabLanding), with `page` the slug of the article or collection
 * picked (null when there's none, or it's deleted).
 */
export type DocsTabView = {
  slug: string;
  name: string;
  collections: DocsCollection[];
  uncollected: DocsArticleLink[];
  /** Its API references, after its collections in the tree (the first tab's has the ones in no tab). */
  references: DocsReferenceLink[];
  landing: DocsLanding;
  page: string | null;
  /** This reader may not read it, but sees its name with a lock (and nothing in it). */
  locked?: true;
  /** Locked, and all that's in it is API references. */
  onlyReferences?: true;
  /** The language its name is in, where it's translated into the page's (docs/plan.md L9); else the team's. */
  lang?: string;
};

/** The tabs with articles in them for this reader (or locked with some): the widget lists articles, not API references. */
export const articleTabs = (docs: DocsContents) =>
  docs.tabs.filter((tab) => (tab.locked ? !tab.onlyReferences : tab.collections.length > 0 || tab.uncollected.length > 0));

/**
 * The portal's /help (and the widget's, and llms.txt): the top-level collections in order, each with
 * its listed articles in order and then the collections in it, and the listed articles in none.
 * Collections without a listed article (in them or in the ones in them) are left out. `tabs`
 * splits the same by tab, leaving out the ones with nothing to read (an API reference is something); it's empty when the docs
 * have no tabs. The first tab has the articles in no collection, and is at /help (`home`: its
 * slug, whether or not it has anything to read; null without tabs). Once per request for the
 * reader: the docs pages, their tabs row and their tree share it. `indexable` (llms.txt) leaves out
 * the articles whose team blocked search indexing, and sample ones (server/sample-content.ts).
 *
 * What isn't for this reader is left out, unless "People without access" shows it with a lock
 * (`locks`): then it's there by its title (a tab's or collection's name and icon) with `locked`,
 * and nothing in it, as long as the team would find something to read there. Not with `locks:
 * false` (search engines and AI tools get no locks). `signedIn`: whether this reader is signed in,
 * for what a locked page tells them.
 */
export const docsContents = cache(async (projectSlug: string, options: { reader?: Reader; indexable?: boolean; locks?: boolean } = {}) => {
  const listed = { ...listedArticle, ...(options.indexable && { noindex: false, sample: false }) };
  // Sorted here (inArticleOrder), not by the database: its title order puts "Step 10" before "Step 2".
  const articleSelect = { where: listed, select: { id: true, projectId: true, slug: true, title: true, order: true, ...levelSelect } } as const;
  const [rows, uncollected, tabRows, referenceRows] = await Promise.all([
    prisma.collection.findMany({
      where: { project: { slug: projectSlug } },
      orderBy: readingOrder,
      select: {
        id: true,
        projectId: true,
        parentId: true,
        tabId: true,
        slug: true,
        name: true,
        description: true,
        icon: true,
        sample: true,
        translations: true,
        ...levelSelect,
        articles: articleSelect,
      },
    }),
    prisma.article.findMany({ ...articleSelect, where: { ...listed, project: { slug: projectSlug }, collectionId: null } }),
    prisma.docsTab.findMany({
      where: { project: { slug: projectSlug } },
      orderBy: tabOrder,
      select: {
        id: true,
        projectId: true,
        slug: true,
        name: true,
        translations: true,
        ...levelSelect,
        landing: true,
        landingArticle: { select: { slug: true, deletedAt: true } },
        landingCollection: { select: { slug: true } },
      },
    }),
    // What apiReferencePage serves: published, with an operation on the help center. Read by whoever may read its tab.
    prisma.apiReference.findMany({
      where: { project: { slug: projectSlug }, publishedAt: { not: null }, shownCount: { gt: 0 } },
      orderBy: [{ order: "asc" }, { name: "asc" }],
      select: { tabId: true, slug: true, name: true },
    }),
  ]);
  type Row = (typeof rows)[number];
  // Names and descriptions in the page's language where they're translated (docs/plan.md L9), else the team's.
  const { language, defaultLanguage } = await portalLanguage();
  // Articles' titles and slugs in it, where they have a current version there (docs/plan.md, Languages): one read for all.
  const other = language && defaultLanguage && language !== defaultLanguage ? language : null;
  const versions = other ? await translatedInto([...rows.flatMap((row) => row.articles), ...uncollected], [other]) : null;
  const titled = ({ id, slug, title }: { id: string; slug: string; title: string }) => {
    const version = versions?.get(id)?.[0];
    return version ? { slug, title: version.title, lang: version.language, ...(version.slug !== slug && { own: version.slug }) } : { slug, title };
  };
  const named = (row: { name: string; description?: string; translations: unknown }) => {
    const translated = labelIn(row, language);
    return translated ? { name: translated.name, description: translated.description, lang: language! } : { name: row.name, description: row.description ?? "" };
  };
  // What's for some readers only is left out for everyone else (`reader`, or whoever's reading): a
  // page needs its tab, every collection it's in and itself to let them through.
  const levels = [...tabRows, ...rows, ...rows.flatMap((row) => row.articles), ...uncollected];
  // Any level is a row of the project: only asked when there's one that's restricted.
  const reader = options.reader !== undefined ? options.reader : restricted(levels) ? await currentReader(levels[0]!.projectId) : null;
  const tabOf = new Map(tabRows.map((tab) => [tab.id, tab]));
  const withLocks = options.locks !== false;
  // A collection's levels, top down: its top-level one's tab, the ones it's in, itself.
  const levelsOf = (row: Row) => {
    const up = ancestry(rows, row.id);
    const tabId = up.at(-1)?.tabId;
    return [tabId ? tabOf.get(tabId) : undefined, ...up.toReversed()];
  };
  // Whether the team would find something to read in it.
  const hasArticles = (row: Row): boolean => row.articles.length > 0 || rows.some((child) => child.parentId === row.id && hasArticles(child));
  const allowed = (row: Row) => readable(reader, row, row.parentId === null && row.tabId ? tabOf.get(row.tabId) : null);
  // In a collection (or tab) this reader may read (`above`: its levels): the articles they may, and the locked ones by title.
  const articlesFor = (articles: Row["articles"], above: Parameters<typeof locks>): DocsArticleLink[] =>
    inArticleOrder(articles).flatMap((article) =>
      readable(reader, article) ? [titled(article)] : withLocks && locks(...above, article) ? [{ ...titled(article), locked: true as const }] : [],
    );
  // Left out (null) when there's nothing in it for this reader.
  const view = (row: Row): DocsCollection | null => {
    const { slug, icon, articles, id, sample } = row;
    const { name, description, lang } = named(row);
    if (!allowed(row)) {
      return withLocks && locks(...levelsOf(row)) && hasArticles(row) ? { slug, name, description: "", icon, articles: [], collections: [], locked: true, ...(lang && { lang }) } : null;
    }
    const collection = { slug, name, description, icon, articles: articlesFor(articles, levelsOf(row)), collections: nest(id), ...(sample && { sample: true as const }), ...(lang && { lang }) };
    return collection.articles.length > 0 || collection.collections.length > 0 ? collection : null;
  };
  const nest = (parentId: string): DocsCollection[] => rows.filter((row) => row.parentId === parentId).flatMap((row) => view(row) ?? []);
  const top = rows
    .filter((row) => row.parentId === null)
    .flatMap((row) => {
      const collection = view(row);
      return collection ? [{ tabId: row.tabId, collection }] : [];
    });
  // The articles and references in no collection or tab are under the first tab.
  const loose = readable(reader, tabRows[0]) ? articlesFor(uncollected, [tabRows[0]]) : [];
  const referencesIn = (tabId: string | null) =>
    referenceRows.filter((row) => row.tabId === tabId || (row.tabId === null && tabId === (tabRows[0]?.id ?? null))).map(({ slug, name }) => ({ slug, name }));
  const tabs = tabRows.flatMap(({ id, slug, name: _name, translations, landing, landingArticle, landingCollection, ...level }, index): DocsTabView[] => {
    const { name, lang } = named({ name: _name, translations });
    const tab = {
      slug,
      name,
      ...(lang && { lang }),
      landing,
      // A deleted article's slug may be another's now.
      page: (landingArticle && !landingArticle.deletedAt ? landingArticle.slug : null) ?? landingCollection?.slug ?? null,
    };
    if (!readable(reader, level)) {
      const hasSome = rows.some((row) => row.parentId === null && row.tabId === id && hasArticles(row)) || (index === 0 && uncollected.length > 0);
      return withLocks && locks(level) && (hasSome || referencesIn(id).length > 0)
        ? [{ ...tab, collections: [], uncollected: [], references: [], locked: true, ...(!hasSome && { onlyReferences: true as const }) }]
        : [];
    }
    const view = { ...tab, collections: top.filter((t) => t.tabId === id).map((t) => t.collection), uncollected: index === 0 ? loose : [], references: referencesIn(id) };
    return view.collections.length > 0 || view.uncollected.length > 0 || view.references.length > 0 ? [view] : [];
  });
  return {
    collections: top.map((t) => t.collection),
    uncollected: loose,
    // Every one this reader may read, as `collections` (without tabs, each is in none).
    references: tabRows.length > 0 ? tabs.flatMap((t) => t.references) : referencesIn(null),
    tabs,
    home: tabRows.at(0)?.slug ?? null,
    signedIn: reader?.signedIn ?? true,
  };
});

export type DocsContents = Awaited<ReturnType<typeof docsContents>>;

export type DocsTreeCollection = {
  slug: string;
  name: string;
  icon: string | null;
  articles: DocsArticleLink[];
  collections: DocsTreeCollection[];
  open: boolean;
  locked?: true;
  /** As DocsCollection's. */
  lang?: string;
};

export { articleCount, articleHref, docsTree, type DocsTree, everyCollection, findCollection } from "@/lib/docs-tree";
export { docsTabPath } from "@/lib/docs-level-above";

type PublishedArticle = NonNullable<Awaited<ReturnType<typeof publishedArticle>>>;
type CollectionPage = { kind: "collection"; docs: DocsContents; tab: DocsTabView | null; parent: DocsCollection | null; collection: DocsCollection };

/**
 * What a tab's path shows this reader: its overview, or an article's, collection's or API reference's
 * page (its `slug`) in its place.
 */
export type TabLanding =
  | { kind: "overview" }
  | { kind: "article"; slug: string; article: PublishedArticle }
  | (CollectionPage & { slug: string })
  | { kind: "reference"; slug: string; name: string };

/** A tab (or the docs without tabs) holding one API reference and nothing else: its path is that reference's page. */
const soleReference = (view: { collections: unknown[]; uncollected: unknown[]; references: DocsReferenceLink[] }): TabLanding | null =>
  view.collections.length === 0 && view.uncollected.length === 0 && view.references.length === 1 ? { kind: "reference", ...view.references[0]! } : null;

/** What /help/<slug> is for this reader. */
export type DocsPage =
  | { kind: "article"; article: PublishedArticle }
  /** An article this reader may not read, shown with a lock. */
  | { kind: "locked"; article: LockedArticle }
  | { kind: "tab"; docs: DocsContents; tab: DocsTabView; landing: TabLanding }
  | CollectionPage
  | { kind: "redirect"; path: string };

/** The first article this reader may read in `collection`'s reading order: its own, then the ones in the collections in it. */
const firstIn = (collection: DocsCollection): string | undefined =>
  collection.articles.find((a) => !a.locked)?.slug ?? collection.collections.map(firstIn).find(Boolean);

/** The article or collection tab `tab`'s path tries to show (its first article, or the page the team picked), or null for its overview. */
export const tabLandingSlug = (tab: DocsTabView): string | null | undefined =>
  tab.landing === "FIRST" ? (tab.collections.map(firstIn).find(Boolean) ?? tab.uncollected.find((a) => !a.locked)?.slug) : tab.landing === "PAGE" ? tab.page : null;

/**
 * What tab `tab`'s path shows this reader: its first article (in its first collection, else the
 * first in none), the article or collection the team picked, or its overview. A picked page this
 * reader may not read there (deleted, unpublished, hidden or AI only, restricted, locked, or in
 * another tab now) is the overview, as is a tab with no article. One holding an API reference and
 * nothing else shows the reference.
 */
export async function tabLanding(projectSlug: string, docs: DocsContents, tab: DocsTabView): Promise<TabLanding> {
  const sole = soleReference(tab);
  if (sole) {
    return sole;
  }
  const slug = tabLandingSlug(tab);
  if (!slug) {
    return { kind: "overview" };
  }
  const article = await publishedArticle(projectSlug, slug);
  // Its collection's tab; in none, the first tab's.
  if (article && (article.collection ? article.tab : docs.home) === tab.slug) {
    return { kind: "article", slug, article };
  }
  const found = findCollection(docs, slug);
  return found?.tab === tab && !found.collection.locked ? { kind: "collection", docs, slug, ...found } : { kind: "overview" };
}

/**
 * /help for this reader, once per request (the page and its metadata): the first tab (or the first
 * with something to read; null without tabs) and what it shows.
 */
export const docsHome = cache(async (projectSlug: string) => {
  const docs = await docsContents(projectSlug);
  const tab = docs.tabs.find((t) => t.slug === docs.home) ?? docs.tabs[0] ?? null;
  return { docs, tab, landing: tab ? await tabLanding(projectSlug, docs, tab) : (soleReference(docs) ?? ({ kind: "overview" } as const)) };
});

/**
 * A tab or collection with something this reader may read (as on /help: a restricted or empty one is
 * as good as missing); the first tab is /help.
 */
async function listingPage(projectSlug: string, slug: string): Promise<DocsPage | null> {
  const docs = await docsContents(projectSlug);
  if (slug === docs.home) {
    return { kind: "redirect", path: "/help" };
  }
  const tab = docs.tabs.find((t) => t.slug === slug);
  if (tab) {
    return { kind: "tab", docs, tab, landing: await tabLanding(projectSlug, docs, tab) };
  }
  const found = findCollection(docs, slug);
  return found && { kind: "collection", docs, ...found };
}


/**
 * What /help/<slug> serves this reader, once per request (the page and its metadata): an article, a
 * tab, a collection (a slug names one of them at most), else a redirect from an old slug, else null
 * (a 404).
 */
export const docsPage = cache(async (projectSlug: string, slug: string): Promise<DocsPage | null> => {
  // Each language its own slug (docs/plan.md, Languages): an article's other slugs go to its own in the address's language.
  const named = await articleNamed(projectSlug, slug);
  if (named && named.own !== slug) {
    return { kind: "redirect", path: `/help/${named.own}` };
  }
  const found = await articleAt(projectSlug, named?.slug ?? slug);
  if (found) {
    return found.kind === "article" ? { kind: "article", article: found.article } : { kind: "locked", article: found.locked };
  }
  const listing = await listingPage(projectSlug, slug);
  if (listing) {
    return listing;
  }
  const moved = await movedPage(projectSlug, slug);
  return moved && { kind: "redirect", path: moved.path };
});

/** A version's fields for showing it. */
const versionShown = { articleId: true, language: true, slug: true, automatic: true, title: true, description: true, body: true, content: true, publishedAt: true, sourceHash: true } as const;
export type ShownVersion = Prisma.ArticleTranslationGetPayload<{ select: typeof versionShown }>;
type SourceText = { id: string; title: string; description: string; keywords: string[]; body: string; content: Prisma.JsonValue };

/**
 * Whether a version reads as the article does now (docs/plan.md, "A page not yet translated"): published, and, kept up to
 * date, made from the published text as it is. One whose source changed but couldn't be retranslated yet is as good as
 * none: never its old text, which may state an old price. One the team writes counts once it's published.
 */
export const isCurrent = (version: Pick<ShownVersion, "publishedAt" | "automatic" | "sourceHash">, article: Omit<SourceText, "id">) =>
  !!version.publishedAt && (!version.automatic || version.sourceHash === translationSource(article).hash);

/** The current versions of `articles` in `languages`, by article (in `languages`' order). */
export async function currentVersions(articles: SourceText[], languages: string[]): Promise<Map<string, ShownVersion[]>> {
  const byId = new Map(articles.map((article) => [article.id, article]));
  const versions =
    articles.length > 0 && languages.length > 0
      ? await prisma.articleTranslation.findMany({ where: { articleId: { in: [...byId.keys()] }, language: { in: languages } }, select: versionShown })
      : [];
  const out = new Map<string, ShownVersion[]>();
  for (const version of versions.sort((a, b) => languages.indexOf(a.language) - languages.indexOf(b.language))) {
    if (isCurrent(version, byId.get(version.articleId)!)) {
      out.set(version.articleId, [...(out.get(version.articleId) ?? []), version]);
    }
  }
  return out;
}

/**
 * The languages `articles` are translated into (current versions in `languages`, in their order), at each one's slug and
 * title there, without reading any version's text: only what says it's current, compared, where a version is kept up to
 * date, with the hash of the article's text as it is: the one stored on it (storeSourceHash; a change to its text clears
 * it), else worked out from its text. For lists of many (the docs' tree, the sitemap).
 */
export async function translatedInto(articles: { id: string; slug: string }[], languages: string[]): Promise<Map<string, { language: string; slug: string; title: string }[]>> {
  const out = new Map<string, { language: string; slug: string; title: string }[]>();
  if (articles.length === 0 || languages.length === 0) {
    return out;
  }
  const slugs = new Map(articles.map((article) => [article.id, article.slug]));
  const versions = await prisma.articleTranslation.findMany({
    where: { articleId: { in: [...slugs.keys()] }, language: { in: languages }, publishedAt: { not: null } },
    select: { articleId: true, language: true, slug: true, title: true, automatic: true, sourceHash: true },
  });
  const compared = [...new Set(versions.filter((version) => version.automatic).map((version) => version.articleId))];
  const stored = compared.length > 0 ? await prisma.article.findMany({ where: { id: { in: compared } }, select: { id: true, sourceHash: true } }) : [];
  // Only an article without one stored yet has its text read and hashed.
  const unstored = stored.filter((article) => !article.sourceHash).map((article) => article.id);
  const sources =
    unstored.length > 0 ? await prisma.article.findMany({ where: { id: { in: unstored } }, select: { id: true, title: true, description: true, keywords: true, body: true, content: true } }) : [];
  const hashes = new Map([
    ...stored.flatMap((article) => (article.sourceHash ? [[article.id, article.sourceHash] as const] : [])),
    ...sources.map((article) => [article.id, translationSource(article).hash] as const),
  ]);
  for (const version of versions.sort((a, b) => languages.indexOf(a.language) - languages.indexOf(b.language))) {
    if (!version.automatic || version.sourceHash === hashes.get(version.articleId)) {
      out.set(version.articleId, [...(out.get(version.articleId) ?? []), { language: version.language, slug: version.slug ?? slugs.get(version.articleId)!, title: version.title }]);
    }
  }
  return out;
}

/**
 * Where an article reads in each language (docs/plan.md: "hreflang and the sitemap list only the languages a page is
 * translated into"): its default-language address, and each live language it has a current version in, at its slug there.
 */
export async function articleAddresses(projectSlug: string, slug: string): Promise<Record<string, string>> {
  const article = await prisma.article.findFirst({ where: { project: { slug: projectSlug }, slug, ...servedArticle }, select: { id: true, projectId: true, slug: true } });
  if (!article) {
    return {};
  }
  const languages = await portalLanguages(article.projectId);
  const versions = (await translatedInto([article], languages.live)).get(article.id) ?? [];
  return Object.fromEntries([[languages.default, `/help/${slug}`], ...versions.map((version) => [version.language, `/help/${version.slug}`])]);
}

/** A page showing article `slug` in its place (the docs home, a tab's), at its own `path` in every language the article reads in. */
export async function landingAddresses(projectSlug: string, slug: string, path: string): Promise<Record<string, string>> {
  return Object.fromEntries(Object.keys(await articleAddresses(projectSlug, slug)).map((language) => [language, path]));
}

/**
 * The article `slug` names at this address (docs/plan.md, Languages: each language its own slug), looked up in order: its
 * slug in the address's language; its default-language slug; an old slug in the address's language; another language's
 * slug, in their Settings order; another language's old slug, the newest. `slug`: its default-language slug (what the rest
 * of the docs read it by); `own`: its slug in the address's language (the default's where it has none yet). Only an
 * article this reader sees on its page counts (readable, or shown with a lock, which its default slug shows them too), so no
 * other address of a hidden, AI-only or restricted article leads to it. Null: none (a tab's, a collection's, or nothing).
 */
export const articleNamed = cache(async (projectSlug: string, slug: string): Promise<{ slug: string; own: string } | null> => {
  const [{ language, defaultLanguage }, project] = await Promise.all([
    portalLanguage().catch(() => ({ language: null, defaultLanguage: null })),
    prisma.project.findUnique({ where: { slug: projectSlug }, select: { id: true } }),
  ]);
  if (!project) {
    return null;
  }
  const other = language && defaultLanguage && language !== defaultLanguage ? language : null;
  const projectId = project.id;
  const article = published;
  const select = { article: { select: { id: true, slug: true } } } as const;
  // ponytail: up to this many articles share a slug across the other languages (current or old) before one this reader
  // sees is missed; raise it if teams reuse a slug that often.
  const take = 20;
  const articles = (rows: { article: { id: string; slug: string } | null }[]) => rows.flatMap((row) => (row.article ? [row.article] : []));
  // Each by an index ((projectId, language, slug), (projectId, slug)), all at once. In order, the first this reader sees on
  // its page decides: one they don't (hidden, AI only, restricted) never hides one behind it.
  const candidates = (
    await Promise.all([
      other ? prisma.articleTranslation.findMany({ where: { projectId, language: other, slug, article }, select }).then(articles) : [],
      prisma.article.findMany({ where: { projectId, slug, ...article }, select: { id: true, slug: true } }),
      other
        ? prisma.articleOldSlug.findMany({ where: { projectId, language: other, slug, article }, orderBy: { createdAt: "desc" }, select }).then(articles)
        : prisma.docsRedirect.findMany({ where: { projectId, slug, article }, select }).then(articles),
      prisma.articleTranslation.findMany({ where: { projectId, slug, article }, orderBy: [{ projectLanguage: { createdAt: "asc" } }, { id: "asc" }], take, select }).then(articles),
      prisma.articleOldSlug.findMany({ where: { projectId, slug, article }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take, select }).then(articles),
    ])
  ).flat();
  // One article found by several lookups is checked once, at its first place; no more than `take` of them in all.
  const ordered = [...new Map(candidates.map((candidate) => [candidate.id, candidate])).values()].slice(0, take);
  if (ordered.length === 0) {
    return null;
  }
  // Which are served at all (not hidden, AI only, or a draft), in one query: only those are checked in full (articleAt,
  // cached for the page that reads it next), in order, the first this reader sees (or sees with a lock) deciding.
  const served = new Set((await prisma.article.findMany({ where: { id: { in: ordered.map((candidate) => candidate.id) }, ...servedArticle }, select: { id: true } })).map((row) => row.id));
  let found: { id: string; slug: string } | undefined;
  for (const candidate of ordered) {
    if (served.has(candidate.id) && (await articleAt(projectSlug, candidate.slug))) {
      found = candidate;
      break;
    }
  }
  if (!found) {
    return null;
  }
  const version = other && (await prisma.articleTranslation.findUnique({ where: { articleId_language: { articleId: found.id, language: other } }, select: { slug: true } }));
  return { slug: found.slug, own: version?.slug ?? found.slug };
});

/**
 * The language switcher's target for `path` (the portal's own, without a prefix) read in `from`, in `to` (docs/plan.md,
 * Languages: "the switcher links each language's own slug, found by the article"): an article's page at its slug in `to`
 * (its default-language one where it has none there). Null for any other path (the same page there): only a path built
 * here is ever returned, never the one asked about. `defaultLanguage`: the project's.
 */
export async function pathIn(projectSlug: string, path: string, from: string, to: string, defaultLanguage: string): Promise<string | null> {
  const match = /^\/help\/([^/]+)$/.exec(path);
  let slug: string;
  try {
    slug = decodeURIComponent(match?.[1] ?? "");
  } catch {
    // A malformed address (/help/%E0): no article's.
    return null;
  }
  // Only for someone who may read the portal: a private one's articles are named to nobody else.
  const project = slug && from !== to ? await readableProject(projectSlug) : null;
  if (!project) {
    return null;
  }
  const article = { projectId: project.id, ...published };
  const select = { id: true, slug: true } as const;
  const [version, byDefault] = await Promise.all([
    from !== defaultLanguage ? prisma.articleTranslation.findFirst({ where: { projectId: project.id, language: from, slug, article }, select: { article: { select } } }) : null,
    prisma.article.findFirst({ where: { ...article, slug }, select }),
  ]);
  const found = version?.article ?? byDefault;
  // Only an article this reader sees: another's slug says nothing about it.
  if (!found || !(await articleAt(projectSlug, found.slug))) {
    return null;
  }
  const own = to === defaultLanguage ? found.slug : ((await prisma.articleTranslation.findUnique({ where: { articleId_language: { articleId: found.id, language: to } }, select: { slug: true } }))?.slug ?? found.slug);
  return `/help/${encodeURIComponent(own)}`;
}

/** A published article on the portal (unless it's hidden or AI only) that this reader may read, once per request (its page and its metadata both read it). */
export const publishedArticle = cache(async (projectSlug: string, slug: string) => {
  const found = await articleAt(projectSlug, slug);
  return found?.kind === "article" ? found.article : null;
});

/**
 * A published article on the portal that this reader may not read, but that "People without
 * access" shows them with a lock: only its title, its collection and its tab, never what it says.
 */
export const lockedForReader = cache(async (projectSlug: string, slug: string) => {
  const found = await articleAt(projectSlug, slug);
  return found?.kind === "locked" ? found.locked : null;
});

export type LockedArticle = NonNullable<Awaited<ReturnType<typeof lockedForReader>>>;

/** A project's collections with who may read them (and their tab), once per request: every article looked up shares them. */
const collectionLevels = cache((projectId: string) =>
  prisma.collection.findMany({
    where: { projectId },
    select: { id: true, parentId: true, ...levelSelect, tab: { select: { slug: true, ...levelSelect } } },
  }),
);

/**
 * What article `articleId` is to `reader`, by the levels its page decides it by (articleAt): one they may read, one shown to
 * them with a lock, or hidden from them (null). For a caller with no page's request (the API).
 */
export async function articleSeenAs(projectId: string, articleId: string, reader: Reader): Promise<"read" | "locked" | null> {
  const article = await prisma.article.findUnique({ where: { id: articleId }, select: { ...levelSelect, collection: { select: { id: true } } } });
  if (!article) {
    return null;
  }
  const up = article.collection ? ancestry(await collectionLevels(projectId), article.collection.id) : [];
  const levels = [article.collection ? up.at(-1)?.tab : await firstTabLevel(projectId), ...up.toReversed(), article];
  return readable(reader, ...levels) ? "read" : locks(...levels) ? "locked" : null;
}

/** What article `slug` is to this reader: one they may read, one locked for them, or nothing (missing, or hidden from them). */
const articleAt = cache(async (projectSlug: string, slug: string) => {
  const found = await prisma.article.findFirst({
    where: { project: { slug: projectSlug }, slug, ...servedArticle },
    select: {
      id: true,
      keywords: true,
      projectId: true,
      publicId: true,
      ...levelSelect,
      title: true,
      body: true,
      content: true,
      publishedAt: true,
      showUpdatedDate: true,
      listing: true,
      description: true,
      noindex: true,
      revisedAt: true,
      sample: true,
      collection: { select: { id: true, slug: true, name: true } },
      project: { select: { name: true } },
    },
  });
  if (!found) {
    return null;
  }
  // At another language's address, its version there while it's current (docs/plan.md, "A page not yet translated"); else
  // the default language's, marked so: `language` is what its text is in, `untranslated` that it isn't the address's.
  const { language: asked, defaultLanguage } = await portalLanguage().catch(() => ({ language: null, defaultLanguage: null }));
  const other = asked && defaultLanguage && asked !== defaultLanguage ? asked : null;
  const version = other ? (await currentVersions([found], [other])).get(found.id)?.[0] : undefined;
  const { id: _id, keywords: _keywords, ...article } = {
    ...found,
    ...(version && { title: version.title, description: version.description, body: version.body, content: version.content }),
    language: version ? version.language : (defaultLanguage ?? null),
    untranslated: !!other && !version,
  };
  // Its collection and the ones it's in, up to its top-level one (which has its tab); in none, the first tab.
  const up = article.collection
    ? ancestry(
        await collectionLevels(article.projectId),
        article.collection.id,
      )
    : [];
  const levels = [article.collection ? up.at(-1)?.tab : await firstTabLevel(article.projectId), ...up.toReversed(), article];
  const { revisedAt, collection, ...rest } = article;
  const where = {
    collection: collection && { slug: collection.slug, name: collection.name },
    /** The docs tab it's in (its collection's top-level one's), for the way back to it. */
    tab: up.at(-1)?.tab?.slug ?? null,
  };
  // For some readers only: as good as missing to everyone else, unless it's shown to them with a lock.
  const isRestricted = restricted(levels);
  const reader = isRestricted ? await currentReader(article.projectId) : null;
  if (!readable(reader, ...levels)) {
    if (!locks(...levels)) {
      return null;
    }
    // Its collection and tab only if this reader sees them listed (readable, or locked too): a hidden
    // one's name stays hidden.
    const above = levels.slice(0, -1);
    const shown = (chain: typeof levels) => readable(reader, ...chain) || locks(...chain);
    const locked = {
      collection: shown(above) ? where.collection : null,
      tab: shown(above.slice(0, 1)) ? where.tab : null,
    };
    // Picked field by field: nothing of what it says.
    return {
      kind: "locked" as const,
      locked: { slug, publicId: article.publicId, title: article.title, language: article.language, untranslated: article.untranslated, ...locked, signedIn: reader?.signedIn ?? false },
    };
  }
  // "Updated <date>" only once changes went live after it was published, unless the team turned it off.
  const updatedAt = article.showUpdatedDate && revisedAt && article.publishedAt && revisedAt > article.publishedAt ? revisedAt : null;
  return {
    kind: "article" as const,
    article: {
      ...rest,
      ...where,
      updatedAt,
      /** For some readers only: never kept by shared caches. */
      restricted: isRestricted,
      doc: displayDoc(article),
    },
  };
});

/**
 * Where a page that had `slug` is now (its path; `article`, its slug if it's an article), when no page
 * has `slug` any more: only if this reader may read it there, or sees it with a lock (an article, or a
 * tab or collection with something to read), so a redirect never shows that a draft, hidden or
 * restricted page is there.
 */
async function movedPage(projectSlug: string, slug: string): Promise<{ path: string; article: string | null } | null> {
  const redirect = await prisma.docsRedirect.findFirst({
    where: { slug, project: { slug: projectSlug } },
    select: { tab: { select: { slug: true } }, collection: { select: { slug: true } }, article: { select: { slug: true, deletedAt: true } } },
  });
  const article = redirect?.article;
  if (article) {
    // A deleted article's slug may be another's now. (On a page, articleNamed found it first, in the address's language.)
    return !article.deletedAt && (await articleAt(projectSlug, article.slug)) ? { path: `/help/${article.slug}`, article: article.slug } : null;
  }
  const to = redirect?.tab ?? redirect?.collection;
  const page = to && (await listingPage(projectSlug, to.slug));
  // The first tab's old slug goes to /help.
  return page ? { path: page.kind === "redirect" ? page.path : `/help/${to.slug}`, article: null } : null;
}

/**
 * Whether /help/<slug> is an article's page, or an old address of one, whoever's reading: so the proxy sends it to its
 * Markdown when that's what's asked for (a tab's or collection's page has none). Reader-blind; the Markdown route decides.
 */
export async function isArticleSlug(projectSlug: string, slug: string): Promise<boolean> {
  const project = { slug: projectSlug };
  const [article, moved, version, old] = await Promise.all([
    prisma.article.findFirst({ where: { project, slug, ...servedArticle }, select: { id: true } }),
    prisma.docsRedirect.findFirst({ where: { project, slug, article: { deletedAt: null } }, select: { id: true } }),
    // A language's slug, current or old (docs/plan.md, Languages).
    prisma.articleTranslation.findFirst({ where: { slug, article: { project, ...servedArticle } }, select: { id: true } }),
    prisma.articleOldSlug.findFirst({ where: { slug, article: { project, deletedAt: null } }, select: { id: true } }),
  ]);
  return Boolean(article ?? moved ?? version ?? old);
}

const holding = { articles: { some: servedArticle } } satisfies Prisma.CollectionWhereInput;
/** A collection with a page: a served article in it or under it. ponytail: two levels down, as broken-links.ts counts them. */
const filledCollection = { OR: [holding, { children: { some: { OR: [holding, { children: { some: holding } }] } } }] } satisfies Prisma.CollectionWhereInput;
/** An API reference with a page: published, with an operation shown. */
export const shownReference = { publishedAt: { not: null }, shownCount: { gt: 0 } } satisfies Prisma.ApiReferenceWhereInput;
/** A tab with such a collection, a served article as its page, or such a reference. */
const filledTab = {
  OR: [{ collections: { some: filledCollection } }, { landingArticle: servedArticle }, { apiReferences: { some: shownReference } }],
} satisfies Prisma.DocsTabWhereInput;

/**
 * Whether `/help/<slug>` is one of the help center's pages, whoever's reading: a served article's (by any of its slugs, or an
 * old one), or a tab's, collection's or API reference's with something to read (an empty one, or a draft reference, has none).
 * ponytail: seven indexed lookups; only asked where a team's rule is saved from the address.
 */
export async function isHelpCenterSlug(projectSlug: string, slug: string): Promise<boolean> {
  const project = { slug: projectSlug };
  const article = { project, ...servedArticle };
  const select = { id: true };
  const found = await Promise.all([
    prisma.article.findFirst({ where: { ...article, slug }, select }),
    prisma.docsRedirect.findFirst({ where: { project, slug, OR: [{ article: servedArticle }, { collection: filledCollection }, { tab: filledTab }] }, select }),
    prisma.articleTranslation.findFirst({ where: { slug, article }, select }),
    prisma.articleOldSlug.findFirst({ where: { slug, article }, select }),
    prisma.docsTab.findFirst({ where: { project, slug, ...filledTab }, select }),
    prisma.collection.findFirst({ where: { project, slug, ...filledCollection }, select }),
    isShownReference(projectSlug, slug),
  ]);
  return found.some(Boolean);
}

/** Whether API reference `slug` has pages (its own and its operations'): published, with an operation shown. */
export async function isShownReference(projectSlug: string, slug: string): Promise<boolean> {
  return Boolean(await prisma.apiReference.findFirst({ where: { project: { slug: projectSlug }, slug, ...shownReference }, select: { id: true } }));
}

/** Where an article that had `slug` is now (its current slug), for its .md and the widget: as movedPage. */
/** An article's ID (Article.publicId): `a_` and 8 lowercase letters and digits, which no slug can be (they have no `_`). */
export const ARTICLE_ID = /^a_[a-z0-9]{8}$/;

/** How operations taking a live article by its default-language slug or its ID (ARTICLE_ID) describe that input. */
export const ARTICLE_REF = "The article's slug (the end of its address, /help/<slug>, in the default language) or its ID (`a_…`, from its `id`)";

/**
 * The article read at the slug an ID led to, if it's still the one asked for: renamed and its slug reused
 * between the two reads, it's another article, and the reader gets "not found" rather than that one.
 */
export function stillAsked<T extends { publicId: string }>(asked: string, byId: boolean, found: T | null): T | null {
  return byId && found?.publicId !== asked ? null : found;
}

/** The slug of the live article with ID `id` in the project (null for none, or for a slug), for the widget to open it by. */
export async function articleById(projectSlug: string, id: string): Promise<string | null> {
  if (!ARTICLE_ID.test(id)) {
    return null;
  }
  const article = await prisma.article.findFirst({ where: { publicId: id, deletedAt: null, project: { slug: projectSlug } }, select: { slug: true } });
  return article?.slug ?? null;
}

export async function movedArticle(projectSlug: string, slug: string): Promise<string | null> {
  return (await movedPage(projectSlug, slug))?.article ?? null;
}

/** An article as Markdown, its title as the heading: /help/<slug>.md and "Copy as Markdown" (images signed for its reader). */
export async function articleMarkdown(article: { title: string; doc: Doc }): Promise<string> {
  const title = { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: article.title }] };
  return `${toMarkdown({ type: "doc", content: [title, ...(article.doc.content ?? [])] }, { mediaUrls: await mediaUrls(article.doc) })}\n`;
}

/** How many articles the docs' home lists as popular, and over how many days their views count. */
export const POPULAR_ARTICLES = 5;
const POPULAR_DAYS = 30;

/**
 * "Popular articles" (Customize → Docs home): the most-viewed articles of the last 30 days among
 * those this reader sees in `docs` (all of the docs, or one tab's) and may open (locked ones left
 * out), most viewed first; articles nobody viewed aren't popular.
 */
export async function popularArticles(
  projectSlug: string,
  docs: { collections: DocsCollection[]; uncollected: DocsArticleLink[] },
  take = POPULAR_ARTICLES,
): Promise<DocsArticleLink[]> {
  const collections = (list: DocsCollection[]): DocsArticleLink[] => list.flatMap((c) => [...c.articles, ...collections(c.collections)]);
  const readable = new Map(
    [...collections(docs.collections), ...docs.uncollected].filter((article) => !article.locked).map((article) => [article.slug, article]),
  );
  if (readable.size === 0) {
    return [];
  }
  const since = new Date(Date.now() - POPULAR_DAYS * 24 * 60 * 60 * 1000);
  const top = await prisma.articleViewDay.groupBy({
    by: ["articleId"],
    where: { day: { gte: since }, article: { ...listedArticle, project: { slug: projectSlug }, slug: { in: [...readable.keys()] } } },
    _sum: { views: true },
    orderBy: [{ _sum: { views: "desc" } }, { articleId: "asc" }],
    take,
  });
  const slugs = new Map(
    (await prisma.article.findMany({ where: { id: { in: top.map((row) => row.articleId) } }, select: { id: true, slug: true } })).map((a) => [a.id, a.slug]),
  );
  return top.flatMap((row) => {
    const article = readable.get(slugs.get(row.articleId) ?? "");
    return article ? [article] : [];
  });
}

/**
 * A portal tab's "Popular articles" (popularArticles of `view`), only where the team shows them
 * (Customize → Docs home) or in Customize's `preview`, where the setting changes before it's saved:
 * not looked up for nothing.
 */
export async function shownPopularArticles(projectSlug: string, view: { collections: DocsCollection[]; uncollected: DocsArticleLink[] }, { preview }: { preview: boolean }) {
  if (!preview && !(await prisma.project.findUnique({ where: { slug: projectSlug }, select: { docsPopular: true } }))?.docsPopular) {
    return [];
  }
  return popularArticles(projectSlug, view);
}

/** How many related articles the end of an article lists. */
export const RELATED_ARTICLES = 3;
/** Two articles' average sections at least this alike are related. ponytail: not calibrated yet; tune with real docs. */
const RELATED_MIN_SIMILARITY = 0.5;

/**
 * What the end of article `slug` links to for this reader, from what they see in `docs` and may
 * open (locked ones left out), in its tab only: the articles before and after it in reading order,
 * through its tab's collections (into the next collection at a collection's end) and then the
 * articles in none, as the tree lists them; and up to RELATED_ARTICLES related ones, closest in
 * meaning first (the average of their sections' embeddings, the ones AI answers use; at least
 * RELATED_MIN_SIMILARITY alike), then the rest of its collection.
 * Never itself, nor the previous or next one. An unlisted article has no place in the order: no
 * previous or next.
 */
export async function articleEnd(projectSlug: string, slug: string, collection: string | null, tab: string | null, docs: DocsContents) {
  const open = (articles: DocsArticleLink[]) => articles.filter((a) => !a.locked);
  const inOrder = (view: { collections: DocsCollection[]; uncollected: DocsArticleLink[] }) =>
    open([...everyCollection(view.collections).flatMap((c) => c.articles), ...view.uncollected]);
  // Its tab (`tab`: its collection's, from the article itself, listed or not; in none, the first, which has the articles
  // in none), or the docs without tabs. Tabs are separate sets of docs: nothing here leads into another, so a tab with
  // nothing this reader may read has nothing to link to.
  const view = docs.tabs.length > 0 ? docs.tabs.find((t) => t.slug === (tab ?? docs.home)) : docs;
  if (!view) {
    return { previous: null, next: null, related: [] };
  }
  const order = inOrder(view);
  const at = order.findIndex((a) => a.slug === slug);
  const previous = at > 0 ? order[at - 1]! : null;
  const next = at >= 0 ? (order[at + 1] ?? null) : null;
  const taken = new Set([slug, previous?.slug, next?.slug]);
  const candidates = new Map(order.filter((a) => !taken.has(a.slug)).map((a) => [a.slug, a]));
  const closest =
    candidates.size === 0
      ? []
      : // ponytail: averages the tab's sections on every view (about 30 ms for a tab of 300 articles of 10
        // sections each, growing with the tab); past that, store one averaged vector per article as it's embedded.
        await prisma.$queryRaw<{ slug: string }[]>`
          WITH mine AS (
            SELECT avg(c.embedding) AS v
            FROM article_chunk c
            JOIN article a ON a.id = c."articleId"
            JOIN project p ON p.id = a."projectId"
            WHERE p.slug = ${projectSlug} AND a.slug = ${slug} AND a."deletedAt" IS NULL
          ),
          theirs AS (
            SELECT a.slug, avg(c.embedding) AS v
            FROM article a
            JOIN project p ON p.id = a."projectId"
            JOIN article_chunk c ON c."articleId" = a.id
            WHERE p.slug = ${projectSlug} AND a."deletedAt" IS NULL AND a.slug = ANY(${[...candidates.keys()]}::text[])
            GROUP BY a.slug
          )
          SELECT theirs.slug
          FROM theirs, mine
          WHERE theirs.v <=> mine.v <= ${1 - RELATED_MIN_SIMILARITY}
          ORDER BY theirs.v <=> mine.v, theirs.slug
          LIMIT ${RELATED_ARTICLES}`;
  const sameCollection = (collection && everyCollection(view.collections).find((c) => c.slug === collection)?.articles) || [];
  const related = [...new Set([...closest.map((row) => row.slug), ...sameCollection.map((a) => a.slug)])]
    .flatMap((s) => candidates.get(s) ?? [])
    .slice(0, RELATED_ARTICLES);
  return { previous, next, related };
}
