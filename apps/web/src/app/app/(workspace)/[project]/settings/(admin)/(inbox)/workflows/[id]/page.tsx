import type { Metadata } from "next";
import { aiEnabled, creditsEnabled } from "@tuti/shared";
import { redirect } from "next/navigation";

import { WorkflowEditor } from "@/components/inbox/workflow-editor";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Workflow · Workflows · Settings" };

/**
 * Settings → Workflows → a workflow: its editor. One that's gone (deleted here, its page refreshing as the delete
 * answers, or by a teammate) or that this release can't read (a later release's, as for its API) sends you to the list.
 */
export default async function WorkflowPage(props: PageProps<"/app/[project]/settings/workflows/[id]">) {
  const { project: slug, id } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (workflows.list): anyone else gets a 404. Found in the list, not by workflows.get, so one
  // that's gone or unreadable (or an id that isn't one) goes to the list rather than a 404.
  const [{ workflows }, { groups }, support] = await Promise.all([trpc.workflows.list({ project: slug }), trpc.settings.workflowGroups({ project: slug }), trpc.support.get({ project: slug })]);
  const stored = workflows.find((workflow) => workflow.id === id);
  if (!stored) {
    redirect(`/app/${slug}/settings/workflows`);
  }
  return (
    <WorkflowEditor
      projectSlug={slug}
      id={id}
      workflow={{
        name: stored.name,
        trigger: stored.trigger,
        conditions: stored.conditions,
        actions: stored.actions.map((action) => action.kind),
        reply: stored.actions.find((action) => action.kind === "reply_text")?.text ?? "",
        translate: stored.actions.find((action) => action.kind === "reply_text")?.translate ?? false,
        enabled: stored.enabled,
        signedOut: stored.signedOut,
      }}
      groups={Object.fromEntries(groups.map((group) => [group.key, group.name]))}
      translation={{ ai: aiEnabled(), on: support.translate, credits: creditsEnabled() }}
    />
  );
}
