import type { Metadata } from "next";
import { UPLOAD_FILE_TYPES } from "@tuti/content";
import { KNOWLEDGE_FILE_TYPES, MAX_KNOWLEDGE_FILE_BYTES, MAX_KNOWLEDGE_SOURCES } from "@tuti/jobs";
import { aiEnabled, decisionsAvailable, embeddingsEnabled } from "@tuti/shared";

import { AiModelSetting } from "@/components/ai-model-setting";
import { AssistantSettings } from "@/components/assistant-settings";
import { KnowledgeSources } from "@/components/knowledge-sources";
import { SettingsCard, SettingsPane } from "@/components/settings-card";
import { MAX_ASSISTANT_INSTRUCTIONS, MAX_OFF_LIMITS_TOPIC, MAX_OFF_LIMITS_TOPICS } from "@/server/operations/assistant";
import { serverCaller } from "@/server/trpc/server";

/** The files a source can be: ones it reads that can be uploaded. */
const FILE_TYPES = KNOWLEDGE_FILE_TYPES.filter((type) => type in UPLOAD_FILE_TYPES);

export const metadata: Metadata = { title: "AI answers · Settings" };

/**
 * Settings → Docs → AI answers: the AI model (where the server has AI), then how the docs' AI answers: its length,
 * instructions (a tone saved before they were one field is shown in them), off-limits topics and "Add votes from chat"; then the
 * websites and files it answers from (Sources), where the server has embeddings.
 */
export default async function AiAnswersSettingsPage(props: PageProps<"/app/[project]/settings/ai-answers">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404.
  const [, model, assistant, { sources }] = await Promise.all([
    trpc.settings.access({ project: slug }),
    aiEnabled() ? trpc.aiModels.setting({ project: slug, group: "answers" }) : null,
    trpc.assistant.get({ project: slug }),
    embeddingsEnabled() ? trpc.knowledge.list({ project: slug }) : { sources: [] },
  ]);
  return (
    <SettingsPane title="AI answers">
      <SettingsCard>
        {model && <AiModelSetting {...model} />}
        {/* A new form once saved, showing what was saved (trimmed), not what was typed. */}
        <AssistantSettings
          key={JSON.stringify(assistant)}
          projectSlug={slug}
          settings={assistant}
          limits={{ instructions: MAX_ASSISTANT_INSTRUCTIONS, topics: MAX_OFF_LIMITS_TOPICS, topic: MAX_OFF_LIMITS_TOPIC }}
          decisions={decisionsAvailable()}
        />
      </SettingsCard>
      {/* Read into embeddings: a server without them can't read any. */}
      {embeddingsEnabled() && <KnowledgeSources projectSlug={slug} sources={sources} max={MAX_KNOWLEDGE_SOURCES} maxBytes={MAX_KNOWLEDGE_FILE_BYTES} types={FILE_TYPES} />}
    </SettingsPane>
  );
}
