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
  const reading = sources.some((source) => source.state === "READING");
  useEffect(() => {
    if (!reading) {
      return;
    }
    const timer = setInterval(() => router.refresh(), 3_000);
    return () => clearInterval(timer);
  }, [reading, router]);
  const busy = pending || uploading;
  const full = sources.length >= max;

  // Not a form action: React would empty the field before a refusal is shown.
  const addWebsite = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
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
    // Said before the upload, which would be for nothing (the server says the same).
    if (full || file.size > maxBytes) {
      setError({ message: full ? `A project can have up to ${max} sources. Remove one first.` : `Files can be up to ${maxBytes / 1024 / 1024} MB` });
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
          {/* Native, out of sight but focusable (its ring on the button beside it), as Settings → Import's files. */}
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
          {uploading ? "Uploading…" : ""}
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
            <SourceRow key={source.id} projectSlug={projectSlug} source={source} />
          ))}
        </ul>
      )}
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

/** A source: its name, its state, and its ⋯ menu: Read again (a website, or a file whose read failed) and Remove, which asks first. */
function SourceRow({ projectSlug, source }: { projectSlug: string; source: KnowledgeSource }) {
  const [open, setOpen] = useState(false);
  const [pending, startAction] = useTransition();
  const { client, save } = useRefreshingSave();
  const Icon = source.kind === "WEBSITE" ? GlobeIcon : FileTextIcon;
  const canReadAgain = source.state !== "READING" && (source.kind === "WEBSITE" || source.state === "FAILED");
  const readAgain = () =>
    startAction(async () => {
      const { error } = await save(() => client.knowledge.readAgain.mutate({ project: projectSlug, id: source.id }));
      if (error) {
        toast.error(error);
      }
    });
  return (
    <li className="flex items-center gap-3 px-4 py-3 @min-[34rem]/settings:px-5">
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-medium wrap-anywhere">
          {source.name}
        </span>
        <span role="status" className={cn("text-sm", source.state === "FAILED" ? "text-destructive" : "text-muted-foreground")}>
          {sourceState(source)}
        </span>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" disabled={pending} focusableWhenDisabled aria-label={`Actions for ${source.name}`} />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-32">
          {canReadAgain && <DropdownMenuItem onClick={readAgain}>Read again</DropdownMenuItem>}
          <DropdownMenuItem variant="destructive" onClick={() => setOpen(true)}>
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={open} onOpenChange={(next) => (next || !pending) && setOpen(next)}>
        <AlertDialogContent closeDisabled={pending}>
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">Remove {source.name}?</AlertDialogTitle>
            <AlertDialogDescription>The AI stops answering from it.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={pending}
              focusableWhenDisabled
              onClick={() =>
                startAction(async () => {
                  const { error } = await save(() => client.knowledge.remove.mutate({ project: projectSlug, id: source.id }));
                  if (error) {
                    toast.error(error);
                    return;
                  }
                  // In a transition, so it closes with the refresh that takes the row away (#1307).
                  startTransition(() => setOpen(false));
                  toast.success("Source removed");
                })
              }
            >
              Remove source
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}
