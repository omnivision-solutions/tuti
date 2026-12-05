import type { Metadata } from "next";

import { WorkflowEditor } from "@/components/inbox/workflow-editor";
import { SettingsPane } from "@/components/settings-card";
import { TRIGGER_KEYS } from "@/lib/workflows";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "New workflow · Workflows · Settings" };

/** Settings → Workflows → Add workflow: the editor for a new one, its trigger the group's it was added from (`?trigger=`). */
export default async function NewWorkflowPage(props: PageProps<"/app/[project]/settings/workflows/new">) {
  const [{ project: slug }, { trigger }] = await Promise.all([props.params, props.searchParams]);
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404.
  const [, { groups }] = await Promise.all([trpc.settings.access({ project: slug }), trpc.settings.workflowGroups({ project: slug })]);
  return (
    <SettingsPane title="New workflow" back={{ href: `/app/${slug}/settings/workflows`, label: "Workflows" }}>
      <WorkflowEditor
        projectSlug={slug}
        id={null}
        workflow={{ name: "", trigger: TRIGGER_KEYS.find((key) => key === trigger) ?? TRIGGER_KEYS[0], conditions: [], actions: [], reply: "", enabled: true }}
        groups={Object.fromEntries(groups.map((group) => [group.key, group.name]))}
      />
    </SettingsPane>
  );
}
