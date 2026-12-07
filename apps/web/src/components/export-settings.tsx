"use client";

import type { inferRouterOutputs } from "@trpc/server";
import { LoaderCircleIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { SettingRow, SettingsCard } from "@/components/settings-card";
import { RefreshWhile } from "@/components/setup-import";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { Button, buttonVariants } from "@/components/ui/button";
import type { AppRouter } from "@/server/trpc/router";

type ExportView = NonNullable<inferRouterOutputs<AppRouter>["exports"]["get"]["export"]>;

// UTC, so the server's render and the browser's agree.
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/**
 * Settings → Import & export's Export (exports.start, exports.get): a zip of the project, and the last export's state,
 * read again every few seconds while it builds. Its Download is the emailed link (app/[project]/exports/[id]).
 */
export function ExportSettings({ projectSlug, latest, mediaStorage }: { projectSlug: string; latest: ExportView | null; mediaStorage: boolean }) {
  const router = useRouter();
  const trpc = useTRPCClient();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const running = latest?.state === "running";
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
    <SettingsCard title="Export">
      <RefreshWhile on={running} />
      <SettingRow
        label="Export the project"
        description={
          error ? (
            <span className="text-destructive">{error}</span>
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
            // Heard as it changes: the build ends while the page is open.
            <span role="status" className={latest.state === "failed" ? "text-destructive" : undefined}>
              {latest.state === "running" ? (
                <>
                  <LoaderCircleIcon aria-hidden className="mr-1 inline size-3 animate-spin" />
                  Building… we&apos;ll email you a link.
                </>
              ) : latest.state === "ready" ? (
                `Ready until ${day(latest.expiresAt!)}`
              ) : latest.state === "expired" ? (
                `Expired on ${day(latest.expiresAt!)}`
              ) : (
                latest.error
              )}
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
  );
}
