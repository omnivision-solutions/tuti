import { RichText } from "@tuti/content/react";
import { ChevronRightIcon, LanguagesIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { articleLinkRenderer } from "@/components/article-links";
import { ApiOperationBody } from "@/components/portal-api-operation";
import { CollectionIcon } from "@/components/collection-icon";
import { EmptyState } from "@/components/empty-state";
import { ArticleLinks, LockedMark } from "@/components/docs-collections";
import { AskAIButton } from "@/components/docs-assistant";
import { FilterPills } from "@/components/filter-pills";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { buttonVariants } from "@/components/ui/button";
import { WidgetBar } from "@/components/widget-bar";
import { WidgetDocsSearch, WidgetNoResults, WidgetSearchResults } from "@/components/widget-docs-search";
import { WidgetLocked } from "@/components/widget-locked";
import { WIDGET_LABEL, WIDGET_TILE } from "@/lib/portal-look";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { docsHref } from "@/lib/widget-docs";
import { articleCount, findCollection } from "@/lib/docs-tree";
import { docsName, portalDocsOperation } from "@/lib/portal-docs-reads";
import { DocsSearchLog } from "@/components/docs-search-log";
import type { DocsCollection } from "@/server/docs-queries";
import { serverCaller } from "@/server/trpc/server";
import { pageTranslator, portalHref, portalLinks, teamLanguage } from "@/lib/portal-request";

/**
 * What a page this reader may not read, but sees with a lock, says in the panel: to sign in (as
 * for a private portal; the customer's page can sign them in here), or that they don't have access.
 */
/** What widget.docs reads: an article, a search's results, the docs a level at a time, or none. */
type DocsView = Awaited<ReturnType<Awaited<ReturnType<typeof serverCaller>>["widget"]["docs"]>>["view"];

async function LockedMessage({ signedIn }: { signedIn: boolean }) {
  return signedIn ? <p className="text-sm text-muted-foreground">{(await pageTranslator("helpCenter")).t("noAccess")}</p> : <WidgetLocked />;
}

/**
 * The widget's Docs tab: the portal's docs at panel size. A search (`q`, with results as the reader
 * types: components/widget-docs-search.tsx, opened by the tab header's Search), with "Ask AI" for it in the assistant
 * (components/docs-assistant.tsx, which the page puts around the panel), the docs a level at a time (the collections and the articles in none, or
 * a collection's, `collection`), or one article (`article`), which also opens on the portal in
 * a new tab. Article links keep the search or the collection, so going back returns there.
 */
export async function WidgetDocs({
  projectSlug,
  query,
  article,
  docsTab,
  collection,
  from,
  messages,
}: {
  projectSlug: string;
  /** The search (docsSearchQuery's: no NUL, 200 characters at most), or "". */
  query: string;
  article?: string;
  /** The docs tab the list shows, or the article was opened from. */
  docsTab?: string;
  /** The collection the list shows, or the article was opened from. */
  collection?: string;
  /** Where the article was opened from outside the Help center (docsBack's: Home, a conversation): the way back. */
  from?: { href: string; label: "home" | "messages" } | null;
  /** Whether the panel has Messages: the empty Help center's way on. */
  messages?: boolean;
}) {
  // What the Help center shows this reader (widget.docs): an article, a search's results, or the docs a level at a time.
  const read = (input: { q?: string; article?: string }) => serverCaller().then((caller) => caller.widget.docs({ project: projectSlug, ...input }));
  // An API reference's operation ("<reference>/<operation>", as AI answers cite it and Tuti.open({ article }) takes it).
  const [reference, operation, ...rest] = article?.split("/") ?? [];
  // Back to the list it was opened from, or to Home or the conversation that opened it.
  const back = async () =>
    from
      ? { back: (await portalLinks())(from.href), backLabel: (await pageTranslator("widget")).t(from.label) }
      : {
          back: (await portalLinks())(docsHref(query ? { q: query } : { docsTab, collection })),
          backLabel: (await pageTranslator("helpCenter")).t(query ? "searchResults" : "allArticles"),
        };
  if (reference && operation && rest.length === 0) {
    const way = await back();
    return (
      <WidgetOperation
        found={await portalDocsOperation(projectSlug, reference, operation)}
        address={`${reference}/${operation}`}
        back={way.back}
        backLabel={way.backLabel}
      />
    );
  }
  if (article) {
    const way = await back();
    return (
      <WidgetArticle
        // An address no article could have: none.
        view={docsName(article) ? (await read({ article })).view : { kind: "missing" }}
        back={way.back}
        backLabel={way.backLabel}
        from={query || from ? undefined : collection}
      />
    );
  }
  const results = query ? await read({ q: query }).then(({ view }) => (view.kind === "search" ? view.results : [])) : null;
  const list = results ? null : await read({}).then(({ view }) => (view.kind === "list" ? view : null));
  // Nothing this reader may see (every article hidden from them): one line, and where else to ask.
  if (list && list.docs.collections.length === 0 && list.docs.uncollected.length === 0 && list.docs.tabs.length === 0) {
    const [link, { t: w }] = await Promise.all([portalLinks(), pageTranslator("widget")]);
    // At a collection's address, under that screen's header (the page drops the tab's and the tab bar): a way back and Close.
    return (
      <>
        {collection && <WidgetBar back={link(docsHref({ docsTab }))} backLabel={w("help")} title={w("help")} />}
        {/* Under the field the header's Search opens here too (nothing for them to find: what they typed can go to Ask AI). */}
        <WidgetDocsSearch query="">
          <EmptyState
            title={w("noArticles")}
            action={
              <div className="flex flex-wrap justify-center gap-2 empty:hidden">
                <AskAIButton />
                {messages && (
                  <Link href={link("/widget?tab=messages")} className={buttonVariants()}>
                    {w("sendMessage")}
                  </Link>
                )}
              </div>
            }
          />
        </WidgetDocsSearch>
      </>
    );
  }
  // A collection: its own screen, under the shared header (WM12), without the search.
  if (collection && !results) {
    return <WidgetCollection docs={list?.docs ?? null} popular={list?.popular ?? []} docsTab={docsTab} slug={collection} />;
  }
  return (
    <div className="flex flex-col gap-6">
      {/* The URL's search, counted in the team's insights from the browser (the read changes nothing): the results it found
          to read (one matching only locked articles stays a failed one). Outside the box's children, which give way to
          what the reader types next. */}
      {results && <DocsSearchLog project={projectSlug} q={query} results={results.filter((result) => !("locked" in result && result.locked)).length} />}
      <WidgetDocsSearch query={query}>
        {results ? (
          results.length === 0 ? (
            <WidgetNoResults query={query} />
          ) : (
            <WidgetSearchResults query={query} results={results} />
          )
        ) : (
          <Collections docs={list?.docs ?? null} popular={list?.popular ?? []} docsTab={docsTab} />
        )}
      </WidgetDocsSearch>
    </div>
  );
}

/**
 * An API reference's operation in the panel (which widens for it, as for an article): the way back and its page on
 * the help center in a new tab, over the operation's page without the help center's frame. One this reader may not
 * read says so, as a locked article does; one that isn't there, as a missing article.
 */
async function WidgetOperation({
  found,
  address,
  back,
  backLabel,
}: {
  found: Awaited<ReturnType<typeof portalDocsOperation>>;
  /** "<reference>/<operation>" as asked for: a locked one's page, whose operation this reader isn't given. */
  address: string;
  back: string;
  backLabel: string;
}) {
  if (!found || (found.reference.kind !== "locked" && !found.operation)) {
    return <NotFound back={back} backLabel={backLabel} />;
  }
  const { site, reference, operation, title } = found;
  return (
    <div className="flex flex-col gap-4">
      <WidgetBar back={back} backLabel={backLabel} title={(await pageTranslator("widget")).t("help")} open={await portalHref(`/help/${operation ? `${reference.reference.slug}/${operation.slug}` : address}`)} />
      {reference.kind === "locked" ? (
        // Its title, as a locked article's, and what to do to read it.
        <article className="flex flex-col gap-4" aria-labelledby="article-title">
          <h1 id="article-title" lang={await teamLanguage()} className="font-heading text-xl font-bold tracking-tight break-words">
            {title}
          </h1>
          <LockedMessage signedIn={reference.signedIn} />
        </article>
      ) : (
        <ApiOperationBody site={site} page={reference} operation={operation!} panel />
      )}
    </div>
  );
}

/** A Help center tile: the project's tint, the icon in its colour (sized by the caller). */
const HELP_TILE = cn(WIDGET_TILE, "bg-soft text-primary");

/**
 * One of the Help center's rows (as UserJot's): a tile (`tile`, a collection's), its name, what's at its end (`end`) and a
 * chevron. Hairlines between rows start under the text, not the tile; a row takes a soft background on hover and keyboard
 * focus. In an `li` with `group/row` (the last has no hairline).
 */
function HelpRow({ href, tile, end, describedBy, children }: { href: string; tile?: ReactNode; end?: ReactNode; describedBy?: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      aria-describedby={describedBy}
      className="widget-hover group -mx-1 flex items-center gap-3 rounded-lg px-3 text-left hover:bg-muted focus-visible:bg-muted"
    >
      {tile}
      <span
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2 self-stretch border-b py-2.5 group-hover:border-transparent group-focus-visible:border-transparent group-last/row:border-transparent",
          tile ? "min-h-[3.375rem]" : "min-h-10",
        )}
      >
        {children}
        {end}
        <ChevronRightIcon aria-hidden className="size-[0.9375rem] shrink-0 text-muted-foreground" />
      </span>
    </Link>
  );
}

/**
 * Collections as one list of rows that open them (HelpRow): each its icon (a book without one) on a tile in the project's
 * tint, so every row lines up, its name and, at its end, how many articles this reader may open in it as a bare number
 * (none in a locked one, which shows nothing; the full "N articles" for a screen reader), as the portal's docs count them.
 * The description is the link's accessible description only.
 */
async function CollectionLinks({ collections, label, href }: { collections: DocsCollection[]; label: string; href: (slug: string) => string }) {
  const [{ t }, team] = await Promise.all([pageTranslator("helpCenter"), teamLanguage()]);
  return (
    <ul aria-label={label} className="flex flex-col">
      {collections.map((collection) => {
        const count = articleCount(collection);
        const described = `collection-description-${collection.slug}`;
        return (
          <li key={collection.slug} className="group/row">
            <HelpRow
              href={href(collection.slug)}
              describedBy={collection.description ? described : undefined}
              tile={
                <span className={cn(HELP_TILE, "size-8 rounded-md [&_svg]:size-4")}>
                  <CollectionIcon name={collection.icon} fallback="book-open" />
                </span>
              }
              end={
                count > 0 && (
                  <span className="shrink-0 text-xs font-medium text-muted-foreground tabular-nums">
                    <span aria-hidden>{count}</span>
                    <span className="sr-only"> {t("articleCount", { count })}</span>
                  </span>
                )
              }
            >
              {/* Translated into the page's language (L9, its own lang), else the team's. */}
              <span lang={collection.lang ?? team} className="min-w-0 flex-1 text-sm font-semibold break-words">
                {collection.name}
                {collection.locked && <LockedMark />}
              </span>
            </HelpRow>
            {collection.description && (
              <span id={described} lang={collection.lang ?? team} hidden>
                {collection.description}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A collection, its own screen (WM12, as UserJot's): the shared header (Back to the collection it's in, or to Help; its
 * name; Close), its icon on a large tile and its name as the page's heading (its description under it), then its articles
 * as rows (HelpRow) and the collections in it. No search and no docs tabs. One this reader may not open (or that isn't
 * there): the Help center's top level, under the header's way back.
 */
async function WidgetCollection({
  docs,
  popular,
  docsTab,
  slug,
}: {
  docs: Extract<DocsView, { kind: "list" }>["docs"] | null;
  popular: Extract<DocsView, { kind: "list" }>["popular"];
  docsTab?: string;
  slug: string;
}) {
  const [link, { t: w }, team] = await Promise.all([portalLinks(), pageTranslator("widget"), teamLanguage()]);
  const found = docs ? findCollection(docs, slug) : null;
  if (!found) {
    return (
      <>
        <WidgetBar back={link(docsHref({ docsTab }))} backLabel={w("help")} title={w("help")} />
        <Collections docs={docs} popular={popular} docsTab={docsTab} />
      </>
    );
  }
  const { collection, parent, tab } = found;
  const at = { docsTab: tab?.slug };
  const lang = collection.lang ?? team;
  return (
    <>
      <WidgetBar
        back={link(docsHref(parent ? { ...at, collection: parent.slug } : at))}
        {...(parent ? { backLabel: parent.name, backLang: parent.lang ?? team } : { backLabel: w("help") })}
        title={collection.name}
        titleLang={lang}
      />
      {/* Its hairline the panel's width, as the header's. */}
      <div className="-mx-4 flex items-center gap-3 border-b px-4 pt-0.5 pb-3.5">
        <span aria-hidden className={cn(HELP_TILE, "size-10 [&_svg]:size-5")}>
          <CollectionIcon name={collection.icon} fallback="book-open" />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h1 lang={lang} className="font-heading text-lg font-bold tracking-tight break-words">
            {collection.name}
          </h1>
          {collection.description && (
            <p lang={lang} className="text-[0.8125rem] text-muted-foreground">
              {collection.description}
            </p>
          )}
        </div>
      </div>
      {collection.locked && <LockedMessage signedIn={docs!.signedIn} />}
      {collection.articles.length > 0 && (
        // 8px under the hairline, as the mock.
        <ul aria-label={collection.name} className="-mt-2 flex flex-col">
          {collection.articles.map((article) => (
            <li key={article.slug} className="group/row">
              <HelpRow href={link(docsHref({ ...at, collection: collection.slug, article: article.own ?? article.slug }))}>
                <span className="min-w-0 flex-1 text-[0.8125rem] font-medium break-words">
                  <span lang={article.lang ?? team}>{article.title}</span>
                  {article.locked && <LockedMark />}
                </span>
              </HelpRow>
            </li>
          ))}
        </ul>
      )}
      {collection.collections.length > 0 && (
        <CollectionLinks
          collections={collection.collections}
          label={w("collectionsIn", { name: collection.name })}
          href={(child) => link(docsHref({ ...at, collection: child }))}
        />
      )}
    </>
  );
}

/**
 * The portal's docs a level at a time, so any depth fits the panel: with tabs, the first by
 * default; the tab's collections (each opens its own screen, WidgetCollection), the most read articles (`popular`) and,
 * on the first, the articles in none.
 */
async function Collections({
  docs,
  popular,
  docsTab,
}: {
  docs: Extract<DocsView, { kind: "list" }>["docs"] | null;
  popular: Extract<DocsView, { kind: "list" }>["popular"];
  docsTab?: string;
}) {
  const [link, { t }, team] = await Promise.all([portalLinks(), pageTranslator("helpCenter"), teamLanguage()]);
  if (!docs) {
    return null;
  }
  const tab = docs.tabs.find((t) => t.slug === docsTab) ?? docs.tabs[0];
  const at = { docsTab: tab?.slug };
  // With two or more, the docs' tabs as the portal's pills, the open one the neutral fill.
  const tabs = tab && docs.tabs.length > 1 && (
    <FilterPills
      label={t("docsTabs")}
      current={link(docsHref({ docsTab: tab.slug }))}
      items={docs.tabs.map((t) => ({
        href: link(docsHref({ docsTab: t.slug })),
        title: (
          <>
            <span lang={t.lang ?? team}>{t.name}</span>
            {t.locked && <LockedMark className="ml-0 text-current" />}
          </>
        ),
      }))}
    />
  );
  const { collections, uncollected } = tab ?? docs;
  // The open tab's own, as on the portal.
  const mostRead = tab ? tab.popular : popular;
  return (
    <>
      {tabs}
      {tab?.locked && <LockedMessage signedIn={docs.signedIn} />}
      {/* No label over them: the list is the tab's (named for a screen reader), 12px under its search where that's open right
          above it (closed, the list starts under the header); the docs' tabs or a locked tab's message keep the column's gap. */}
      {collections.length > 0 && (
        <div className={cn(!tabs && !tab?.locked && "-mt-3")}>
          <CollectionLinks collections={collections} label={t("collections")} href={(c) => link(docsHref({ ...at, collection: c }))} />
        </div>
      )}
      {mostRead.length > 0 && (
        <section aria-labelledby="popular-articles" className="flex flex-col gap-2">
          <h2 id="popular-articles" className={WIDGET_LABEL}>
            {t("popular")}
          </h2>
          <ArticleLinks articles={mostRead} lang={team} href={(article) => link(docsHref({ ...at, article }))} />
        </section>
      )}
      {uncollected.length > 0 && (
        <section aria-labelledby={collections.length > 0 || mostRead.length > 0 ? "more-articles" : undefined} className="flex flex-col gap-2">
          {(collections.length > 0 || mostRead.length > 0) && (
            <h2 id="more-articles" className={WIDGET_LABEL}>
              {t("moreArticles")}
            </h2>
          )}
          <ArticleLinks articles={uncollected} lang={team} href={(article) => link(docsHref({ ...at, article }))} />
        </section>
      )}
    </>
  );
}

/** An article or API operation that isn't there: the header's Back is the way out. */
async function NotFound({ back, backLabel }: { back: string; backLabel: string }) {
  const { t: w } = await pageTranslator("widget");
  return (
    <>
      <WidgetBar back={back} backLabel={backLabel} title={w("help")} />
      <EmptyState title={w("articleNotFound")} description={w("articleNotFoundLine")} />
    </>
  );
}

async function WidgetArticle({
  view,
  back,
  backLabel,
  from,
}: {
  /** widget.docs's: the article (where it is now: an ID, another language's slug or an old one opens it there), or none. */
  view: DocsView;
  back: string;
  backLabel: string;
  /** The collection it was opened from: the way back is named after it. */
  from?: string;
}) {
  const [link, { t: w, language: shown }, { t: d }, team] = await Promise.all([portalLinks(), pageTranslator("widget"), pageTranslator("docs"), teamLanguage()]);
  if (view.kind !== "article" && view.kind !== "locked") {
    return <NotFound back={back} backLabel={backLabel} />;
  }
  const { slug, article } = view;
  // Who wrote it and when it last changed (an open article only): a face, never whose.
  const { author, updatedAt } = view.kind === "article" ? view.article : { author: null, updatedAt: null };
  return (
    <article className="flex flex-col gap-4" aria-labelledby="article-title">
      {/* Back named after where it goes: the collection it was opened from, the search, Home or Messages. Its title its tab's, as an update's. */}
      <WidgetBar
        back={back}
        {...(from && article.collection?.slug === from ? { backLabel: article.collection.name, backLang: team } : { backLabel })}
        title={w("help")}
        open={await portalHref(`/help/${slug}`)} />
      {/* Not translated into the address's language yet (docs/plan.md, "A page not yet translated"): said in the panel's. */}
      {article.untranslated && (
        <p className="flex items-start gap-2 rounded-lg bg-secondary px-3 py-2 text-sm text-muted-foreground">
          <LanguagesIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          {d("notTranslated")}
        </p>
      )}
      <div className={cn("flex flex-col gap-2.5", (author || updatedAt) && "border-b pb-4")}>
        {/* In the address's language where it's translated (its current version there), else the team's. */}
        <h1 id="article-title" lang={article.language ?? team} className="font-heading text-lg font-bold tracking-tight break-words">
          {article.title}
        </h1>
        {(author || updatedAt) && (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            {author && (
              <Avatar aria-hidden size="sm" className="size-[1.375rem]">
                {author.image && <AvatarImage src={author.image} alt="" />}
                <AvatarFallback>{author.initial}</AvatarFallback>
              </Avatar>
            )}
            {updatedAt && <time dateTime={updatedAt}>{w("updatedWhen", { when: timeAgo(new Date(updatedAt), new Date(), shown) })}</time>}
          </p>
        )}
      </div>
      {view.kind === "article" ? (
        <RichText
          doc={view.article.doc}
          // In the language its text is in, as its title.
          lang={article.language ?? team}
          // The panel's own words in it (a table of contents' heading, a video's title), in the panel's language.
          words={{ lang: shown, inThisArticle: d("inThisArticle"), video: d("video") }}
          mediaUrls={view.media}
          headingIds
          // Its links to the portal's other articles open them here in the panel; to its other docs pages, on the portal.
          link={articleLinkRenderer(view.article.doc, view.links, ({ slug, hash, article: isArticle }) => (isArticle ? `${link(docsHref({ article: slug }))}${hash}` : null))}
          // In the compact style (docs/design.md, Type scale): the portal's articles are in the reading style.
          className="rich-text compact-text break-words"
        />
      ) : (
        <LockedMessage signedIn={view.article.signedIn} />
      )}
    </article>
  );
}
