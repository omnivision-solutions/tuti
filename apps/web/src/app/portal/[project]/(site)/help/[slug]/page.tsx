import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";

import { DocsArticle, DocsCollectionPage, docsPageListing, DocsTabPage } from "@/components/portal-docs";
import { ApiReferenceLanding, referenceListing } from "@/components/portal-api-operation";
import { portalDocsPage } from "@/lib/portal-docs-reads";
import { pageTranslator, portalLinks } from "@/lib/portal-request";
import { shellPageMetadata, startPortalShell } from "@/lib/portal-shell-metadata";

/**
 * Search results show the page's title and its first lines (an article's) or its description (a
 * collection's). A tab showing an article or collection in its place has that one's, with the tab's
 * address as canonical.
 */
export async function generateMetadata(props: PageProps<"/portal/[project]/help/[slug]">): Promise<Metadata> {
  const { project, slug } = await props.params;
  startPortalShell();
  const page = await portalDocsPage(project, slug);
  const path = `/help/${slug}`;
  if (!page || page.view.kind === "redirect") {
    return {};
  }
  const { tab, view } = page;
  // "Help center" in the page's language.
  const docs = (await pageTranslator("header")).t("docs");
  if (view.kind === "reference") {
    return shellPageMetadata({ ...(await referenceListing(view.reference)), path });
  }
  if (tab) {
    if (view.kind === "lockedTab" || view.kind === "overview") {
      return shellPageMetadata({ title: `${tab.name} · ${docs}`, path, noindex: view.kind === "lockedTab" });
    }
    // An article in its place: in each language it's translated into, here.
    return shellPageMetadata({ ...docsPageListing(view as Parameters<typeof docsPageListing>[0], docs), path, ...(view.kind === "article" && { addresses: view.addresses }) });
  }
  if (view.kind === "collection") {
    return shellPageMetadata({ ...docsPageListing(view, docs), path });
  }
  if (view.kind !== "article" && view.kind !== "locked") {
    return {};
  }
  // An article's page: in each language it's translated into, at its slug there (its canonical there); else in the default
  // language's (canonical there, by its default-language slug), with its line saying so (docs/plan.md, "A page not yet translated").
  return shellPageMetadata({ ...docsPageListing(view, docs), path: `/help/${view.slug}`, markdown: view.kind === "article", addresses: view.addresses });
}

/** /help/<slug>: an article, a tab, a collection or an API reference (one name each), or where one went since. */
export default async function DocsSlugPage(props: PageProps<"/portal/[project]/help/[slug]">) {
  const at = await portalLinks();
  const { project, slug } = await props.params;
  const page = await portalDocsPage(project, slug);
  if (!page) {
    notFound();
  }
  const { tab, view } = page;
  if (view.kind === "redirect") {
    permanentRedirect(at(view.path));
  }
  if (tab) {
    return <DocsTabPage project={project} page={page} path={`/help/${slug}`} />;
  }
  switch (view.kind) {
    case "reference":
      return <ApiReferenceLanding page={page} view={view} />;
    case "collection":
      return <DocsCollectionPage page={page} view={view} />;
    case "article":
    case "locked":
      return <DocsArticle project={project} page={page} view={view} />;
    default:
      notFound();
  }
}
