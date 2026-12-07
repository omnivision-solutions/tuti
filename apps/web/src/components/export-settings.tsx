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
export function ExportSettings({
  projectSlug,
  latest,
  mediaStorage,
  email,
}: {
  projectSlug: string;
  latest: ExportView | null;
  mediaStorage: boolean;
  /** Whether the server sends email (its link is emailed only then). */
  email: boolean;
}) {
  const router = useRouter();
  const trpc = useTRPCClient();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const running = latest?.state === "running";
  const status =
    latest?.state === "running" ? (
      email ? "Building… we'll email you a link." : "Building…"
    ) : latest?.state === "ready" ? (
      <>Ready until <ViewerDate at={latest.expiresAt!} /></>
    ) : latest?.state === "expired" ? (
      <>Expired on <ViewerDate at={latest.expiresAt!} /></>
    ) : (
      latest?.error
    );
  const start = () =>
    startTransition(async () => {
      try {
        await trpc.exports.start.mutate({ project: projectSlug });
        setError(null);
        router.refresh();
      } catch (caught) {
        setError(errorMessage(caught));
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
        {status}
      </p>
    </>
  );
}
