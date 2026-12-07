import type { Metadata } from "next";
import { aiEnabled, answersEnabled } from "@tuti/shared";
import { notFound } from "next/navigation";

import { AiModelSetting } from "@/components/ai-model-setting";
import { AiFirstSettings } from "@/components/inbox/ai-first-settings";
import { DraftInstructionsForm } from "@/components/inbox/support-settings";
import { SettingBlock, SettingsCard, SettingsPane } from "@/components/settings-card";
import { MAX_AI_NAME } from "@/server/operations/ai-first";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "AI replies · Settings" };

/**
 * Settings → Inbox → AI replies, how the AI replies to the team's users. "AI answers first" (the workflows' built-in
 * step, W14): where it answers before the team and under what name, only where the server has AI answers. "Drafts": the
 * AI model for the inbox's drafted replies and summaries, and a project's instructions for drafts while it has any (only where
 * it drafts: Draft with AI needs docs search too). Each card is a form of its own, both saved by the page's "Save changes".
 * Only where the server has AI. The model for translating conversations is beside its switch, on Settings → Inbox and email.
 */
export default async function InboxAiSettingsPage(props: PageProps<"/app/[project]/settings/inbox-ai">) {
  const { project: slug } = await props.params;
  if (!aiEnabled()) {
    notFound();
  }
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404.
  const [, model, { draftInstructions }, aiFirst, project] = await Promise.all([
    trpc.settings.access({ project: slug }),
    trpc.aiModels.setting({ project: slug, group: "support" }),
    trpc.support.get({ project: slug }),
    trpc.aiFirst.get({ project: slug }),
    trpc.project.get({ project: slug }),
  ]);
  return (
    <SettingsPane title="AI replies">
      {/* As Settings → Workflows shows its step's chevron. Every server with AI has AI answers today (both need the one key). */}
      {!aiFirst.offFor.includes("no_ai_answers") && <AiFirstSettings projectSlug={slug} projectName={project.name} settings={aiFirst} maxName={MAX_AI_NAME} />}
      <SettingsCard title="Drafts">
        <AiModelSetting {...model} />
        {/* Drafts follow AI answers' instructions; a project's drafts-only ones from before show until emptied, taking no new text (ST24). */}
        {answersEnabled() && draftInstructions && (
          <SettingBlock>
            {/* Not keyed on what's saved: the form trims what it sends, so the box already shows what was saved. */}
            <DraftInstructionsForm projectSlug={slug} instructions={draftInstructions} />
          </SettingBlock>
        )}
      </SettingsCard>
    </SettingsPane>
  );
}
