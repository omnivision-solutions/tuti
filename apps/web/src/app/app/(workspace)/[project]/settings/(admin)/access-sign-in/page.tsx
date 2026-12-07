import type { Metadata } from "next";

import { PlanNotice } from "@/components/plan-notice";
import { PortalAccessSelect } from "@/components/portal-access-select";
import { PortalReaders } from "@/components/portal-readers";
import { SettingsCard, SettingsPane } from "@/components/settings-card";
import { SsoSettings } from "@/components/sso-settings";
import { portalUrl } from "@/lib/hosts";
import { upgradePrompt } from "@/lib/upgrade-prompt";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Access & sign-in · Settings" };

/**
 * Settings → Portal & widget → Access & sign-in: who can read the portal (and its readers, when it's private), then single
 * sign-on, the way people sign in to it with their account in the team's app (the groups it puts readers in are on User data).
 */
export default async function AccessSignInSettingsPage(props: PageProps<"/app/[project]/settings/access-sign-in">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.portal's and sso.get's access): anyone else gets a 404.
  const [{ access, privatePortal: included }, { enabled, signInUrl }] = await Promise.all([trpc.settings.portal({ project: slug }), trpc.sso.get({ project: slug })]);

  return (
    <SettingsPane title="Access & sign-in" description="Who can see your portal, and how people sign in to it.">
      {/* A portal made private on a plan that had it: what happens to it now. Making it private opens the upgrade prompt instead. */}
      {!included && access === "private" && (
        <PlanNotice feature="privatePortal" projectSlug={slug} admin>
          Without it, a private portal and content for reader groups are your team&apos;s only. Your settings are kept.
        </PlanNotice>
      )}
      <SettingsCard id="access" title="Access">
        <PortalAccessSelect projectSlug={slug} access={access} upgrade={included || access === "private" ? undefined : upgradePrompt("privatePortal", slug, true)} />
      </SettingsCard>
      {access === "private" && <PortalReaders projectSlug={slug} readers={(await trpc.portalReaders.list({ project: slug })).readers} />}
      <SsoSettings projectSlug={slug} enabled={enabled} portal={portalUrl(slug)} signInUrl={signInUrl} />
    </SettingsPane>
  );
}
