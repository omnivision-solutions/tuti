import type { Metadata } from "next";
import { pausedNotice } from "@tuti/email";
import { aiEnabled, creditsEnabled } from "@tuti/shared";

import { AiModelSetting } from "@/components/ai-model-setting";
import { CopyValue } from "@/components/dns-setup";
import { EmailDomainSettings } from "@/components/inbox/email-domain";
import { OfficeHoursSettings } from "@/components/inbox/office-hours-settings";
import { GetSupportAddressButton, SupportInboxSwitch, TranslationSettings } from "@/components/inbox/support-settings";
import { SettingBlock, SettingRow, SettingsCard, SettingsPane } from "@/components/settings-card";
import { timeAgo } from "@/lib/format";
import { upgradePrompt } from "@/lib/upgrade-prompt";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Inbox and email · Settings" };

/**
 * Settings → Inbox and email: the support inbox (docs/plan.md, Support inbox), translating its conversations (L22) and,
 * where the server has AI, the model that translates them, its office hours (OH2), and its email address where the server receives email.
 */
export default async function SupportSettingsPage(props: PageProps<"/app/[project]/settings/support">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404.
  const [, settings, translation, officeHours] = await Promise.all([
    trpc.settings.access({ project: slug }),
    trpc.support.get({ project: slug }),
    // Translate conversations' role: its model is picked under its switch. Nothing to pick without AI on the server.
    aiEnabled() ? trpc.aiModels.setting({ project: slug, group: "translation" }) : null,
    trpc.officeHours.get({ project: slug }),
  ]);
  // While the own address waits: its DKIM records added by its DNS provider in one click, and who receives its email
  // (for how to forward it). Not awaited: each shows once its lookup is in.
  const own = settings.email?.ownDomain;
  const oneClick = own?.included && !own.verified && own.records.length === 3 ? trpc.settings.emailDomainConnect({ project: slug }).then((found) => found.oneClick, () => null) : null;
  const receiver = own?.address && !own.receivedAt ? trpc.settings.emailReceiver({ project: slug }).then((found) => found.receiver ?? ("other" as const), () => "other" as const) : null;
  return (
    <SettingsPane title="Inbox and email">
      <SettingsCard title="Inbox">
        <SupportInboxSwitch projectSlug={slug} on={settings.inbox} />
        <TranslationSettings projectSlug={slug} translate={settings.translate} teamLanguage={settings.teamLanguage} ai={aiEnabled()} credits={creditsEnabled()} />
        {translation && <AiModelSetting {...translation} label="Translation model" />}
      </SettingsCard>
      <OfficeHoursSettings projectSlug={slug} hours={officeHours.hours} />
      {settings.email && (
        <SettingsCard title="Email">
          {settings.email.address ? (
            <>
              <SettingRow
                label="Support address"
                description={settings.email.lastReceivedAt ? `Last email received ${timeAgo(settings.email.lastReceivedAt)}.` : "Forward your own address here."}
                info="Emails to it land in the Inbox. In your email provider, forward your own support address (like support@yourcompany.com) to it; your provider may ask you to confirm it, and that email lands in the Inbox too."
              >
                <CopyValue value={settings.email.address} label="support address" />
              </SettingRow>
              {settings.email.paused && (
                <SettingBlock>
                  <p className="rounded-lg border border-destructive/40 p-3 text-sm">{pausedNotice(settings.email.paused.reason)}</p>
                </SettingBlock>
              )}
              {settings.email.ownDomain && (
                <EmailDomainSettings
                  projectSlug={slug}
                  own={settings.email.ownDomain}
                  supportAddress={settings.email.address}
                  oneClick={oneClick}
                  receiver={receiver}
                  upgrade={settings.email.ownDomain.included ? null : upgradePrompt("emailDomain", slug, true)}
                />
              )}
            </>
          ) : (
            <SettingRow label="Support address" description="Your project gets one of its own, for good." inline>
              <GetSupportAddressButton projectSlug={slug} />
            </SettingRow>
          )}
        </SettingsCard>
      )}
    </SettingsPane>
  );
}
