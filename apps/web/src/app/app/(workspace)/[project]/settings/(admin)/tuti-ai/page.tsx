import type { Metadata } from "next";
import { aiEnabled, aiProvider, chatEndpoint, codeChangesEnabled, throughOpenRouter } from "@tuti/shared";
import Link from "@/components/link";

import { AiModelSetting } from "@/components/ai-model-setting";
import { SettingBlock, SettingRow, SettingsCard, SettingsPane } from "@/components/settings-card";
import { buttonVariants } from "@/components/ui/button";
import { checksSwitch } from "@/lib/ai-model-setting";
import { aiUse } from "@/lib/usage-format";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "General · Tuti AI · Settings" };

const SELF_HOSTING_DOCS = "https://github.com/omnivision-solutions/tuti/blob/main/docs/self-hosting.md#self-hosting";

/**
 * Settings → Tuti AI › General (docs/plan.md, ST23): the project's one AI level for everything Tuti AI does, Custom
 * showing each group's level and models; what's sent to the AI provider, said here only; and what Tuti AI used this
 * month, every month's on Billing. Where the server has no AI, it says so in place of the first two.
 */
export default async function TutiAiSettingsPage(props: PageProps<"/app/[project]/settings/tuti-ai">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (aiModels.setting's and usage.get's access): anyone else gets a 404.
  const [setting, { months }] = await Promise.all([aiEnabled() ? trpc.aiModels.setting({ project: slug }) : null, trpc.usage.get({ project: slug, months: 1 })]);
  // This month's (UTC, as Billing's): the only one asked for.
  const used = aiUse(months[0]);

  const groups = setting?.groups;
  // Without Checks' switch (this server runs no checks), a saved Off is Custom's empty box, as on Code changes.
  const codeChanges = groups && (checksSwitch(groups.code_changes) ? groups.code_changes : { ...groups.code_changes, roles: groups.code_changes.roles.map((role) => (role.model === "off" ? { ...role, model: "" } : role)) });

  return (
    <SettingsPane title="General" description="How capable Tuti AI is, what it sends, and what it used.">
      {setting && groups ? (
        <SettingsCard id="level">
          <AiModelSetting {...setting.level} label="AI level" description="For everything Tuti AI does.">
            <AiModelSetting {...groups.answers} label="Answers" />
            <AiModelSetting {...groups.support} label="Inbox" />
            <AiModelSetting {...groups.changelog} label="Changelog" />
            {codeChangesEnabled() && codeChanges && <AiModelSetting {...codeChanges} label="Code changes" />}
            <AiModelSetting {...groups.translation} label="Translation" />
          </AiModelSetting>
        </SettingsCard>
      ) : (
        <SettingsCard id="level">
          <SettingBlock className="text-sm text-muted-foreground">
            <p>
              Not set up on this server.{" "}
              <a href={SELF_HOSTING_DOCS} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
                Self-hosting guide
              </a>
            </p>
          </SettingBlock>
        </SettingsCard>
      )}
      {aiEnabled() && (
        // Said once, here: Code changes' switch links to it.
        <SettingsCard id="sent" title="What's sent">
          <SettingBlock className="gap-3 text-sm text-muted-foreground">
            <p>Tuti AI sends {aiProvider()} what each job needs:</p>
            <ul className="flex list-disc flex-col gap-1.5 pl-5">
              <li>Answers, drafts and summaries: the conversation (with the images people attach in the widget), and the articles and knowledge they come from. Drafts and the Inbox&apos;s answers also send what your app tells Tuti about the person, when they&apos;re signed in or write from their verified address.</li>
              <li>Search: what readers search for and ask, and your articles, API references, and the websites and files Tuti AI answers from.</li>
              <li>Translation: the messages, articles, changelog entries, API references and portal labels it translates.</li>
              <li>Spam and duplicates: new messages and posts.</li>
              <li>Changelog: the merged pull requests and entries it drafts and edits.</li>
              <li>Help center edits and imports: the article or file being worked on.</li>
              <li>AI images: what the image should show, and the images picked to work from.</li>
              {codeChangesEnabled() && (
                <li>
                  Code changes: each merged pull request&apos;s title, description, commits and diff, the repository files it reads at its merge commit, and
                  your help center&apos;s articles and drafts (to find what to fix). Verify sends the files it checks an article against. Lockfiles, generated files
                  and files that hold secrets (like .env and keys) are left out, and secret-looking strings are masked.
                </li>
              )}
            </ul>
            {throughOpenRouter(chatEndpoint()) && <p>Every request asks for providers that neither train on it nor keep it.</p>}
          </SettingBlock>
        </SettingsCard>
      )}
      <SettingsCard id="usage" title="Usage">
        <SettingRow label="This month" description={used || "No usage yet."} inline>
          <Link href={`/app/${slug}/settings/billing#usage`} className={buttonVariants({ variant: "outline" })}>
            Every month
          </Link>
        </SettingRow>
      </SettingsCard>
    </SettingsPane>
  );
}
