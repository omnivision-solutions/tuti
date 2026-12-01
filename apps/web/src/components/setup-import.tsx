"use client";

import { CircleCheckIcon, CircleDashedIcon, CircleXIcon, ExternalLinkIcon, LoaderCircleIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState, useTransition } from "react";

import { TRPCClientError } from "@trpc/client";

import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { CardContent, CardFooter } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { ImportSourceLogo } from "@/components/import-source-logo";
import { Input } from "@/components/ui/input";
import { SettingBlock, SettingRow, SettingsCard } from "@/components/settings-card";
import { Segmented } from "@/components/ui/segmented";
import { IMPORT_PARTS, IMPORT_SOURCES, type ImportPart, type ImportSourceInfo, type ImportSourceKey, importNote, importProgress, importSummary, importTitle, partBrings, partDescription, pickPart } from "@/lib/import-parts";
import { cn } from "@/lib/utils";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import type { ImportView } from "@/server/operations/imports";

/** The invitations an import made that wait to be sent, and where to send them (nothing when there are none). */
export function InvitationsToSend({ projectSlug, count }: { projectSlug: string; count: number }) {
  return (
    count > 0 && (
      <p className="mt-1 text-sm">
        {count === 1 ? "1 invitation" : `${count} invitations`} ready to send.{" "}
        <Link href={`/app/${projectSlug}/settings/team`} className="underline underline-offset-4">
          Send them in Team & roles
        </Link>
      </p>
    )
  );
}

const PART_STATE = {
  done: { tag: "Done", icon: <CircleCheckIcon aria-hidden className="size-4.5 text-primary" /> },
  now: { tag: "In progress", icon: <LoaderCircleIcon aria-hidden className="size-4.5 animate-spin text-primary" /> },
  next: { tag: "Next", icon: <CircleDashedIcon aria-hidden className="size-4.5 text-muted-foreground" /> },
  waiting: { tag: "Waiting", icon: <CircleDashedIcon aria-hidden className="size-4.5 text-muted-foreground" /> },
  stopped: { tag: "Stopped", icon: <CircleXIcon aria-hidden className="size-4.5 text-destructive" /> },
} as const;

/**
 * An import's parts, in the order it runs them: each one done, under way (with its steps, when it has several), next or
 * waiting, with what it brought and left out; once it's over, a link to each part's page. The setup step and Home show it.
 * `invitations`: the invitations waiting to be sent (said under the team's part; 0: not said).
 */
export function ImportProgress({ projectSlug, run, invitations }: { projectSlug: string; run: ImportView; invitations: number }) {
  const progress = importProgress(run);
  const toSend = <InvitationsToSend projectSlug={projectSlug} count={invitations} />;
  return (
    <>
      <ol aria-label="What's brought across" className="flex flex-col divide-y">
        {progress.map(({ part, state, step, brought, leftOut, leftOutCount, skipped }) => {
          const info = IMPORT_PARTS[part];
          const steps = Object.entries(info.steps as Record<string, string>);
          const at = steps.findIndex(([name]) => name === step);
          const toSendHere = part === "team" && (state === "done" || state === "stopped") && invitations > 0;
          const said = state === "now" ? (leftOut.length > 0 ? "Nothing new so far." : "Starting…") : state === "done" || state === "stopped" ? "Nothing new." : info.brings;
          return (
            <li key={part} className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
              <span className="mt-0.5 shrink-0">{PART_STATE[state].icon}</span>
              <div className="min-w-0 flex-1">
                <p className={cn("text-sm font-medium", (state === "next" || state === "waiting") && "text-muted-foreground")}>{info.label}</p>
                {/* Once the team's part is done (or stopped), the invitations waiting to be sent say it, with their link, instead. */}
                {toSendHere ? null : state !== "next" && state !== "waiting" && (brought.length > 0 || skipped > 0) ? (
                  // The numbers first, so a glance down the list reads what came across; then what an earlier import
                  // brought, skipped, which climbs page by page while importing again brings nothing new.
                  <p className="flex flex-wrap gap-x-3 text-sm">
                    {brought.map(([n, kind]) => (
                      <span key={kind}>
                        <span className="font-semibold tabular-nums">{n}</span> <span className="text-muted-foreground">{kind}</span>
                      </span>
                    ))}
                    {skipped > 0 && (
                      <span className="text-muted-foreground">
                        <span className="tabular-nums">{skipped.toLocaleString("en")}</span> skipped (brought earlier)
                      </span>
                    )}
                    {state === "now" && <span className="text-muted-foreground">so far</span>}
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground">{said}</p>
                )}
                {leftOut.length > 0 && (
                  <details className="mt-0.5 text-xs text-muted-foreground">
                    <summary className="cursor-pointer">{leftOutCount.toLocaleString("en")} left out</summary>
                    <ul className="mt-1 list-disc pl-4">
                      {leftOut.map((why) => (
                        <li key={why}>{why}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {state === "now" && steps.length > 1 && (
                  <ol aria-label={`${info.label}'s steps`} className="mt-1.5 flex flex-wrap gap-1.5">
                    {steps.map(([name, label], i) => (
                      <li
                        key={name}
                        aria-current={i === at ? "step" : undefined}
                        className={cn("rounded-md border px-2 py-0.5 text-xs", i === at ? "border-primary/50 text-primary" : i < at ? "text-muted-foreground" : "border-dashed text-muted-foreground")}
                      >
                        {i < at && <CircleCheckIcon aria-hidden className="mr-1 inline size-3 text-primary" />}
                        {label}
                        <span className="sr-only">{i < at ? " (done)" : i === at ? " (in progress)" : ""}</span>
                      </li>
                    ))}
                  </ol>
                )}
                {toSendHere && toSend}
              </div>
              {run.state === "done" ? (
                <>
                  {/* Its state, heard in the row as the tag says it while it runs; the tick shows it. */}
                  <span className="sr-only">{PART_STATE.done.tag}</span>
                  {info.see && (
                    <Link href={`/app/${projectSlug}/${info.see.page}`} className="shrink-0 text-sm font-medium text-primary underline-offset-4 hover:underline">
                      {info.see.label}
                    </Link>
                  )}
                </>
              ) : (
                // Neutral, as states that aren't a post's status are (docs/design.md); the icon carries the colour.
                <span className={cn("shrink-0 rounded-full border px-2 py-0.5 text-xs", (state === "next" || state === "waiting") && "text-muted-foreground")}>
                  {state === "waiting" && run.state === "failed" ? "Not started" : PART_STATE[state].tag}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {/* From an earlier import that brought the team, when this one didn't. */}
      {!progress.some(({ part }) => part === "team") && toSend}
    </>
  );
}

/** Home's way into an import's full progress (ImportProgress), in a dialog that follows it while it runs. */
export function ImportDetails({ projectSlug, run, invitations }: { projectSlug: string; run: ImportView; invitations: number }) {
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>{run.state === "running" ? "View progress" : "View details"}</DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{importTitle(run)}</DialogTitle>
          {importNote(run) && <DialogDescription>{importNote(run)}</DialogDescription>}
        </DialogHeader>
        <ImportProgress projectSlug={projectSlug} run={run} invitations={invitations} />
      </DialogContent>
    </Dialog>
  );
}

/** Reads the page again every few seconds while `on`: an import's progress. */
export function RefreshWhile({ on }: { on: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!on) {
      return;
    }
    const timer = setInterval(() => router.refresh(), 3_000);
    return () => clearInterval(timer);
  }, [on, router]);
  return null;
}

/**
 * The first run's "Where are you coming from?": starting fresh, or a tool to import from (IMPORT_SOURCES), with its API
 * key (or its site's address) and the parts to bring (imports.start). Started, only the import's progress shows while it runs (the picker comes back once it ends), and Continue goes on with setup meanwhile.
 * Without `next` it's Settings → Import: only the tools to import from, any time, laid out as settings rows (a grid of
 * the tools' logos, the key's row, a checklist of the parts); what it asks, starts and shows is the setup step's.
 */
export function SetupImport({
  projectSlug,
  latest,
  mediaStorage,
  boardsNotes,
  next,
  skip,
}: {
  projectSlug: string;
  latest: ImportView | null;
  mediaStorage: boolean;
  /** The plan's board limit, by source, said while Feedback is picked (null: no limit). */
  boardsNotes: Record<ImportSourceKey, string> | null;
  /** Setup's next step and Skip (none in Settings). */
  next?: string;
  skip?: ReactNode;
}) {
  const router = useRouter();
  const trpc = useTRPCClient();
  const [pending, startTransition] = useTransition();
  const [from, setFrom] = useState<"fresh" | ImportSourceKey>(latest?.source ?? (next ? "fresh" : (Object.keys(IMPORT_SOURCES)[0] as ImportSourceKey)));
  const source: ImportSourceInfo | null = from === "fresh" ? null : IMPORT_SOURCES[from];
  const [picked, setPicked] = useState<ImportPart[]>(["team", "contacts", "avatars"]);
  const [error, setError] = useState<string | null>(null);
  // The parts the source has, and those of them picked.
  const parts = (Object.entries(IMPORT_PARTS) as [ImportPart, (typeof IMPORT_PARTS)[ImportPart]][]).filter(([key]) => source?.parts.includes(key));
  // A source with one part brings it: nothing to pick.
  const chosen = source?.parts.length === 1 ? [...source.parts] : picked.filter((part) => source?.parts.includes(part));
  const byAddress = source?.credential.kind === "url";
  // A source that can't say who may read each article or changelog entry asks how its published ones come: drafts to
  // begin with, so nothing internal goes live.
  const [publishArticles, setPublishArticles] = useState(false);
  const asksPublish = Boolean(source?.askPublish && (chosen.includes("docs") || chosen.includes("changelog")));
  const publishId = useId();
  // A source that can't say who saw each post asks where its posts come: a Private board to begin with, so nothing only
  // some people saw goes public.
  const [publicPosts, setPublicPosts] = useState(false);
  const asksVisibility = Boolean(source?.askPostVisibility && chosen.includes("feedback"));
  const visibilityId = useId();
  const running = latest?.state === "running";
  // The import shown: the one running (only one can at a time), else the latest only when it was from the source picked.
  const shown = running || latest?.source === from ? latest : null;
  // Started here, focus goes to Continue (the progress is said above it), the way on: once, when the page first shows
  // that import, not again on each refresh while it runs.
  // State, not a ref: the page may already show the import when the start returns, and the effect must run again then.
  const [started, setStarted] = useState<string | null>(null);
  const focused = useRef<string | null>(null);
  const continueRef = useRef<HTMLAnchorElement>(null);
  // In Settings there's no Continue: focus goes to the import's progress, as the form it was in goes.
  const progressRef = useRef<HTMLDivElement>(null);
  const shownId = latest?.id;
  useEffect(() => {
    if (started && shownId === started && focused.current !== started) {
      focused.current = started;
      (continueRef.current ?? progressRef.current)?.focus();
    }
  }, [started, shownId]);
  // Once an import ends the picker comes back above its progress: the way on (Continue, or the progress in Settings)
  // stays in view, so a phone without scroll anchoring doesn't jump to the picker.
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) {
      (continueRef.current ?? progressRef.current)?.scrollIntoView({ block: "nearest" });
    }
    wasRunning.current = running;
  }, [running]);
  // Images and files need media storage: said before starting, while a part that has them is offered.
  const noMedia = !mediaStorage && parts.some(([, part]) => part.media);

  // The import's confirm step: the help center's language becoming the portal's (imports.start's 409), with the key to start again with.
  const [confirmLanguage, setConfirmLanguage] = useState<{ message: string; field: HTMLInputElement } | null>(null);
  const start = (field: HTMLInputElement, takeLanguage?: boolean) => {
    // Starting fresh has no form to send.
    if (from === "fresh") {
      return;
    }
    const key = field.value;
    startTransition(async () => {
      // The page's refresh below runs inside this transition: Start stays off till the page shows the import running.
      const result: { error?: string; confirm?: string; import?: ImportView } = await trpc.imports.start
        .mutate({ project: projectSlug, source: from, key, parts: chosen, publishArticles: asksPublish ? publishArticles : undefined, publicPosts: asksVisibility ? publicPosts : undefined, takeLanguage })
        .then(
          (started) => ({ import: started }),
          (error: unknown) =>
            error instanceof TRPCClientError && error.shape && error.data?.code === "confirm_language" ? { confirm: errorMessage(error) } : { error: errorMessage(error) },
        );
      setError(result.error ?? null);
      setConfirmLanguage(result.confirm ? { message: result.confirm, field } : null);
      if (result.import) {
        // Kept on the server while it runs, not in the page.
        field.value = "";
        setStarted(result.import.id);
        router.refresh();
      }
    });
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    start(event.currentTarget.elements.namedItem("key") as HTMLInputElement);
  };
  const languageDialog = (
    // Not closed while its start runs: it'd go on unseen.
    <AlertDialog open={confirmLanguage !== null} onOpenChange={(open) => !open && !pending && setConfirmLanguage(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Change your portal&apos;s language?</AlertDialogTitle>
          <AlertDialogDescription>{confirmLanguage?.message}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button disabled={pending} focusableWhenDisabled onClick={() => confirmLanguage && start(confirmLanguage.field, true)}>
            {pending ? "Checking the key…" : "Change and import"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  // While a check runs, its answer is the picked source's: no switching under it.
  const pick = (value: typeof from) => {
    if (pending) {
      return;
    }
    setFrom(value);
    // The last source's refusal isn't this one's.
    setError(null);
  };
  const submitLabel = pending ? (byAddress ? "Checking the address…" : "Checking the key…") : shown?.state === "done" ? "Import again" : null;

  if (!next) {
    // Where the key is made (the help's first sentence) shows on its row; the rest of the help is behind the row's ⓘ.
    const [where, ...more] = source?.credential.help.split(/(?<=\.) /) ?? [];
    return (
      <form className="contents" onSubmit={onSubmit}>
        {languageDialog}
        <RefreshWhile on={running} />
        {/* While an import runs only its progress shows: one runs at a time, so there's nothing to pick until it ends. */}
        {source && !running && (
          <SettingsCard title="From" info="Run it again any time: only what's new comes across.">
            <SettingBlock>
              {/* Two a row on phones, so each tool's name stays readable beside its logo. */}
              <div role="radiogroup" aria-label="Where are you coming from?" className="grid grid-cols-2 gap-2 @min-[34rem]/settings:grid-cols-4">
                {(Object.entries(IMPORT_SOURCES) as [ImportSourceKey, ImportSourceInfo][]).map(([value, { name, description }]) => (
                  // Native radios, invisible over their tiles, as in the setup step; what a tool brings is its tooltip
                  // (the checklist below lists it once the tool is picked).
                  <label
                    key={value}
                    title={description}
                    className="relative flex min-w-0 cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2.5 text-sm font-medium transition-colors hover:bg-muted/50 has-checked:border-primary has-checked:bg-soft has-checked:ring-1 has-checked:ring-primary has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
                  >
                    <input
                      type="radio"
                      name="from"
                      value={value}
                      checked={from === value}
                      // aria-disabled, not disabled, so a radio with focus keeps it (a disabled one drops it to the page).
                      aria-disabled={pending || undefined}
                      onChange={() => pick(value)}
                      className="absolute inset-0 size-full cursor-pointer appearance-none rounded-xl opacity-0"
                    />
                    <ImportSourceLogo source={value} className="size-7 rounded-md" />
                    <span className="min-w-0 break-words">{name[0]!.toUpperCase() + name.slice(1)}</span>
                  </label>
                ))}
              </div>
            </SettingBlock>
            <SettingRow
              label={source.credential.kind === "key" ? "API key" : "Address"}
              htmlFor={`${from}-key`}
              info={more.length > 0 ? more.join(" ") : undefined}
              description={
                <>
                  {where}
                  {source.credential.kind === "key" && (
                    <>
                      {" "}
                      {/* A new tab, so the form stays as it is. */}
                      <a href={source.credential.keysUrl} target="_blank" rel="noreferrer" className="font-medium text-primary underline underline-offset-4">
                        Get your API key
                        <span className="sr-only"> ({source.name}, opens in a new tab)</span>
                      </a>
                    </>
                  )}
                </>
              }
            >
              <div className="flex w-72 flex-col gap-1.5">
                {/* One field per source (`key`), so one tool's key is never sent to another after switching. */}
                <Input
                  key={from}
                  id={`${from}-key`}
                  name="key"
                  type={source.credential.kind === "key" ? "password" : "url"}
                  placeholder={byAddress ? "https://help.example.com" : "Paste your key"}
                  autoComplete="off"
                  required
                  aria-invalid={error ? true : undefined}
                />
                {error && <FieldError>{error}</FieldError>}
              </div>
            </SettingRow>
          </SettingsCard>
        )}
        {/* On the page before there's anything in it, so screen readers hear the import start and end. */}
        <p role="status" className="sr-only">
          {source && shown ? (running ? importTitle(shown) : `${importTitle(shown)}. ${importSummary(shown)}`) : ""}
        </p>
        {source && shown && (
          <div ref={progressRef} tabIndex={-1} className="scroll-mt-2 rounded-xl bg-card p-4 ring-1 ring-border outline-none sm:px-5">
            <p className="mb-3 text-sm font-medium">
              {importTitle(shown)}
              <span className="block font-normal text-muted-foreground">{[importNote(shown), running && "It goes on in the background; Home shows how it's going."].filter(Boolean).join(" ")}</span>
            </p>
            <ImportProgress projectSlug={projectSlug} run={shown} invitations={shown.invitationsToSend} />
          </div>
        )}
        {source && !running && (
          <>
            <SettingsCard
              title="What to bring"
              action={
                parts.length > 1 && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setPicked([...source.parts])}>
                    Select all
                  </Button>
                )
              }
            >
              {parts.map(([key, part]) => (
                // What it brings in a few words on the row (under its name on phones); all of it behind the ⓘ.
                <SettingRow
                  key={key}
                  htmlFor={`bring-${key}`}
                  info={partDescription(source, key)}
                  label={
                    <span className="flex cursor-pointer items-center gap-2.5">
                      <input
                        id={`bring-${key}`}
                        type="checkbox"
                        checked={chosen.includes(key)}
                        disabled={parts.length === 1}
                        onChange={(event) => setPicked(pickPart(picked, key, event.target.checked, IMPORT_PARTS))}
                        className="size-4 accent-primary"
                      />
                      {part.label}
                    </span>
                  }
                >
                  <span data-slot="brings" className="text-sm text-muted-foreground">
                    {partBrings(source, key)}
                  </span>
                </SettingRow>
              ))}
              {asksPublish && (
                <SettingRow
                  label={`Articles and changelog entries published in ${source.name}`}
                  info={`${source.name} doesn't tell Tuti which articles and changelog entries only some people could read, so bringing them as published could put internal ones live. As drafts: you check them, then publish them here. As published: published here as they are there, up to your plan's article limit.`}
                >
                  <Segmented
                    name="publishArticles"
                    aria-label={`Articles and changelog entries published in ${source.name}`}
                    value={publishArticles ? "published" : "drafts"}
                    onValueChange={(value) => setPublishArticles(value === "published")}
                    options={[
                      { value: "drafts", label: "As drafts" },
                      { value: "published", label: "As published" },
                    ]}
                  />
                </SettingRow>
              )}
              {asksVisibility && (
                <SettingRow
                  label={`Ideas from ${source.name}`}
                  info={`${source.name} doesn't tell Tuti which ideas only some people could see, so a Public board could show private ones. Private board: each idea is seen only by its author and your team. Public board: everyone sees them, as on a public board there.`}
                >
                  <Segmented
                    name="publicPosts"
                    aria-label={`Ideas from ${source.name}`}
                    value={publicPosts ? "public" : "private"}
                    onValueChange={(value) => setPublicPosts(value === "public")}
                    options={[
                      { value: "private", label: "Private board" },
                      { value: "public", label: "Public board" },
                    ]}
                  />
                </SettingRow>
              )}
              {((boardsNotes && chosen.includes("feedback")) || noMedia) && (
                <SettingBlock className="gap-1 text-sm text-muted-foreground">
                  {boardsNotes && chosen.includes("feedback") && <p>{boardsNotes[from as ImportSourceKey]}</p>}
                  {noMedia && <p>This server has no media storage, so images and files can&apos;t come across: they&apos;re left out and counted.</p>}
                </SettingBlock>
              )}
            </SettingsCard>
            <div className="flex justify-end">
              <Button type="submit" disabled={pending || chosen.length === 0} focusableWhenDisabled>
                {submitLabel ?? "Start import"}
              </Button>
            </div>
          </>
        )}
      </form>
    );
  }

  return (
    <form className="contents" onSubmit={onSubmit}>
      {languageDialog}
      <RefreshWhile on={running} />
      {/* While an import runs only its progress shows: one runs at a time, so there's nothing to pick until it ends. */}
      {!running && (
        <CardContent role="radiogroup" aria-label="Where are you coming from?" className="grid gap-3 sm:grid-cols-2">
          {[["fresh", "Starting fresh", "Set Tuti up from scratch."] as const, ...(Object.entries(IMPORT_SOURCES) as [ImportSourceKey, ImportSourceInfo][]).map(([value, { name, description }]) => [value, name[0]!.toUpperCase() + name.slice(1), description] as const)]
            .map(([value, label, description]) => (
            // Native radios, invisible over their cards (so a click anywhere on one is on it): arrow keys move between them; the card
            // shows the pick (its border, fill and tick) and the focus.
            <label
              key={value}
              className="group/source relative flex cursor-pointer items-start gap-3 rounded-xl border p-4 pr-9 transition-colors hover:bg-muted/50 has-checked:border-primary has-checked:bg-soft has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
            >
              <input
                type="radio"
                name="from"
                value={value}
                checked={from === value}
                // aria-disabled, not disabled, so a radio with focus keeps it (a disabled one drops it to the page).
                aria-disabled={pending || undefined}
                onChange={() => pick(value)}
                className="absolute inset-0 size-full cursor-pointer appearance-none rounded-xl opacity-0"
              />
              <ImportSourceLogo source={value} />
              <CircleCheckIcon aria-hidden className="absolute top-3 right-3 hidden size-4.5 text-primary group-has-checked/source:block" />
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-medium">{label}</span>
                <span className="text-sm text-muted-foreground">{description}</span>
              </span>
            </label>
          ))}
        </CardContent>
      )}
      {/* On the page before there's anything in it, so screen readers hear the import start and end: the title while
          it runs, and the summary once it's over, never each page's count. */}
      <p role="status" className="sr-only">
        {source && shown ? (running ? importTitle(shown) : `${importTitle(shown)}. ${importSummary(shown)}`) : ""}
      </p>
      <CardContent className={source && shown ? undefined : "sr-only"}>
        {source && shown && (
          <div ref={progressRef} tabIndex={-1} className="scroll-mt-2 rounded-xl border p-4 outline-none">
            <p className="mb-3 text-sm font-medium">
              {importTitle(shown)}
              <span className="block font-normal text-muted-foreground">
                {[importNote(shown), running && "It goes on while you finish setting up; Home shows how it's going."].filter(Boolean).join(" ")}
              </span>
            </p>
            <ImportProgress projectSlug={projectSlug} run={shown} invitations={shown.invitationsToSend} />
          </div>
        )}
      </CardContent>
      {source && !running && (
        <CardContent className="flex flex-col gap-4">
          <Field data-invalid={error ? true : undefined}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <FieldLabel htmlFor={`${from}-key`}>{source.credential.kind === "key" ? "API key" : "Address"}</FieldLabel>
              {/* Where it's made, in the tool, beside the field that wants it: a new tab, so the form stays as it is. */}
              {source.credential.kind === "key" && (
                <a href={source.credential.keysUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline">
                  Get your API key
                  <ExternalLinkIcon className="size-3.5" aria-hidden />
                  <span className="sr-only"> ({source.name}, opens in a new tab)</span>
                </a>
              )}
            </div>
            {/* One field per source (`key`), so one tool's key is never sent to another after switching. */}
            <Input
              key={from}
              id={`${from}-key`}
              name="key"
              type={source.credential.kind === "key" ? "password" : "url"}
              placeholder={byAddress ? "https://help.example.com" : undefined}
              autoComplete="off"
              required
              aria-invalid={error ? true : undefined}
            />
            <FieldDescription>{source.credential.help}</FieldDescription>
            {error && <FieldError>{error}</FieldError>}
          </Field>
          <div role="group" aria-label="What to bring" className="flex flex-col gap-2">
            <p className="text-sm font-medium">What to bring</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {parts.map(([key, part]) => (
                <label key={key} className="flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors hover:bg-muted/50 has-checked:border-primary has-checked:bg-soft">
                  <input
                    type="checkbox"
                    checked={chosen.includes(key)}
                    disabled={parts.length === 1}
                    onChange={(event) => setPicked(pickPart(picked, key, event.target.checked, IMPORT_PARTS))}
                    className="mt-0.5 size-4 accent-primary"
                  />
                  <span className="flex flex-col gap-0.5">
                    <span className="text-sm font-medium">{part.label}</span>
                    <span className="text-sm text-muted-foreground">{source ? partDescription(source, key) : part.description}</span>
                  </span>
                </label>
              ))}
            </div>
            {asksPublish && source && (
              <div role="radiogroup" aria-labelledby={`${publishId}-label`} aria-describedby={`${publishId}-why`} className="mt-2 flex flex-col gap-2">
                <p id={`${publishId}-label`} className="text-sm font-medium">
                  Articles and changelog entries published in {source.name}
                </p>
                <p id={`${publishId}-why`} className="text-sm text-muted-foreground">
                  {source.name} doesn&apos;t tell Tuti which articles and changelog entries only some people could read, so bringing them as published could put internal ones live.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {(
                    [
                      [false, "As drafts", "You check them, then publish them here."],
                      [true, "As published", "Published here as they are there, up to your plan's article limit."],
                    ] as const
                  ).map(([value, label, description]) => (
                    <label key={label} className="flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors hover:bg-muted/50 has-checked:border-primary has-checked:bg-soft">
                      <input type="radio" name="publishArticles" checked={publishArticles === value} onChange={() => setPublishArticles(value)} className="mt-0.5 size-4 accent-primary" />
                      <span className="flex flex-col gap-0.5">
                        <span className="text-sm font-medium">{label}</span>
                        <span className="text-sm text-muted-foreground">{description}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            {asksVisibility && source && (
              <div role="radiogroup" aria-labelledby={`${visibilityId}-label`} aria-describedby={`${visibilityId}-why`} className="mt-2 flex flex-col gap-2">
                <p id={`${visibilityId}-label`} className="text-sm font-medium">
                  Ideas from {source.name}
                </p>
                <p id={`${visibilityId}-why`} className="text-sm text-muted-foreground">
                  {source.name} doesn&apos;t tell Tuti which ideas only some people could see, so a Public board could show private ones.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {(
                    [
                      [false, "On a Private board", "Each idea is seen only by its author and your team."],
                      [true, "On a Public board", "Everyone sees them, as on a public board there."],
                    ] as const
                  ).map(([value, label, description]) => (
                    <label key={label} className="flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors hover:bg-muted/50 has-checked:border-primary has-checked:bg-soft">
                      <input type="radio" name="publicPosts" checked={publicPosts === value} onChange={() => setPublicPosts(value)} className="mt-0.5 size-4 accent-primary" />
                      <span className="flex flex-col gap-0.5">
                        <span className="text-sm font-medium">{label}</span>
                        <span className="text-sm text-muted-foreground">{description}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            {shown && <p className="text-sm text-muted-foreground">Importing again brings only what&apos;s new since: nothing comes twice.</p>}
            {boardsNotes && from !== "fresh" && chosen.includes("feedback") && <p className="text-sm text-muted-foreground">{boardsNotes[from]}</p>}
            {noMedia && <p className="text-sm text-muted-foreground">This server has no media storage, so images and files can&apos;t come across: they&apos;re left out and counted.</p>}
          </div>
        </CardContent>
      )}
      <CardFooter className="justify-end gap-2">
        {source && !running && (
          <>
            {/* Done, going on is the main action; importing again (more parts, say) the other. */}
            {shown?.state !== "done" && skip}
            <Button type="submit" variant={shown?.state === "done" ? "outline" : "default"} disabled={pending || chosen.length === 0} focusableWhenDisabled>
              {submitLabel ?? (byAddress ? "Check the address and start" : "Check the key and start")}
            </Button>
          </>
        )}
        {/* One Continue in one place, so it keeps focus as the import goes from running to done. */}
        {(!source || running || shown?.state === "done") && (
          <Link ref={continueRef} href={next} className={buttonVariants()}>
            Continue
          </Link>
        )}
      </CardFooter>
    </form>
  );
}
