import type { Metadata } from "next";

import { PreviewShows } from "@/components/customize-shell";
import { ContentActionsSettings, DocsHomeSettings } from "@/components/docs-look-settings";
import { TranslatedOnLanguages } from "@/components/language-labels";
import { PortalSettingsPane } from "@/components/portal-settings-pane";
import { ProductStatus } from "@/components/product-setup";
import { RedirectsSettings } from "@/components/redirects-settings";
import { MAX_REDIRECTS } from "@/lib/portal-redirects";
import { redirectPrefill } from "@/lib/redirect-link";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Help center · Settings" };

/**
 * Settings → Help center (was Docs home and Article page, and Address's Redirects): its status, its home's heading and
 * popular articles (`#home`), what readers can do with an article (`#article-page`), and old addresses sent on to new
 * ones (`#redirects`). The preview shows the help center's home, or one of its articles while the Article page card has
 * focus.
 */
export default async function HelpCenterSettingsPage(props: PageProps<"/app/[project]/settings/help-center">) {
  const { project: slug } = await props.params;
  // From Broken links' "Add redirect" (redirectLink): the new redirect's old address.
  const prefill = redirectPrefill((await props.searchParams).redirect);
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404.
  const [, brand, preview, article, languages, { redirects, imported }] = await Promise.all([
    trpc.settings.access({ project: slug }),
    trpc.branding.get({ project: slug }),
    trpc.customize.preview({ project: slug, path: "/help" }),
    trpc.settings.contentActions({ project: slug }),
    trpc.languages.get({ project: slug }),
    trpc.redirects.list({ project: slug }),
  ]);
  return (
    <PortalSettingsPane page="help-center" description="How your help center's home and articles look, and where old addresses go." preview={preview}>
      <ProductStatus product="Help center">Your articles show on your portal and in the widget.</ProductStatus>
      <PreviewShows path={preview.path}>
        <DocsHomeSettings projectSlug={slug} home={brand.docsHome} />
        {languages.languages.length > 0 && <TranslatedOnLanguages projectSlug={slug} />}
      </PreviewShows>
      <PreviewShows path={article.path}>
        <ContentActionsSettings projectSlug={slug} actions={brand.contentActions} />
      </PreviewShows>
      <RedirectsSettings projectSlug={slug} redirects={redirects} max={MAX_REDIRECTS} imported={imported} prefill={prefill} />
    </PortalSettingsPane>
  );
}
