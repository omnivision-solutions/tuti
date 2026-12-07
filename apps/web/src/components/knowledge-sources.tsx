"use client";

import { FileTextIcon, GlobeIcon, MoreHorizontalIcon, PlusIcon } from "lucide-react";
import { type FormEvent, startTransition, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { useRefreshingSave } from "@/components/refreshing-save";
import { SettingBlock, SettingsCard } from "@/components/settings-card";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { timeAgo } from "@/lib/format";
import { uploadFile } from "@/lib/upload-image";
import { cn } from "@/lib/utils";

/** A source as knowledge.list gives it. */
export type KnowledgeSource = {
  id: string;
  kind: "WEBSITE" | "FILE";
  name: string;
  url: string | null;
  state: "READING" | "READY" | "FAILED";
  error: string | null;
  readAt: string | null;
  pages: number;
};

const ADDRESS = "knowledge-address";
const FILE = "knowledge-file";

/**
 * Settings → AI answers → Sources (the knowledge.* operations): websites and files the AI answers from, each with its
 * state; + Add website (an address), + Add file (an upload), and per source Read again and Remove (which asks first).
 * While one is read, the page is read again every few seconds till it's done. `types`: the file types it reads;
 * `maxBytes`: a file's size at most.
 */
export function KnowledgeSources({ projectSlug, sources, max, maxBytes, types }: { projectSlug: string; sources: KnowledgeSource[]; max: number; maxBytes: number; types: string[] }) {
  const router = useRouter();
  const { client, save } = useRefreshingSave();
  const [pending, startAdding] = useTransition();
  const [uploading, setUploading] = useState(false);
  // A refusal, said under the form; `website`: the address's, so only that field is marked invalid.
  const [error, setError] = useState<{ message: string; website?: boolean } | null>(null);
  const form = useRef<HTMLFormElement>(null);
  // Read again every few seconds while a source is read, for 80 minutes at most from when the page saw that set of
  // reads start (a read usually ends within 50 minutes: up to 30 waiting for Firecrawl, then the crawler's 20; a queue
  // backlog can stretch it to its 2-hour hold): one still going after is seen on the next visit. Another read starting
  // restarts it.
  const reading = readingKey(sources);
  useEffect(() => (reading ? refreshWhileReading(() => router.refresh()) : undefined), [reading, router]);
  // One announcement for the card, when a read it saw going ends (the rows' lines change quietly).
  const [seen, setSeen] = useState(sources);
  const [announced, setAnnounced] = useState("");
  if (seen !== sources) {
    setSeen(sources);
    const ended = sources.filter((source) => source.state !== "READING" && seen.some((was) => was.id === source.id && was.state === "READING"));
    if (ended.length > 0) {
      setAnnounced(ended.map((source) => `${source.name}: ${sourceState(source)}`).join(". "));
    }
  }

  // Remove's confirm, on the card so it stays mounted as its row goes, and hands focus back itself once closed: to the
  // next row's ⋯ (else the one before), or the address field once the list is empty; kept, to its own row's ⋯.
  const [removing, setRemoving] = useState<{ open: boolean; source: KnowledgeSource | null }>({ open: false, source: null });
  const [removePending, startRemoving] = useTransition();
  const focusAfter = useRef("");
  const confirmRemove = (source: KnowledgeSource) => {
    focusAfter.current = actionsId(source);
    setRemoving({ open: true, source });
  };
  const remove = () =>
    startRemoving(async () => {
      const source = removing.source!;
      const { error } = await save(() => client.knowledge.remove.mutate({ project: projectSlug, id: source.id }));
      if (error) {
        toast.error(error);
        return;
      }
      const at = sources.findIndex((one) => one.id === source.id);
      const next = sources[at + 1] ?? sources[at - 1];
      focusAfter.current = next ? actionsId(next) : ADDRESS;
      // In a transition, so it closes with the refresh that takes the row away (#1307).
      startTransition(() => setRemoving((now) => ({ ...now, open: false })));
      toast.success("Source removed");
    });
  const busy = pending || uploading;

  // Each action clears the card's announcement, so the read it starts is read out when it ends even if its words are
  // the last one's (a live region says only what changes).
  // Not a form action: React would empty the field before a refusal is shown.
  const addWebsite = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setAnnounced("");
    startAdding(async () => {
      setError(null);
      const { error } = await save(() => client.knowledge.addWebsite.mutate({ project: projectSlug, url: String(formData.get("url") ?? "") }));
      if (error) {
        setError({ message: error, website: true });
        return;
      }
      form.current?.reset();
    });
  };
  // Emptied once picked, so the same file can be picked again after a refusal.
  const addFile = (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) {
      return;
    }
    setError(null);
    setAnnounced("");
    const refused = fileRefusal(file.size, { count: sources.length, max, maxBytes });
    if (refused) {
      setError({ message: refused });
      return;
    }
    setUploading(true);
    startAdding(async () => {
      const uploaded = await uploadFile(client, projectSlug, file).catch(() => ({ error: "The upload failed. Try again." }));
      setUploading(false);
      if ("error" in uploaded) {
        setError({ message: uploaded.error || "The upload failed. Try again." });
        return;
      }
      const { error } = await save(() => client.knowledge.addFile.mutate({ project: projectSlug, mediaId: uploaded.mediaId }));
      if (error) {
        setError({ message: error });
      }
    });
  };

  return (
    <SettingsCard
      id="sources"
      title={
        <>
          Sources{" "}
          <span className="font-normal text-muted-foreground">
            {sources.length} of {max}
          </span>
        </>
      }
      description="Websites and files the AI answers from, besides your articles."
    >
      <SettingBlock className="gap-2">
        {/* One line; on a phone the address over the two buttons. The file's input sends nothing (it has no name). */}
        <form ref={form} onSubmit={addWebsite} className="flex flex-wrap items-center gap-2 @min-[34rem]/settings:flex-nowrap">
            <label htmlFor={ADDRESS} className="sr-only">
              Website address
            </label>
            <Input
              id={ADDRESS}
              name="url"
              type="url"
              required
              maxLength={2000}
              placeholder="https://acme.com/pricing"
              autoComplete="off"
              aria-invalid={error?.website ? true : undefined}
              aria-describedby={error?.website ? "knowledge-error" : undefined}
              className="min-w-0 basis-full @min-[34rem]/settings:flex-1 @min-[34rem]/settings:basis-auto"
            />
            <Button type="submit" variant="outline" disabled={busy} focusableWhenDisabled className="flex-1 @min-[34rem]/settings:flex-none">
              <PlusIcon aria-hidden />
              Add website
            </Button>
          {/* Native, out of sight but focusable (its ring on the button beside it), as Settings → Import & export's files. */}
          <input
            id={FILE}
            type="file"
            accept={types.map((type) => `.${type}`).join(",")}
            aria-label="Add file"
            aria-describedby={error && !error.website ? "knowledge-error" : undefined}
            aria-disabled={busy || undefined}
            onClick={(event) => busy && event.preventDefault()}
            onChange={(event) => addFile(event.target)}
            className="peer sr-only"
          />
          <span
            aria-hidden
            onClick={() => !busy && document.getElementById(FILE)?.click()}
            className={cn(
              buttonVariants({ variant: "outline" }),
              "flex-1 cursor-pointer @min-[34rem]/settings:flex-none peer-focus-visible:border-ring peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50",
              busy && "cursor-not-allowed opacity-50",
            )}
          >
            <PlusIcon aria-hidden />
            {uploading ? "Uploading…" : "Add file"}
          </span>
        </form>
        <p role="status" className="sr-only">
          {uploading ? "Uploading…" : announced}
        </p>
        {error && <FieldError id="knowledge-error">{error.message}</FieldError>}
      </SettingBlock>
      {sources.length === 0 ? (
        <SettingBlock>
          <p className="text-sm text-muted-foreground">No sources yet.</p>
        </SettingBlock>
      ) : (
        <ul aria-label="Sources" className="flex flex-col divide-y">
          {sources.map((source) => (
            <SourceRow key={source.id} projectSlug={projectSlug} source={source} onReadAgain={() => setAnnounced("")} onRemove={() => confirmRemove(source)} />
          ))}
        </ul>
      )}
      <AlertDialog open={removing.open} onOpenChange={(next) => (next || !removePending) && setRemoving((now) => ({ ...now, open: next }))}>
        <AlertDialogContent closeDisabled={removePending} finalFocus={() => document.getElementById(focusAfter.current) ?? true}>
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">Remove {removing.source?.name}?</AlertDialogTitle>
            <AlertDialogDescription>The AI stops answering from it.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removePending}>Cancel</AlertDialogCancel>
            <Button variant="destructive" disabled={removePending} focusableWhenDisabled onClick={remove}>
              Remove source
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsCard>
  );
}

/** What a source's row says under its name: being read, its error, or what its last read found. */
function sourceState(source: KnowledgeSource) {
  if (source.state === "READING") {
    return "Reading…";
  }
  if (source.state === "FAILED") {
    return source.error ?? "Its last read failed.";
  }
  const read = source.readAt ? `Read ${timeAgo(new Date(source.readAt))}` : "Read";
  return source.kind === "WEBSITE" ? `${source.pages} ${source.pages === 1 ? "page" : "pages"} · ${read}` : read;
}

/** The sources being read, as one key: it changes when one starts or ends; empty when none is. */
export const readingKey = (sources: Pick<KnowledgeSource, "id" | "state">[]) =>
  sources
    .filter((source) => source.state === "READING")
    .map((source) => source.id)
    .join(" ");

/**
 * Calls `refresh` every 3 seconds for 80 minutes (a read usually ends within 50: firecrawlRead.giveUpMs, then knowledgeRead.budgetMs; the rest is room for a queue backlog),
 * then stops; the returned function stops it sooner.
 */
export function refreshWhileReading(refresh: () => void): () => void {
  const until = Date.now() + 80 * 60_000;
  const timer = setInterval(() => (Date.now() > until ? clearInterval(timer) : refresh()), 3_000);
  return () => clearInterval(timer);
}

/** Whether a source offers Read again: a website, or a file whose read failed (a file read is read), never while it's read. */
export const canReadAgain = (source: Pick<KnowledgeSource, "kind" | "state">) => source.state !== "READING" && (source.kind === "WEBSITE" || source.state === "FAILED");

/** Why a picked file is refused before it's uploaded, which would be for nothing (the server says the same): the sources are full, or it's too big. */
export function fileRefusal(size: number, { count, max, maxBytes }: { count: number; max: number; maxBytes: number }): string | null {
  if (count >= max) {
    return `A project can have up to ${max} sources. Remove one first.`;
  }
  return size > maxBytes ? `Files can be up to ${maxBytes / 1024 / 1024} MB` : null;
}

const actionsId = (source: KnowledgeSource) => `source-actions-${source.id}`;

/** A source: its name, its state, and its ⋯ menu: Read again (a website, or a file whose read failed) and Remove (the card's confirm). */
function SourceRow({ projectSlug, source, onReadAgain, onRemove }: { projectSlug: string; source: KnowledgeSource; onReadAgain: () => void; onRemove: () => void }) {
  const [pending, startAction] = useTransition();
  const { client, save } = useRefreshingSave();
  const Icon = source.kind === "WEBSITE" ? GlobeIcon : FileTextIcon;
  const readAgain = () => {
    onReadAgain();
    startAction(async () => {
      const { error } = await save(() => client.knowledge.readAgain.mutate({ project: projectSlug, id: source.id }));
      if (error) {
        toast.error(error);
      }
    });
  };
  return (
    <li className="flex items-center gap-3 px-4 py-3 @min-[34rem]/settings:px-5">
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-medium wrap-anywhere">{source.name}</span>
        <span className={cn("text-sm", source.state === "FAILED" ? "text-destructive" : "text-muted-foreground")}>{sourceState(source)}</span>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button id={actionsId(source)} variant="ghost" size="icon-sm" disabled={pending} focusableWhenDisabled aria-label={`Actions for ${source.name}`} />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-32">
          {canReadAgain(source) && <DropdownMenuItem onClick={readAgain}>Read again</DropdownMenuItem>}
          <DropdownMenuItem variant="destructive" onClick={onRemove}>
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
