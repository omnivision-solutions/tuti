import type { Metadata } from "next";
import { GripVerticalIcon } from "lucide-react";
import { redirect } from "next/navigation";

import { ArticleColumns, ChildCollectionRow, CollectionHeader, DocsArticleRows, NewArticleRow } from "@/components/docs-article-rows";
import { DocsArticleOrder } from "@/components/docs-article-order";
import { NewCollectionButton } from "@/components/docs-tree";
import { timeAgo } from "@/lib/format";
import { EmptyState } from "@/components/empty-state";
import { Card } from "@/components/ui/card";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Docs" };

/** A collection's page in the app: what's in it (its articles as the docs' home lists them, then the collections in it); its Settings are its other tab. */
export default async function CollectionPage(props: PageProps<"/app/[project]/docs/collections/[collection]">) {
  const { project: slug, collection: collectionSlug } = await props.params;
  const { moved, collection } = await (await serverCaller()).docs.collection({ project: slug, slug: collectionSlug });
  if (!collection) {
    // Renamed: its page now. Deleted: the docs.
    redirect(moved?.to ? `/app/${slug}/docs/collections/${moved.to}` : `/app/${slug}/docs`);
  }
  const { articles, inside, lastEdited } = collection;
  // Its views and helpful answers, as Reporting counts them: sample articles left out.
  const counted = articles.filter((a) => !a.sample);
  const base = `/app/${slug}/docs`;

  return (
    <>
      <CollectionHeader
        projectSlug={slug}
        portal={collection.portal}
        collection={collection}
        hasChildren={inside.length > 0}
      />
      {articles.length > 0 && <div className="docs-collection-summary flex gap-5.5 items-baseline text-muted-foreground text-[13.5px] [&_b]:[font:650_21px_var(--font-heading)] [&_b]:text-foreground [&_b]:mr-0.75 [&_small]:text-[13px] max-sm:gap-3 max-sm:flex-wrap max-sm:text-[13px] max-sm:[&_b]:text-[20px]"><span><b>{counted.reduce((sum, a) => sum + a.views, 0).toLocaleString("en")}</b> views</span><span><b>{counted.reduce((sum, a) => sum + a.helpful, 0)}</b> helpful votes</span><small>Last 30 days</small>{lastEdited && <small className="ml-auto max-sm:basis-full">Last edited {timeAgo(new Date(lastEdited.at))} by {lastEdited.by ?? "a former teammate"}</small>}</div>}
      {articles.length === 0 && inside.length === 0 ? (
        <EmptyState title="Nothing in this collection yet" description="Add an article or a collection to it, or move some here in the tree." />
      ) : (
        <Card role="region" aria-label={collection.name} className="docs-collection-table gap-0 py-0 border-0 rounded-none shadow-none ring-0 bg-transparent overflow-visible [&_>_ul]:p-[0_4px] [&_li]:min-h-17 [&_.docs-updated]:block max-sm:[&_.docs-updated]:hidden max-sm:[&_li]:min-h-22">
          <ArticleColumns />
          <DocsArticleOrder projectSlug={slug} collection={collection.slug} articles={articles.map((article) => article.slug)}>
            <DocsArticleRows projectSlug={slug} articles={articles} reorder />
            {inside.map((child) => (
              <ChildCollectionRow key={child.slug} projectSlug={slug} child={child} />
            ))}
            <NewArticleRow beside={<NewCollectionButton parent={collection.slug} />} href={`${base}/new?collection=${encodeURIComponent(collection.slug)}`} />
          </DocsArticleOrder>
        </Card>
      )}
      {articles.length >= 2 && <p className="-mt-4 flex items-center gap-1.5 text-xs text-muted-foreground max-sm:hidden [@media(pointer:coarse)]:hidden"><GripVerticalIcon aria-hidden className="size-3.5" />Drag rows to reorder them; readers see this order.</p>}
    </>
  );
}
