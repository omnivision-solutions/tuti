import type { Metadata } from "next";

import { BrandingSettings, PoweredByAddOn, PoweredBySettings } from "@/components/branding-settings";
import { CustomCodeSettings } from "@/components/custom-code-settings";
import { PortalSettingsPane } from "@/components/portal-settings-pane";
import { SeoSettings } from "@/components/seo-settings";
import { portalUrl } from "@/lib/hosts";
import { CUSTOM_CODE_MAX } from "@/lib/portal-look";
import { SEO_DESCRIPTION_MAX, SEO_TITLE_MAX } from "@/server/operations/branding";
import { DEFAULT_WIDGET_COLOR } from "@/server/operations/widget";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Branding · Settings" };

/**
 * Settings → Portal & widget → Branding: the colour scheme and accent colour, the logos and their text and link, the
 * fonts, the favicon and "Powered by tuti" (with a licence, or where plans are sold the add-on); then Search & sharing
 * (the search listing and share image) and Custom code, each its own form, all saved with the pane's "Save changes".
 */
export default async function BrandingPage(props: PageProps<"/app/[project]/settings/branding">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.branding): anyone else gets a 404.
  const [brand, badge, preview, project] = await Promise.all([
    trpc.branding.get({ project: slug }),
    trpc.settings.branding({ project: slug }),
    trpc.customize.preview({ project: slug, path: "/" }),
    trpc.project.get({ project: slug }),
  ]);
  return (
    <PortalSettingsPane page="branding" description="How your portal looks, in search results and shared links too." preview={preview}>
      <BrandingSettings
        projectSlug={slug}
        logo={brand.logo}
        logoDark={brand.logoDark}
        favicon={brand.favicon}
        color={brand.color ?? DEFAULT_WIDGET_COLOR}
        defaultColor={DEFAULT_WIDGET_COLOR}
        colorScheme={brand.colorScheme}
        themeSwitch={brand.themeSwitch}
        logoText={brand.logoText}
        logoLink={brand.logoLink}
        fonts={brand.fonts}
      >
        {badge.plan ? (
          <PoweredByAddOn projectSlug={slug} poweredBy={brand.poweredBy} plan={badge.plan} />
        ) : (
          <PoweredBySettings projectSlug={slug} poweredBy={brand.poweredBy} licensedUntil={badge.licensedUntil} buyLicenseUrl={badge.buyLicenseUrl} />
        )}
      </BrandingSettings>
      <SeoSettings
        projectSlug={slug}
        address={project.portalUrl}
        name={project.name}
        title={brand.seo.title}
        description={brand.seo.description}
        image={brand.seoImage}
        titleMax={SEO_TITLE_MAX}
        descriptionMax={SEO_DESCRIPTION_MAX}
      />
      <CustomCodeSettings
        projectSlug={slug}
        css={brand.customCss}
        html={brand.customHtml}
        max={CUSTOM_CODE_MAX}
        ownAddress={project.portalUrl !== portalUrl(slug) ? project.portalUrl : null}
      />
    </PortalSettingsPane>
  );
}
