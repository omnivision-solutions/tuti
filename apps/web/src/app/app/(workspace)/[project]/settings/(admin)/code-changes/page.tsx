import type { Metadata } from "next";
import { aiProvider, codeChangesEnabled } from "@tuti/shared";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AiModelSetting } from "@/components/ai-model-setting";
import { AdvancedTuningLink, AutopilotChecksSwitch, AutopilotRecipientsForm, AutopilotSettingsForm, AutopilotSwitches } from "@/components/autopilot-settings";
import { CodeChangeSwitch } from "@/components/github-connection";
import { PlanNotice } from "@/components/plan-notice";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SettingBlock, SettingsCard, SettingsPane } from "@/components/settings-card";
import { checksSwitch } from "@/lib/ai-model-setting";
import { autopilotRecordText, CHECKS_UNAVAILABLE } from "@/lib/autopilot-words";
import { costLabel, costPerUse } from "@/lib/model-tiers";
import { upgradePrompt } from "@/lib/upgrade-prompt";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Code changes · Settings" };

/**
 * Settings → Tuti AI → Code changes (was Autopilot): whether it reads merged pull requests (what's sent where is behind "See details"), which
 * owners change; its AI model (Decides, Checks, Writes), whether Checks run and the way to Advanced tuning, which owners
 * and admins change; then what it does by itself, what waits for the team, who gets its emails and how it's doing,
 * which owners change and admins see. Only where the server has AI.
 */
export default async function CodeChangesSettingsPage(props: PageProps<"/app/[project]/settings/code-changes">) {
  const { project: slug } = await props.params;
  if (!codeChangesEnabled()) {
    notFound();
  }
  const trpc = await serverCaller();
  // Owners and admins only (settings.autopilot): anyone else gets a 404. Owners change it; admins see it.
  const [model, settings] = await Promise.all([trpc.aiModels.setting({ project: slug, group: "code_changes" }), trpc.settings.autopilot({ project: slug })]);
  const { owner, members, record, github, tunable } = settings;
  const checks = checksSwitch(model);
  // The switch says what Checks does (docs/plan.md, E5) and prices a review.
  const price = checks ? costLabel(costPerUse("edit_review", model.listed.find((listed) => listed.id === checks.model)), model.creditsPerDollar) : null;
  const tuning = `/app/${slug}/settings/code-changes/tuning`;
  // Values saved on a plan that had tuning, kept and not used on this one (the tuning page's own test): the row opens
  // the upgrade prompt, so a link under the card is the way to see them.
  const kept = settings.tuningKept;
  return (
    <SettingsPane title="Code changes">
      {!github && (
        <p className="text-sm text-muted-foreground">
          It reads the repositories you add in{" "}
          <Link href={`/app/${slug}/settings/integrations`} className="underline">
            Integrations
          </Link>
          .
        </p>
      )}
      {!owner && <p className="text-sm text-muted-foreground">Only owners change Autopilot&apos;s settings. Admins can change its AI model and Checks.</p>}
      {!settings.codeChangesPlan && (
        <PlanNotice feature="codeChanges" projectSlug={slug} admin>
          Merged pull requests still go into the changelog&apos;s running draft.
        </PlanNotice>
      )}
      <div className="flex flex-col gap-2">
        <SettingsCard>
          <div>
            <CodeChangeSwitch projectSlug={slug} setting="analysis" on={settings.analyse} owner={owner} />
            {/* What leaves, said where it's switched on (docs/plan.md: the team knows what's sent where), one press away. Under the switch's label, as a row's line is. */}
            <p className="-mt-3 px-4 pb-3.5 text-sm text-muted-foreground @min-[34rem]/settings:px-5">
              What&apos;s sent to the AI provider{" "}
              <Popover>
                <PopoverTrigger className="rounded-sm font-medium text-foreground underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring">See details</PopoverTrigger>
                <PopoverContent className="w-96 p-3 text-sm">
                  Sent to {aiProvider()}: each merged pull request&apos;s title, description, commits and diff, the repository files Autopilot reads at its merge
                  commit and your help center&apos;s articles and drafts (to find what to fix), and the files Verify reads when it checks an article. Lockfiles,
                  generated files and files that hold secrets (like .env and keys) are left out, and secret-looking strings are masked.
                </PopoverContent>
              </Popover>
            </p>
          </div>
          {/* Without the switch (this server runs no checks), a saved Off is Custom's empty box, where a model can be picked, not a row that only the switch could change. */}
          <AiModelSetting {...model} roles={checks ? model.roles : model.roles.map((role) => (role.model === "off" ? { ...role, model: "" } : role))} />
          {checks && <AutopilotChecksSwitch projectSlug={slug} on={checks.on} price={price} />}
          <AdvancedTuningLink href={tuning} upgrade={tunable ? null : upgradePrompt("aiTuning", slug, true)} />
        </SettingsCard>
        {/* No switch: Checks has no model on this level, so every article edit waits (docs/plan.md, E5). */}
        {!checks && <p className="text-sm text-muted-foreground">{CHECKS_UNAVAILABLE}</p>}
        {kept && (
          <p className="text-sm text-muted-foreground">
            <Link href={tuning} className="underline underline-offset-4">
              See saved tuning values
            </Link>
          </p>
        )}
      </div>
      {settings.analyse && (
        <SettingsCard title="Does by itself">
          <CodeChangeSwitch projectSlug={slug} setting="autoLinks" on={settings.autoLinks} owner={owner} />
          <AutopilotSwitches
            projectSlug={slug}
            owner={owner}
            settings={settings.switches}
          />
        </SettingsCard>
      )}
      {settings.analyse && (
        <SettingsCard title="Waits for your team when">
          <AutopilotSettingsForm
            projectSlug={slug}
            owner={owner}
            settings={settings.limits}
          />
        </SettingsCard>
      )}
      {settings.analyse && (
        <SettingsCard title="Emails">
          <AutopilotRecipientsForm
            projectSlug={slug}
            owner={owner}
            admins={settings.tellAdmins}
            members={members}
          />
        </SettingsCard>
      )}
      <SettingsCard title="How it's doing" info="Kept as written: not edited before approving, nor undone since. New articles, and drafts finished in the editor, aren't counted.">
        <SettingBlock>
          <p className="text-sm text-muted-foreground">{autopilotRecordText(record)}</p>
        </SettingBlock>
      </SettingsCard>
    </SettingsPane>
  );
}
