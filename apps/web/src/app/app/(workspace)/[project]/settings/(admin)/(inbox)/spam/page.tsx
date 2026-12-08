import type { Metadata } from "next";

import { SpamSettings, SpamTest } from "@/components/inbox/spam-settings";
import { SettingsPane } from "@/components/settings-card";
import { MAX_SPAM_GUIDANCE, MAX_SPAM_RULE_VALUE } from "@/server/operations/spam";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Spam filter · Inbox · Settings" };

/**
 * Settings → Inbox › Spam filter: the spam filter's settings (docs/plan.md, Inbox automation, W2 and W2b; ST17), in the
 * menu and opened by Workflows' Spam filter step's Edit.
 */
export default async function SpamFilterPage(props: PageProps<"/app/[project]/settings/spam">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (spam.get): anyone else gets a 404.
  const [spam, { groups }, support] = await Promise.all([
    trpc.spam.get({ project: slug }),
    trpc.settings.workflowGroups({ project: slug }),
    trpc.support.get({ project: slug }),
  ]);
  return (
    <SettingsPane
      title="Spam filter"
      description="Stops spam before your workflows run."
      // The team's own address once email forwarded from it has come (it's addressed to it, so rules on who it was sent to see that).
      actions={<SpamTest projectSlug={slug} supportAddress={(support.email?.ownDomain?.receivedAt && support.email.ownDomain.address) || support.email?.address || ""} />}
    >
      <SpamSettings
        projectSlug={slug}
        settings={spam}
        maxValue={MAX_SPAM_RULE_VALUE}
        maxGuidance={MAX_SPAM_GUIDANCE}
        groups={Object.fromEntries(groups.map((group) => [group.key, group.name]))}
      />
    </SettingsPane>
  );
}
