"use client";

import { XIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { type TransitionStartFunction, useEffect, useRef, useState } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { SettingBlock, SettingRow, SettingsCard } from "@/components/settings-card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { CSV_FILES } from "@/lib/import-parts";
import { uploadFile } from "@/lib/upload-image";
import { cn } from "@/lib/utils";

type Kind = keyof typeof CSV_FILES;
const KINDS = Object.keys(CSV_FILES) as Kind[];
/** The select's value for a column left out (a field's name never is). */
const LEAVE_OUT = "";

/** A picked file (`name`): being read, refused (`error`), or read with its columns and the mapping the team is correcting. */
type Read =
  | { state: "reading" }
  | { state: "error"; error: string }
  | { state: "mapped"; mediaId: string; columns: { name: string; values: string[] }[]; options: string[]; fields: (string | null)[]; error?: string };
type CsvFile = Read & { name: string };

/**
 * Settings → Import & export's CSV files: People, Posts and Comments, each optional, uploaded as an article's attachments are, then
 * mapped (imports.csvMapping: the AI's or by the columns' names) as a table of choices the team corrects; Start import
 * sends them with their mappings (imports.start). A refusal naming a file ("The posts file: …") shows under that file.
 */
export function CsvImport({
  projectSlug,
  onStarted,
  again,
  pending,
  startTransition,
}: {
  projectSlug: string;
  onStarted: (id: string) => void;
  again: boolean;
  /** The screen's transition, so its tools can't be switched while a start is checked. */
  pending: boolean;
  startTransition: TransitionStartFunction;
}) {
  const router = useRouter();
  const trpc = useTRPCClient();
  const [files, setFiles] = useState<Partial<Record<Kind, CsvFile>>>({});
  const [publicPosts, setPublicPosts] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A refused file's input, focused once the start is over (it's off till then).
  const refused = useRef<Kind | null>(null);
  useEffect(() => {
    if (!pending && refused.current) {
      document.getElementById(`csv-${refused.current}`)?.focus();
      refused.current = null;
    }
  }, [pending]);
  const set = (kind: Kind, file: CsvFile | undefined) => setFiles((all) => ({ ...all, [kind]: file }));

  // A file's input takes no pick while it's read, so nothing picked after it can be overwritten by it. Emptied once
  // picked (its name is said beside it), so picking the same file again, fixed after a refusal, reads it again.
  const pick = async (kind: Kind, input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) {
      return;
    }
    setError(null);
    if (!file.name.toLowerCase().endsWith(".csv")) {
      return set(kind, { name: file.name, state: "error", error: "Choose a .csv file." });
    }
    set(kind, { name: file.name, state: "reading" });
    const read = async (): Promise<Read> => {
      const uploaded = await uploadFile(trpc, projectSlug, file);
      if ("error" in uploaded) {
        return { state: "error", error: uploaded.error || "The upload failed. Try again." };
      }
      const mapping = await trpc.imports.csvMapping.mutate({ project: projectSlug, mediaId: uploaded.mediaId, kind });
      return { state: "mapped", mediaId: uploaded.mediaId, columns: mapping.columns, options: mapping.fields, fields: mapping.columns.map((column) => column.field) };
    };
    const result = await read().catch((error: unknown): Read => ({ state: "error", error: errorMessage(error) }));
    set(kind, { name: file.name, ...result });
  };
  const remove = (kind: Kind) => {
    set(kind, undefined);
    document.getElementById(`csv-${kind}`)?.focus();
  };

  const mapped = KINDS.flatMap((kind) => (files[kind]?.state === "mapped" ? [[kind, files[kind]] as const] : []));
  const ready = mapped.length > 0 && KINDS.every((kind) => !files[kind] || files[kind].state === "mapped");
  const start = () =>
    startTransition(async () => {
      const feedback = mapped.some(([kind]) => kind !== "people");
      const started = await trpc.imports.start
        .mutate({
          project: projectSlug,
          source: "csv",
          key: "",
          parts: feedback ? ["contacts", "feedback"] : ["contacts"],
          publicPosts: files.posts ? publicPosts : undefined,
          csv: Object.fromEntries(mapped.map(([kind, file]) => [kind, { mediaId: file.mediaId, fields: file.fields }])),
        })
        .catch((error: unknown) => {
          const message = errorMessage(error);
          // "The posts file: Row 4 has no title." goes under the posts file.
          const kind = KINDS.find((k) => message.startsWith(`The ${k} file`));
          const file = kind && files[kind];
          if (kind && file?.state === "mapped") {
            set(kind, { ...file, error: message });
            // Said under its file, maybe out of view: focus goes there (the input is described by it).
            refused.current = kind;
          } else {
            setError(message);
          }
          return null;
        });
      if (started) {
        onStarted(started.id);
        router.refresh();
      }
    });

  return (
    <>
      <SettingsCard title="Files">
        {KINDS.map((kind) => {
          const file = files[kind];
          const fileError = file?.state === "error" ? file.error : file?.state === "mapped" ? file.error : undefined;
          const id = `csv-${kind}`;
          const busy = pending || file?.state === "reading";
          // The file's fields by name, then Leave out.
          const items: Record<string, string> = file?.state === "mapped" ? { ...Object.fromEntries(file.options.map((option) => [option, (CSV_FILES[kind].fields as Record<string, string>)[option] ?? option])), [LEAVE_OUT]: "Leave out" } : {};
          return (
            <div key={kind} data-slot="csv-file" aria-label={CSV_FILES[kind].label} role="group">
              <SettingRow label={CSV_FILES[kind].label} htmlFor={id} info={CSV_FILES[kind].info}>
                <div className="flex w-72 flex-col gap-1.5">
                  <div className="flex items-center gap-1">
                    {/* Native, out of sight but focusable (its ring on the button beside it); aria-disabled, not disabled, so it keeps focus while it's read. */}
                    <input
                      id={id}
                      type="file"
                      accept=".csv,text/csv"
                      aria-disabled={busy || undefined}
                      aria-invalid={fileError ? true : undefined}
                      aria-describedby={fileError ? `${id}-name ${id}-error` : `${id}-name`}
                      onClick={(event) => busy && event.preventDefault()}
                      onChange={(event) => void pick(kind, event.target)}
                      className="peer sr-only"
                    />
                    <span
                      aria-hidden
                      onClick={() => !busy && document.getElementById(id)?.click()}
                      className={cn(buttonVariants({ variant: "outline", size: "sm" }), "shrink-0 cursor-pointer peer-focus-visible:border-ring peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50", busy && "cursor-not-allowed opacity-50")}
                    >
                      Choose file
                    </span>
                    <span id={`${id}-name`} className="min-w-0 flex-1 truncate px-1.5 text-sm text-muted-foreground">{file?.name ?? "No file chosen"}</span>
                    {file && file.state !== "reading" && (
                      <Button type="button" variant="ghost" size="icon-sm" disabled={pending} aria-label={`Remove the ${kind} file`} onClick={() => remove(kind)}>
                        <XIcon aria-hidden />
                      </Button>
                    )}
                  </div>
                  <p role="status" className="text-sm text-muted-foreground empty:hidden">
                    {file?.state === "reading" ? "Reading…" : file?.state === "mapped" ? <span className="sr-only">{`${file.columns.length} columns mapped`}</span> : null}
                  </p>
                  {fileError && <FieldError id={`${id}-error`}>{fileError}</FieldError>}
                </div>
              </SettingRow>
              {file?.state === "mapped" && (
                <SettingBlock className="gap-0 pt-0">
                  <ul aria-label={`${CSV_FILES[kind].label} columns`} className="flex flex-col divide-y rounded-lg border">
                    {file.columns.map((column, i) => (
                      <li key={i} className="flex flex-col gap-2 px-3 py-2.5 @min-[34rem]/settings:flex-row @min-[34rem]/settings:items-center @min-[34rem]/settings:gap-4">
                        <div className="min-w-0 flex-1">
                          <p id={`${id}-column-${i}`} className="truncate text-sm font-medium">
                            {column.name || `Column ${i + 1}`}
                          </p>
                          <p className="truncate text-sm text-muted-foreground">{column.values.slice(0, 2).filter(Boolean).join(", ") || "—"}</p>
                        </div>
                        <Select
                          items={items}
                          value={file.fields[i] ?? LEAVE_OUT}
                          disabled={pending}
                          onValueChange={(value) => set(kind, { ...file, error: undefined, fields: file.fields.map((field, j) => (j === i ? (value as string) || null : field)) })}
                        >
                          <SelectTrigger aria-labelledby={`${id}-column-${i}`} className="w-full shrink-0 @min-[34rem]/settings:w-48">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {Object.entries(items).map(([value, label]) => (
                              <SelectItem key={value} value={value}>
                                {label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </li>
                    ))}
                  </ul>
                </SettingBlock>
              )}
              {kind === "posts" && file && (
                <SettingRow label="Make posts public" htmlFor="csv-public-posts" inline>
                  <Switch id="csv-public-posts" checked={publicPosts} disabled={pending} onChange={(event) => setPublicPosts(event.target.checked)} />
                </SettingRow>
              )}
            </div>
          );
        })}
      </SettingsCard>
      <div className="flex flex-col items-end gap-1.5">
        <Button type="button" disabled={pending || !ready} focusableWhenDisabled onClick={start}>
          {pending ? "Checking the files…" : again ? "Import again" : "Start import"}
        </Button>
        {error && <FieldError>{error}</FieldError>}
      </div>
    </>
  );
}
