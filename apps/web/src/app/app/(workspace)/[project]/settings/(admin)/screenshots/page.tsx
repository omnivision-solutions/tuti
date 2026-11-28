import type { Metadata } from "next";

import { ScreenshotSettings } from "@/components/screenshot-settings";
import { SettingBlock, SettingsCard, SettingsPane } from "@/components/settings-card";
import { MAX_ABOUT, SCREENSHOTS_UNAVAILABLE } from "@/server/operations/screenshots";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Screenshots · Settings" };

/**
 * Settings → Screenshots: the team's own app, which an agent in a cloud browser signs in to and takes screenshots of
 * (for the changelog and docs), and a Test of it. Where the server can't run it, the page says so.
 */
export default async function ScreenshotsSettingsPage(props: PageProps<"/app/[project]/settings/screenshots">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (screenshotSettings.get): anyone else gets a 404.
  const settings = await trpc.screenshotSettings.get({ project: slug });
  return (
    <SettingsPane title="Screenshots" description="Screenshots of your app, taken by an agent that signs in to it">
      {settings.available ? (
        <ScreenshotSettings projectSlug={slug} settings={settings} aboutMax={MAX_ABOUT} />
      ) : (
        <SettingsCard>
          <SettingBlock>
            <p className="text-sm text-muted-foreground">{SCREENSHOTS_UNAVAILABLE}</p>
          </SettingBlock>
        </SettingsCard>
      )}
    </SettingsPane>
  );
}
