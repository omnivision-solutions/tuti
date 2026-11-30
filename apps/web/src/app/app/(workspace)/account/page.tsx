import type { Metadata } from "next";
import { emailConfigured } from "@tuti/email";
import { codeChangesEnabled } from "@tuti/shared";
import { mediaStorage } from "@tuti/shared/storage";
import { cookies } from "next/headers";

import { AccountForms } from "@/components/account-forms";
import { AutopilotEmailsChoice } from "@/components/autopilot-settings";
import { PaneLayout } from "@/components/pane";
import { SettingsCard, SettingsPane } from "@/components/settings-card";
import { LAST_PROJECT_COOKIE } from "@/lib/last-project";
import { SOCIAL_PROVIDER_NAMES, type SocialProvider } from "@/lib/social-sign-in";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Account" };

export default async function AccountPage() {
  const caller = await serverCaller();
  // A photo is an upload, kept in the project they had open last (as the sidebar picks it); without uploads or a project, one they have can still be removed.
  const [user, { projects }, lastSlug] = await Promise.all([caller.account.get({}), caller.account.projects({}), (await cookies()).get(LAST_PROJECT_COOKIE)?.value]);
  // Signed up with Google or GitHub: no password to change until they set one with a reset.
  const { providers } = user;
  const social = providers.flatMap((id) => (id in SOCIAL_PROVIDER_NAMES ? [SOCIAL_PROVIDER_NAMES[id as SocialProvider]] : []));
  const noPassword = social.length && !providers.includes("credential") ? { via: social.join(" or "), reset: emailConfigured() } : undefined;
  const projectSlug = mediaStorage() ? (projects.find((p) => p.slug === lastSlug) ?? projects[0])?.slug : undefined;

  return (
    <PaneLayout>
      <SettingsPane title="Account settings">
            <AccountForms
              name={user.name}
              email={user.email}
              noPassword={noPassword}
              photo={
                projectSlug || user.image
                  ? {
                      projectSlug,
                      image: user.image,
                      imageId: user.imageId,
                      // Why Upload is off.
                      uploadsOff: !mediaStorage()
                        ? "Photo uploads aren't set up on this server."
                        : !projectSlug
                          ? "Join a project to upload a photo."
                          : undefined,
                    }
                  : undefined
              }
            />
            {codeChangesEnabled() && (
              <SettingsCard title="Notifications">
                <AutopilotEmailsChoice choice={user.autopilotEmails} timeZone={user.autopilotTimeZone} />
              </SettingsCard>
            )}
      </SettingsPane>
    </PaneLayout>
  );
}
