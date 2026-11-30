import type { Doc } from "@tuti/content";
import type { LinkRenderer } from "@tuti/content/react";

import { ArticleLink } from "@/components/article-link";
import { docLinks, portalDocsLink } from "@/lib/article-links";
import type { ArticleLinkTargets } from "@/server/article-link-targets";

/**
 * How an article's links to the portal's own docs pages render (RichText's `link`), whichever of the portal's addresses they
 * name (`targets`, articleLinkTargets): in the same tab at `href` (null: the usual new-tab link), with a preview of an
 * article this reader may open, where it is now if its slug changed. Other links are the usual ones.
 */
export function articleLinkRenderer(doc: Doc, targets: ArticleLinkTargets, href: (page: { slug: string; hash: string; article: boolean }) => string | null): LinkRenderer {
  const pages = new Map(
    docLinks(doc).flatMap((link) => {
      const page = portalDocsLink(link, targets.addresses);
      return page ? [[link, page] as const] : [];
    }),
  );
  return function articleLink(link, text) {
    const page = pages.get(link);
    if (!page) {
      return null;
    }
    const article = targets.articles[page.slug] ?? null;
    const to = href({ slug: article?.slug ?? page.slug, hash: page.hash, article: !!article });
    return to === null ? null : (
      <ArticleLink href={to} preview={article?.preview ?? null}>
        {text}
      </ArticleLink>
    );
  };
}
