import { prisma } from "@tuti/db";
import type { Language } from "@tuti/shared/languages";

import type { PortalFile } from "./file";

import { currentEntryVersions, READER_ORDER } from "@/server/changelog-queries";
import { visibleEntry } from "@/lib/reader-groups";
import { portalAddress } from "@/server/custom-domains";
import { languagePrefix } from "@/lib/language-addresses";
import { pageLanguages } from "@/server/language-addresses";
import { boardPath, changelogPath, postPath } from "@/lib/post-urls";
import { portalPathOn } from "@/lib/portal-products";
import { SIGNED_OUT } from "@/lib/read-access";
import { shownOperations } from "@/server/api-reference-queries";
import {
  translatedInto,
  type DocsArticleLink,
  type DocsCollection,
  docsContents,
  docsTabPath,
  everyCollection,
  listedArticle,
  readableArticle,
  servedArticle,
  tabLanding,
  tabLandingSlug,
} from "@/server/docs-queries";
import { PORTAL_BOARDS, SIGNED_OUT_VIEWER, visiblePosts } from "@/server/post-visibility";



/** The most URLs a sitemap may list. */
const MAX_URLS = 50_000;

const newest = (dates: (Date | undefined)[]) => dates.reduce<Date | undefined>((a, b) => (!b || (a && a > b) ? a : b), undefined);

/**
 * The portal's public pages for search engines: home, boards, posts, the
 * roadmap, the changelog and the docs (with their tabs', collections' and API references' pages, and each operation's,
 * dated by when its reference's spec last changed), each with when it
 * last changed (a tab's or collection's: the newest of itself, the collections in it and the articles listed here in them, and a tab's
 * references). Merged posts
 * (they redirect), drafts, articles that aren't listed everywhere or block search indexing,
 * pages for signed-in readers or some groups only (and tabs with nothing else), sample content (server/sample-content.ts),
 * the sign-in pages and an off product's pages are left out.
 */
export async function sitemapFile(slug: string): Promise<PortalFile | null> {
  const project = await prisma.project.findUnique({
    where: { slug },
    select: {
      id: true,
      productsOff: true,
      boards: { where: PORTAL_BOARDS, orderBy: { createdAt: "asc" }, select: { id: true, slug: true, updatedAt: true } },
      // Public posts only (post-visibility.ts).
      posts: {
        where: { duplicateOfId: null, sample: false, ...visiblePosts(SIGNED_OUT_VIEWER) },
        orderBy: { updatedAt: "desc" },
        take: MAX_URLS,
        select: { boardId: true, number: true, title: true, updatedAt: true, board: { select: { slug: true } } },
      },
      // Not sample collections: the portal shows no name or text of theirs, so their edits change no page.
      collections: { where: { sample: false }, select: { slug: true, updatedAt: true } },
      docsTabs: { select: { slug: true, updatedAt: true } },
      apiReferences: { select: { slug: true, updatedAt: true } },
      changelogEntries: { where: { publishedAt: { not: null }, sample: false, ...visibleEntry(SIGNED_OUT) }, orderBy: READER_ORDER, select: { id: true, number: true, slug: true, updatedAt: true, title: true, body: true, content: true } },
    },
  });
  if (!project) {
    return null;
  }
  // For search engines, like llms.txt: what's for everyone (nothing for signed-in readers or some groups only). The first tab is /help.
  const [articles, docs] = await Promise.all([
    prisma.article.findMany({
      where: { projectId: project.id, ...listedArticle, noindex: false, sample: false, ...(await readableArticle(project.id, SIGNED_OUT)) },
      orderBy: { slug: "asc" },
      select: { id: true, slug: true, updatedAt: true },
    }),
    docsContents(slug, { reader: SIGNED_OUT, locks: false }),
  ]);
  // A tab showing an article in its place (its first, or one the team picked): that article's edits change its page, even
  // when it's unlisted or kept from search engines (still only one everyone may read).
  const landingSlugs = docs.tabs.flatMap((tab) => tabLandingSlug(tab) ?? []);
  const landingRows =
    landingSlugs.length > 0
      ? await prisma.article.findMany({
          where: { projectId: project.id, ...servedArticle, sample: false, slug: { in: landingSlugs }, ...(await readableArticle(project.id, SIGNED_OUT)) },
          select: { id: true, slug: true, updatedAt: true },
        })
      : [];
  const landings = new Map(landingRows.map((article) => [article.slug, article.updatedAt]));
  const landingDate = (tab: (typeof docs.tabs)[number]) => {
    const landing = tabLandingSlug(tab);
    return landing ? landings.get(landing) : undefined;
  };
  // Only the articles listed here count: a hidden one's edit never shows in its tab's or collection's date.
  const articleDates = new Map(articles.map((article) => [article.slug, article.updatedAt]));
  const collectionDates = new Map(project.collections.map((collection) => [collection.slug, collection.updatedAt]));
  const tabDates = new Map(project.docsTabs.map((tab) => [tab.slug, tab.updatedAt]));
  // Only the ones docsContents lists (published, with something on the help center, in a tab for everyone).
  const referenceDates = new Map(project.apiReferences.map((reference) => [reference.slug, reference.updatedAt]));
  const referencesDates = (list: { slug: string }[]) => list.map((reference) => referenceDates.get(reference.slug));
  const operations = [...(await shownOperations(slug, docs.references.map((reference) => reference.slug)))].flatMap(([reference, shown]) =>
    shown.operations.map((operation) => ({ path: `/help/${reference}/${operation.slug}`, lastmod: shown.changedAt })),
  );
  const homeReferences = (docs.tabs.find((tab) => tab.slug === docs.home) ?? (docs.tabs.length === 0 ? docs : null))?.references ?? [];
  const datesOf = (links: DocsArticleLink[]) => links.flatMap((link) => articleDates.get(link.slug) ?? []);
  // A collection's own and the ones in it: their pages show the names and descriptions of the collections in them.
  const datesIn = (collection: DocsCollection): (Date | undefined)[] => [
    collectionDates.get(collection.slug),
    ...datesOf(collection.articles),
    ...collection.collections.flatMap(datesIn),
  ];
  const latestPost = project.posts[0]?.updatedAt;
  // A tab showing an article in its place is that article's page: in the languages it's translated into, as the article's own.
  // As the tab's page resolves it (tabLanding: an article picked there that's since moved to another tab is its overview),
  // and one everyone may read.
  const articleTabs = new Set(
    await Promise.all(
      docs.tabs.map(async (tab) => ((await tabLanding(slug, docs, tab)).kind === "article" && landings.has(tabLandingSlug(tab) ?? "") ? tab.slug : null)),
    ),
  );
  const showsArticle = (tab: (typeof docs.tabs)[number] | undefined) => !!tab && articleTabs.has(tab.slug);

  // An article's page in the live languages it's translated into, each at its own slug there (docs/plan.md, "A page not yet
  // translated": the sitemap lists only those).
  const [portal, languages] = await Promise.all([portalAddress(slug), pageLanguages(slug)]);
  const live = languages?.live ?? [];
  // Which versions are current, read without any version's text (translatedInto).
  // ponytail: an entry's current versions are read with its text (to compare with its hash); a stored hash if entries grow many.
  const [translations, landingTranslations, entryTranslations] = await Promise.all([
    translatedInto(articles, live),
    translatedInto(landingRows, live),
    currentEntryVersions(project.changelogEntries, live.filter((code) => code !== languages?.default)),
  ]);
  // A tab (or the docs home) showing an article in its place: in the languages that article is translated into, at its own path.
  const landingLanguages = new Map(landingRows.map((row) => [row.slug, (landingTranslations.get(row.id) ?? []).map((version) => version.language)]));
  const tabLanguages = (tab: (typeof docs.tabs)[number] | undefined, path: string): [string, string][] =>
    tab && showsArticle(tab) ? (landingLanguages.get(tabLandingSlug(tab) ?? "") ?? []).map((language): [string, string] => [language, path]) : [];
  // `teamText`: an article's, post's or changelog entry's page, in the default language only until it has translations (see
  // portalPageMetadata); `inLanguages`: the paths an article's has in the languages it's translated into.
  const pages: { path: string; lastmod?: Date; teamText?: boolean; inLanguages?: [string, string][] }[] = [
    { path: "", lastmod: latestPost },
    ...project.boards.map((board) => ({
      path: boardPath(board),
      lastmod: newest([board.updatedAt, ...project.posts.filter((post) => post.boardId === board.id).map((post) => post.updatedAt)]),
    })),
    { path: "/roadmap", lastmod: latestPost },
    { path: "/changelog", lastmod: newest(project.changelogEntries.map((entry) => entry.updatedAt)) },
    // An entry's page in the live languages it's translated into (docs/plan.md L17), at the same path under each's prefix.
    ...project.changelogEntries.map((entry) => ({
      path: changelogPath(entry),
      lastmod: entry.updatedAt,
      teamText: true,
      inLanguages: (entryTranslations.get(entry.id) ?? []).map((version): [string, string] => [version.language, changelogPath(entry)]),
    })),
    {
      path: "/help",
      lastmod: newest([...articles.map((article) => article.updatedAt), ...referencesDates(homeReferences)]),
      // The tab /help shows: the first, or the first with something to read (as docsHome).
      teamText: showsArticle(docs.tabs.find((tab) => tab.slug === docs.home) ?? docs.tabs[0]),
      inLanguages: tabLanguages(docs.tabs.find((tab) => tab.slug === docs.home) ?? docs.tabs[0], "/help"),
    },
    ...docs.tabs
      .filter((tab) => tab.slug !== docs.home)
      .map((tab) => ({
        path: docsTabPath(docs, tab.slug),
        lastmod: newest([tabDates.get(tab.slug), landingDate(tab), ...tab.collections.flatMap(datesIn), ...datesOf(tab.uncollected), ...referencesDates(tab.references)]),
        teamText: showsArticle(tab),
        inLanguages: tabLanguages(tab, docsTabPath(docs, tab.slug)),
      })),
    ...docs.references.map((reference) => ({ path: `/help/${reference.slug}`, lastmod: referenceDates.get(reference.slug) })),
    ...operations,
    ...everyCollection(docs.collections)
      .filter((collection) => !collection.sample)
      .map((collection) => ({
        path: `/help/${collection.slug}`,
        lastmod: newest(datesIn(collection)),
      })),
    ...articles.map((article) => ({
      path: `/help/${article.slug}`,
      lastmod: article.updatedAt,
      teamText: true,
      inLanguages: (translations.get(article.id) ?? []).map((version): [string, string] => [version.language, `/help/${version.slug}`]),
    })),
    // Posts last, newest first: past the limit, the oldest are the ones left out.
    // ponytail: one file of up to 50,000 URLs; a sitemap index of several files when a portal outgrows it.
    ...project.posts.map((post) => ({ path: postPath(post), lastmod: post.updatedAt, teamText: true })),
  ]
    // Not an off product's pages (docs/plan.md ST37): they're missing.
    .filter((page) => portalPathOn(page.path, project.productsOff))
    .slice(0, MAX_URLS);
  const escape = (url: string) => url.replace(/&/g, "&amp;");
  // A page in the live languages too (docs/plan.md, Languages): each language's address listed, each with every language's
  // as alternates (and x-default, the default language's).
  const url = (loc: string, lastmod: Date | undefined, alternates: string) =>
    // lastmod before the alternates: the sitemap schema puts its own elements before other namespaces'.
    `<url><loc>${escape(loc)}</loc>${lastmod ? `<lastmod>${lastmod.toISOString()}</lastmod>` : ""}${alternates}</url>`;
  const alternate = (hreflang: string, href: string) => `<xhtml:link rel="alternate" hreflang="${hreflang}" href="${escape(href)}"/>`;
  const sitemap = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...pages
      .flatMap(({ path, lastmod, teamText, inLanguages = [] }) => {
        if ((teamText && inLanguages.length === 0) || live.length === 0 || !languages) {
          return [url(`${portal}${path}`, lastmod, "")];
        }
        const others = teamText ? inLanguages : live.map((code): [string, string] => [code, path]);
        const addresses = [[languages.default, `${portal}${path}`], ...others.map(([code, at]) => [code, `${portal}${languagePrefix(code as Language)}${at}`])];
        const alternates = [...addresses.map(([code, href]) => alternate(code!, href!)), alternate("x-default", `${portal}${path}`)].join("");
        return addresses.map(([, href]) => url(href!, lastmod, alternates));
      })
      // Within the limit with each language's addresses too (the oldest posts left out first).
      .slice(0, MAX_URLS),
    "</urlset>",
  ].join("\n");
  return { body: sitemap, headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=300" } };
}
