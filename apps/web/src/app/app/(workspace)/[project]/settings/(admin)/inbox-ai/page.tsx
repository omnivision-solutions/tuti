import type { Metadata } from "next";
import { aiEnabled, answersEnabled } from "@tuti/shared";
import { notFound } from "next/navigation";

import { AiModelSetting } from "@/components/ai-model-setting";
import { DraftInstructionsForm } from "@/components/inbox/support-settings";
import { SettingBlock, SettingsCard, SettingsPane } from "@/components/settings-card";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "AI replies · Settings" };

/**
 * Settings → Inbox → AI replies: the AI model for the inbox's drafted replies and summaries, and the team's instructions for drafts.
 * Only where the server has AI; the instructions only where it drafts (Draft with AI needs docs search too). The model for
 * translating conversations is beside its switch, on Settings → Inbox and email.
 */
export default async function InboxAiSettingsPage(props: PageProps<"/app/[project]/settings/inbox-ai">) {
  const { project: slug } = await props.params;
  if (!aiEnabled()) {
    notFound();
  }
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404.
  const [, model, { draftInstructions }] = await Promise.all([
    trpc.settings.access({ project: slug }),
    trpc.aiModels.setting({ project: slug, group: "support" }),
    trpc.support.get({ project: slug }),
  ]);
  return (
    <SettingsPane title="AI replies">
      <SettingsCard>
        <AiModelSetting {...model} />
        {answersEnabled() && (
          <SettingBlock>
            {/* Not keyed on what's saved: the form trims what it sends, so the box already shows what was saved. */}
            <DraftInstructionsForm projectSlug={slug} instructions={draftInstructions} />
          </SettingBlock>
        )}
      </SettingsCard>
    </SettingsPane>
  );
}
