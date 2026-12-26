"use client";

import { cn } from "cn";
import { SearchIcon } from "lucide-react";
import Link from "@/components/link";
import { usePathname } from "next/navigation";
import { createContext, type ReactNode, useContext, useState } from "react";

import { usePreviewPage } from "@/components/customize-shell";
import { Pane, PaneBody, PaperPaneHeader, SectionGroup, SectionLink } from "@/components/pane";
import { InOrderProvider } from "@/components/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { SettingsGroup } from "@/lib/settings-pages";
import { searchSettings } from "@/lib/settings-search";

/** Settings' menu groups, each with its pages' addresses (the Settings layout's), for the group over a page's title. */
const SettingsGroupsContext = createContext<{ title: string; hrefs: string[] }[]>([]);

export function SettingsGroups({ groups, children }: { groups: { title: string; hrefs: string[] }[]; children: ReactNode }) {
  return <SettingsGroupsContext value={groups}>{children}</SettingsGroupsContext>;
}

/** The menu group of the Settings page on the URL (a page inside one, such as a workflow, is in its group); none outside Settings (Account). */
export function useSettingsGroup(): string | undefined {
  const pathname = usePathname();
  return useContext(SettingsGroupsContext).find((group) => group.hrefs.some((href) => pathname === href || pathname.startsWith(`${href}/`)))?.title;
}

/** The menu's search: what's typed, shared by its field and its links (the pane's and the drawer's). */
const SettingsSearchContext = createContext<{ groups: SettingsGroup[]; query: string; setQuery: (query: string) => void }>({
  groups: [],
  query: "",
  setQuery: () => {},
});

/** Settings' menu with its search (`searchSettings`): around the menu's SectionPane, its pages (`groups`) the menu's. */
export function SettingsSearch({ groups, children }: { groups: SettingsGroup[]; children: ReactNode }) {
  const [query, setQuery] = useState("");
  return <SettingsSearchContext value={{ groups, query, setQuery }}>{children}</SettingsSearchContext>;
}

/**
 * The search field over the menu: typing cuts the menu to what matches, Escape empties it (before it closes the drawer),
 * Enter opens the first match; Tab goes on through the matches.
 */
export function SettingsSearchField() {
  const { groups, query, setQuery } = useContext(SettingsSearchContext);
  const found = searchSettings(groups, query).reduce((count, group) => count + group.pages.length, 0);
  return (
    <div role="search" className="relative">
      {/* Always on the page, so a screen reader hears each change to what's found. A live region, not a status: the
          page's own status (a save's, a test's) stays the one there. */}
      <p aria-live="polite" aria-atomic className="sr-only">
        {query.trim() && (found ? `${found} ${found === 1 ? "page" : "pages"}` : "No settings match")}
      </p>
      <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-2.75 size-3.75 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && query) {
            event.stopPropagation();
            setQuery("");
          // Not the Enter that confirms an input method's characters (Safari sends it after composing ends, as key 229).
          } else if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229 && query.trim()) {
            event.currentTarget.closest("[data-slot=section-pane], [data-slot=sheet-content]")?.querySelector<HTMLAnchorElement>("nav a")?.click();
          }
        }}
        autoComplete="off"
        placeholder="Search settings"
        aria-label="Search settings"
        className="pl-8.25"
      />
    </div>
  );
}

/** The menu's links (`children`), or while something is typed what matches it, a matched setting's name under its page. */
export function SettingsSearchResults({ children }: { children: ReactNode }) {
  const { groups, query } = useContext(SettingsSearchContext);
  const results = searchSettings(groups, query);
  if (!query.trim()) return children;
  if (results.length === 0) return <p className="px-2.5 py-4 text-sm text-muted-foreground">No settings match</p>;
  return results.map((group) => (
    <SectionGroup key={group.title} label={group.title}>
      {group.pages.map((page) => (
        <div key={page.href} className="flex flex-col">
          <SectionLink href={page.href}>{page.title}</SectionLink>
          {page.settings.map((setting) => (
            <Link
              key={setting.name}
              href={setting.href ?? (setting.id ? `${page.href}#${setting.id}` : page.href)}
              className="rounded-lg py-1 pr-2.5 pl-5 text-sm text-muted-foreground transition-colors hover:bg-foreground/[0.045] hover:text-foreground"
            >
              {setting.name}
            </Link>
          ))}
        </div>
      ))}
    </SectionGroup>
  ));
}

/** The redesign's sheet: a little rounder than other panes, lifted off the canvas by a soft shadow. */
export const SETTINGS_SHEET = "settings-sheet rounded-3xl shadow-sheet";

/** A settings page's column, its header's row lined up with it: centred, wide enough for three choices side by side (Address's). */
const SETTINGS_COLUMN = "mx-auto w-full max-w-200";

/**
 * A settings page (Settings', beside its section pane): a pane titled by the page under its menu group, with a line
 * under the title on what the page decides (`description`) only where the page doesn't already say it, then its cards in one centred column lined up under the title,
 * a line between cards.
 * `back`: the page it's a part of (Advanced tuning's Code changes), in place of the group. `field` and `below`: PaperPaneHeader's
 * (a workflow's name, edited in the title's place).
 * A page with forms (useCustomizeForm) gets "Save changes" in its header, the one Save on the page: enabled once
 * something differs from what's saved, and leaving with changes not saved asks first, as on the pages with a preview. Its saves
 * share one queue (InOrderProvider), the page's: they land in the order made, and a new page starts a fresh one.
 */
export function SettingsPane({
  title,
  description,
  back,
  actions,
  field,
  below,
  children,
}: {
  title: string;
  description?: ReactNode;
  back?: { href: string; label: ReactNode };
  actions?: ReactNode;
  field?: ReactNode;
  below?: ReactNode;
  children: ReactNode;
}) {
  const { provider, leaveDialog, hasForms, dirty, pending, save } = usePreviewPage(title);
  const group = useSettingsGroup();
  return provider(
    <InOrderProvider>
    <Pane aria-label={title} className={SETTINGS_SHEET}>
      <PaperPaneHeader
        title={title}
        eyebrow={group}
        description={description}
        back={back}
        column={SETTINGS_COLUMN}
        field={field}
        below={below}
        actions={
          (actions || hasForms) && (
            <>
              {actions}
              {hasForms && (
                <Button type="button" disabled={!dirty || pending} focusableWhenDisabled onClick={save}>
                  {pending ? "Saving…" : "Save changes"}
                </Button>
              )}
            </>
          )
        }
      />
      <PaneBody className="px-4 pt-5 pb-8 @min-[48rem]/app:px-8 @min-[48rem]/app:pt-7 @min-[48rem]/app:pb-11">
        <div className={cn("settings-cards flex flex-col gap-8", SETTINGS_COLUMN)}>
          {children}
        </div>
      </PaneBody>
      {leaveDialog}
    </Pane>
    </InOrderProvider>,
  );
}
