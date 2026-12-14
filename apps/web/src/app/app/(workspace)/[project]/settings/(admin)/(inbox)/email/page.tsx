import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { pausedNotice } from "@tuti/email";
import { CopyValue } from "@/components/dns-setup";
import { EmailDomainSettings, ForwardingRow } from "@/components/inbox/email-domain";
import { GetSupportAddressButton } from "@/components/inbox/support-settings";
import { SettingBlock, SettingRow, SettingsCard, SettingsPane } from "@/components/settings-card";
import { timeAgo } from "@/lib/format";
import { upgradePrompt } from "@/lib/upgrade-prompt";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Email · Inbox · Settings" };

/**
 * Settings → Inbox › Email (docs/plan.md, ST16): the project's support address, and sending from (and forwarding) the
 * team's own address. Only where the server receives email: not found elsewhere, and not in the menu.
 */
export default async function EmailSettingsPage(props: PageProps<"/app/[project]/settings/email">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404.
  const [, settings, project] = await Promise.all([trpc.settings.access({ project: slug }), trpc.support.get({ project: slug }), trpc.project.get({ project: slug })]);
  const email = settings.email;
  if (!email) {
    notFound();
  }
  // While a domain waits: its records added by its DNS provider in one click; and who receives the first's address's
  // email (for how to forward it). Not awaited: each shows once its lookup is in.
  const own = email.ownDomain;
  const oneClick = Object.fromEntries(
    own?.included
      ? own.domains
          .filter((domain) => !domain.verified)
          .map((domain) => [domain.domain, trpc.settings.emailDomainConnect({ project: slug, domain: domain.domain }).then((found) => found.oneClick, () => null)])
      : [],
  );
  const receiver = own?.address && !own.receivedAt ? trpc.settings.emailReceiver({ project: slug }).then((found) => found.receiver ?? ("other" as const), () => "other" as const) : null;
  return (
    <SettingsPane title="Email" description="Where people email your team, and the address your replies come from.">
      {/* Untitled: its row says what it is (no card title repeating a row's label). */}
      <SettingsCard id="address">
        {email.address ? (
          <>
            <SettingRow
              label="Support address"
              description={email.lastReceivedAt ? `Last email received ${timeAgo(email.lastReceivedAt)}.` : "Forward your own address here."}
              info="Emails to it land in the Inbox. In your email provider, forward your own support address (like support@yourcompany.com) to it; your provider may ask you to confirm it, and that email lands in the Inbox too."
            >
              <CopyValue value={email.address} label="support address" />
            </SettingRow>
            {own?.address && <ForwardingRow address={own.address} receivedAt={own.receivedAt} receiver={receiver} />}
            {email.paused && (
              <SettingBlock>
                <p className="rounded-lg border border-destructive/40 p-3 text-sm">{pausedNotice(email.paused.reason)}</p>
              </SettingBlock>
            )}
          </>
        ) : (
          <SettingRow label="Support address" description="Your project gets one of its own, for good." inline>
            <GetSupportAddressButton projectSlug={slug} />
          </SettingRow>
        )}
      </SettingsCard>
      {/* The team's own domains and senders: where the server's email provider has them, once the project has its support address. */}
      {email.address && own && (
        <EmailDomainSettings
          projectSlug={slug}
          projectName={project.name}
          own={own}
          supportAddress={email.address}
          oneClick={oneClick}
          upgrade={own.included ? null : upgradePrompt("emailDomain", slug, true)}
        />
      )}
    </SettingsPane>
  );
}
