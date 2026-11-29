import type { Metadata } from "next";

import { Workflows } from "@/components/inbox/workflows";
import { SettingsPane } from "@/components/settings-card";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Workflows · Settings" };

/** Settings → Workflows: the path a user's message takes, with the team's workflows in it (docs/plan.md, Inbox automation, W9). */
export default async function WorkflowsPage(props: PageProps<"/app/[project]/settings/workflows">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (workflows.list): anyone else gets a 404.
  const [{ workflows }, { groups }, aiFirst] = await Promise.all([
    trpc.workflows.list({ project: slug }),
    trpc.settings.workflowGroups({ project: slug }),
    trpc.aiFirst.get({ project: slug }),
  ]);
  return (
    <SettingsPane title="Workflows" description="What happens to each message, in this order">
      <Workflows
        projectSlug={slug}
        workflows={workflows}
        groupNames={Object.fromEntries(groups.map((group) => [group.key, group.name]))}
        aiFirst={aiFirst.offFor.includes("no_ai_answers") ? null : aiFirst}
      />
    </SettingsPane>
  );
}
