import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ApiOperationPage, LockedOperation } from "@/components/portal-api-operation";
import { portalDocsOperation } from "@/lib/portal-docs-reads";
import { shellPageMetadata, startPortalShell } from "@/lib/portal-shell-metadata";

/** "<operation> · <reference>"; one for some readers only, or locked for this one, isn't for search engines. */
export async function generateMetadata(props: PageProps<"/portal/[project]/help/[slug]/[operation]">): Promise<Metadata> {
  const { project, slug, operation } = await props.params;
  startPortalShell();
  const found = await portalDocsOperation(project, slug, operation);
  if (!found) {
    return {};
  }
  const { reference, title } = found;
  return shellPageMetadata({ title: `${title} · ${reference.reference.name}`, path: `/help/${slug}/${operation}`, noindex: reference.kind === "locked" || reference.restricted });
}

/** /help/<reference>/<operation>: an API reference's operation. A hidden one, an unpublished reference or an unknown slug is a 404. */
export default async function DocsOperationPage(props: PageProps<"/portal/[project]/help/[slug]/[operation]">) {
  const { project, slug, operation: name } = await props.params;
  const found = await portalDocsOperation(project, slug, name);
  if (!found) {
    notFound();
  }
  const { docs, site, reference, operation, title } = found;
  return reference.kind === "locked" ? (
    <LockedOperation page={reference} title={title} />
  ) : (
    <ApiOperationPage docs={docs} site={site} page={reference} operation={operation!} />
  );
}
