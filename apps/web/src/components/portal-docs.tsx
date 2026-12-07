import { ARTICLE_SUMMARY_ID, ARTICLE_TITLE_ID, docHeadings, type Heading } from "@tuti/content";
import { RichText } from "@tuti/content/react";
import type { ApiOperation } from "@tuti/shared/api-reference";
import { answersEnabled } from "@tuti/shared";
import { MESSAGES } from "@tuti/shared/messages";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, FileTextIcon, LanguagesIcon, LockIcon } from "lucide-react";
import { createTranslator } from "next-intl";
import Link from "next/link";
import { Fragment } from "react";

import { Method } from "@/components/api-method";
import { ArticleActions, ArticleUpdated } from "@/components/article-actions";
import { ApiReferenceLanding } from "@/components/portal-api-operation";
import { articleLinkRenderer } from "@/components/article-links";
import { AskQuestionBar, CantFindIt } from "@/components/docs-assistant";
import { DocsHomeHeader, PopularArticles, PopularChips } from "@/components/docs-home";
import { ReadingModeToggle } from "@/components/docs-reading-mode";
import { DocsSearchBox } from "@/components/docs-search-box";
import { OnThisPage } from "@/components/on-this-page";
import { DocsTreeCurrentInView } from "@/components/docs-tree-current";
import { DocsSidebarLinks, IfSidebarLinks, PortalFooter } from "@/components/portal-look";
import { ArticleFeedback, ArticleViewCount } from "@/components/article-feedback";
import { allCollections } from "@/lib/docs-level-above";
import { CodeCopyButtons } from "@/components/code-copy-buttons";
import { CollectionIcon } from "@/components/collection-icon";
import { EmptyState } from "@/components/empty-state";
import { DocsAnswer } from "@/components/docs-answer";
import { ArticleLinks, CollectionContents, LockedMark } from "@/components/docs-collections";
import { PortalPageHeader } from "@/components/portal-page-header";
import { PartRow } from "@/components/portal-nav";
import { SignInLink } from "@/components/sign-in-link";
import { buttonVariants } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { docsTabPath } from "@/lib/docs-level-above";
import { articleCount, articleHref, docsTree, type DocsTree, everyCollection } from "@/lib/docs-tree";
import { articleJsonLd, breadcrumbJsonLd } from "@/lib/portal-page-metadata";
import type { PortalDocsPage, PortalDocsView } from "@/lib/portal-docs-reads";
import type { DocsArticleLink, DocsCollection, DocsTreeCollection } from "@/server/docs-queries";
import type { DocsSearchResult } from "@/server/docs-search";
import { PortalMenuPart } from "@/components/portal-menu";
import { SampleBadge } from "@/components/sample-badge";
import { MAX_POST_TITLE } from "@/server/operations/create";
import type { PortalArticle, PortalDocs, PortalTab } from "@/server/operations/docs-portal";
import { pageTranslator, portalLanguage, portalLinks, teamLanguage } from "@/lib/portal-request";

type View<K extends PortalDocsView["kind"]> = Extract<PortalDocsView, { kind: K }>;

/** Published articles matching `query`, each with the passage that matched (locked ones by their title, with none). */
async function SearchResults({ query, results }: { query: string; results: DocsSearchResult[] }) {
  const at = await portalLinks();
  const { t } = await pageTranslator("helpCenter");
  // Titles and snippets: the team's words, in the default language under another's address (teamLanguage).
  const lang = await teamLanguage();
  if (results.length === 0) {
    return (
      <EmptyState
        title={t("noMatchFor", { q: query })}
        description={t("tryOther")}
        action={
          <Link href={at("/help")} className={buttonVariants({ variant: "outline" })}>
            {t("allArticles")}
          </Link>
        }
      />
    );
  }
  return (
    // Rows on the paper.
    <ul aria-label={t("searchResults")} className="flex flex-col">
      {results.map((result) => (
        <li key={result.slug} className="flex flex-col gap-1 border-b py-4 first:pt-0">
          <Link href={at(`/help/${result.slug}`)} className="text-[1.0625rem] font-semibold break-words hover:underline">
            {/* An API reference's operation: its method first, as the reference's cards list them, and a space after it so
                it's read as a word of its own ("POST Create a post"). */}
            {result.method && (
              <>
                <Method kind={result.method as ApiOperation["kind"]} />{" "}
              </>
            )}
            <span lang={result.lang ?? lang}>{result.title}</span>
            {result.locked && <LockedMark />}
          </Link>
          {result.snippet && <p lang={result.lang ?? lang} className="text-[0.9375rem] break-words text-muted-foreground">{result.snippet}</p>}
        </li>
      ))}
    </ul>
  );
}

/**
 * A search over every tab (`?q=` on /help; the box is in the header and on the overviews): an AI answer, when on, and the
 * results (docs.portalSearch's: with the team's address to ask, and the first board's path to send feedback, its form with
 * the question as the title).
 */
export async function DocsSearchResults({
  projectSlug,
  query,
  results,
  askAPerson,
  feedbackPath,
}: {
  projectSlug: string;
  query: string;
  results: DocsSearchResult[];
  askAPerson: { email: string } | null;
  feedbackPath: string | null;
}) {
  const at = await portalLinks();
  return (
    <div className="flex flex-col gap-8">
      <PortalPageHeader title={(await pageTranslator("helpCenter")).t("resultsFor", { q: query })} />
      {answersEnabled() && (
        <DocsAnswer
          key={query}
          projectSlug={projectSlug}
          question={query}
          feedbackHref={feedbackPath && at(`${feedbackPath}?${new URLSearchParams({ title: query.slice(0, MAX_POST_TITLE) })}`)}
          askAPerson={askAPerson}
        />
      )}
      <SearchResults query={query} results={results} />
    </div>
  );
}

/**
 * A tab's overview (`tab`; without tabs, all of the docs): its name ("Docs" on /help), its popular
 * articles, a card per top-level collection with how many articles it has, then (the first tab) the
 * articles in none.
 * Searching and asking are the header's box.
 */
async function DocsOverview({ docs, tab, view }: { docs: PortalDocs; tab: PortalTab | null; view: View<"overview"> }) {
  const at = await portalLinks();
  const { collections, uncollected, references } = tab ?? docs;
  // The docs' home (the first tab's overview, or all of the docs) has the team's heading.
  const home = !tab || tab.slug === docs.home;
  // The tab's own popular articles, not another tab's (Customize's preview: as its unsaved setting says).
  const popular = view.popular.map((article) => ({ href: at(articleHref(article)), title: article.title, lang: article.lang }));
  // "Can't find it?" on the home: how to reach the team (Ask AI is in the search above it).
  const { support } = view;
  const { t } = await pageTranslator("helpCenter");
  // The team's words (collections' names and descriptions, references' names, articles' titles): in the default language
  // under another's address (teamLanguage). Not the portal's own text around them.
  const lang = await teamLanguage();
  return (
    <div className="flex flex-col gap-8">
      {/* The home: its heading over a big box for searching and asking (the header's is the same box), and the most-read as chips. */}
      {home ? (
        <div
          data-docs-hero
          className="flex flex-col items-center gap-5 pt-2 pb-2 sm:gap-6 sm:pt-10 sm:pb-4"
        >
          <DocsHomeHeader />
          {/* The header's box gives way to it here (the same box). */}
          <DocsSearchBox askAI={answersEnabled()} hero className="w-full max-w-[46rem]" />
          <PopularChips articles={popular} />
        </div>
      ) : (
        <PortalPageHeader title={<span lang={tab.lang ?? lang}>{tab.name}</span>} />
      )}
      {collections.length === 0 && uncollected.length === 0 && references.length === 0 && (
        <EmptyState title={t("empty")} description={t("emptyDescription")} />
      )}
      {collections.length > 0 && (
        <ul aria-label={t("collections")} className="grid gap-4 sm:grid-cols-2">
          {collections.map((collection) => (
            <li key={collection.slug}>
              {/* A card: its icon on a neutral tile beside its name, description and count. */}
              <Link
                href={at(`/help/${collection.slug}`)}
                className="flex h-full gap-4 rounded-xl bg-card p-5 shadow-card ring-1 ring-card-edge transition-shadow hover:shadow-md sm:px-6"
              >
                {collection.icon && (
                  <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-lg bg-secondary text-[1.1875rem]">
                    <CollectionIcon name={collection.icon} />
                  </span>
                )}
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <h2 className="font-sans text-[1.0625rem] font-semibold break-words">
                    <span lang={collection.lang ?? lang}>{collection.name}</span>
                    {collection.locked && <LockedMark />}
                  </h2>
                  {collection.sample && <SampleBadge />}
                  {collection.description && <p lang={collection.lang ?? lang} className="line-clamp-2 text-[0.9375rem] break-words text-muted-foreground">{collection.description}</p>}
                  <div className="mt-auto pt-2">
                    <ArticleCount count={articleCount(collection)} label={t("articleCount", { count: articleCount(collection) })} />
                  </div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {references.length > 0 && (
        <ul aria-label={t("apiReferences")} className="grid gap-4 sm:grid-cols-2">
          {references.map((reference) => (
            <li key={reference.slug}>
              <Link
                href={at(`/help/${reference.slug}`)}
                className="flex h-full flex-col gap-1 rounded-xl bg-card p-5 shadow-card ring-1 ring-card-edge transition-shadow hover:shadow-md sm:px-6"
              >
                <h2 lang={lang} className="font-sans text-[1.0625rem] font-semibold break-words">{reference.name}</h2>
                <p className="text-sm font-medium text-muted-foreground">{t("apiReference")}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <PopularArticles articles={popular} />
      {uncollected.length > 0 && (
        <section aria-labelledby={collections.length > 0 ? "more-articles" : undefined} className="flex flex-col gap-3">
          {collections.length > 0 && (
            <h2 id="more-articles" className="font-sans text-[0.8125rem] font-medium text-muted-foreground">
              {t("moreArticles")}
            </h2>
          )}
          <ArticleLinks articles={uncollected} href={(slug) => at(`/help/${slug}`)} lang={lang} />
        </section>
      )}
      {support && <CantFindIt support={support} />}
    </div>
  );
}

/** A collection card's "2 articles": what this reader may open in it (none in a locked one, which shows nothing). */
function ArticleCount({ count, label }: { count: number; label: string }) {
  return count > 0 && <p className="text-sm font-medium text-muted-foreground">{label}</p>;
}

/**
 * What a page this reader may not read, but sees with a lock, says in place of what's on it: to
 * sign in (and come back here), or that they don't have access.
 */
export async function LockedMessage({ signedIn }: { signedIn: boolean }) {
  const { t, language } = await pageTranslator("helpCenter");
  return (
    <div className="flex flex-col items-start gap-3 rounded-xl border p-5">
      <p className="flex items-center gap-2 font-medium">
        <LockIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        {signedIn ? t("noAccess") : t("signInToRead")}
      </p>
      {!signedIn && <SignInLink className={buttonVariants()}>{MESSAGES[language].header.signIn}</SignInLink>}
    </div>
  );
}

/**
 * A tab's path (/help for the first; `tab` null without tabs): its overview, or the article,
 * collection or API reference it shows in its place; a locked tab, its name and LockedMessage.
 */
export async function DocsTabPage({
  project,
  page,
  path,
}: {
  project: string;
  /** docs.portalPage's, for a tab's path. */
  page: PortalDocsPage;
  /** Its own path (/help, or /help/<tab>): the canonical one of the article it shows. */
  path: string;
}) {
  const { docs, tab, view } = page;
  if (view.kind === "lockedTab" && tab) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-8">
        <PortalPageHeader
          title={tab.slug !== docs.home ? <span lang={tab.lang ?? (await teamLanguage())}>{tab.name}</span> : MESSAGES[(await pageTranslator("helpCenter")).language].header.docs}
        />
        <LockedMessage signedIn={docs.signedIn} />
        <PortalFooter docs />
      </div>
    );
  }
  switch (view.kind) {
    case "article":
      return <DocsArticle project={project} page={page} view={view} path={path} />;
    case "collection":
      return <DocsCollectionPage page={page} view={view} path={path} />;
    case "reference":
      return <ApiReferenceLanding page={page} view={view} />;
    case "overview":
      // Its cards are the collections: no tree beside them.
      return (
        <DocsLayout tree={null} current={null} overview>
          <DocsOverview docs={docs} tab={tab} view={view} />
        </DocsLayout>
      );
    default:
      return null;
  }
}

/**
 * An article's or collection's search listing and link card (portalPageMetadata: the caller adds its path). A locked
 * one: its title only, and not for search engines.
 */
/** A docs page's title, description and whether search engines may list it; `docs`: "Documentation" in the page's language. */
export function docsPageListing(
  page: { kind: "article"; article: PortalArticle } | { kind: "locked"; article: { title: string } } | { kind: "collection"; collection: DocsCollection },
  docs: string,
) {
  if (page.kind === "locked") {
    return { title: `${page.article.title} · ${docs}`, noindex: true };
  }
  if (page.kind === "collection") {
    const { name, description, locked, sample } = page.collection;
    return { title: `${name} · ${docs}`, description, noindex: locked || sample };
  }
  const { article } = page;
  return {
    title: article.title,
    description: article.description,
    article: { publishedTime: article.publishedAt, modifiedTime: article.updatedAt ?? article.publishedAt },
    // Unlisted: for people with the link, not search engines; nor one whose team blocked search indexing, nor sample content.
    noindex: article.noindex || article.sample,
  };
}

/**
 * A collection's page: its articles, then the collections in it. `path`: its own (/help/<slug>, or its tab's showing it in its
 * place).
 */
export async function DocsCollectionPage({ page, view, path = `/help/${view.collection.slug}` }: { page: PortalDocsPage; view: View<"collection">; path?: string }) {
  const [at, { prefix }] = await Promise.all([portalLinks(), portalLanguage()]);
  const { docs, site } = page;
  const { tab, parent, collection } = view;
  // The level above: the collection it's in, else its tab or all of them.
  const up = parent ? { href: `/help/${parent.slug}`, label: parent.name } : allCollections(docs, tab, (await pageTranslator("helpCenter")).t("allCollections"));
  // The team's words (its and its parent's names, its description, its articles): in the default language under another's
  // address (teamLanguage), but names and descriptions translated into the page's (their own `lang`, docs/plan.md L9).
  const lang = await teamLanguage();
  // For search engines, when it's for them: its breadcrumb as shown, Documentation first, every step (this page too) at its
  // address in the page's language, as an article's are. A tab showing it in its place is its own page: no step for it.
  const jsonLd =
    !collection.locked &&
    !collection.sample &&
    breadcrumbJsonLd(
      site,
      [{ name: (await pageTranslator("header")).t("docs"), path: "/help" }, { name: up.label, path: up.href }, { name: collection.name, path }]
        .filter((crumb, i, all) => i === all.length - 1 || ((i === 0 || crumb.path !== "/help") && crumb.path !== path))
        .map((crumb) => ({ ...crumb, path: `${prefix}${crumb.path}` })),
    );
  return (
    <DocsLayout tree={docsTree(docs, tab?.slug ?? null, collection.slug)} current={collection.slug}>
      {jsonLd}
      <div className="flex flex-col gap-8">
        <div className="flex flex-col gap-6">
          <Link lang={parent ? (parent.lang ?? lang) : "tab" in up ? (tab?.lang ?? lang) : undefined} href={at(up.href)} className="self-start text-sm font-medium text-primary hover:underline">
            {up.label}
          </Link>
          <PortalPageHeader
            title={
              // Its icon before its name.
              <span className="flex items-center gap-3">
                {collection.icon && (
                  <span className="text-muted-foreground">
                    <CollectionIcon name={collection.icon} />
                  </span>
                )}
                <span lang={collection.lang ?? lang} className="min-w-0">
                  {collection.name}
                </span>
              </span>
            }
            description={collection.description && <span lang={collection.lang ?? lang}>{collection.description}</span>}
          />
          {collection.sample && <SampleBadge />}
        </div>
        {collection.locked ? (
          <LockedMessage signedIn={docs.signedIn} />
        ) : (
          <CollectionContents
            collection={collection}
            href={(s) => at(`/help/${s}`)}
            collectionHref={(s) => at(`/help/${s}`)}
            lang={lang}
            articlesLabel={(await pageTranslator("helpCenter")).t("articles")}
          />
        )}
      </div>
    </DocsLayout>
  );
}

/**
 * Article `slug`'s page (at its own path, or a tab's showing it). A locked one (LockedArticle) has
 * its title, and LockedMessage in place of everything it says.
 */
export async function DocsArticle({
  project,
  page,
  view,
  path = `/help/${view.slug}`,
}: {
  project: string;
  page: PortalDocsPage;
  /** The article (its `slug` the default language's; `own`, its slug at this address), or one locked for this reader. */
  view: View<"article" | "locked">;
  /** Its canonical path: a tab showing it in its place, the tab's. */
  path?: string;
}) {
  const { slug, article } = view;
  const own = ("own" in view && view.own) || slug;
  const { docs, site } = page;
  const [at, lang, { language: pageLanguage, prefix }, { language: shown, t }] = await Promise.all([portalLinks(), teamLanguage(), portalLanguage(), pageTranslator("docs")]);
  // The page's own words around the article's text, in the page's language (marked so where the text is in another).
  const words = { lang: shown, inThisArticle: t("inThisArticle"), video: t("video") };
  // Its own words are in its version's language here, or the default language's (docs/plan.md, "A page not yet translated"),
  // with a line in the page's language saying so.
  const textLang = article.language ?? lang;
  // Translated here: its search data is its address here (as its canonical is); a tab showing it keeps the tab's.
  const ownPath = prefix && !article.untranslated ? `${prefix}${path === `/help/${slug}` ? `/help/${own}` : path}` : path;
  const notTranslated = article.untranslated && pageLanguage ? createTranslator({ locale: pageLanguage, messages: MESSAGES[pageLanguage], namespace: "docs" })("notTranslated") : null;
  const readable = view.kind === "article" ? view : null;
  // Its tab and collection have pages for this reader when they have something to read (an unlisted
  // article may be all there is): the way back is its tab's, or /help.
  const tab = docs.tabs.find((t) => t.slug === article.tab);
  const collection = article.collection && everyCollection(docs.collections).find((c) => c.slug === article.collection!.slug);
  // The tree: its tab's (the first tab's has the articles in none), its collection's branch open.
  const tree = docsTree(docs, article.tab ?? docs.home, article.collection?.slug ?? null);
  const headings = readable ? docHeadings(readable.article.doc) : [];
  const up = collection ? { href: `/help/${collection.slug}`, label: collection.name } : allCollections(docs, tab, (await pageTranslator("helpCenter")).t("allCollections"));
  // The way up's own words, in the page's language.
  const crumbs = { docs: (await pageTranslator("header")).t("docs"), label: (await pageTranslator("helpCenter")).t("breadcrumb") };
  const markdown = readable?.markdown;
  const summary = readable?.article.summary;
  // How long it takes to read, at about 200 words a minute.
  const minutes = markdown ? Math.max(1, Math.round(markdown.split(/\s+/).filter(Boolean).length / 200)) : null;
  // For search engines, when it's for them and every signed-out reader: its breadcrumb, Documentation first, then the way up
  // shown over the title.
  const listing = readable && docsPageListing({ kind: "article", article: readable.article }, crumbs.docs);
  const jsonLd =
    readable &&
    listing &&
    !listing.noindex &&
    !readable.article.restricted &&
    articleJsonLd(site, {
      type: "TechArticle",
      title: readable.article.title,
      description: listing.description,
      path: ownPath,
      published: readable.article.publishedAt,
      modified: readable.article.updatedAt,
      // A tab showing it in its place is its own page: no step for it. The docs' and the collection's steps at their address
      // in the page's language (those pages are there, translated or not, and their names are that language's where they're
      // translated); the article's own at its own (ownPath: the default language's where it isn't translated there).
      breadcrumb: [
        ...[{ name: crumbs.docs, path: "/help" }, { name: up.label, path: up.href }]
          .filter((crumb, i) => (i === 0 || crumb.path !== "/help") && crumb.path !== path)
          .map((crumb) => ({ ...crumb, path: `${prefix}${crumb.path}` })),
        { name: readable.article.title, path: ownPath },
      ],
    });
  return (
    <DocsLayout
      tree={tree}
      current={slug}
      headings={headings}
      headingsLang={textLang}
      reading={!!readable && outlined(headings)}
    >
      {jsonLd}
      {/* The team's words (its title, text and headings, its collection's name, the articles around it) carry the default
          language's `lang` under another's address (teamLanguage); the portal's own text around them doesn't. */}
      <article className="flex flex-col gap-6" aria-labelledby={ARTICLE_TITLE_ID} aria-describedby={summary ? ARTICLE_SUMMARY_ID : undefined}>
        <div className="flex flex-col gap-3">
          {/* The way up, over the title in the accent: its collection, when it has a page for this reader (an unlisted
              article may be all it has), or its tab's. */}
          <nav aria-label={crumbs.label} className="-mb-1 flex min-w-0 text-sm font-medium text-primary">
            <Link lang={collection ? (collection.lang ?? lang) : "tab" in up ? (tab?.lang ?? lang) : undefined} href={at(up.href)} className="truncate hover:underline">
              {up.label}
            </Link>
          </nav>
          {notTranslated && (
            <p lang={pageLanguage ?? undefined} className="flex items-start gap-2 rounded-lg bg-secondary px-3 py-2 text-sm text-muted-foreground">
              <LanguagesIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
              {notTranslated}
            </p>
          )}
          {/* The title, the page's actions beside it on wide screens (under it on phones). */}
          <div className="flex items-start justify-between gap-4">
            <h1 lang={textLang} id={ARTICLE_TITLE_ID} className="min-w-0 font-heading text-[1.75rem] leading-[1.15] font-[550] tracking-[-0.5px] break-words sm:text-[2.25rem] sm:leading-10">
              {article.title}
            </h1>
            {readable && markdown && (
              <div className="flex shrink-0 items-center gap-2 max-sm:hidden">
                {/* On an article with sections (one long enough to want it), from tablet width, where the tree is beside it. */}
                {outlined(headings) && (
                  <span className="max-md:hidden">
                    <ReadingModeToggle />
                  </span>
                )}
                <ArticleActions markdown={markdown} markdownUrl={`${site.address}${prefix}/help/${own}.md`} />
              </div>
            )}
          </div>
          {/* The team's own description (its meta description), when they wrote one. */}
          {summary && (
            <p lang={textLang} id={ARTICLE_SUMMARY_ID} className="text-lg leading-7 break-words text-reading">
              {summary}
            </p>
          )}
          {readable?.article.sample && <SampleBadge />}
          {readable && (
            <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
              {readable.article.updatedAt && <ArticleUpdated at={readable.article.updatedAt.toISOString()} label={formatDate(readable.article.updatedAt, shown)} />}
              {minutes && (
                <span className="inline-flex items-center gap-2 [&:not(:first-child)]:before:content-['·']">
                  {t("minRead", { count: minutes })}
                </span>
              )}
            </p>
          )}
          {/* On phones the page's actions under its title and dates, only as wide as their buttons. */}
          {readable && markdown && (
            <div className="w-fit sm:hidden">
              <ArticleActions markdown={markdown} markdownUrl={`${site.address}${prefix}/help/${own}.md`} />
            </div>
          )}
          {/* Where "On this page" isn't beside it (below wide screens, or in reading mode), a compact menu under the title. */}
          {readable && outlined(headings) && (
            <details className="group/toc mt-1 text-sm xl:hidden xl:[:root[data-docs-reading]_&]:block">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-lg bg-secondary px-3 py-1.5 font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                {t("onThisPage")}
                <ChevronDownIcon aria-hidden className="size-4 transition-transform group-open/toc:rotate-180" />
              </summary>
              <ul lang={textLang} className="mt-2 flex w-fit max-w-full min-w-64 flex-col rounded-lg border border-border bg-card p-1.5 shadow-sm">
                {headings.map((heading) => (
                  <li key={heading.id}>
                    <a href={`#${heading.id}`} className={cn("block rounded-md px-2 py-1.5 text-muted-foreground hover:text-foreground", heading.level === 3 && "pl-5")}>
                      {heading.text}
                    </a>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
        {readable ? (
          <>
            <RichText
              lang={textLang}
              words={words}
              doc={readable.article.doc}
              mediaUrls={readable.media}
              headingIds
              // Its links to the portal's other docs pages stay here, under this address, in this tab.
              link={articleLinkRenderer(readable.article.doc, readable.links, ({ slug, hash }) => `${at(`/help/${slug}`)}${hash}`)}
              // On the portal in the soft reading grey; bold, code and headings in the text's colour.
              className="rich-text article-text gap-4 break-words text-reading"
            />
            <CodeCopyButtons />
            <ArticleViewCount projectSlug={project} slug={slug} />
            {/* The end: Was this page helpful? (and Contact us), related articles, then Previous and Next, 36px apart. */}
            <div className="mt-6 flex flex-col gap-9">
              <ArticleFeedback projectSlug={project} slug={slug} support={readable.support} />
              <ArticleEnd end={readable.end} lang={lang} />
            </div>
            <AskQuestionBar />
          </>
        ) : (
          <LockedMessage signedIn={view.kind === "locked" && view.article.signedIn} />
        )}
      </article>
    </DocsLayout>
  );
}

/** The end of an article, after its feedback row: related ones (articleEnd), then the previous and next ones in reading order. */
async function ArticleEnd({ end, lang }: { end: View<"article">["end"]; lang?: string }) {
  const [at, { t }] = await Promise.all([portalLinks(), pageTranslator("docs")]);
  const step = (article: DocsArticleLink, rel: "prev" | "next") => (
    <Link
      href={at(articleHref(article))}
      rel={rel}
      className={cn(
        "flex min-w-0 flex-col gap-1 rounded-xl border border-border px-4 py-3.5 transition-colors hover:border-foreground/30",
        rel === "next" && "items-end text-right sm:col-start-2",
      )}
    >
      <span lang={article.lang ?? lang} title={article.title} className="max-w-full truncate font-medium">
        {article.title}
      </span>
      <span className="flex items-center gap-1 text-sm text-muted-foreground">
        {rel === "prev" ? (
          <>
            <ChevronLeftIcon aria-hidden className="size-3.5" />
            {t("previous")}
          </>
        ) : (
          <>
            {t("next")}
            <ChevronRightIcon aria-hidden className="size-3.5" />
          </>
        )}
      </span>
    </Link>
  );
  return (
    <>
      {end.related.length > 0 && (
        <section aria-labelledby="related-articles" className="flex flex-col gap-3">
          <h2 id="related-articles" className="font-sans text-sm font-normal text-muted-foreground">
            {t("relatedArticles")}
          </h2>
          <ul className="flex flex-col items-start gap-2.5">
            {end.related.map((article) => (
              <li key={article.slug} className="max-w-full">
                <Link href={at(`/help/${article.own ?? article.slug}`)} className="group flex items-center gap-2.5 text-[0.9375rem] break-words transition-colors hover:text-primary">
                  <FileTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground group-hover:text-primary" />
                  <span className="min-w-0">
                    <span lang={article.lang ?? lang}>{article.title}</span>
                    {article.locked && <LockedMark />}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {(end.previous || end.next) && (
        <nav aria-label={t("previousAndNext")} className="grid gap-3 sm:grid-cols-2">
          {end.previous && step(end.previous, "prev")}
          {end.next && step(end.next, "next")}
        </nav>
      )}
    </>
  );
}

/** Docs' row under the header: its tabs with something to read (with two or more), `active` the one this page is in. */
export async function DocsTabsRow({ docs, active }: { docs: PortalDocs; active: string | null }) {
  const [at, lang] = await Promise.all([portalLinks(), teamLanguage()]);
  // Their names: the team's words, in their own language (translated into the page's, or the default language's).
  const links = docs.tabs.map((tab) => ({ href: at(docsTabPath(docs, tab.slug)), name: tab.name, active: tab.slug === active, locked: tab.locked, lang: tab.lang ?? lang }));
  return <PartRow label={(await pageTranslator("helpCenter")).t("docsTabs")} links={links} />;
}

/**
 * The tab's collections (docsTree): top-level ones sections (a heading, always open), the ones in them collapsible
 * (`<details>`, so it works without JavaScript), then the articles in none under "More".
 * `current` is the page's slug (one name per page under /help), marked as the current page.
 */
async function DocsTree({ tree, current, extra, where }: { tree: DocsTree; current: string | null; extra?: React.ReactNode; where: "side" | "menu" }) {
  const at = await portalLinks();
  // The team's names and titles: in the default language under another's address (teamLanguage).
  const lang = await teamLanguage();
  // One line each, a long name cut short (in full on hover).
  // `own`: an article's slug at this address, where it isn't `slug`.
  const link = (slug: string, title: string, name: React.ReactNode, className?: string, own = slug) => (
    <Link
      href={at(`/help/${own}`)}
      title={title}
      aria-current={slug === current ? "page" : undefined}
      className={cn(
        "flex items-center py-1.5 leading-5 text-muted-foreground transition-colors hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-primary",
        className,
      )}
    >
      {name}
    </Link>
  );
  // A collection's name, after its icon.
  const named = (collection: DocsTreeCollection) => (
    <>
      <CollectionIcon name={collection.icon} />
      {locked(collection.name, collection.locked, collection.lang)}
    </>
  );
  // A page's name, with a lock if it's locked for this reader (kept in view when the name is cut short); `nameLang`, a
  // collection's name or an article's title translated into the page's language.
  const locked = (name: string, isLocked?: boolean, nameLang?: string, id?: string) => (
    <>
      <span id={id} lang={nameLang ?? lang} className="min-w-0 break-words">
        {name}
      </span>
      {isLocked && <LockedMark />}
    </>
  );
  const references =
    extra ??
    (tree.references.length > 0 &&
      tree.references.map((reference) => (
        <Fragment key={reference.slug}>{link(reference.slug, reference.name, <span lang={lang} className="min-w-0 break-words">{reference.name}</span>, "font-medium text-foreground")}</Fragment>
      )));
  const articles = (list: DocsTree["uncollected"]) => list.map((article) => <li key={article.slug}>{link(article.slug, article.title, locked(article.title, article.locked, article.lang), undefined, article.own)}</li>);
  const contents = (collection: DocsTreeCollection) => (
    <ul className="flex flex-col">
      {articles(collection.articles)}
      {collection.collections.map((child) => (
        <li key={child.slug}>
          <details open={child.open}>
            <summary className="flex cursor-pointer list-none items-center [&::-webkit-details-marker]:hidden">
              <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform [[open]>summary>&]:rotate-90" />
              {link(child.slug, child.name, named(child), "min-w-0 flex-1 gap-2 pl-1.5")}
            </summary>
            <div className="ml-3 pl-2">{contents(child)}</div>
          </details>
        </li>
      ))}
    </ul>
  );
  return (
    <nav aria-label={(await pageTranslator("helpCenter")).t("docsNav")} className="flex flex-col gap-1 text-sm">
      <DocsTreeCurrentInView />
      <DocsSidebarLinks className="mb-3 border-b pb-4" />
      {/* Each collection a section (a named group), always open: its name a heading (its page's link), its pages flush under it. */}
      {tree.collections.length > 0 && (
        <div className="flex flex-col gap-5">
          {tree.collections.map((collection) => (
            // Named by its heading's name, read in that name's language; `where` keeps the sidebar's and the phone menu's ids apart.
            <div key={collection.slug} role="group" aria-labelledby={`docs-${where}-section-${collection.slug}`}>
              {link(collection.slug, collection.name, locked(collection.name, collection.locked, collection.lang, `docs-${where}-section-${collection.slug}`), "gap-2 py-1 text-[0.8125rem] font-semibold text-foreground aria-[current=page]:font-semibold")}
              {contents(collection)}
            </div>
          ))}
        </div>
      )}
      {/* The tab's API references, after its collections: a link each, or (on a reference's pages) `extra`. */}
      {references && <div className={cn("flex flex-col gap-1", tree.collections.length > 0 && "mt-3 border-t pt-4")}>{references}</div>}
      {tree.uncollected.length > 0 && (
        <ul className={cn("flex flex-col gap-0.5", (tree.collections.length > 0 || references) && "mt-4 border-t pt-4")}>{articles(tree.uncollected)}</ul>
      )}
    </nav>
  );
}

/**
 * Every Docs page's columns: the tab's tree on the left (on phones and tablets, in the header's
 * menu instead), the page, and on an article its `headings` on the right ("On this page", on wide
 * screens, with two or more).
 */
/** What reading mode hides (from tablet width: on phones the tree is in the menu anyway). */
const READING_HIDES = "md:[:root[data-docs-reading]_&]:hidden";

/** Whether an article with `headings` gets "On this page" beside it (on wide screens). */
const outlined = (headings: Heading[]) => headings.length >= 2;

export async function DocsLayout({
  tree,
  current,
  overview = false,
  headings = [],
  headingsLang,
  reading = false,
  extra,
  wide = false,
  children,
}: {
  /** What `headings` are in (the article's text's language), for screen readers. */
  headingsLang?: string;
  /** Null for none (a tab's overview, whose cards are its collections). */
  tree: DocsTree | null;
  current: string | null;
  /** A tab's overview: its collection cards fill the container from desktop width up. */
  overview?: boolean;
  headings?: Heading[];
  /** An article's page with sections: in reading mode (ReadingModeToggle) the tree and "On this page" go. */
  reading?: boolean;
  /** In the tree after the collections, in place of the tab's references: the reference's own part (its pages). */
  extra?: React.ReactNode;
  /** An operation's page: from desktop width the page takes the room "On this page" would, for its examples beside it. */
  wide?: boolean;
  children: React.ReactNode;
}) {
  const shown = tree && (tree.collections.length > 0 || tree.uncollected.length > 0 || tree.references.length > 0 || extra) ? tree : null;
  // Without a tree (a tab's overview), the team's sidebar links alone, where it has some.
  // Drawn in the sidebar and in the phone menu (or, without JavaScript, above the page: never beside the menu's).
  const nav = (where: "side" | "menu") => (shown ? <DocsTree tree={shown} current={current} extra={extra} where={where} /> : <DocsSidebarLinks />);
  const column = (node: React.ReactNode) => (shown ? node : <IfSidebarLinks>{node}</IfSidebarLinks>);
  // Keep the desktop columns (and header) in place when moving between articles. Short articles keep the same 40.5rem
  // measure and left edge, with empty space where its outline would be.
  const sections = outlined(headings);
  // The tree's toggle without JavaScript, in the page's language.
  const browse = (await pageTranslator("helpCenter")).t("browseDocs");
  return (
    // At least the window's height (flex-1 in <main>), so the tree runs to the bottom on a short page.
    // With a tree, the whole window (as Mintlify's docs): the tree at its left padding, "On this page" at its right, the page
    // between them. Without one, the header's 82rem container (100rem on big screens), less its padding, from the logo.
    <div
      data-docs-layout
      className={cn(
        "mx-auto flex w-full flex-1",
        shown ? "gap-6" : cn("xl:max-w-[79rem] xl:gap-8 2xl:max-w-[97rem]", sections ? "max-w-[79rem] gap-8" : "max-w-[71rem] gap-10"),
      )}
    >
      {/* From the header to the bottom of the page; the tree scrolls on its own, under the header. On wide screens its
          column grows as "On this page"'s does (the tree staying at its left), so the page between them is in the window's middle. */}
      {column(
        <aside className={cn("-my-10 hidden w-64 shrink-0 md:block", shown && !wide && "xl:min-w-64 xl:flex-1", reading && READING_HIDES)}>
          <div className="sticky top-[var(--portal-header-height,0px)] max-h-[calc(100dvh-var(--portal-header-height,0px))] w-64 overflow-y-auto py-8 pr-4 [scrollbar-width:thin]">
            {nav("side")}
          </div>
        </aside>
      )}
      {/* An article with sections keeps its measure even without a tree (and in reading mode): never wider lines.
          Only the overview takes the container's width; tree-less search results and short articles keep their cap.
          Beside the tree, the page is centred in the room right of it (from wide screens, in the window, a short article
          too, so every article's text stays put); an operation's page, its examples beside it, at most 61rem (79rem on big
          screens). */}
      <div
        className={cn(
          "mx-auto flex w-full min-w-0 flex-col gap-6",
          shown
            ? wide
              ? "max-w-[43rem] xl:max-w-[61rem] 2xl:max-w-[79rem]"
              : "max-w-[40.5rem] xl:flex-[0_1_40.5rem]"
            : sections
              ? "max-w-[40.5rem] xl:[:root:not([data-docs-reading])_&]:ml-0"
              : overview
                ? "max-w-[71rem] xl:max-w-none"
                : "max-w-[71rem] xl:ml-0",
        )}
      >
        {column(
          <>
            {/* On phones and tablets the tree is in the header's menu; without JavaScript (no menu), above the page. */}
            <PortalMenuPart>{nav("menu")}</PortalMenuPart>
            <noscript>
              <details className="rounded-xl border md:hidden">
                <summary className="cursor-pointer px-4 py-2 text-sm font-medium">{browse}</summary>
                <div className="border-t p-2">{nav("menu")}</div>
              </details>
            </noscript>
          </>
        )}
        {children}
        <PortalFooter docs />
      </div>
      {(sections || shown) && !wide && (
        <aside aria-hidden={sections ? undefined : true} className={cn("hidden w-52 shrink-0 xl:block", shown && "xl:min-w-52 xl:flex-1", reading && READING_HIDES)}>
          {/* Stays in view as the article scrolls, under the header; at its column's right edge. */}
          {sections && (
            <div className="sticky top-[calc(var(--portal-header-height,0px)+1.5rem)] ml-auto flex max-h-[calc(100dvh-var(--portal-header-height,0px)-3rem)] w-52 flex-col gap-6 overflow-y-auto">
              <OnThisPage headings={headings} lang={headingsLang} />
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
