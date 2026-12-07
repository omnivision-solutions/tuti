"use client";

import type { inferRouterOutputs } from "@trpc/server";
import { LoaderCircleIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { ViewerDate } from "@/components/inbox/viewer-date";
import { SettingRow, SettingsCard } from "@/components/settings-card";
import { RefreshWhile } from "@/components/setup-import";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { Button, buttonVariants } from "@/components/ui/button";
import type { AppRouter } from "@/server/trpc/router";

type ExportView = NonNullable<inferRouterOutputs<AppRouter>["exports"]["get"]["export"]>;

/**
 * Settings → Import & export's Export (exports.start, exports.get): a zip of the project, and the last export's state,
 * read again every few seconds while it builds. Its Download is the emailed link (app/[project]/exports/[id]).
 */
export function ExportSettings({ projectSlug, latest, mediaStorage }: { projectSlug: string; latest: ExportView | null; mediaStorage: boolean }) {
  const router = useRouter();
  const trpc = useTRPCClient();
  const [pending, startTransition] = useTransition();
  // A failed start's message, for the export shown then: one the refresh brings in (the start got through) clears it.
  const [failed, setFailed] = useState<{ message: string; on: string | undefined } | null>(null);
  const error = failed && failed.on === latest?.id ? failed.message : null;
  const running = latest?.state === "running";
  const status =
    latest?.state === "running" ? (
      // No email promised: it goes only to whoever asked, and only from a server that sends email.
      "Building…"
    ) : latest?.state === "ready" ? (
      <>Ready until <ViewerDate at={latest.expiresAt!} /></>
    ) : latest?.state === "expired" ? (
      // With its year: it stays the latest until the next export, so it can be a year old.
      <>Expired on <ViewerDate at={latest.expiresAt!} year /></>
    ) : (
      latest?.error
    );
  // Read out on a change only: no date, which fills in after the page loads (ViewerDate) and would read as a change.
  const liveStatus = latest?.state === "ready" ? "Ready" : latest?.state === "expired" ? "Expired" : running ? "Building…" : latest?.error;
  const start = () =>
    startTransition(async () => {
      try {
        await trpc.exports.start.mutate({ project: projectSlug });
        setFailed(null);
        router.refresh();
      } catch (caught) {
        setFailed({ message: errorMessage(caught), on: latest?.id });
        // The start may have saved an export before failing (its job refused): the card shows the one that now exists.
        router.refresh();
      }
    });
  return (
    <>
      <SettingsCard id="export" title="Export">
        <RefreshWhile on={running} />
        <SettingRow
          label="Export the project"
          description={
            error ? (
              <span role="alert" className="text-destructive">
                {error}
              </span>
            ) : mediaStorage ? (
              "Posts, articles, changelog, people and conversations, as a zip."
            ) : (
              "Needs file storage, which isn't set up on this server."
            )
          }
          inline
        >
          <Button variant="outline" disabled={!mediaStorage || running || pending} focusableWhenDisabled onClick={start}>
            {latest?.state === "failed" ? "Try again" : "Export"}
          </Button>
        </SettingRow>
        {latest && (
          <SettingRow
            label="Last export"
            description={
              <span className={latest.state === "failed" ? "text-destructive" : undefined}>
                {running && <LoaderCircleIcon aria-hidden className="mr-1 inline size-3 animate-spin" />}
                {status}
              </span>
            }
            inline
          >
            {latest.state === "ready" && (
              // A plain link: the route redirects to the file.
              <a href={`/app/${projectSlug}/exports/${latest.id}`} className={buttonVariants({ variant: "outline" })}>
                Download
              </a>
            )}
          </SettingRow>
        )}
      </SettingsCard>
      {/* Outside the card, so its lines and corners stay; on the page before there's an export, so screen readers hear
          the first one start, and each change after. */}
      <p role="status" className="sr-only">
        {liveStatus}
      </p>
    </>
  );
}
