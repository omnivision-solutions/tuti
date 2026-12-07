import { DocsTabsRow } from "@/components/portal-docs";
import { portalDocsPage } from "@/lib/portal-docs-reads";

/** The tab a tab's page, collection, article or API reference is in (the page reads the same docs.portalPage, once per request). */
export default async function DocsPageTabs(props: PageProps<"/portal/[project]/help/[slug]">) {
  const { project, slug } = await props.params;
  const page = await portalDocsPage(project, slug);
  if (!page) {
    return null;
  }
  const { docs, tab, view } = page;
  if (tab) {
    return <DocsTabsRow docs={docs} active={tab.slug} />;
  }
  switch (view.kind) {
    case "collection":
      return <DocsTabsRow docs={docs} active={view.tab?.slug ?? null} />;
    case "article":
    case "locked":
      return <DocsTabsRow docs={docs} active={view.article.tab ?? docs.home} />;
    case "reference":
      return <DocsTabsRow docs={docs} active={view.reference.tab ?? docs.home} />;
    default:
      return null;
  }
}
