import type { Metadata } from "next";

import { ScreenshotSettings } from "@/components/screenshot-settings";
import { SettingBlock, SettingsCard, SettingsPane } from "@/components/settings-card";
import { MAX_ABOUT } from "@/server/operations/screenshots";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Screenshots · Settings" };

// What this server needs for screenshots (a Browser Use key and uploads), said in the guide, not here (as Integrations).
const SELF_HOSTING_DOCS = "https://github.com/omnivision-solutions/tuti/blob/main/docs/self-hosting.md#self-hosting";

/**
 * Settings → Screenshots: the team's own app, which an agent in a cloud browser signs in to and takes screenshots of
 * (for the changelog and help center), and a Test of it. Where the server can't run it, the page says so.
 */
export default async function ScreenshotsSettingsPage(props: PageProps<"/app/[project]/settings/screenshots">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (screenshotSettings.get): anyone else gets a 404.
  const settings = await trpc.screenshotSettings.get({ project: slug });
  return (
    <SettingsPane title="Screenshots" description="How Tuti AI signs in to your app for screenshots in your changelog and help center.">
      {settings.available ? (
        <ScreenshotSettings projectSlug={slug} settings={settings} aboutMax={MAX_ABOUT} />
      ) : (
        <SettingsCard>
          <SettingBlock className="text-sm text-muted-foreground">
            <p>
              Not set up on this server.{" "}
              <a href={SELF_HOSTING_DOCS} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
                Self-hosting guide
              </a>
            </p>
          </SettingBlock>
        </SettingsCard>
      )}
    </SettingsPane>
  );
}
