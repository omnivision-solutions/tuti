import { DocsTabsRow } from "@/components/portal-docs";
import { portalDocsOperation } from "@/lib/portal-docs-reads";

/** The tab an API reference's operation is in (the page reads the same docs.portalOperation, once per request). */
export default async function DocsOperationTabs(props: PageProps<"/portal/[project]/docs/[slug]/[operation]">) {
  const { project, slug, operation } = await props.params;
  const found = await portalDocsOperation(project, slug, operation);
  if (!found) {
    return null;
  }
  return <DocsTabsRow docs={found.docs} active={found.reference.tab ?? found.docs.home} />;
}
