import type { Metadata } from "next";
import { OfficeHoursSettings } from "@/components/inbox/office-hours-settings";
import { SupportInboxSwitch } from "@/components/inbox/support-settings";
import { ProductStatus, type SetupStep, SetupSteps } from "@/components/product-setup";
import { SettingsCard, SettingsPane } from "@/components/settings-card";
import { inboxStatus } from "@/lib/inbox-status";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "General · Inbox · Settings" };

/**
 * Settings → Inbox › General (docs/plan.md, ST16): the Inbox's status and setup steps, Messages in the widget and its
 * office hours (OH2). Its email is Inbox › Email's; translating its conversations is on Languages (ST11).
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
    ...(setup.email === null ? [] : [{ title: "Forward your support email", description: "Emails land in the Inbox.", action: "Set up", href: at("email"), done: setup.email }]),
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
    </SettingsPane>
  );
}
