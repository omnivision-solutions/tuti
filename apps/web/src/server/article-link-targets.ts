import type { Doc } from "@tuti/content";

import type { ArticlePreview } from "@/components/article-link";
import { articleDescription, docLinks, portalDocsLink } from "@/lib/article-links";
import { portalUrl } from "@/lib/hosts";

import { portalAddress } from "./custom-domains";
import { movedArticle, publishedArticle } from "./docs-queries";

/**
 * Where an article's links to the portal's own docs pages go, for this reader (articleLinkRenderer draws them): the
 * portal's addresses they may name, and for each article slug linked, where it is now (its slug changed) with a preview,
 * when it's one this reader may open; null when it isn't.
 */
export type ArticleLinkTargets = { addresses: string[]; articles: Record<string, { slug: string; preview: ArticlePreview } | null> };

export async function articleLinkTargets(projectSlug: string, doc: Doc): Promise<ArticleLinkTargets> {
  const addresses = [...new Set([portalUrl(projectSlug), await portalAddress(projectSlug)])];
  const slugs = [...new Set(docLinks(doc).flatMap((link) => portalDocsLink(link, addresses)?.slug ?? []))];
  // ponytail: one indexed lookup per linked article (each cached for the request; the collections they need are shared):
  // batch them through articleAt's access rules if index pages with hundreds of article links show up.
  const articles = await Promise.all(
    slugs.map(async (asked) => {
      const slug = (await publishedArticle(projectSlug, asked)) ? asked : await movedArticle(projectSlug, asked);
      const article = slug ? await publishedArticle(projectSlug, slug) : null;
      const preview: ArticlePreview | null = article && { title: article.title, description: articleDescription(article), collection: article.collection?.name ?? null };
      return [asked, slug && preview ? { slug, preview } : null] as const;
    }),
  );
  return { addresses, articles: Object.fromEntries(articles) };
}
