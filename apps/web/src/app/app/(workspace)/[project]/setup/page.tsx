import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { CopyField } from "@/components/copy-button";
import { InviteForm } from "@/components/invitations";
import { Pane, PaneBody, PaneHeader, PaneLayout } from "@/components/pane";
import { SetupImport } from "@/components/setup-import";
import { SetupUses } from "@/components/setup-uses";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { appUrl } from "@/lib/hosts";
import { canAssignRole, isAdminRole } from "@/lib/roles";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Set up" };

const STEPS = ["from", "use", "widget", "team"] as const;

/**
 * The first run, right after "Create project" (docs/plan.md, the redesign's step 6): where the team is coming from (an
 * import from Featurebase runs while the rest goes on), what it will use (Home's "Get set up" follows it), the widget's
 * snippet, and inviting the team. Each step can be skipped, and so can all of it.
 */
export default async function SetupPage(props: PageProps<"/app/[project]/setup">) {
  const { project: slug } = await props.params;
  const { step: asked } = await props.searchParams;
  const trpc = await serverCaller();
  // Owners and admins (off the team: not found; signed out: the sign-in page).
  const [{ role }, { name, uses }] = await Promise.all([trpc.settings.role({ project: slug }), trpc.project.get({ project: slug })]);
  if (!isAdminRole(role)) {
    notFound();
  }
  const step = STEPS.find((s) => s === asked) ?? "from";
  // What the step shows: the import's settings and the latest one; whether there's sample content already.
  const [imports, sample] = await Promise.all([
    step === "from" ? Promise.all([trpc.settings.import({ project: slug }), trpc.imports.get({ project: slug })]) : null,
    step === "use" ? trpc.sampleContent.get({ project: slug }) : null,
  ]);
  const next = (s: (typeof STEPS)[number]) => `/app/${slug}/setup?step=${s}`;
  const home = `/app/${slug}`;
  const skip = (href: string) => (
    <Link href={href} className={buttonVariants({ variant: "ghost" })}>
      Skip
    </Link>
  );

  return (
    <PaneLayout>
      <Pane aria-label="Setup">
        <PaneHeader
          title="Set up"
          actions={
            <Link href={home} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Skip setup
            </Link>
          }
        />
        <PaneBody className="p-4 @min-[48rem]/app:px-6 @min-[48rem]/app:py-7">
          <div className="mx-auto flex max-w-2xl flex-col gap-3">
            {/* The project's name on a line of its own, wrapping: the header's title is one line, beside Skip setup. */}
            <p className="text-sm break-words text-muted-foreground">
              <span className="font-medium text-foreground">{name}</span> · Step {STEPS.indexOf(step) + 1} of {STEPS.length}
            </p>
            <Card>
                {step === "from" && (
                  <>
                    <CardHeader>
                      <CardTitle>Where are you coming from?</CardTitle>
                      <CardDescription>Bring what you have in another tool across, or start fresh. You can always import later, in Settings → Import.</CardDescription>
                    </CardHeader>
                    <SetupImport
                      projectSlug={slug}
                      latest={imports![1].import}
                      mediaStorage={imports![0].mediaStorage}
                      boardsNotes={imports![0].boardsNotes}
                      next={next("use")}
                      skip={skip(next("use"))}
                    />
                  </>
                )}
                {step === "use" && (
                  <>
                    <CardHeader>
                      <CardTitle>What will you use?</CardTitle>
                      <CardDescription>Pick as many as you like. Home lists what&apos;s left to set up for them; everything stays available.</CardDescription>
                    </CardHeader>
                    <SetupUses
                      projectSlug={slug}
                      picked={uses}
                      sample={sample!.present}
                      next={next("widget")}
                      skip={skip(next("widget"))}
                    />
                  </>
                )}
                {step === "widget" && (
                  <>
                    <CardHeader>
                      <CardTitle>Add the widget to your site</CardTitle>
                      <CardDescription>A button on your site that opens feedback and what&apos;s new in a panel, and your docs once you publish an article. Paste this script tag into your site&apos;s pages:</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <CopyField label="Before </body>" name="the widget's script tag" value={`<script src="${appUrl().origin}/api/widget.js" data-project="${slug}" async></script>`} />
                    </CardContent>
                    <CardFooter className="justify-end gap-2">
                      {skip(next("team"))}
                      <Link href={next("team")} className={buttonVariants()}>
                        Continue
                      </Link>
                    </CardFooter>
                  </>
                )}
                {step === "team" && (
                  <>
                    <CardHeader>
                      <CardTitle>Invite your team</CardTitle>
                      <CardDescription>We&apos;ll email them an invite. Only that email address can accept it.</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <InviteForm projectSlug={slug} roles={(["OWNER", "ADMIN", "MEMBER"] as const).filter((r) => canAssignRole(role, r))} />
                    </CardContent>
                    <CardFooter className="justify-end">
                      <Link href={home} className={buttonVariants({ variant: "outline" })}>
                        Go to Home
                      </Link>
                    </CardFooter>
                  </>
                )}
            </Card>
          </div>
        </PaneBody>
      </Pane>
    </PaneLayout>
  );
}
