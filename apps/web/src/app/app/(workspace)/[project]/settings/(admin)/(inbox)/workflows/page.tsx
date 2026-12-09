import type { Metadata } from "next";

import { Workflows } from "@/components/inbox/workflows";
import { SettingsPane } from "@/components/settings-card";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Workflows · Settings" };

/**
 * Settings → Inbox → Workflows: the path a user's message takes, with the team's workflows in it (docs/plan.md, Inbox
 * automation, W9), the spam filter's first, its rules counted and Edit opening its own page (ST17).
 */
export default async function WorkflowsPage(props: PageProps<"/app/[project]/settings/workflows">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (workflows.list, spam.get): anyone else gets a 404.
  const [{ workflows }, aiFirst, spam] = await Promise.all([
    trpc.workflows.list({ project: slug }),
    trpc.aiFirst.get({ project: slug }),
    trpc.spam.get({ project: slug }),
  ]);
  return (
    <SettingsPane title="Workflows">
      <Workflows
        projectSlug={slug}
        workflows={workflows}
        aiFirst={aiFirst.offFor.includes("no_ai_answers") ? null : aiFirst}
        spamRules={spam.rules.length}
      />
    </SettingsPane>
  );
}
