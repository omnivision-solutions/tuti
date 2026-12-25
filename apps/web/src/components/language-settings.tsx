"use client";

import type { Language as LanguageCode } from "@tuti/shared";
import { ChevronRightIcon, MoreHorizontalIcon, PlusIcon } from "lucide-react";
import Link from "@/components/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { SettingBlock, SettingRow, SettingsCard } from "@/components/settings-card";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FieldError } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { UpgradeDialog } from "@/components/upgrade-dialog";
import { languageLine, type Translations } from "@/lib/language-line";
import { translationCostLine } from "@/lib/model-tiers";
import type { UpgradePrompt } from "@/lib/upgrade-prompt";

type Offered = { code: string; name: string; native: string };
type Language = {
  code: string;
  name: string;
  newPages: "automatic" | "manual";
  instructions: string;
  productAvailable: boolean;
  live: boolean;
  articles: Translations;
  entries: Translations;
};

const MAX_INSTRUCTIONS = 2000;
const ADD = "add-language";

/** "Deutsch (German)": its own name, and the one the team reads where they differ. */
const label = ({ name, native }: Offered) => (name === native ? name : `${native} (${name})`);

/**
 * Settings → Languages (docs/plan.md, Languages): the default language, then the others, each with its code, mode, Live
 * or Offline and a ⋯ menu. A row says its mode and how many of the published pages (articles and changelog entries) have a
 * version in it, and how many wait and why.
 */
export function LanguageSettings({
  projectSlug,
  defaultLanguage,
  languages,
  offered,
  pages,
  upgrade,
  pastLimit,
  goLiveUpgrade,
  glossaryTerms,
}: {
  projectSlug: string;
  defaultLanguage: string;
  languages: Language[];
  offered: Offered[];
  /** Published articles and changelog entries: what a new language has to translate. */
  pages: number;
  /** The plan has no room for another language: Add language opens this. */
  upgrade: UpgradePrompt | null;
  /** Languages past the plan's limit (after a downgrade): Go live opens `goLiveUpgrade`. */
  pastLimit: string[];
  goLiveUpgrade: UpgradePrompt | null;
  /** How many terms the glossary has. */
  glossaryTerms: number;
}) {
  const byCode = (code: string) => offered.find((language) => language.code === code)!;
  const addable = offered.filter(({ code }) => code !== defaultLanguage && !languages.some((language) => language.code === code));
  // One removed: its ⋯ menu, which had focus, is gone. Focus goes to Add language, only where it was lost (the remove
  // dialog sends it there itself when it closes first: `finalFocus`).
  const count = useRef(languages.length);
  useEffect(() => {
    if (languages.length < count.current && document.activeElement === document.body) {
      document.getElementById(ADD)?.focus();
    }
    count.current = languages.length;
  }, [languages.length]);
  return (
    <>
      <SettingsCard>
        <DefaultLanguage projectSlug={projectSlug} value={defaultLanguage} offered={offered} locked={languages.length > 0} />
      </SettingsCard>
      <SettingsCard
        title="Other languages"
        count={languages.length}
        action={addable.length > 0 && <AddLanguage projectSlug={projectSlug} defaultName={byCode(defaultLanguage).native} addable={addable} pages={pages} upgrade={upgrade} />}
      >
        {languages.length === 0 ? (
          <SettingBlock>
            <p className="text-sm text-muted-foreground">Only {byCode(defaultLanguage).native} so far</p>
          </SettingBlock>
        ) : (
          <ul aria-label="Other languages" className="flex flex-col divide-y">
            {languages.map((language) => (
              <LanguageRow
                key={language.code}
                projectSlug={projectSlug}
                language={language}
                native={byCode(language.code).native}
                upgrade={pastLimit.includes(language.code) ? goLiveUpgrade : null}
                pages={pages}
              />
            ))}
          </ul>
        )}
      </SettingsCard>
      {languages.length > 0 && (
        // The glossary every translation follows: its own page (docs/plan.md, L12).
        <SettingsCard title="Translating">
          <Link
            href={`/app/${projectSlug}/settings/languages/glossary`}
            className="flex w-full items-center gap-3 rounded-xl px-4 py-3.5 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @min-[34rem]/settings:px-5"
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium">Glossary</span>
              <span className="text-sm text-muted-foreground">{glossaryTerms === 0 ? "No terms yet" : glossaryTerms === 1 ? "1 term" : `${glossaryTerms.toLocaleString("en")} terms`}</span>
            </span>
            <ChevronRightIcon aria-hidden className="size-4 text-muted-foreground" />
          </Link>
        </SettingsCard>
      )}
    </>
  );
}

/** What one language's save changes (languages.change); left out, it stays. */
type LanguageChanges = { newPages?: "automatic" | "manual"; instructions?: string; productAvailable?: boolean; live?: boolean };

/**
 * A save of the languages over tRPC: `{}`, or why not. Each saves under the project's lock from the languages as they are
 * then (languages.add, .change, .remove), so saves made at once never undo each other.
 */
function useLanguageSaves(projectSlug: string) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const run = async (save: Promise<unknown>): Promise<{ error?: string }> => {
    try {
      await save;
    } catch (error) {
      return { error: errorMessage(error) };
    }
    return {};
  };
  return {
    refresh: () => router.refresh(),
    setDefault: (code: string) => run(trpc.languages.update.mutate({ project: projectSlug, default: code as LanguageCode })),
    add: (code: string) => run(trpc.languages.add.mutate({ project: projectSlug, code: code as LanguageCode })),
    change: (code: string, changes: LanguageChanges) => run(trpc.languages.change.mutate({ project: projectSlug, code: code as LanguageCode, ...changes })),
    remove: (code: string) => run(trpc.languages.remove.mutate({ project: projectSlug, code: code as LanguageCode })),
    retranslate: (code: string) => run(trpc.languages.retranslate.mutate({ project: projectSlug, code: code as LanguageCode })),
  };
}

/** What an action would translate (languages.cost): its pages and about what it costs; null until known. */
type Estimate = { pages: number; cost: { dollars: number; credits: number | null } | null };

/**
 * languages.cost for `code` while `open` (a confirm dialog's), asked again each time it opens; "failed" when it couldn't be.
 * The last one stays while the dialog fades out: `clear` it as the dialog opens, so an opening never shows an older count.
 */
function useEstimate(projectSlug: string, code: string | undefined, action: "add" | "retranslate" | "product", open: boolean): [Estimate | "failed" | null, () => void] {
  const trpc = useTRPCClient();
  const [estimate, setEstimate] = useState<Estimate | "failed" | null>(null);
  useEffect(() => {
    if (!open || !code) return;
    let current = true;
    trpc.languages.cost.query({ project: projectSlug, code: code as LanguageCode, action }).then(
      (found) => current && setEstimate(found),
      () => current && setEstimate("failed"),
    );
    return () => {
      current = false;
    };
  }, [trpc, projectSlug, code, action, open]);
  return [estimate, () => setEstimate(null)];
}

/** The dialogs' cost row: "About 1.2 credits", as the glossary's; nothing when it isn't known. */
const CostRow = ({ estimate }: { estimate: Estimate | "failed" | null }) =>
  estimate && estimate !== "failed" && estimate.cost ? (
    <>
      <dt className="text-muted-foreground">Cost</dt>
      <dd>{translationCostLine(estimate.cost)}</dd>
    </>
  ) : null;

const pagesText = (pages: number) => (pages === 1 ? "1 page" : `${pages.toLocaleString("en")} pages`);

function DefaultLanguage({ projectSlug, value, offered, locked }: { projectSlug: string; value: string; offered: Offered[]; locked: boolean }) {
  const saves = useLanguageSaves(projectSlug);
  const [pending, startTransition] = useTransition();
  const items = Object.fromEntries(offered.map((language) => [language.code, label(language)]));
  return (
    <SettingRow
      label="Default language"
      description={locked ? "What your portal is written in. Remove the other languages first to change it." : "What your portal is written in."}
      htmlFor="default-language"
    >
      <Select
        items={items}
        value={value}
        // Read-only while it saves, not disabled: the trigger keeps keyboard focus.
        disabled={locked}
        readOnly={pending}
        onValueChange={(code) =>
          startTransition(async () => {
            const result = await saves.setDefault(String(code));
            if (result.error) {
              toast.error(result.error);
            } else {
              toast.success(`Default language: ${items[String(code)]}`);
              saves.refresh();
            }
          })
        }
      >
        <SelectTrigger id="default-language" aria-describedby="default-language-description" className="w-full @min-[34rem]/settings:w-56">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {offered.map((language) => (
            <SelectItem key={language.code} value={language.code}>
              {label(language)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}

/** "+ Add language": a dialog to pick one, saying what adding it means first; past the plan's limit, the upgrade prompt. */
function AddLanguage({ projectSlug, defaultName, addable, pages, upgrade }: { projectSlug: string; defaultName: string; addable: Offered[]; pages: number; upgrade: UpgradePrompt | null }) {
  const saves = useLanguageSaves(projectSlug);
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const planId = useId();
  const picked = addable.find((language) => language.code === code);
  const items = Object.fromEntries(addable.map((language) => [language.code, label(language)]));
  // The same for any language (every published page), so known before one is picked.
  const [estimate, clearEstimate] = useEstimate(projectSlug, addable[0]?.code, "add", open && !upgrade);
  return (
    <>
      <Button
        id={ADD}
        variant="outline"
        size="sm"
        aria-haspopup="dialog"
        aria-describedby={upgrade ? planId : undefined}
        onClick={() => {
          setCode(null);
          clearEstimate();
          setOpen(true);
        }}
      >
        <PlusIcon aria-hidden /> Add language
      </Button>
      {upgrade ? (
        <>
          <span id={planId} hidden>
            {upgrade.title}
          </span>
          <UpgradeDialog prompt={upgrade} open={open} onOpenChange={setOpen} />
        </>
      ) : (
        <Dialog open={open} onOpenChange={(next) => (next || !pending) && setOpen(next)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add a language</DialogTitle>
              <DialogDescription>It&apos;s added offline: only your team sees it until you make it live.</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-2">
              <label htmlFor="add-language-code" className="text-sm font-medium">
                Language
              </label>
              <Select items={items} value={code} onValueChange={(value) => setCode(value === null ? null : String(value))}>
                <SelectTrigger id="add-language-code" className="w-full">
                  <SelectValue placeholder="Pick a language" />
                </SelectTrigger>
                <SelectContent>
                  {addable.map((language) => (
                    <SelectItem key={language.code} value={language.code}>
                      {label(language)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {/* What it takes on (docs/plan.md, "Nothing large without asking"). */}
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-muted-foreground">Pages</dt>
              <dd>
                {pages === 1 ? "1 published page" : `${pages.toLocaleString("en")} published pages`}, shown in {defaultName} until they&apos;re translated
              </dd>
              <dt className="text-muted-foreground">New pages</dt>
              <dd>Automatic. You can change it in the language&apos;s ⋯ menu.</dd>
              <CostRow estimate={estimate} />
            </dl>
            <DialogFooter>
              <DialogClose render={<Button variant="outline" disabled={pending} />}>Cancel</DialogClose>
              <Button
                // Not before its cost is known (or known not to be).
                disabled={!picked || pending || estimate === null}
                focusableWhenDisabled
                onClick={() =>
                  picked &&
                  startTransition(async () => {
                    const result = await saves.add(picked.code);
                    if (result.error) {
                      toast.error(result.error);
                      return;
                    }
                    toast.success(`Added ${picked.native}`);
                    // Closed with the refresh that lists it: closed first, Add language could offer it again.
                    startTransition(() => setOpen(false));
                    saves.refresh();
                  })
                }
              >
                {pending ? "Adding…" : picked ? `Add ${picked.native}` : "Add language"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

/** A language: its code, names and mode, Live or Offline, opening its labels; and its ⋯ menu. */
function LanguageRow({ projectSlug, language, native, upgrade, pages }: { projectSlug: string; language: Language; native: string; upgrade: UpgradePrompt | null; pages: number }) {
  const saves = useLanguageSaves(projectSlug);
  const [pending, startTransition] = useTransition();
  const [upgrading, setUpgrading] = useState(false);
  const planId = useId();
  // Removed: its ⋯ menu goes with the row, so the dialog gives focus to Add language.
  const removed = useRef(false);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [retranslating, setRetranslating] = useState(false);
  const [estimate, clearEstimate] = useEstimate(projectSlug, language.code, "retranslate", retranslating);
  const save = (changes: LanguageChanges, done: string) =>
    startTransition(async () => {
      const result = await saves.change(language.code, changes);
      if (result.error) {
        toast.error(result.error);
      } else {
        toast.success(done);
        saves.refresh();
      }
    });
  return (
    <li className="flex items-center gap-1 pr-4 first:rounded-t-xl last:rounded-b-xl hover:bg-muted/40 @min-[34rem]/settings:pr-5">
      {/* Opens the language's labels (docs/plan.md, ST11); its ⋯ menu beside it, apart. */}
      <Link
        href={`/app/${projectSlug}/settings/languages/${language.code}`}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-xl py-3 pl-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @min-[34rem]/settings:pl-5"
      >
        <span aria-hidden className="flex h-8 min-w-8 shrink-0 items-center justify-center rounded-md bg-muted px-1.5 font-mono text-xs font-semibold uppercase">
          {language.code}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span lang={language.code} className="font-medium">
            {native}
          </span>
          <span className="text-sm text-muted-foreground">
            {language.name !== native && <>{language.name} · </>}
            {languageLine(language, pages)}
          </span>
        </span>
        <Badge variant={language.live ? "soft" : "outline"} className={language.live ? undefined : "text-muted-foreground"}>
          {language.live ? "Live" : "Offline"}
        </Badge>
        <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </Link>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" disabled={pending} focusableWhenDisabled aria-label={`Actions for ${language.name}`} />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-44">
          <DropdownMenuItem
            aria-describedby={upgrade && !language.live ? planId : undefined}
            onClick={() => (upgrade && !language.live ? setUpgrading(true) : save({ live: !language.live }, language.live ? `${native} is offline` : `${native} is live`))}
          >
            {language.live ? "Take offline" : "Go live"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>New pages</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={language.newPages}
              onValueChange={(value) => value !== language.newPages && save({ newPages: value as Language["newPages"] }, `New pages in ${native}: ${value === "automatic" ? "Automatic" : "Manual"}`)}
            >
              <DropdownMenuRadioItem value="automatic" closeOnClick>Automatic</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="manual" closeOnClick>Manual</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => setEditing(true)}>Instructions…</DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              clearEstimate();
              setRetranslating(true);
            }}
          >
            Retranslate…
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onClick={() => setRemoving(true)}>
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {upgrade && (
        <>
          <span id={planId} hidden>
            {upgrade.title}
          </span>
          <UpgradeDialog prompt={upgrade} open={upgrading} onOpenChange={setUpgrading} />
        </>
      )}
      <InstructionsDialog projectSlug={projectSlug} language={language} native={native} open={editing} onOpenChange={setEditing} />
      <AlertDialog open={retranslating} onOpenChange={(next) => (next || !pending) && setRetranslating(next)}>
        <AlertDialogContent closeDisabled={pending}>
          <AlertDialogHeader>
            <AlertDialogTitle>Retranslate {native}?</AlertDialogTitle>
            <AlertDialogDescription>{language.newPages === "automatic" ? "Pages kept up to date are translated anew, and any not translated yet." : "Pages kept up to date are translated anew."}</AlertDialogDescription>
          </AlertDialogHeader>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">Pages</dt>
            <dd>{estimate === "failed" ? "Couldn't count them" : estimate ? pagesText(estimate.pages) : "…"}</dd>
            <CostRow estimate={estimate} />
          </dl>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button
              // Not before its count and cost are known (or known not to be: it can still be retranslated).
              disabled={pending || estimate === null}
              focusableWhenDisabled
              onClick={() =>
                startTransition(async () => {
                  const result = await saves.retranslate(language.code);
                  if (result.error) {
                    toast.error(result.error);
                    return;
                  }
                  toast.success(`Retranslating ${native}`);
                  startTransition(() => setRetranslating(false));
                  saves.refresh();
                })
              }
            >
              {pending ? "Retranslating…" : "Retranslate"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={removing} onOpenChange={(next) => (next || !pending) && setRemoving(next)}>
        <AlertDialogContent closeDisabled={pending} finalFocus={() => (removed.current ? document.getElementById(ADD) : true)}>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {native}?</AlertDialogTitle>
            <AlertDialogDescription>Your portal will no longer be offered in {native}, and its instructions are deleted.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={pending}
              focusableWhenDisabled
              onClick={() =>
                startTransition(async () => {
                  const result = await saves.remove(language.code);
                  if (result.error) {
                    toast.error(result.error);
                    return;
                  }
                  removed.current = true;
                  // Closed now: the row's ⋯ is off until the refresh takes the row away.
                  setRemoving(false);
                  toast.success(`Removed ${native}`);
                  saves.refresh();
                })
              }
            >
              Remove {native}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

/** A language's instructions for translating into it, and "Our product is available in …". */
function InstructionsDialog({
  projectSlug,
  language,
  native,
  open,
  onOpenChange,
}: {
  projectSlug: string;
  language: Language;
  native: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const saves = useLanguageSaves(projectSlug);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const trpc = useTRPCClient();
  // The switch changed with pages to translate again: asked first (docs/plan.md, "Nothing large without asking").
  const [confirm, setConfirm] = useState<{ changes: { instructions: string; productAvailable: boolean }; estimate: Estimate | "failed" } | null>(null);
  // Apart from `confirm`, so its text stays while it fades out.
  const [confirming, setConfirming] = useState(false);
  const id = `language-${language.code}`;
  const commit = (changes: { instructions: string; productAvailable?: boolean }) =>
    startTransition(async () => {
      const result = await saves.change(language.code, changes);
      if (result.error) {
        setConfirming(false);
        setError(result.error);
        return;
      }
      toast.success(`Saved ${native}'s instructions`);
      // Closed with the refresh: opened again before it lands, it would show the instructions from before (#1307).
      startTransition(() => {
        setConfirming(false);
        onOpenChange(false);
      });
      saves.refresh();
    });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || !pending) {
          setError(null);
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
            const productAvailable = form.get("productAvailable") === "on";
            const changes = { instructions: String(form.get("instructions") ?? ""), productAvailable };
            setError(null);
            // Unchanged here, it's left out: a page loaded before another admin's change never undoes it unasked.
            if (productAvailable === language.productAvailable) {
              commit({ instructions: changes.instructions });
              return;
            }
            startTransition(async () => {
              // A failed estimate still asks, saying so (as Retranslate does): it never blocks the switch.
              const estimate = await trpc.languages.cost.query({ project: projectSlug, code: language.code as LanguageCode, action: "product" }).catch(() => "failed" as const);
              if (estimate !== "failed" && estimate.pages === 0) {
                commit(changes);
              } else {
                setConfirm({ changes, estimate });
                setConfirming(true);
              }
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>Translating into {native}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <label htmlFor={`${id}-instructions`} className="text-sm font-medium">
              Instructions
            </label>
            <Textarea
              id={`${id}-instructions`}
              name="instructions"
              defaultValue={language.instructions}
              maxLength={MAX_INSTRUCTIONS}
              placeholder="Use du, not Sie."
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
              className="min-h-24"
            />
          </div>
          <div className="flex items-start gap-3">
            <div className="flex min-w-0 flex-1 flex-col">
              <label htmlFor={`${id}-product`} className="text-sm font-medium">
                Our product is available in {native}
              </label>
              <p id={`${id}-product-description`} className="text-sm text-muted-foreground">
                Off: button and screen names stay as written. On: they&apos;re translated. Glossary words apply either way.
              </p>
            </div>
            <Switch id={`${id}-product`} name="productAvailable" defaultChecked={language.productAvailable} aria-describedby={`${id}-product-description`} />
          </div>
          {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
          <DialogFooter>
            <DialogClose render={<Button variant="outline" disabled={pending} />}>Cancel</DialogClose>
            <Button type="submit" disabled={pending} focusableWhenDisabled>
              {pending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
        <AlertDialog open={confirming} onOpenChange={(next) => !next && !pending && setConfirming(false)}>
          <AlertDialogContent closeDisabled={pending}>
            <AlertDialogHeader>
              <AlertDialogTitle>Retranslate {native}?</AlertDialogTitle>
              <AlertDialogDescription>
                {confirm?.changes.productAvailable ? "Button and screen names get translated" : "Button and screen names stay as written"} in pages kept up to date.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-muted-foreground">Pages</dt>
              <dd>{confirm && (confirm.estimate === "failed" ? "Couldn't count them" : pagesText(confirm.estimate.pages))}</dd>
              <CostRow estimate={confirm?.estimate ?? null} />
            </dl>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
              <Button disabled={pending} focusableWhenDisabled onClick={() => confirm && commit(confirm.changes)}>
                {pending ? "Saving…" : "Save"}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
