import type { Metadata } from "next";

import { PropertyFormatsList } from "@/components/property-formats";
import { SettingBlock, SettingsCard, SettingsPane } from "@/components/settings-card";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "User properties · Settings" };

/** Settings → Users → User properties: how each of the users' properties shows (was in Access). */
export default async function PropertiesSettingsPage(props: PageProps<"/app/[project]/settings/properties">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.properties): anyone else gets a 404.
  const { properties: listed, numbers, formats } = await trpc.settings.properties({ project: slug });
  return (
    <SettingsPane title="User properties" description="Names and formats for the properties your app sends">
      <SettingsCard>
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
    </SettingsPane>
  );
}
