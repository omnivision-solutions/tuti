import type { Metadata } from "next";
import { pausedNotice } from "@tuti/email";
import { CopyValue } from "@/components/dns-setup";
import { EmailDomainSettings } from "@/components/inbox/email-domain";
import { OfficeHoursSettings } from "@/components/inbox/office-hours-settings";
import { GetSupportAddressButton, SupportInboxSwitch } from "@/components/inbox/support-settings";
import { ProductStatus, type SetupStep, SetupSteps } from "@/components/product-setup";
import { SettingBlock, SettingRow, SettingsCard, SettingsPane } from "@/components/settings-card";
import { timeAgo } from "@/lib/format";
import { inboxStatus } from "@/lib/inbox-status";
import { upgradePrompt } from "@/lib/upgrade-prompt";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "General · Inbox · Settings" };

/**
 * Settings → Inbox › General (docs/plan.md, ST16): the Inbox's status and setup steps, Messages in the widget, its office
 * hours (OH2), and its email address where the server receives email (until Inbox › Email has its own page). Translating
 * its conversations is on Languages (ST11).
 */
export default async function SupportSettingsPage(props: PageProps<"/app/[project]/settings/support">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.inbox's access): anyone else gets a 404.
  const [{ setup, contact }, settings, officeHours] = await Promise.all([
    trpc.settings.inbox({ project: slug }),
    trpc.support.get({ project: slug }),
    trpc.officeHours.get({ project: slug }),
  ]);
  // While the own address waits: its DKIM records added by its DNS provider in one click, and who receives its email
  // (for how to forward it). Not awaited: each shows once its lookup is in.
  const own = settings.email?.ownDomain;
  const oneClick = own?.included && !own.verified && own.records.length === 3 ? trpc.settings.emailDomainConnect({ project: slug }).then((found) => found.oneClick, () => null) : null;
  const receiver = own?.address && !own.receivedAt ? trpc.settings.emailReceiver({ project: slug }).then((found) => found.receiver ?? ("other" as const), () => "other" as const) : null;
  const at = (path: string) => `/app/${slug}/settings/${path}`;
  const steps: SetupStep[] = [
    // Done once it's seen on a site with its Messages tab. Without the tab: Messages off turns on here (Chat), hidden shows on Widget.
    {
      title: "Add the widget",
      description: "People write from inside your app.",
      ...(contact.messages || settings.inbox ? { action: contact.messages ? "Get snippet" : "Show Messages", href: at("widget") } : { action: "Turn on Messages", href: "#chat" }),
      done: setup.widget,
    },
    // Where the server takes email.
    ...(setup.email === null ? [] : [{ title: "Forward your support email", description: "Emails land in the Inbox.", action: "Set up", href: "#email", done: setup.email }]),
    { title: "Set up SSO", description: "Messages say who they're from.", action: "Set up", href: at("access-sign-in#sso"), done: setup.sso },
  ];
  // How people can write in now, as the portal's "Contact us" says it.
  const status = inboxStatus({ ...contact, messagesOn: settings.inbox, serverEmail: settings.email !== null });
  return (
    <SettingsPane title="General" description="How people reach your team, and when it's in.">
      <ProductStatus product="Inbox">{status}</ProductStatus>
      <SetupSteps steps={steps} />
      <SettingsCard id="chat" title="Chat">
        <SupportInboxSwitch projectSlug={slug} on={settings.inbox} />
      </SettingsCard>
      <OfficeHoursSettings projectSlug={slug} hours={officeHours.hours} />
      {settings.email && (
        <SettingsCard id="email" title="Email">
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
