"use client";

import type { Language } from "@tuti/shared";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { useRefreshingSave } from "@/components/refreshing-save";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";

export type NavigationTranslationRow = { language: string; native: string; texts: { text: string; translation: string | null }[]; keepUpToDate: boolean };

/** A translation's length, as navigation.updateTranslation takes it (roomier than a link's label: languages run longer). */
const TEXT_MAX = 100;

/** Whose texts: the navigation's link labels, or the widget panel's words (heading, greeting, quick links). */
export type TextSet = "navigation" | "widget";
export const NOUN: Record<TextSet, string> = { navigation: "labels", widget: "words" };

/**
 * Settings → Languages → a language's Labels (docs/plan.md, Languages, L15; ST11): the navigation's link labels or the
 * widget's words in it, the team's own or kept up to date (typing turns that off, as on an article's version). `title`: the dialog's.
 */
export function TextTranslationDialog({ set, projectSlug, row, ai, title, open, onOpenChange }: { set: TextSet; projectSlug: string; row: NavigationTranslationRow; ai: boolean; title: string; open: boolean; onOpenChange: (open: boolean) => void }) {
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
            <DialogTitle>{title}</DialogTitle>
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
