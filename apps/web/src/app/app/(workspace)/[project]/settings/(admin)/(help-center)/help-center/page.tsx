import type { Metadata } from "next";

import { PreviewShows } from "@/components/customize-shell";
import { ContentActionsSettings, DocsHomeSettings } from "@/components/docs-look-settings";
import { TranslatedOnLanguages } from "@/components/language-labels";
import { PortalSettingsPane } from "@/components/portal-settings-pane";
import { ProductStatus } from "@/components/product-setup";
import { settingsMoved } from "@/lib/settings-moved";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Help center · Settings" };

/**
 * Settings → Help center (was Docs home and Article page): its status, its home's heading and popular articles (`#home`)
 * and what readers can do with an article (`#article-page`). Old addresses are Address's: they cover the whole portal. The preview shows the help center's home, or one of its articles while the Article page card has
 * focus.
 */
export default async function HelpCenterSettingsPage(props: PageProps<"/app/[project]/settings/help-center">) {
  const { project: slug } = await props.params;
  // Broken links' "Add redirect" while Old addresses were here (#1692): Address's card, its old address kept.
  if ((await props.searchParams).redirect !== undefined) {
    return settingsMoved(props, "address", "redirects");
  }
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404.
  const [, brand, preview, article, languages] = await Promise.all([
    trpc.settings.access({ project: slug }),
    trpc.branding.get({ project: slug }),
    trpc.customize.preview({ project: slug, path: "/help" }),
    trpc.settings.contentActions({ project: slug }),
    trpc.languages.get({ project: slug }),
  ]);
  return (
    <PortalSettingsPane page="help-center" description="How your help center's home and articles look." preview={preview}>
      <ProductStatus product="Help center">Your articles show on your portal and in the widget.</ProductStatus>
      <PreviewShows path={preview.path}>
        <DocsHomeSettings projectSlug={slug} home={brand.docsHome} />
        {languages.languages.length > 0 && <TranslatedOnLanguages projectSlug={slug} />}
      </PreviewShows>
      <PreviewShows path={article.path}>
        <ContentActionsSettings projectSlug={slug} actions={brand.contentActions} />
      </PreviewShows>
    </PortalSettingsPane>
  );
}
