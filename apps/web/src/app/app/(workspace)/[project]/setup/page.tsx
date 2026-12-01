import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { CopyField } from "@/components/copy-button";
import { PortalPreview, PreviewChoices } from "@/components/customize-shell";
import { InviteForm } from "@/components/invitations";
import { Pane, PaneHeader, PaneLayout } from "@/components/pane";
import { SetupImport } from "@/components/setup-import";
import { SetupUses } from "@/components/setup-uses";
import { buttonVariants } from "@/components/ui/button";
import { appUrl } from "@/lib/hosts";
import { canAssignRole, isAdminRole } from "@/lib/roles";
import { cn } from "@/lib/utils";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Set up" };

/** The steps in order, each with the question its screen asks. */
const STEPS = {
  from: "Where are you coming from?",
  use: "What will you use?",
  widget: "Add the widget to your site",
  team: "Invite your team",
} as const;
type Step = keyof typeof STEPS;
const ORDER = Object.keys(STEPS) as Step[];

/**
 * The first run, right after "Create project" (docs/plan.md, Onboarding and Home): one question a screen, with the
 * project's live portal beside it (Settings → Branding's frame; under the question where Settings' portal pages stack).
 * Where the team is coming from (an import from Featurebase runs while the rest goes on), what it will use (Home's
 * "Get set up" follows it), the widget's snippet, and inviting the team. Each step can be skipped, and so can all of it.
 */
export default async function SetupPage(props: PageProps<"/app/[project]/setup">) {
  const { project: slug } = await props.params;
  const { step: asked } = await props.searchParams;
  const trpc = await serverCaller();
  // Owners and admins (off the team: not found; signed out: the sign-in page).
  const [{ role }, { uses }] = await Promise.all([trpc.settings.role({ project: slug }), trpc.project.get({ project: slug })]);
  if (!isAdminRole(role)) {
    notFound();
  }
  const step = ORDER.find((s) => s === asked) ?? "from";
  // What the step shows: the import's settings and the latest one; whether sample content is on offer (none yet, and no
  // import started: a team bringing its own has no need of it). And the portal's frame.
  const [imports, offerSample, preview] = await Promise.all([
    step === "from" ? Promise.all([trpc.settings.import({ project: slug }), trpc.imports.get({ project: slug })]) : null,
    step === "use" ? Promise.all([trpc.sampleContent.get({ project: slug }), trpc.imports.get({ project: slug })]).then(([sample, latest]) => !sample.present && !latest.import) : false,
    trpc.customize.preview({ project: slug, path: "/" }),
  ]);
  const next = (s: Step) => `/app/${slug}/setup?step=${s}`;
  const home = `/app/${slug}`;
  const at = ORDER.indexOf(step);
  const skip = (href: string) => (
    <Link href={href} className={buttonVariants({ variant: "ghost" })}>
      Skip
    </Link>
  );

  return (
    <PaneLayout>
      {/* On phones the page scrolls, not the pane, as on Settings' portal pages. */}
      <Pane aria-label="Setup" className="@max-[48rem]/app:overflow-visible">
        <PaneHeader
          title="Set up"
          actions={
            <Link href={home} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Skip setup
            </Link>
          }
        />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto @min-[61rem]/app:flex-row @min-[61rem]/app:overflow-hidden">
          <div className="shrink-0 border-b px-4 py-6 @min-[48rem]/app:px-8 @min-[48rem]/app:py-10 @min-[61rem]/app:w-1/2 @min-[61rem]/app:overflow-y-auto @min-[61rem]/app:border-r @min-[61rem]/app:border-b-0">
            {/* Positioned: what's absolutely placed in it (sr-only text) scrolls with it. */}
            <div className="relative mx-auto flex max-w-xl flex-col gap-5">
              {/* Where you are: a bar per step, this one and the ones before it filled. */}
              <div role="img" aria-label={`Step ${at + 1} of ${ORDER.length}`} className="flex gap-1.5">
                {ORDER.map((s, i) => (
                  <span key={s} className={cn("h-1 w-8 rounded-full", i <= at ? "bg-primary" : "bg-border")} />
                ))}
              </div>
              <h2 className="text-2xl font-semibold tracking-tight @min-[48rem]/app:text-[2rem] @min-[48rem]/app:leading-tight">{STEPS[step]}</h2>
              {step === "from" && (
                <SetupImport
                  projectSlug={slug}
                  latest={imports![1].import}
                  mediaStorage={imports![0].mediaStorage}
                  boardsNotes={imports![0].boardsNotes}
                  next={next("use")}
                />
              )}
              {step === "use" && <SetupUses projectSlug={slug} picked={uses} offerSample={offerSample} next={next("widget")} skip={skip(next("widget"))} />}
              {step === "widget" && (
                <>
                  <CopyField label="Before </body>" name="the widget's script tag" value={`<script src="${appUrl().origin}/api/widget.js" data-project="${slug}" async></script>`} />
                  <div className="flex items-center justify-end gap-2">
                    {skip(next("team"))}
                    <Link href={next("team")} className={buttonVariants()}>
                      Continue
                    </Link>
                  </div>
                </>
              )}
              {step === "team" && (
                <>
                  <InviteForm projectSlug={slug} roles={(["OWNER", "ADMIN", "MEMBER"] as const).filter((r) => canAssignRole(role, r))} />
                  <div className="flex justify-end">
                    <Link href={home} className={buttonVariants({ variant: "outline" })}>
                      Go to Home
                    </Link>
                  </div>
                </>
              )}
            </div>
          </div>
          <PreviewChoices>
            {/* A new frame for each step, and on the import's own step once it ends (its end the frame's version): the portal
                with what the step before, or the import, put in it. Later steps don't follow an import still running: Home does. */}
            <PortalPreview key={step} version={Date.parse(imports?.[1].import?.finishedAt ?? "") || 0} draft={{}} {...preview} />
          </PreviewChoices>
        </div>
      </Pane>
    </PaneLayout>
  );
}
