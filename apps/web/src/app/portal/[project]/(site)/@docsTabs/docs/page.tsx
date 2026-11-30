import { DocsTabsRow } from "@/components/portal-docs";
import { docsSearchQuery, portalDocsPage, portalDocsSearch } from "@/lib/portal-docs-reads";

/**
 * /docs is the first tab (or the first with something to read); its search results (`?q=`) too, as the tree beside them is
 * its. The page reads the same (docs.portalPage, or docs.portalSearch for a search), once per request.
 */
export default async function DocsHomeTabs(props: PageProps<"/portal/[project]/docs">) {
  const [{ project }, { q }] = await Promise.all([props.params, props.searchParams]);
  const query = docsSearchQuery(q);
  const docs = query ? (await portalDocsSearch(project, query)).docs : (await portalDocsPage(project, null))?.docs;
  if (!docs) {
    return null;
  }
  const tab = docs.tabs.find((t) => t.slug === docs.home) ?? docs.tabs[0] ?? null;
  return <DocsTabsRow docs={docs} active={tab?.slug ?? null} />;
}
