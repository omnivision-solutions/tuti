import type { Metadata } from "next";

import { SpamSettings } from "@/components/inbox/spam-settings";
import { Workflows } from "@/components/inbox/workflows";
import { SettingsPane } from "@/components/settings-card";
import { MAX_SPAM_GUIDANCE, MAX_SPAM_RULE_VALUE } from "@/server/operations/spam";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Workflows · Settings" };

/**
 * Settings → Inbox → Workflows: the path a user's message takes, with the team's workflows in it (docs/plan.md, Inbox
 * automation, W9), the spam filter's settings in its first step (ST17).
 */
export default async function WorkflowsPage(props: PageProps<"/app/[project]/settings/workflows">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (workflows.list, spam.get): anyone else gets a 404.
  const [{ workflows }, { groups }, aiFirst, spam, support] = await Promise.all([
    trpc.workflows.list({ project: slug }),
    trpc.settings.workflowGroups({ project: slug }),
    trpc.aiFirst.get({ project: slug }),
    trpc.spam.get({ project: slug }),
    trpc.support.get({ project: slug }),
  ]);
  const groupNames = Object.fromEntries(groups.map((group) => [group.key, group.name]));
  return (
    <SettingsPane title="Workflows" description="What happens to a new message, from spam to your team.">
      <Workflows
        projectSlug={slug}
        workflows={workflows}
        groupNames={groupNames}
        aiFirst={aiFirst.offFor.includes("no_ai_answers") ? null : aiFirst}
        spamStatus={[
          spam.rules.length === 1 ? "1 block rule" : `${spam.rules.length} block rules`,
          spam.guidance !== undefined && `AI check ${spam.guidance.trim() ? "on" : "off"}`,
        ]
          .filter(Boolean)
          .join(" · ")}
        spam={
          <SpamSettings
            projectSlug={slug}
            settings={spam}
            maxValue={MAX_SPAM_RULE_VALUE}
            maxGuidance={MAX_SPAM_GUIDANCE}
            // The team's own address once email forwarded from it has come (it's addressed to it, so rules on who it was sent to see that).
            supportAddress={(support.email?.ownDomain?.receivedAt && support.email.ownDomain.address) || support.email?.address || ""}
            groups={groupNames}
          />
        }
      />
    </SettingsPane>
  );
}
