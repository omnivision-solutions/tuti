import type { Metadata } from "next";

import { SpamSettings } from "@/components/inbox/spam-settings";
import { SettingsPane } from "@/components/settings-card";
import { MAX_SPAM_GUIDANCE, MAX_SPAM_RULE_VALUE } from "@/server/operations/spam";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Spam filter · Workflows · Settings" };

/**
 * Settings → Workflows → Spam filter: the spam filter's settings (docs/plan.md, Inbox automation, W2 and W2b; ST17), opened
 * by its step's Edit, so the Workflows page stays the team's workflows.
 */
export default async function SpamFilterPage(props: PageProps<"/app/[project]/settings/workflows/spam">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (spam.get): anyone else gets a 404.
  const [spam, { groups }, support] = await Promise.all([
    trpc.spam.get({ project: slug }),
    trpc.settings.workflowGroups({ project: slug }),
    trpc.support.get({ project: slug }),
  ]);
  return (
    <SettingsPane title="Spam filter" description="Stops spam before your workflows run." back={{ href: `/app/${slug}/settings/workflows`, label: "Workflows" }}>
      <SpamSettings
        projectSlug={slug}
        settings={spam}
        maxValue={MAX_SPAM_RULE_VALUE}
        maxGuidance={MAX_SPAM_GUIDANCE}
        // The team's own address once email forwarded from it has come (it's addressed to it, so rules on who it was sent to see that).
        supportAddress={(support.email?.ownDomain?.receivedAt && support.email.ownDomain.address) || support.email?.address || ""}
        groups={Object.fromEntries(groups.map((group) => [group.key, group.name]))}
      />
    </SettingsPane>
  );
}
