import type { Metadata } from "next";

import { PortalSettingsPane } from "@/components/portal-settings-pane";
import { DocsHomeSettings } from "@/components/docs-look-settings";
import { TranslatedOnLanguages } from "@/components/language-labels";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Docs home · Settings" };

/**
 * Settings → Docs → Docs home: the heading at the top of the docs' home, and its popular articles; with another language,
 * where its title and subtitle are translated (Languages, docs/plan.md ST11).
 */
export default async function DocsHomePage(props: PageProps<"/app/[project]/settings/docs-home">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404.
  const [, brand, preview, languages] = await Promise.all([
    trpc.settings.access({ project: slug }),
    trpc.branding.get({ project: slug }),
    trpc.customize.preview({ project: slug, path: "/help" }),
    trpc.languages.get({ project: slug }),
  ]);
  return (
    <PortalSettingsPane page="docs-home" preview={preview}>
      <div className="flex flex-col gap-4">
        <DocsHomeSettings projectSlug={slug} home={brand.docsHome} />
        {languages.languages.length > 0 && <TranslatedOnLanguages projectSlug={slug} />}
      </div>
    </PortalSettingsPane>
  );
}
