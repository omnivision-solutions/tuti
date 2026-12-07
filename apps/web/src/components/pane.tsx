"use client";

import { cn } from "cn";
import { ChevronLeftIcon, ChevronRightIcon, PanelLeftIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Children, createContext, isValidElement, type ReactNode, useCallback, useContext, useLayoutEffect, useRef, useState } from "react";

import { Sheet, SheetClose, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { activeView } from "@/lib/active-link";

/**
 * A pane's header where the window scrolls the page, not the pane: under 48rem of the shell from a 48rem window
 * (the sidebar open on a tablet), where there's no phone bar to say what the page is, it stays at the top (in a
 * window at least 40rem tall). For what holds a pane's header (Feedback's bar for picked rows).
 */
// Its z-index only there too: a grid item with one paints over what follows it in its cell (Feedback's bar).
export const STICKY_PANE_HEADER =
  "bg-card rounded-t-2xl topbar:[@media(height>=40rem)]:@max-[48rem]/app:sticky topbar:[@media(height>=40rem)]:@max-[48rem]/app:top-(--app-top) topbar:[@media(height>=40rem)]:@max-[48rem]/app:z-10";

/**
 * The admin's panes (docs/design.md → Panes): white panels on the shell's canvas, 8px apart. A page is a `PaneLayout`
 * of an optional `SectionPane` (the area's menu) and one or more `Pane`s, each starting with a `PaneHeader`.
 * `data-slot="pane-layout"`: the shell gives it the whole width; `data-panes`: on its canvas (AppShell).
 */
type SectionMenu = { open: boolean; setOpen: (open: boolean) => void; close: () => void };
const SectionMenuContext = createContext<SectionMenu | null>(null);

export function PaneLayout({ children, className }: { children: ReactNode; className?: string }) {
  // The drawer is open on the URL it was opened on, and closed for good as the URL moves (a link, Back, a gesture).
  const url = `${usePathname()}?${useSearchParams()}`;
  const [openOn, setOpenOn] = useState<string | null>(null);
  if (openOn !== null && openOn !== url) setOpenOn(null);
  const close = useCallback(() => setOpenOn(null), []);
  return (
    <SectionMenuContext value={{ open: openOn === url, setOpen: (open) => setOpenOn(open ? url : null), close }}>
      <div data-slot="pane-layout" data-panes className={cn("group/panes flex min-h-0 min-w-0 flex-1 gap-2", className)}>
        {children}
      </div>
    </SectionMenuContext>
  );
}

/** One white panel. Its parts scroll inside it (`PaneBody`), never the panel's rounded edge. */
export function Pane({ children, className, "aria-label": label }: { children: ReactNode; className?: string; "aria-label"?: string }) {
  return (
    // Clipped where it's the window's height; under that the window scrolls, and its header sticks (STICKY_PANE_HEADER).
    <section aria-label={label} data-slot="pane" className={cn("flex min-h-0 min-w-0 flex-1 flex-col rounded-2xl bg-card text-card-foreground ring-1 ring-border @min-[48rem]/app:overflow-hidden", className)}>
      {children}
    </section>
  );
}

/** Each pane body's place on each URL (the URL and which pane body on the page it is), for Back and Forward. */
const places = new Map<string, number>();
/** Whether the latest navigation is Back or Forward (popstate), not a link or a search (a click, submit or key first). */
let traversal = false;
if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => (traversal = true));
  for (const event of ["click", "submit", "keydown"]) {
    document.addEventListener(event, () => (traversal = false), true);
  }
}
/** Whether each pane body's latest layout effect (its latest URL) put a saved place back (Back or Forward to it). */
const restored = new WeakMap<HTMLElement, boolean>();
/**
 * Whether `box`, a pane body, was just put back where it was on this URL: read in a passive effect of something in it,
 * which runs after the body's layout effect for the same navigation (Feedback's list starting a new view at its top).
 */
export const restoredPlace = (box: HTMLElement | null | undefined) => (box ? (restored.get(box) ?? false) : false);

/**
 * What scrolls in a pane, under its header, in place of the window: so it returns to where it was on Back and Forward,
 * as the window would. `resetOnNavigate`: its list is replaced by its own links (Users' pages, sorts and searches),
 * so it starts at its top on each new URL; otherwise a new URL leaves it where it is (a list with a post open beside it).
 * Positioned, so what's absolutely placed in it (sr-only labels) scrolls inside it instead of stretching the window.
 */
export function PaneBody({ children, className, resetOnNavigate = false }: { children: ReactNode; className?: string; resetOnNavigate?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const url = `${usePathname()}?${useSearchParams()}`;
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const place = `${[...document.querySelectorAll("[data-slot=pane-body]")].indexOf(box)} ${url}`;
    const saved = traversal ? places.get(place) : undefined;
    if (traversal) box.scrollTop = saved ?? box.scrollTop;
    else if (resetOnNavigate) box.scrollTop = 0;
    restored.set(box, saved !== undefined);
    const keep = () => places.set(place, box.scrollTop);
    // Every URL the body shows has a place, scrolled or not: a body kept across a navigation keeps it on Back.
    keep();
    box.addEventListener("scroll", keep, { passive: true });
    return () => box.removeEventListener("scroll", keep);
  }, [url, resetOnNavigate]);
  return (
    <div ref={ref} data-slot="pane-body" className={cn("relative min-h-0 flex-1 overflow-y-auto", className)}>
      {children}
    </div>
  );
}

/**
 * A pane's header, one row (60px): on phones the button that opens the area's menu (with a `SectionPane` on the
 * page), then the way back (`back`: "‹ All posts" on phones, "All posts ›" before the title from tablet width up), the
 * title (20px heading font; `level` 2 where the page's own heading is in another pane), a short description from tablet width up, `filters` (pills; on phones a row of their
 * own under the title, at every width with `filtersBelow`: pills too many to share the row), and `actions` at the right end: round icon buttons and at most one primary button.
 * `titleInForm`: an editor whose title field shows the title: the heading is for screen readers at every width (and the
 * way back reads "‹ All entries" at every width), and the top bar doesn't name the page (AppHeader).
 */
export function PaneHeader({
  title,
  back,
  description,
  filters,
  filtersBelow = false,
  actions,
  level = 1,
  titleInForm = false,
  className,
}: {
  title?: ReactNode;
  level?: 1 | 2;
  titleInForm?: boolean;
  /** `className`: where it hides (the inbox's, beside its list). */
  back?: { href: string; label: ReactNode; className?: string };
  description?: ReactNode;
  filters?: ReactNode;
  filtersBelow?: boolean;
  actions?: ReactNode;
  className?: string;
}) {
  const Heading = level === 1 ? "h1" : "h2";
  return (
    <header data-slot="pane-header" data-title-in-form={titleInForm || undefined} className={cn("shrink-0 border-b", STICKY_PANE_HEADER)}>
      <div className={cn("flex min-h-15 min-w-0 items-center gap-2 px-3 py-2 @min-[48rem]/app:px-4 @min-[48rem]/app:pl-5", className)}>
        <MenuButton />
        {back && (
          <Link href={back.href} className={cn("flex min-w-0 shrink items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground [&>svg]:size-4 [&>svg]:shrink-0", back.className)}>
            <ChevronLeftIcon aria-hidden className={cn(!titleInForm && "@min-[48rem]/app:hidden")} />
            <span className="truncate">{back.label}</span>
            {!titleInForm && <ChevronRightIcon aria-hidden className="hidden @min-[48rem]/app:block" />}
          </Link>
        )}
        {title && (
          <Heading className={cn("min-w-0 truncate font-heading text-xl font-semibold tracking-[-0.015em]", titleInForm ? "sr-only" : back && "@max-[48rem]/app:sr-only @min-[48rem]/app:text-base @min-[48rem]/app:font-sans @min-[48rem]/app:tracking-normal")}>{title}</Heading>
        )}
        {description && <p className="hidden min-w-0 truncate text-sm text-muted-foreground @min-[56rem]/app:block">· {description}</p>}
        {filters && !filtersBelow && <div className="hidden min-w-0 @min-[48rem]/app:flex">{filters}</div>}
        {actions && <div className="ml-auto flex shrink-0 items-center gap-1.5">{actions}</div>}
      </div>
      {filters && <div className={cn("flex min-w-0 px-3 pb-2.5", filtersBelow ? "@min-[48rem]/app:px-4 @min-[48rem]/app:pl-5" : "@min-[48rem]/app:hidden")}>{filters}</div>}
    </header>
  );
}

/** On phones, with a `SectionPane` on the page, the button that opens it (hidden from tablet width up, where it's beside the page). */
function MenuButton() {
  const menu = useContext(SectionMenuContext);
  if (!menu) return null;
  return (
    <button
      type="button"
      aria-label="Open the menu"
      onClick={() => menu.setOpen(true)}
      className="-ml-1 hidden size-9 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground group-has-data-[slot=section-pane]/panes:grid @min-[48rem]/app:group-has-data-[slot=section-pane]/panes:hidden"
    >
      <PanelLeftIcon aria-hidden className="size-4.5" />
    </button>
  );
}

/**
 * A Settings page's header, in the redesign's look (docs/design.md → Settings rows): the page's group over its title
 * (`eyebrow`, small capitals in the accent), the way back there instead on a page inside another (`back`), the title in
 * the serif, and under it one line on what the page decides (`description`); `actions` at the right (its one Save).
 * Once the page is scrolled it shrinks to one row (`data-compact`): the way back as an arrow, the title and its actions,
 * the group and the line kept for screen readers; it grows back at the top.
 * `column`: where its row sits, the page's column (SettingsPane's, centred). On phones the menu's button comes first, as in `PaneHeader`.
 */
export function PaperPaneHeader({
  title,
  eyebrow,
  back,
  description,
  actions,
  column,
  oneLine = false,
}: {
  title: ReactNode;
  /** The title cut to one line: where the page's scroll padding allows for one line (Portal settings). */
  oneLine?: boolean;
  eyebrow?: ReactNode;
  back?: { href: string; label: ReactNode };
  description?: ReactNode;
  actions?: ReactNode;
  column?: string;
}) {
  const header = useRef<HTMLElement>(null);
  const compact = useScrolled(header);
  return (
    <header ref={header} data-slot="pane-header" data-compact={compact || undefined} className={cn("shrink-0 border-b", STICKY_PANE_HEADER, "rounded-t-3xl")}>
      <div className={cn("px-3 @min-[48rem]/app:px-8", compact ? "py-2.5" : "pt-4 pb-3.5 @min-[48rem]/app:pt-5.5 @min-[48rem]/app:pb-5")}>
        <div className={cn("flex min-w-0 items-center gap-2 @min-[48rem]/app:gap-5", column)}>
          <MenuButton />
          {/* One way back in both sizes, only its look changing: focus on it stays as the header changes size. */}
          <div className={cn("min-w-0 flex-1", compact && "flex items-center gap-1")}>
            {back ? (
              <Link
                href={back.href}
                className={cn(
                  "flex w-fit max-w-full shrink-0 items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground",
                  compact ? "-ml-1.5 size-8 justify-center rounded-full hover:bg-muted" : "mb-1",
                )}
              >
                <ChevronLeftIcon aria-hidden className={cn("shrink-0", compact ? "size-4.5" : "size-4")} />
                <span className={cn(compact ? "sr-only" : "truncate")}>{back.label}</span>
              </Link>
            ) : (
              eyebrow && <p className={cn("mb-1 accent-label", compact && "sr-only")}>{eyebrow}</p>
            )}
            <h1 className={cn("font-serif font-normal tracking-[-0.025em]", compact ? "truncate text-xl leading-9" : cn("text-[1.75rem] leading-[1.18]", oneLine ? "truncate" : "[overflow-wrap:anywhere]", back && !oneLine && "@max-[48rem]/app:line-clamp-2"))}>{title}</h1>
            {description && <p className={cn("mt-1 text-[0.875rem] text-muted-foreground", compact && "sr-only")}>{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
        </div>
      </div>
    </header>
  );
}

/**
 * Whether what scrolls the header's page is scrolled off its top: its pane's body, Portal settings' column (or, narrower,
 * what holds it and its preview), or the window on phones; not a field or a preview scrolling inside it.
 * It shrinks only once the page is scrolled past the header's height, and nothing on the page moves as it does: as
 * much more room as the header gave up goes at the top of what scrolls, out of sight above (where the window scrolls,
 * at the top of the pane, above the header in the page); back at the top, the header takes it back. Not left to the
 * browser's scroll anchoring, which Safari doesn't do. Never by scrolling it, which would stop a smooth scroll on its way (Page Down, a wheel). A click on
 * what was just scrolled to lands on it, and the page never lands back at the top, which would grow the header again.
 */
const PAGE_SCROLLERS = "[data-slot=pane-body], [data-slot=portal-settings]";
// What holds one of them directly (Portal settings' column and preview, narrower): not the pane, which `scrollIntoView` can scroll too.
const PAGE_SCROLLER_HOLDERS = ":scope > [data-slot=pane-body], :scope > [data-slot=portal-settings]";

function useScrolled(header: { current: HTMLElement | null }) {
  const [scrolled, setScrolled] = useState(false);
  // What scrolled the header into shrinking (`box`), where its room goes (`room`, its padding then) and the header's
  // height then; once shrunk, whether it's given (and what watches the box, but the window).
  const shrinking = useRef<{ box: HTMLElement; room: HTMLElement; padding: number; height: number; given?: ResizeObserver | true } | null>(null);
  // The room taken back off its box, the header growing again: back at the top, or once the box no longer scrolls.
  const takeBack = useCallback(() => {
    const was = shrinking.current;
    shrinking.current = null;
    if (!was?.given) return;
    if (was.given !== true) was.given.disconnect();
    was.room.style.paddingTop = was.box.style.overflowAnchor = "";
  }, []);
  useLayoutEffect(() => {
    const element = header.current!;
    const pane = element.closest("[data-slot=pane]");
    const onScroll = (event: Event) => {
      const box = event.target instanceof Document ? event.target.scrollingElement : event.target;
      if (!(box instanceof HTMLElement)) return;
      const page = box === document.scrollingElement || (pane?.contains(box) && (box.matches(PAGE_SCROLLERS) || box.querySelector(PAGE_SCROLLER_HOLDERS)));
      if (!page) return;
      if (box.scrollTop <= 0) {
        setScrolled(false);
      } else if (box.scrollTop > element.offsetHeight && !element.hasAttribute("data-compact")) {
        const room = box === document.scrollingElement ? (pane as HTMLElement | null) : box;
        if (room) shrinking.current = { box, room, padding: parseFloat(getComputedStyle(room).paddingTop), height: element.offsetHeight };
        setScrolled(true);
      }
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      // Leaving the page shrunk: the room goes with it.
      takeBack();
    };
  }, [header, takeBack]);
  useLayoutEffect(() => {
    const was = shrinking.current;
    if (!was) return;
    const { style } = was.room;
    if (scrolled && !was.given) {
      // Its scroll anchoring off: it would scroll the page down by the room, putting back the jump. More room than
      // the header can give up before measuring it: near the bottom, the box having grown would otherwise pull the
      // scroll up as it's measured (and stop a smooth scroll); then just what it gave up.
      was.box.style.overflowAnchor = "none";
      style.paddingTop = `${was.padding + was.height}px`;
      style.paddingTop = `${was.padding + was.height - header.current!.offsetHeight}px`;
      const box = was.box;
      if (box === document.scrollingElement) {
        was.given = true;
        return;
      }
      // What scrolls can change with the app's width (Portal settings' column from 61rem, the sidebar opened or closed):
      // a box that no longer scrolls has no room to give.
      was.given = new ResizeObserver(() => {
        if (/auto|scroll/.test(getComputedStyle(box).overflowY)) return;
        takeBack();
        setScrolled(false);
      });
      was.given.observe(box);
    } else if (!scrolled) {
      takeBack();
    }
  }, [scrolled, header, takeBack]);
  return scrolled;
}

/**
 * An area's own menu (Feedback's views, boards and statuses; Settings' pages): a 248px pane titled by the area, its
 * links in `SectionGroup`s; one of them is open: the one the URL is on (`activeView`, views in the query string too),
 * unless a link's `active` says otherwise. On phones it's hidden; the pane header's menu button opens it as a drawer
 * from the left, with its own Close; it closes as the URL changes, or the shell gets wide enough for the pane.
 * Its links are found in its children (in groups, fragments and arrays, and what server components render): a client
 * component that renders SectionLinks hides them, so pass them in as elements, or give them `active`.
 */
export function SectionPane({
  title,
  actions,
  search,
  paper = false,
  className,
  children,
}: {
  title: ReactNode;
  actions?: ReactNode;
  /** A search over the menu, between its title and its links (Settings'): in the drawer too. */
  search?: ReactNode;
  /** The redesign's menu column (Settings'): on the canvas, not a panel; a serif title, group labels in the accent. */
  paper?: boolean;
  /** The pane's own (not the drawer's). */
  className?: string;
  children: ReactNode;
}) {
  const menu = useContext(SectionMenuContext);
  // The drawer closes as this pane shows beside the page (the shell's 48rem, a container query: watched as it renders),
  // whenever it mounts (a page of its own, streamed in).
  const close = menu?.close;
  const watch = useCallback(
    (aside: HTMLElement | null) => {
      if (!aside || !close) return;
      const shown = new ResizeObserver(([entry]) => entry && entry.contentRect.width > 0 && close());
      shown.observe(aside);
      return () => shown.disconnect();
    },
    [close],
  );
  const current = activeView(usePathname(), useSearchParams().toString(), linkHrefs(children));
  const content = (close?: ReactNode) => (
    <SectionCurrentContext value={current}>
      <SectionPaperContext value={paper}>
        {paper ? (
          <div className="flex shrink-0 items-center gap-1 pr-1 pb-3 pl-2.5">
            <h2 className="min-w-0 flex-1 truncate font-serif text-[1.875rem] leading-[1.1] font-normal tracking-[-0.03em]">{title}</h2>
            {actions}
            {close}
          </div>
        ) : (
          <div className="flex h-15 shrink-0 items-center gap-1 border-b pr-2 pl-4.5">
            <h2 className="min-w-0 flex-1 truncate text-[1.0625rem] font-semibold tracking-[-0.01em]">{title}</h2>
            {actions}
            {close}
          </div>
        )}
        {search && <div className="shrink-0 px-1 pb-3.5">{search}</div>}
        <nav aria-label={typeof title === "string" ? title : undefined} className={cn("relative min-h-0 flex-1 overflow-y-auto", paper ? "flex flex-col gap-4.5 px-1 pt-0.5 pb-5" : "p-2.5")}>
          {children}
        </nav>
      </SectionPaperContext>
    </SectionCurrentContext>
  );
  return (
    <>
      <aside
        ref={watch}
        data-slot="section-pane"
        className={cn("hidden w-62 shrink-0 flex-col overflow-hidden @min-[48rem]/app:flex", paper ? "pt-5 pr-3 pb-4 pl-3.5 @min-[80rem]/app:w-66" : "rounded-2xl bg-card ring-1 ring-border", className)}
      >
        {content()}
      </aside>
      {menu && (
        <Sheet open={menu.open} onOpenChange={menu.setOpen}>
          <SheetContent data-pill-buttons side="left" showCloseButton={false} className={cn("w-[19.5rem] gap-0 border-0 p-0", paper ? "bg-background pt-5 pr-3 pb-4 pl-3.5" : "bg-card")} onClick={(event) => !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) && (event.target as HTMLElement).closest("a") && menu.setOpen(false)}>
            <SheetTitle className="sr-only">{title}</SheetTitle>
            {content(
              <SheetClose aria-label="Close the menu" className="grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
                <XIcon aria-hidden className="size-4.5" />
              </SheetClose>,
            )}
          </SheetContent>
        </Sheet>
      )}
    </>
  );
}

/** The open link's href in a section pane (SectionPane works it out for its links). */
const SectionCurrentContext = createContext<string | undefined>(undefined);
/** Whether a section pane is in the redesign's look (`paper`), for its groups and links. */
const SectionPaperContext = createContext(false);

/** The hrefs of the links in a section pane's tree (SectionLinks, in SectionGroups or not). */
function linkHrefs(node: ReactNode): string[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement<{ href?: unknown; children?: ReactNode }>(child)) return [];
    return typeof child.props.href === "string" ? [child.props.href] : linkHrefs(child.props.children);
  });
}

/**
 * A group of a section pane's links, under a quiet sentence-case label (in a `paper` pane, small capitals in the accent);
 * `action` at its right (a + to add a board).
 */
export function SectionGroup({ label, action, children }: { label?: ReactNode; action?: ReactNode; children: ReactNode }) {
  const paper = useContext(SectionPaperContext);
  return (
    <div role="group" aria-label={typeof label === "string" ? label : undefined} className={cn("flex flex-col gap-0.5", !paper && "not-first:mt-3")}>
      {label && (
        <div className={cn("flex items-center justify-between px-2.5", paper ? "pb-1 accent-label" : "h-7 text-xs font-medium text-muted-foreground")}>
          {label}
          {action}
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * A section pane's link: its icon (or a coloured `dot`), its title and a count. The open one is a neutral fill (green
 * is for the page's one main action). Open as its section pane works out, or as `active` says; `currentIs` "true" where
 * the page is something open beside it (the Inbox's view, a conversation open in it).
 */
export function SectionLink({
  href,
  icon,
  dot,
  count,
  active,
  currentIs = "page",
  children,
}: {
  href: string;
  icon?: ReactNode;
  dot?: string;
  count?: ReactNode;
  active?: boolean;
  currentIs?: "page" | "true";
  children: ReactNode;
}) {
  const current = useContext(SectionCurrentContext);
  const paper = useContext(SectionPaperContext);
  const open = active ?? current === href;
  return (
    <Link
      href={href}
      aria-current={open ? currentIs : undefined}
      className={cn(
        "flex min-w-0 items-center gap-2.5 px-2.5 font-medium transition-colors [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground",
        paper
          ? // The open one is the page's own white, lifted off the canvas.
            "rounded-xl py-[0.4375rem] text-[0.875rem] leading-[1.5] text-muted-foreground hover:bg-foreground/[0.045] hover:text-foreground [&[aria-current]]:bg-card [&[aria-current]]:font-semibold [&[aria-current]]:text-foreground [&[aria-current]]:shadow-lift [&[aria-current]>svg]:text-primary"
          : "h-8.5 rounded-lg text-sm hover:bg-muted [&[aria-current]]:bg-accent [&[aria-current]>svg]:text-foreground",
      )}
    >
      {icon}
      {dot && <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: dot }} />}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {/* A space for its name ("Planned 4"); a flex row drops it from the layout. */}
      {count != null && " "}
      {count != null && <span className="text-xs text-muted-foreground tabular-nums">{count}</span>}
    </Link>
  );
}
