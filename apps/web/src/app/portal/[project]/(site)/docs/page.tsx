import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { pageTranslator } from "@/lib/portal-request";
import { referenceListing } from "@/components/portal-api-operation";
import { DocsLayout, docsPageListing, DocsSearchResults, DocsTabPage } from "@/components/portal-docs";
import { DocsSearchLog } from "@/components/docs-search-log";
import { docsTree } from "@/lib/docs-tree";
import { docsSearchQuery, portalDocsPage, portalDocsSearch } from "@/lib/portal-docs-reads";
import { shellPageMetadata } from "@/lib/portal-shell-metadata";
import { serverCaller } from "@/server/trpc/server";


/**
 * One address for search engines: /docs (showing an article or collection, that one's title and
 * description); its search results aren't for them.
 */
export async function generateMetadata(props: PageProps<"/portal/[project]/docs">): Promise<Metadata> {
  const [{ project }, { q }] = await Promise.all([props.params, props.searchParams]);
  const query = docsSearchQuery(q);
  // In the page's language: "Documentation", the search's title, the default subtitle.
  const [header, helpCenter] = await Promise.all([pageTranslator("header"), pageTranslator("helpCenter")]);
  const docs = header.t("docs");
  if (query) {
    return shellPageMetadata({ title: `${helpCenter.t("resultsFor", { q: query })} · ${docs}`, path: "/docs", noindex: true });
  }
  const page = await portalDocsPage(project, null);
  if (!page) {
    return {};
  }
  const { view } = page;
  switch (view.kind) {
    case "lockedTab":
      return shellPageMetadata({ title: docs, path: "/docs", noindex: true });
    case "reference":
      return shellPageMetadata({ ...(await referenceListing(view.reference)), path: "/docs" });
    case "article":
      // An article in its place: in each language it's translated into, here (docs/plan.md, "A page not yet translated").
      return shellPageMetadata({ ...docsPageListing(view, docs), path: "/docs", addresses: view.addresses });
    case "collection":
      return shellPageMetadata({ ...docsPageListing(view, docs), path: "/docs" });
    default: {
      const home = (await (await serverCaller()).portal.shell({})).brand?.docsHome;
      return shellPageMetadata({ title: docs, description: home?.subtitle || helpCenter.t("headingSubtitle"), path: "/docs" });
    }
  }
}

/**
 * The docs: the first tab (the others are at /docs/<tab>; its overview, or the page it shows), or
 * everything without tabs; `?q=` searches all of it.
 */
export default async function DocsPage(props: PageProps<"/portal/[project]/docs">) {
  const [{ project: slug }, { q }] = await Promise.all([props.params, props.searchParams]);
  const query = docsSearchQuery(q);
  if (query) {
    const { docs, tab, results, askAPerson, feedbackPath } = await portalDocsSearch(slug, query);
    return (
      <DocsLayout tree={docsTree(docs, tab?.slug ?? null, null)} current={null}>
        {/* Counted in the team's insights from the browser (the read changes nothing): the results it found to read. A search
            that matched only locked articles stays a failed one, its words kept, as before. */}
        <DocsSearchLog project={slug} q={query} results={results.filter((result) => !("locked" in result && result.locked)).length} />
        <DocsSearchResults projectSlug={slug} query={query} results={results} askAPerson={askAPerson} feedbackPath={feedbackPath} />
      </DocsLayout>
    );
  }
  const page = await portalDocsPage(slug, null);
  if (!page) {
    notFound();
  }
  return <DocsTabPage project={slug} page={page} path="/docs" />;
}
