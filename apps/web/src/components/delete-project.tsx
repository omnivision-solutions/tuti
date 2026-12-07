"use client";

import type { inferRouterOutputs } from "@trpc/server";
import { CheckIcon, LoaderCircleIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { SettingRow, SettingsCard } from "@/components/settings-card";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { AppRouter } from "@/server/trpc/router";

type ExportView = inferRouterOutputs<AppRouter>["exports"]["start"];

/**
 * Settings → General's Delete project, owners only (project.delete; docs/plan.md ST43): the project's name typed out,
 * and an export offered first (exports.start, read again every 3 seconds while it builds). Delete waits until that
 * export is downloaded from the dialog, or the owner skips it. Deleted, the app opens another project or the first
 * run's (/app).
 */
export function DeleteProject({ projectSlug, name }: { projectSlug: string; name: string }) {
  return (
    <SettingsCard id="delete" title="Delete project">
      <SettingRow label="Delete the project" description="Everything in it, for good." inline>
        <DeleteProjectDialog projectSlug={projectSlug} name={name} />
      </SettingRow>
    </SettingsCard>
  );
}

function DeleteProjectDialog({ projectSlug, name }: { projectSlug: string; name: string }) {
  const router = useRouter();
  const trpc = useTRPCClient();
  const [open, setOpen] = useState(false);
  // Kept when it's closed and opened again, the export started in it among them.
  const [typed, setTyped] = useState("");
  const [exported, setExported] = useState<ExportView | null>(null);
  const [downloaded, setDownloaded] = useState(false);
  const [skipped, setSkipped] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exporting, startExporting] = useTransition();
  const [deleting, startDeleting] = useTransition();
  const running = exported?.state === "running";
  // Download takes Export's place once it's ready: focus moves with it if it was on Export.
  const exportButton = useRef<HTMLButtonElement>(null);
  const downloadLink = useRef<HTMLAnchorElement>(null);
  const refocus = useRef(false);

  // While it builds, read it again 3 seconds after the last read answered: one read at a time, so an older answer never
  // lands after a newer one, and none once it's stopped building (or the dialog's gone).
  useEffect(() => {
    if (!running) {
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      const { export: latest } = await trpc.exports.get.query({ project: projectSlug }).catch(() => ({ export: null }));
      if (stopped) {
        return;
      }
      // Set only by the read that brings it ready while Export has focus; cleared once Download has it.
      if (latest?.state === "ready" && exportButton.current && document.activeElement === exportButton.current) {
        refocus.current = true;
      }
      // The latest: this one, or a newer one a teammate started meanwhile, as good to download.
      setExported((current) => latest ?? current);
      timer = setTimeout(read, 3_000);
    };
    timer = setTimeout(read, 3_000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [running, trpc, projectSlug]);
  useEffect(() => {
    if (exported?.state === "ready" && refocus.current) {
      refocus.current = false;
      downloadLink.current?.focus();
    }
  }, [exported?.state]);

  const exportNow = () =>
    startExporting(async () => {
      try {
        setExported(await trpc.exports.start.mutate({ project: projectSlug }));
        setExportError(null);
      } catch (caught) {
        setExportError(errorMessage(caught));
      }
    });

  const ready = typed.trim() === name && (downloaded || skipped);
  const remove = () =>
    startDeleting(async () => {
      try {
        await trpc.project.delete.mutate({ project: projectSlug, name: typed });
      } catch (caught) {
        setError(errorMessage(caught));
        // Renamed meanwhile, say: the name to type comes in again.
        router.refresh();
        return;
      }
      toast.success(`${name} deleted`);
      // /app opens another of the owner's projects, or the first run's when there's none; its layout's list of projects
      // (the sidebar's switcher) is read again, as after leaving a project.
      router.replace("/app");
      router.refresh();
    });

  const status =
    exportError ??
    (downloaded ? "Downloaded" : exported?.state === "ready" ? "Ready" : running ? "Building…" : (exported?.error ?? "A zip of everything in it."));
  return (
    <AlertDialog open={open} onOpenChange={(next) => !deleting && setOpen(next)}>
      <AlertDialogTrigger render={<Button variant="destructive" />}>Delete</AlertDialogTrigger>
      <AlertDialogContent closeDisabled={deleting} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">Delete {name}?</AlertDialogTitle>
          <AlertDialogDescription>Its posts, articles, changelog, people and conversations go for good.</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex items-center gap-3 rounded-lg p-3 ring-1 ring-border">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-sm font-semibold">Export first</span>
            <span role="status" className={exportError || exported?.state === "failed" ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {running && <LoaderCircleIcon aria-hidden className="mr-1 inline size-3 animate-spin" />}
              {downloaded && <CheckIcon aria-hidden className="mr-1 inline size-3" />}
              {status}
            </span>
          </div>
          {exported?.state === "ready" ? (
            // A plain link: the route records the download and redirects to the file.
            <a
              ref={downloadLink}
              href={`/app/${projectSlug}/exports/${exported.id}`}
              onClick={() => setDownloaded(true)}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Download
            </a>
          ) : (
            <Button ref={exportButton} variant="outline" size="sm" disabled={running || exporting || deleting} focusableWhenDisabled onClick={exportNow}>
              {exported?.state === "failed" || exportError ? "Try again" : "Export"}
            </Button>
          )}
        </div>
        {!downloaded && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={skipped}
              onChange={(event) => setSkipped(event.target.checked)}
              disabled={deleting}
              className="size-4 shrink-0 accent-primary"
            />
            Delete without an export
          </label>
        )}
        <Field data-invalid={error ? true : undefined}>
          <FieldLabel htmlFor="delete-project-name">
            {/* One run of text: the label lays out its children apart. */}
            <span className="min-w-0">
              Type <span className="font-semibold wrap-anywhere">{name}</span> to confirm
            </span>
          </FieldLabel>
          <Input
            id="delete-project-name"
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
              setError(null);
            }}
            autoComplete="off"
            disabled={deleting}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "delete-project-error" : undefined}
          />
          {error && <FieldError id="delete-project-error">{error}</FieldError>}
        </Field>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={!ready || deleting} focusableWhenDisabled onClick={remove}>
            {deleting ? "Deleting…" : "Delete project"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
