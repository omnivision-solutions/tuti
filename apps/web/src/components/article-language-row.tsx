"use client";

import { cn } from "cn";
import { CheckIcon, ChevronDownIcon, DiffIcon, SettingsIcon } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState } from "react";

import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { VersionState } from "@/lib/changelog-versions";

/** One of an article's languages, the default first: its editor's address (`href`) and where it stands. */
type Language = { code: string; name: string; state: VersionState; href: string };

/** Each state's dot, its words in the picker, and how the default language's line counts it. */
const STATES: Record<VersionState, { label: string; dot: string; counted: string }> = {
  default: { label: "Default", dot: "bg-primary", counted: "" },
  current: { label: "Up to date", dot: "bg-primary", counted: "up to date" },
  written: { label: "Edited by hand", dot: "bg-status-planned", counted: "edited by hand" },
  translating: { label: "Translating…", dot: "bg-status-in-progress", counted: "translating" },
  waiting: { label: "Can't translate yet", dot: "bg-destructive", counted: "can't translate yet" },
  behind: { label: "Behind", dot: "bg-status-under-review", counted: "behind" },
  setting: { label: "Behind", dot: "bg-status-under-review", counted: "behind" },
  unwritten: { label: "Not written yet", dot: "bg-muted-foreground", counted: "not written yet" },
};

export const LanguageDot = ({ state }: { state: VersionState }) => <span aria-hidden className={cn("size-2 shrink-0 rounded-full", STATES[state].dot)} />;

/**
 * The article editor's language row, under its toolbar: the language picker, then (after a divider) that language's line.
 * One fixed height in every language, so switching changes words only; it never wraps (the line truncates, a phone scrolls
 * what's left).
 */
export function ArticleLanguageRow({ languages, current, children }: { languages: Language[]; current: string; children: ReactNode }) {
  return (
    <div
      role="group"
      aria-label="Language"
      className="docs-language-row flex h-9.5 shrink-0 items-center gap-2.5 overflow-x-auto border-b border-border bg-card px-[18px] text-xs whitespace-nowrap text-muted-foreground [scrollbar-width:none] @max-[77rem]/app:px-3 max-sm:px-2.5"
    >
      <LanguagePicker languages={languages} current={current} />
      <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
    </div>
  );
}

/** The picker: a fixed width (a longer name never pushes the line), a menu of the languages with where each stands. */
function LanguagePicker({ languages, current }: { languages: Language[]; current: string }) {
  const shown = languages.find((language) => language.code === current) ?? languages[0]!;
  const item = (language: Language) => (
    <DropdownMenuItem key={language.code} render={<Link href={language.href} aria-current={language.code === shown.code ? "page" : undefined} />}>
      <LanguageDot state={language.state} />
      {language.name}
      <span className="ml-auto pl-4 text-xs text-muted-foreground">{STATES[language.state].label}</span>
      <CheckIcon aria-hidden className={language.code === shown.code ? "text-primary" : "invisible"} />
    </DropdownMenuItem>
  );
  // The project's address: the editor's is /app/<project>/docs/<article>.
  const settings = `${languages[0]!.href.split("/docs/")[0]}/settings/languages`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Language: ${shown.name}`}
        className="flex h-6.5 w-30 shrink-0 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <LanguageDot state={shown.state} />
        <span className="min-w-0 flex-1 truncate text-left">{shown.name}</span>
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto min-w-64">
        {item(languages[0]!)}
        <DropdownMenuSeparator />
        {languages.slice(1).map(item)}
        <DropdownMenuSeparator />
        <DropdownMenuItem render={<Link href={settings} />}>
          <SettingsIcon />
          Manage languages…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The default language's line: "Default language", then how its other languages stand ("2 up to date · 1 translating"),
 * with one other language by its name ("Deutsch up to date").
 */
export function DefaultLanguageLine({ languages }: { languages: Language[] }) {
  const others = languages.slice(1);
  const groups = [...new Set(others.map(({ state }) => STATES[state].counted))].map((counted) => {
    const states = others.filter(({ state }) => STATES[state].counted === counted);
    return { counted, state: states[0]!.state, label: others.length === 1 ? `${others[0]!.name} ${counted}` : `${states.length} ${counted}` };
  });
  return (
    <span className="truncate">
      Default language
      {groups.map(({ counted, state, label }) => (
        <span key={counted}>
          <span aria-hidden className="mx-1.5">·</span>
          <span className="inline-flex items-center gap-1.5 align-middle">
            <LanguageDot state={state} />
            {label}
          </span>
        </span>
      ))}
    </span>
  );
}

/** More actions' "What changed in English" on a version behind it: the default language's changes in its sections, in a dialog. */
export function VersionChangesItem({ defaultName, children }: { defaultName: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DropdownMenuItem onClick={() => setOpen(true)}>
        <DiffIcon />
        What changed in {defaultName}
      </DropdownMenuItem>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>What changed in {defaultName}</DialogTitle>
          </DialogHeader>
          {children}
        </DialogContent>
      </Dialog>
    </>
  );
}
