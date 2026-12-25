import { cn } from "cn";
import { ChevronRightIcon, FileTextIcon, FolderIcon, LockIcon } from "lucide-react";
import Link from "@/components/link";
import type { ReactNode } from "react";

import { CollectionIcon } from "@/components/collection-icon";
import { T } from "@/components/portal-text";
import type { DocsArticleLink, DocsCollection } from "@/server/docs-queries";

type Articles = DocsArticleLink[];

/** After the title of a page this reader may not read: a lock, "Locked" to screen readers. */
export function LockedMark({ className }: { className?: string }) {
  return (
    <>
      <LockIcon aria-hidden className={cn("ml-1.5 inline-block size-3.5 shrink-0 align-[-0.1em] text-muted-foreground", className)} />
      <span className="sr-only">
        {" "}
        <T id="header.locked" />
      </span>
    </>
  );
}

/** `lang`: the titles' language where the page is in another (teamLanguage), unless one is in its own (translated there). `href`: from its slug at this address. */
export function ArticleLinks({ articles, href, lang }: { articles: Articles; href: (slug: string) => string; lang?: string }) {
  return (
    <ul className="flex flex-col">
      {articles.map((article) => (
        <li key={article.slug} className="border-b">
          <Link href={href(article.own ?? article.slug)} className="group flex items-center gap-3 py-3 text-[0.9375rem] break-words transition-colors hover:text-primary">
            <FileTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground group-hover:text-primary" />
            <span className="min-w-0 flex-1">
              <span lang={article.lang ?? lang}>{article.title}</span>
              {article.locked && <LockedMark />}
            </span>
            <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** A link as a row of a collection's card: an icon, its name, and a chevron. */
function Row({ href, icon, children }: { href: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <li>
      <Link href={href} className="flex items-center gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-accent">
        {icon}
        <span className="min-w-0 flex-1 break-words">{children}</span>
        <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </Link>
    </li>
  );
}

const card = "rounded-xl border bg-card text-card-foreground";

/** Rows for `articles`, then for `collections` (each opens its own page, with a folder icon or its own). */
function Rows({
  articles,
  collections = [],
  href,
  collectionHref,
  label,
  lang,
}: {
  articles: Articles;
  collections?: DocsCollection[];
  href: (slug: string) => string;
  collectionHref: (slug: string) => string;
  label?: string;
  lang?: string;
}) {
  return (
    <ul aria-label={label} className="flex flex-col p-1.5">
      {articles.map((article) => (
        <Row key={article.slug} href={href(article.own ?? article.slug)}>
          <span lang={article.lang ?? lang}>{article.title}</span>
          {article.locked && <LockedMark />}
        </Row>
      ))}
      {collections.map((child) => (
        <Row
          key={child.slug}
          href={collectionHref(child.slug)}
          icon={<span className="text-muted-foreground">{child.icon ? <CollectionIcon name={child.icon} /> : <FolderIcon aria-hidden className="size-[1.25em]" />}</span>}
        >
          <span lang={child.lang ?? lang}>{child.name}</span>
          {child.locked && <LockedMark />}
        </Row>
      ))}
    </ul>
  );
}

/**
 * A collection's page: a card of its articles, then a card for each collection in it (its name as
 * the card's h2, then its articles and, as folders, the collections in it, each opening its own page).
 */
export function CollectionContents({
  collection,
  href,
  collectionHref,
  lang,
  articlesLabel = "Articles",
}: {
  collection: DocsCollection;
  href: (slug: string) => string;
  collectionHref: (slug: string) => string;
  /** The team's words' language where the page is in another (teamLanguage). */
  lang?: string;
  /** The articles list's name, in the page's language (docs.articles). */
  articlesLabel?: string;
}) {
  return (
    <>
      {collection.articles.length > 0 && (
        <div className={card}>
          <Rows label={articlesLabel} articles={collection.articles} href={href} collectionHref={collectionHref} lang={lang} />
        </div>
      )}
      {collection.collections.map((child) => (
        <section key={child.slug} aria-labelledby={`collection-${child.slug}`} className={card}>
          <div className="flex flex-col gap-0.5 border-b px-4.5 py-3">
            <h2 id={`collection-${child.slug}`} className="flex items-center gap-2 font-medium break-words">
              <Link href={collectionHref(child.slug)} className="min-w-0 hover:underline">
                <span lang={child.lang ?? lang}>{child.name}</span>
                {child.locked && <LockedMark />}
              </Link>
            </h2>
            {child.description && <p lang={child.lang ?? lang} className="text-sm text-muted-foreground">{child.description}</p>}
          </div>
          {child.articles.length + child.collections.length > 0 && (
            <Rows articles={child.articles} collections={child.collections} href={href} collectionHref={collectionHref} lang={lang} />
          )}
        </section>
      ))}
    </>
  );
}
