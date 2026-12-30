import type { Metadata } from "next";
import { UPLOAD_FILE_TYPES } from "@tuti/content";
import { KNOWLEDGE_FILE_TYPES, MAX_KNOWLEDGE_FILE_BYTES, MAX_KNOWLEDGE_SOURCES } from "@tuti/jobs";
import { aiEnabled, answersEnabled, decisionsAvailable } from "@tuti/shared";
import Link from "@/components/link";

import { AssistantSettings, ChatVotesSettings } from "@/components/assistant-settings";
import { AiFirstSettings } from "@/components/inbox/ai-first-settings";
import { DraftInstructionsForm } from "@/components/inbox/support-settings";
import { KnowledgeSources } from "@/components/knowledge-sources";
import { SettingBlock, SettingRow, SettingsCard, SettingsPane } from "@/components/settings-card";
import { buttonVariants } from "@/components/ui/button";
import { projectShell } from "@/lib/product-sections";
import { MAX_AI_NAME } from "@/server/operations/ai-first";
import { MAX_ASSISTANT_INSTRUCTIONS, MAX_OFF_LIMITS_TOPIC, MAX_OFF_LIMITS_TOPICS } from "@/server/operations/assistant";
import { serverCaller } from "@/server/trpc/server";

const SELF_HOSTING_DOCS = "https://github.com/omnivision-solutions/tuti/blob/main/docs/self-hosting.md#self-hosting";

/** The files a source can be: ones it reads that can be uploaded. */
const FILE_TYPES = KNOWLEDGE_FILE_TYPES.filter((type) => type in UPLOAD_FILE_TYPES);

export const metadata: Metadata = { title: "Answers · Tuti AI · Settings" };

/** "12 published articles", "None published". */
const published = (count: number, one: string, many: string) => (count === 0 ? "None published" : `${count} published ${count === 1 ? one : many}`);

/**
 * Settings → Tuti AI → Answers (docs/plan.md, ST25; was AI answers and the inbox's AI replies): where it answers first
 * (`#where`: the widget and email, while the project has an inbox and the server AI answers), how it writes (`#writing`:
 * length, instructions, off-limits topics, and a project's drafts-only instructions from before while it has any, ST24),
 * what it answers from (`#knowledge`: the help center's articles and API references while it's on, and websites and
 * files where the server has embeddings), and votes from chat (`#votes`). Each card is a form of its own, saved by the
 * page's "Save changes". How it writes can be set before the server has AI (as it could in Customize). Its level is on
 * Tuti AI › General.
 */
export default async function AnswersSettingsPage(props: PageProps<"/app/[project]/settings/answers">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404.
  const [, assistant, knowledge, shell, ai] = await Promise.all([
    trpc.settings.access({ project: slug }),
    trpc.assistant.get({ project: slug }),
    trpc.knowledge.list({ project: slug }),
    projectShell(slug),
    aiEnabled() ? Promise.all([trpc.support.get({ project: slug }), trpc.aiFirst.get({ project: slug }), trpc.project.get({ project: slug })]) : null,
  ]);
  const productsOff = shell?.productsOff ?? [];
  const helpCenter = !productsOff.includes("HELP_CENTER");
  const [support, aiFirst, project] = ai ?? [];
  const { length, instructions, offLimits } = assistant;
  return (
    <SettingsPane title="Answers" description="Where Tuti AI answers, how it writes, and what it knows.">
      {/* As Settings → Workflows shows its step. Every server with AI has AI answers today (both need the one key). */}
      {aiFirst && project && !productsOff.includes("INBOX") && !aiFirst.offFor.includes("no_ai_answers") && (
        <AiFirstSettings projectSlug={slug} projectName={project.name} settings={aiFirst} maxName={MAX_AI_NAME} />
      )}
      <SettingsCard id="writing" title="How it writes">
        {/* A new form once saved, showing what was saved (trimmed), not what was typed. Not on votes from chat, saved apart. */}
        <AssistantSettings
          key={JSON.stringify({ length, instructions, offLimits })}
          projectSlug={slug}
          settings={assistant}
          limits={{ instructions: MAX_ASSISTANT_INSTRUCTIONS, topics: MAX_OFF_LIMITS_TOPICS, topic: MAX_OFF_LIMITS_TOPIC }}
        />
        {/* Drafts follow these instructions; a project's drafts-only ones from before show until emptied, taking no new text (ST24). */}
        {answersEnabled() && support?.draftInstructions && (
          <SettingBlock>
            {/* Not keyed on what's saved: the form trims what it sends, so the box already shows what was saved. */}
            <DraftInstructionsForm projectSlug={slug} instructions={support.draftInstructions} />
          </SettingBlock>
        )}
      </SettingsCard>
      <SettingsCard id="knowledge" title="Knowledge" description="What Tuti AI answers from.">
        {/* Answers need AI and embeddings on the server: without them nothing answers from any of it. */}
        {answersEnabled() ? (
          <>
            {/* The help center's, while it's on (docs-search leaves them out while it's off). */}
            <SettingRow label="Articles" description={helpCenter ? published(knowledge.articles, "article", "articles") : "Off with Help center"} inline>
              {helpCenter && (
                <Link href={`/app/${slug}/help-center`} aria-label="Open articles" className={buttonVariants({ variant: "outline", size: "sm" })}>
                  Open
                </Link>
              )}
            </SettingRow>
            <SettingRow label="API reference" description={helpCenter ? published(knowledge.apiReferences, "reference", "references") : "Off with Help center"} inline>
              {helpCenter && (
                <Link href={`/app/${slug}/help-center`} aria-label="Open API reference" className={buttonVariants({ variant: "outline", size: "sm" })}>
                  Open
                </Link>
              )}
            </SettingRow>
            <KnowledgeSources projectSlug={slug} sources={knowledge.sources} max={MAX_KNOWLEDGE_SOURCES} maxBytes={MAX_KNOWLEDGE_FILE_BYTES} types={FILE_TYPES} />
          </>
        ) : (
          <SettingBlock className="text-sm text-muted-foreground">
            <p>
              Not set up on this server.{" "}
              <a href={SELF_HOSTING_DOCS} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
                Self-hosting guide
              </a>
            </p>
          </SettingBlock>
        )}
      </SettingsCard>
      <SettingsCard id="votes" title="Votes from chat">
        {/* A new form once saved (here or elsewhere), as How it writes'; each on its own fields, so saving one keeps the other's edits. */}
        <ChatVotesSettings key={String(assistant.chatVotes)} projectSlug={slug} on={assistant.chatVotes} decisions={decisionsAvailable()} />
      </SettingsCard>
    </SettingsPane>
  );
}
