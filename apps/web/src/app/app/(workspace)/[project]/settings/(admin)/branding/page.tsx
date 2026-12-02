import type { Metadata } from "next";

import { BrandingSettings, PoweredBySettings } from "@/components/branding-settings";
import { PortalSettingsPane } from "@/components/portal-settings-pane";
import { DEFAULT_WIDGET_COLOR } from "@/server/operations/widget";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Branding · Settings" };

/** Settings → Portal and widget → Branding: the colour scheme and accent colour, the logos and their text and link, the favicon, and "Powered by tuti". */
export default async function BrandingPage(props: PageProps<"/app/[project]/settings/branding">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.branding): anyone else gets a 404.
  const [brand, badge, preview] = await Promise.all([
    trpc.branding.get({ project: slug }),
    trpc.settings.branding({ project: slug }),
    trpc.customize.preview({ project: slug, path: "/" }),
  ]);
  return (
    <PortalSettingsPane page="branding" preview={preview}>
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
        <PoweredBySettings
          projectSlug={slug}
          poweredBy={brand.poweredBy}
          licensedUntil={badge.licensedUntil}
          buyLicenseUrl={badge.buyLicenseUrl}
          plan={badge.plan && { ...badge.plan, billingUrl: `/app/${slug}/settings/billing` }}
        />
      </BrandingSettings>
    </PortalSettingsPane>
  );
}
