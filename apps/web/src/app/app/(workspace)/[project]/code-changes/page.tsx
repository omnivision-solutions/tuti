import type { Metadata } from "next";
import { aiProvider, codeChangesEnabled, codeChangesFix, decisionsMissing } from "@tuti/shared";
import Link from "@/components/link";
import { redirect } from "next/navigation";

import { SentHereNotice } from "@/components/autopilot-list";
import { EmptyState } from "@/components/empty-state";
import { PlanNotice } from "@/components/plan-notice";
import { buttonVariants } from "@/components/ui/button";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Code changes" };

/**
 * Autopilot's page with nothing open (and Activity's): its notices and why there's nothing yet, beside the list (whose
 * header is the page's heading), above it on phones and tablets; with none, the list's hint (AutopilotPanes).
 */
export default async function CodeChangesPage(props: PageProps<"/app/[project]/code-changes">) {
  const [{ project: slug }, searchParams] = await Promise.all([props.params, props.searchParams]);
  // Its emails' "Choose when you hear from it" (`?emails`; an older email's `/autopilot?emails` arrives here through
  // next.config's redirect): the choice is on Account, with their other notifications.
  if (searchParams.emails !== undefined) {
    redirect("/app/account#code-changes");
  }
  // Sent here from a post's or article's review with nothing from Autopilot left on it.
  const gone = searchParams.gone === "post" || searchParams.gone === "article" ? searchParams.gone : null;
  const { any: first, on, included, role } = await (await serverCaller()).autopilot.notices({ project: slug });
  if (!gone && included && first) {
    return null;
  }
  return (
    <div data-autopilot-notices className="flex flex-col gap-4 overflow-y-auto p-4 @min-[48rem]/app:p-6">
      {gone && <SentHereNotice>Nothing from Tuti AI is on that {gone} any more.</SentHereNotice>}
      {!included && (
        <PlanNotice feature="codeChanges" projectSlug={slug} admin={role !== "MEMBER"}>
          Merged pull requests still go into the changelog&apos;s running draft, and what Tuti AI found already is kept.
        </PlanNotice>
      )}
      {!first && (
        <EmptyState
          title="No code changes yet"
          description={
            !codeChangesEnabled()
              ? decisionsMissing()
                ? `Code changes needs OpenRouter's Decisions API, which this server's AI provider (${aiProvider()}) doesn't have: ${codeChangesFix()} turns it on.`
                : `Code changes isn't available on this server yet: it needs ${codeChangesFix()}.`
              : !included
                ? "On this project's plan, merged pull requests go into the changelog's running draft only."
                : on === null
                ? "Connect GitHub and add your repositories: each pull request merged there shows up here."
                : !on
                  ? role === "OWNER"
                    ? "Code changes is off for this project. Turn it on in its settings."
                    : "Code changes is off for this project. An owner can turn it on in Settings → Code changes."
                  : "Each pull request merged on your repositories shows up here, with the feedback it completes and the help center articles it changes."
          }
          action={
            // Connecting GitHub is for owners and admins; turning Autopilot on, for owners.
            codeChangesEnabled() && included && (on !== null ? !on && role === "OWNER" : role !== "MEMBER") ? (
              <Link href={`/app/${slug}/settings/${on !== null ? "code-changes" : "integrations"}`} className={buttonVariants({ variant: "outline" })}>
                {on !== null ? "Code changes settings" : "Connect GitHub"}
              </Link>
            ) : undefined
          }
        />
      )}
    </div>
  );
}
