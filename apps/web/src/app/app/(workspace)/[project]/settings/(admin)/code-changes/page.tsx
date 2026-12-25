import type { Metadata } from "next";
import { codeChangesEnabled } from "@tuti/shared";
import Link from "@/components/link";
import { notFound } from "next/navigation";

import { AdvancedTuningLink, AutopilotChecksSwitch, AutopilotRecipientsForm, AutopilotSettingsForm, AutopilotSwitches } from "@/components/autopilot-settings";
import { CodeChangeSwitch } from "@/components/github-connection";
import { PlanNotice } from "@/components/plan-notice";
import { SettingsCard, SettingsPane } from "@/components/settings-card";
import { checksSwitch } from "@/lib/ai-model-setting";
import { CHECKS_UNAVAILABLE } from "@/lib/autopilot-words";
import { costLabel, costPerUse } from "@/lib/model-tiers";
import { upgradePrompt } from "@/lib/upgrade-prompt";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Code changes · Settings" };

/**
 * Settings → Tuti AI → Code changes (was Autopilot): whether it reads merged pull requests (what's sent where is on Tuti AI ›
 * General, linked under the switch), which owners change; whether Checks run (its level is on General too) and the way to
 * Advanced tuning, which owners and admins change; then what it does by itself, what waits for the team and who gets its
 * emails, which owners change and admins see. How it's doing is on the Code changes screen, under Reviewed (docs/plan.md,
 * ST26). Only where the server has AI.
 */
export default async function CodeChangesSettingsPage(props: PageProps<"/app/[project]/settings/code-changes">) {
  const { project: slug } = await props.params;
  if (!codeChangesEnabled()) {
    notFound();
  }
  const trpc = await serverCaller();
  // Owners and admins only (settings.autopilot): anyone else gets a 404. Owners change it; admins see it.
  const [{ groups }, settings] = await Promise.all([trpc.aiModels.setting({ project: slug }), trpc.settings.autopilot({ project: slug })]);
  const model = groups.code_changes;
  const { owner, members, github, tunable } = settings;
  const checks = checksSwitch(model);
  // The switch says what Checks does (docs/plan.md, E5) and prices a review.
  const price = checks ? costLabel(costPerUse("edit_review", model.listed.find((listed) => listed.id === checks.model)), model.creditsPerDollar) : null;
  const tuning = `/app/${slug}/settings/code-changes/tuning`;
  // Values saved on a plan that had tuning, kept and not used on this one (the tuning page's own test): the row opens
  // the upgrade prompt, so a link under the card is the way to see them.
  const kept = settings.tuningKept;
  return (
    <SettingsPane title="Code changes" description="What Tuti AI does with your merged pull requests, and what waits for your team.">
      {!github && (
        <p className="text-sm text-muted-foreground">
          It reads the repositories you add in{" "}
          <Link href={`/app/${slug}/settings/integrations`} className="underline">
            Integrations
          </Link>
          .
        </p>
      )}
      {/* Checks' switch is the one thing here admins change, where there is one. */}
      {!owner && <p className="text-sm text-muted-foreground">Only owners change these settings.{checks && " Admins can change Checks."}</p>}
      {!settings.codeChangesPlan && (
        <PlanNotice feature="codeChanges" projectSlug={slug} admin>
          Merged pull requests still go into the changelog&apos;s running draft.
        </PlanNotice>
      )}
      <div className="flex flex-col gap-2">
        <SettingsCard>
          <div>
            <CodeChangeSwitch projectSlug={slug} setting="analysis" on={settings.analyse} owner={owner} />
            {/* What leaves, one press from where it's switched on (docs/plan.md: the team knows what's sent where), said once on General. Under the switch's label, as a row's line is. */}
            <p className="-mt-3 px-4 pb-3.5 text-sm text-muted-foreground @min-[34rem]/settings:px-5">
              <Link href={`/app/${slug}/settings/tuti-ai#sent`} className="rounded-sm font-medium text-foreground underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring">
                What&apos;s sent to the AI provider
              </Link>
            </p>
          </div>
          {checks && <AutopilotChecksSwitch projectSlug={slug} on={checks.on} price={price} />}
          <AdvancedTuningLink href={tuning} upgrade={tunable ? null : upgradePrompt("aiTuning", slug, true)} />
        </SettingsCard>
        {/* No switch: Checks has no model on this level, so every article edit waits (docs/plan.md, E5). */}
        {!checks && (
          <p className="text-sm text-muted-foreground">
            {CHECKS_UNAVAILABLE} Pick a level or a model for Checks on{" "}
            <Link href={`/app/${slug}/settings/tuti-ai#level`} className="underline underline-offset-4">
              Tuti AI › General
            </Link>
            .
          </p>
        )}
        {kept && (
          <p className="text-sm text-muted-foreground">
            <Link href={tuning} className="underline underline-offset-4">
              See saved tuning values
            </Link>
          </p>
        )}
      </div>
      {settings.analyse && (
        <SettingsCard id="by-itself" title="Does by itself">
          <CodeChangeSwitch projectSlug={slug} setting="autoLinks" on={settings.autoLinks} owner={owner} />
          <AutopilotSwitches
            projectSlug={slug}
            owner={owner}
            settings={settings.switches}
          />
        </SettingsCard>
      )}
      {settings.analyse && (
        <SettingsCard id="waits" title="Waits for your team when">
          <AutopilotSettingsForm
            projectSlug={slug}
            owner={owner}
            settings={settings.limits}
          />
        </SettingsCard>
      )}
      {settings.analyse && (
        <SettingsCard id="emails" title="Emails">
          <AutopilotRecipientsForm
            projectSlug={slug}
            owner={owner}
            admins={settings.tellAdmins}
            members={members}
          />
        </SettingsCard>
      )}
    </SettingsPane>
  );
}
