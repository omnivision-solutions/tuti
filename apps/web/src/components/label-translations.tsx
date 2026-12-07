"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";

import { SettingsCard } from "@/components/settings-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useDocsSaves } from "@/components/docs-saves";
import { DOCS_SUBTITLE_MAX, DOCS_TITLE_MAX } from "@/lib/portal-look";

export type LabelTranslationRow = { language: string; native: string; name: string | null; description?: string | null; keepUpToDate: boolean };
/** What's translated: a collection or a board (a name and description), a tab (a name), or the docs home (a title and subtitle). */
type Kind = "collection" | "tab" | "board" | "docsHome";
/** Each kind's limits, as its operation's. */
const NAME_MAX: Record<Kind, number> = { collection: 60, tab: 40, board: 60, docsHome: DOCS_TITLE_MAX };
const DESCRIPTION_MAX: Partial<Record<Kind, number>> = { collection: 300, board: 280, docsHome: DOCS_SUBTITLE_MAX };
/** Its fields' names: the docs home's are a title and subtitle (either may be empty). */
const fields = (kind: Kind) => (kind === "docsHome" ? { name: "Title", description: "Subtitle", word: "title" } : { name: "Name", description: "Description", word: "name" });
/**
 * What of the default language's readers see where it's not translated: a label's name; the docs home's title, subtitle,
 * or both, as the team wrote them (`own`: which; where it wrote none, the portal's own words are already in the reader's).
 */
export const shownWord = (kind: Kind, own?: { title: boolean; subtitle: boolean }) =>
  kind === "docsHome" && own ? (own.title && own.subtitle ? "title and subtitle" : own.subtitle ? "subtitle" : "title") : fields(kind).word;

/**
 * A collection's, a tab's or a board's settings → Translations (docs/plan.md, Languages, L13 and L14): a row per language with its name (and a
 * collection's description) there, Automatic or Edited, and Edit; not translated yet, "readers see the <default> name" and Add.
 */
export function LabelTranslations({
  kind,
  projectSlug,
  slug,
  defaultName,
  translations,
  ai,
}: {
  kind: Exclude<Kind, "docsHome">;
  projectSlug: string;
  slug: string;
  /** The default language's own name ("English"). */
  defaultName: string;
  translations: LabelTranslationRow[];
  /** AI is on on this server: Keep up to date is offered. */
  ai: boolean;
}) {
  return (
    <SettingsCard title="Translations">
      <ul aria-label="Translations" className="flex flex-col divide-y">
        {translations.map((row) => (
          <TranslationRow key={row.language} kind={kind} projectSlug={projectSlug} slug={slug} defaultName={defaultName} row={row} ai={ai} word={shownWord(kind)} />
        ))}
      </ul>
    </SettingsCard>
  );
}

function TranslationRow({ kind, projectSlug, slug, defaultName, row, ai, word }: { kind: Kind; projectSlug: string; slug: string; defaultName: string; row: LabelTranslationRow; ai: boolean; word: string }) {
  const [open, setOpen] = useState(false);
  const translated = row.name !== null;
  return (
    <li className="flex items-center gap-3 px-4 py-3 @min-[34rem]/settings:px-5">
      {/* Its code for the eye; its name for a screen reader, which reads the row as that language's. */}
      <span className="flex h-8 min-w-8 shrink-0 items-center justify-center rounded-md bg-muted px-1.5 font-mono text-xs font-semibold uppercase">
        <span aria-hidden>{row.language}</span>
        {/* Not the chip's capitals: a screen reader would spell them out. */}
        <span lang={row.language} className="sr-only normal-case">
          {row.native}
        </span>
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        {translated ? (
          <>
            {row.name && (
              <span lang={row.language} className="font-medium break-words">
                {row.name}
              </span>
            )}
            {row.description && (
              <span lang={row.language} className="text-sm break-words text-muted-foreground">
                {row.description}
              </span>
            )}
            {/* Under it on a narrow card (a phone), beside the button on a wide one. */}
            <Badge variant={row.keepUpToDate ? "soft" : "outline"} className="mt-1 self-start @min-[28rem]/settings:hidden">
              {row.keepUpToDate ? "Automatic" : "Edited"}
            </Badge>
          </>
        ) : (
          // Being translated only while something will (AI on, not a sample): else it's not, whatever it was set to.
          <span className="text-sm text-muted-foreground">{row.keepUpToDate && ai ? `Being translated: readers see the ${defaultName} ${word}` : `Not translated: readers see the ${defaultName} ${word}`}</span>
        )}
      </div>
      {translated && (
        <Badge variant={row.keepUpToDate ? "soft" : "outline"} className="hidden @min-[28rem]/settings:inline-flex">
          {row.keepUpToDate ? "Automatic" : "Edited"}
        </Badge>
      )}
      <Button variant="outline" size="sm" aria-label={`${translated ? "Edit" : "Add"} ${row.native}`} onClick={() => setOpen(true)}>
        {translated ? "Edit" : "Add"}
      </Button>
      <LabelTranslationDialog kind={kind} projectSlug={projectSlug} slug={slug} row={row} ai={ai} open={open} onOpenChange={setOpen} />
    </li>
  );
}

/**
 * A language's name and description (the help center home's title and subtitle: Settings → Languages → a language's
 * Labels), the team's own or kept up to date (typing turns that off, as on an article's version). `title`: the dialog's.
 */
export function LabelTranslationDialog({
  kind,
  projectSlug,
  slug,
  row,
  ai,
  title = `In ${row.native}`,
  open,
  onOpenChange,
}: {
  kind: Kind;
  projectSlug: string;
  slug: string;
  row: LabelTranslationRow;
  ai: boolean;
  title?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [pending, startTransition] = useTransition();
  const saves = useDocsSaves(projectSlug);
  const [error, setError] = useState<string | null>(null);
  const [keep, setKeep] = useState(row.keepUpToDate && ai);
  // Opened again: from the row as it is now (saved elsewhere meanwhile, another tab's save), not as it was last time.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setKeep(row.keepUpToDate && ai);
      setError(null);
    }
  }
  const id = `translation-${row.language}`;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || !pending) {
          onOpenChange(next);
        }
      }}
    >
      <DialogContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            startTransition(async () => {
              const name = String(form.get("name") ?? "");
              const result = await saves.saveTranslation(kind, slug, row.language, {
                keepUpToDate: keep,
                name,
                ...(kind !== "tab" && { description: String(form.get("description") ?? "") }),
              });
              if (result.error) {
                setError(result.error);
                return;
              }
              // Closed in the save's transition, so it commits with the save's refresh: opened again, the dialog reads the
              // saved row, not the one from before (a close straight after the await lands first).
              startTransition(() => onOpenChange(false));
              toast.success(`Saved the ${row.native} ${fields(kind).word}`);
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <label htmlFor={`${id}-name`} className="text-sm font-medium">
              {fields(kind).name}
            </label>
            <Input
              id={`${id}-name`}
              name="name"
              lang={row.language}
              defaultValue={row.name ?? ""}
              maxLength={NAME_MAX[kind]}
              // The docs home's may be empty (its subtitle alone).
              required={!keep && kind !== "docsHome"}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
              onChange={() => setKeep(false)}
            />
          </div>
          {DESCRIPTION_MAX[kind] && (
            <div className="flex flex-col gap-2">
              <label htmlFor={`${id}-description`} className="text-sm font-medium">
                {fields(kind).description}
              </label>
              <Textarea id={`${id}-description`} name="description" lang={row.language} defaultValue={row.description ?? ""} maxLength={DESCRIPTION_MAX[kind]} className="min-h-16" onChange={() => setKeep(false)} />
            </div>
          )}
          {ai && (
            <div className="flex items-start gap-3">
              <div className="flex min-w-0 flex-1 flex-col">
                <label htmlFor={`${id}-keep`} className="text-sm font-medium">
                  Keep up to date
                </label>
                <p id={`${id}-keep-description`} className="text-sm text-muted-foreground">
                  AI translates it again when it changes. Editing turns this off.
                </p>
              </div>
              <Switch id={`${id}-keep`} checked={keep} onChange={(event) => setKeep(event.target.checked)} aria-describedby={`${id}-keep-description`} />
            </div>
          )}
          {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
          <DialogFooter>
            <DialogClose render={<Button variant="outline" disabled={pending} />}>Cancel</DialogClose>
            <Button type="submit" disabled={pending} focusableWhenDisabled>
              {pending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
