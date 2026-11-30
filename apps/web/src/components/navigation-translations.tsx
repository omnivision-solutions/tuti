"use client";

import type { Language } from "@tuti/shared";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { useRefreshingSave } from "@/components/refreshing-save";
import { SettingsCard } from "@/components/settings-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";

export type NavigationTranslationRow = { language: string; native: string; texts: { text: string; translation: string | null }[]; keepUpToDate: boolean };

/** A translation's length, as navigation.updateTranslation takes it (roomier than a link's label: languages run longer). */
const TEXT_MAX = 100;

/** Whose texts: the navigation's link labels, or the widget panel's words (heading, greeting, quick links). */
type TextSet = "navigation" | "widget";
const NOUN: Record<TextSet, string> = { navigation: "labels", widget: "words" };

/**
 * Settings → Navigation's and Settings → Widget's Translations (docs/plan.md, Languages, L15): a row per language with the
 * texts there, Automatic or Edited, and Edit; none translated yet, "readers see the <default> labels" and Add.
 */
export function NavigationTranslations({ set = "navigation", projectSlug, defaultName, translations, ai }: { set?: TextSet; projectSlug: string; defaultName: string; translations: NavigationTranslationRow[]; ai: boolean }) {
  return (
    <SettingsCard title="Translations">
      <ul aria-label="Translations" className="flex flex-col divide-y">
        {translations.map((row) => (
          <TranslationRow key={row.language} set={set} projectSlug={projectSlug} defaultName={defaultName} row={row} ai={ai} />
        ))}
      </ul>
    </SettingsCard>
  );
}

function TranslationRow({ set, projectSlug, defaultName, row, ai }: { set: TextSet; projectSlug: string; defaultName: string; row: NavigationTranslationRow; ai: boolean }) {
  const [open, setOpen] = useState(false);
  const translated = row.texts.filter(({ translation }) => translation);
  const badge = (
    <Badge variant={row.keepUpToDate ? "soft" : "outline"} className="shrink-0">
      {row.keepUpToDate ? "Automatic" : "Edited"}
    </Badge>
  );
  return (
    <li className="flex items-center gap-3 px-4 py-3 @min-[34rem]/settings:px-5">
      {/* Its code for the eye; its name for a screen reader, which reads the row as that language's. */}
      <span className="flex h-8 min-w-8 shrink-0 items-center justify-center rounded-md bg-muted px-1.5 font-mono text-xs font-semibold uppercase">
        <span aria-hidden>{row.language}</span>
        <span lang={row.language} className="sr-only normal-case">
          {row.native}
        </span>
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        {translated.length > 0 ? (
          <>
            <span lang={row.language} className="font-medium break-words">
              {translated.map(({ translation }) => translation).join(" · ")}
            </span>
            {translated.length < row.texts.length && (
              <span className="text-sm text-muted-foreground">
                {row.texts.length - translated.length} of {row.texts.length} as written
              </span>
            )}
            <span className="mt-1 self-start @min-[28rem]/settings:hidden">{badge}</span>
          </>
        ) : (
          <span className="text-sm text-muted-foreground">{row.keepUpToDate && ai ? `Being translated: readers see the ${defaultName} ${NOUN[set]}` : `Not translated: readers see the ${defaultName} ${NOUN[set]}`}</span>
        )}
      </div>
      {translated.length > 0 && <span className="hidden @min-[28rem]/settings:inline-flex">{badge}</span>}
      <Button variant="outline" size="sm" aria-label={`${translated.length > 0 ? "Edit" : "Add"} ${row.native}`} onClick={() => setOpen(true)}>
        {translated.length > 0 ? "Edit" : "Add"}
      </Button>
      <TranslationDialog set={set} projectSlug={projectSlug} row={row} ai={ai} open={open} onOpenChange={setOpen} />
    </li>
  );
}

/** A language's link labels, the team's own or kept up to date (typing turns that off, as on an article's version). */
function TranslationDialog({ set, projectSlug, row, ai, open, onOpenChange }: { set: TextSet; projectSlug: string; row: NavigationTranslationRow; ai: boolean; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [pending, startTransition] = useTransition();
  const { client, save } = useRefreshingSave();
  const [error, setError] = useState<string | null>(null);
  const [keep, setKeep] = useState(row.keepUpToDate && ai);
  // The labels as the dialog opened with them: its fields, and what a save compares them with (only those changed are sent,
  // so a label the job translated since, shown here empty, isn't sent as one to remove).
  const [opened, setOpened] = useState(row.texts);
  // Opened again: from the row as it is now (saved elsewhere meanwhile), not as it was last time.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setKeep(row.keepUpToDate && ai);
      setError(null);
      setOpened(row.texts);
    }
  }
  const id = `${set}-translation-${row.language}`;
  return (
    <Dialog open={open} onOpenChange={(next) => (next || !pending) && onOpenChange(next)}>
      {/* A field per text (up to 15 links): it scrolls inside the window rather than running off it. */}
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const texts = Object.fromEntries(
              opened.flatMap(({ text, translation }, i) => {
                const value = String(form.get(`text-${i}`) ?? "").trim();
                return value === (translation ?? "") ? [] : [[text, value]];
              }),
            );
            startTransition(async () => {
              const result = await save(() =>
                client[set].updateTranslation.mutate({ project: projectSlug, language: row.language as Language, keepUpToDate: keep, ...(!keep && { texts }) }),
              );
              if (result.error) {
                setError(result.error);
                return;
              }
              // Closed in the save's transition, so it commits with the save's refresh.
              startTransition(() => onOpenChange(false));
              toast.success(`Saved the ${row.native} ${NOUN[set]}`);
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>In {row.native}</DialogTitle>
          </DialogHeader>
          {opened.map(({ text, translation }, i) => (
            <div key={text} className="flex flex-col gap-2">
              <label htmlFor={`${id}-${i}`} className="text-sm font-medium wrap-anywhere">
                {text}
              </label>
              <Input id={`${id}-${i}`} name={`text-${i}`} lang={row.language} defaultValue={translation ?? ""} maxLength={TEXT_MAX} autoComplete="off" onChange={() => setKeep(false)} />
            </div>
          ))}
          {ai && (
            <div className="flex items-start gap-3">
              <div className="flex min-w-0 flex-1 flex-col">
                <label htmlFor={`${id}-keep`} className="text-sm font-medium">
                  Keep up to date
                </label>
                <p id={`${id}-keep-description`} className="text-sm text-muted-foreground">
                  AI translates them again when they change. Editing turns this off.
                </p>
              </div>
              <Switch id={`${id}-keep`} checked={keep} onChange={(event) => setKeep(event.target.checked)} aria-describedby={`${id}-keep-description`} />
            </div>
          )}
          {error && <FieldError>{error}</FieldError>}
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
