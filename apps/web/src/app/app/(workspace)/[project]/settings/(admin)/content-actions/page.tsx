import type { Metadata } from "next";

import { PortalSettingsPane } from "@/components/portal-settings-pane";
import { ContentActionsSettings } from "@/components/docs-look-settings";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Content actions · Settings" };

/** Settings → Portal → Content actions: what readers can do with an article, beside one of the docs' articles. */
export default async function ContentActionsPage(props: PageProps<"/app/[project]/settings/content-actions">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.contentActions): anyone else gets a 404.
  const [brand, preview] = await Promise.all([trpc.branding.get({ project: slug }), trpc.settings.contentActions({ project: slug })]);
  return (
    <PortalSettingsPane page="content-actions" preview={preview}>
      <ContentActionsSettings projectSlug={slug} actions={brand.contentActions} />
    </PortalSettingsPane>
  );
}
