import type { Metadata } from "next";

import { PlanNotice } from "@/components/plan-notice";
import { PropertyFormatsList } from "@/components/property-formats";
import { NewGroupButton, ReaderGroups } from "@/components/reader-groups";
import { SettingBlock, SettingsCard, SettingsPane } from "@/components/settings-card";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "User data · Settings" };

/** Settings → Project → User data: how each of the users' properties shows, and the groups single sign-on puts readers in by them. */
export default async function UserDataSettingsPage(props: PageProps<"/app/[project]/settings/user-data">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.properties, settings.groups): anyone else gets a 404.
  const [{ properties: listed, numbers, formats }, { properties, privatePortal }, { groups }] = await Promise.all([
    trpc.settings.properties({ project: slug }),
    trpc.settings.groups({ project: slug }),
    trpc.groups.list({ project: slug }),
  ]);
  return (
    <SettingsPane title="User data" description="How your users' properties show, and the groups they put people in.">
      <SettingsCard id="properties" title="Properties" count={listed.length}>
        {listed.length > 0 ? (
          <PropertyFormatsList projectSlug={slug} properties={listed} numbers={numbers} formats={formats} />
        ) : (
          <SettingBlock>
            <p className="text-sm text-muted-foreground">
              None yet. Your app adds them when it signs people in with single sign-on, or sends them with the API (users.sync).
            </p>
          </SettingBlock>
        )}
      </SettingsCard>
      {!privatePortal && (
        <PlanNotice feature="privatePortal" projectSlug={slug} admin>
          Without it, content for groups is your team&apos;s only. Your groups are kept.
        </PlanNotice>
      )}
      <SettingsCard id="groups" title="Groups" count={groups.length} action={<NewGroupButton projectSlug={slug} properties={properties} />}>
        <ReaderGroups projectSlug={slug} groups={groups} properties={properties} />
      </SettingsCard>
    </SettingsPane>
  );
}
