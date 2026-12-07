import type { Metadata } from "next";
import { planNeeded } from "@tuti/shared";

import { OwnAddressSettings } from "@/components/own-address";
import { PlanNotice } from "@/components/plan-notice";
import { RedirectsSettings } from "@/components/redirects-settings";
import { SettingsPane } from "@/components/settings-card";
import { customDomainTarget } from "@/lib/custom-domains";
import { portalUrl } from "@/lib/hosts";
import { MAX_REDIRECTS } from "@/lib/portal-redirects";
import { redirectPrefill } from "@/lib/redirect-link";
import { upgradePrompt } from "@/lib/upgrade-prompt";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Address · Settings" };

/**
 * Settings → Address: where the portal lives (its Tuti address, a domain of the team's own, or a path of their site),
 * and Old addresses (`#redirects`): any of its old addresses sent on to new ones. Both were in Customize before.
 */
export default async function AddressSettingsPage(props: PageProps<"/app/[project]/settings/address">) {
  const { project: slug } = await props.params;
  // From Broken links' "Add redirect" (redirectLink): the new redirect's old address.
  const prefill = redirectPrefill((await props.searchParams).redirect);
  const trpc = await serverCaller();
  // Owners and admins only (settings.domain): anyone else gets a 404.
  const [{ domain }, { site }, plan, { redirects, imported }] = await Promise.all([
    trpc.domain.get({ project: slug }),
    trpc.site.get({ project: slug }),
    trpc.settings.domain({ project: slug }),
    trpc.redirects.list({ project: slug }),
  ]);
  // Set up before the plan dropped: kept, but not served.
  const unpaid = domain && !plan.customDomain ? "customDomain" : site && !plan.sitePath ? "sitePath" : null;
  const portal = new URL(portalUrl(slug));
  // Its records added by its DNS provider in one click while it waits for them. Not awaited: the
  // button shows once its lookup is in.
  const oneClick = domain?.status === "pending" ? trpc.settings.domainConnect({ project: slug }).then((found) => found.oneClick) : null;
  return (
    <SettingsPane title="Address">
      {unpaid && (
        <PlanNotice feature={unpaid} projectSlug={slug} admin>
          Until it&apos;s back, that address isn&apos;t served; your portal&apos;s Tuti address,{" "}
          <a href={portal.origin} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-4">
            {portal.host}
          </a>
          , keeps working. Its settings are kept.
        </PlanNotice>
      )}
      <OwnAddressSettings
        projectSlug={slug}
        domain={domain}
        site={site}
        domainsOn={Boolean(customDomainTarget())}
        notIncluded={{
          domain: plan.customDomain ? null : planNeeded("customDomain"),
          site: plan.sitePath ? null : planNeeded("sitePath"),
        }}
        upgrade={{
          domain: plan.customDomain ? null : upgradePrompt("customDomain", slug, true),
          site: plan.sitePath ? null : upgradePrompt("sitePath", slug, true),
        }}
        portalAddress={portal.host}
        protocol={portal.protocol}
        oneClick={oneClick}
      />
      <RedirectsSettings projectSlug={slug} redirects={redirects} max={MAX_REDIRECTS} imported={imported} prefill={prefill} />
    </SettingsPane>
  );
}
