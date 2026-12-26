"use client";

import { cn } from "cn";
import { ChevronLeftIcon, ChevronRightIcon, PanelLeftIcon, XIcon } from "lucide-react";
import Link from "@/components/link";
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
 * the serif on one line, and under it, where the page doesn't already say it, a line on what it decides (`description`); `actions` at the right (its one Save).
 * As the page scrolls it shrinks with it to one row, step by step (`--p`, 0 to 1; `data-compact` at 1): the way back
 * an arrow beside the title, the group and the line folded away (kept for screen readers); back up, it grows again.
 * `column`: where its row sits, the page's column (SettingsPane's, centred). On phones the menu's button comes first, as in `PaneHeader`.
 * `field`: the title as a field, in its place and its size (a workflow's name), the heading then for screen readers; `below`: under the row (that field's error),
 * so the row stays lined up.
 */
export function PaperPaneHeader({
  title,
  eyebrow,
  back,
  description,
  actions,
  column,
  field,
  below,
}: {
  title: ReactNode;
  eyebrow?: ReactNode;
  back?: { href: string; label: ReactNode };
  description?: ReactNode;
  actions?: ReactNode;
  column?: string;
  field?: ReactNode;
  below?: ReactNode;
}) {
  const header = useRef<HTMLElement>(null);
  useShrinkOnScroll(header);
  // What folds away goes from its own height (`--h`, measured as the header starts to shrink) to none.
  const fold = { maxHeight: "calc(var(--h, 100lh) * (1 - var(--p)))", opacity: "calc(1 - 2 * var(--p))" };
  return (
    <header ref={header} data-slot="pane-header" className={cn("group/header shrink-0 border-b [--p:0]", STICKY_PANE_HEADER, "rounded-t-3xl")}>
      <div
        className="px-3 [--pb:0.875rem] [--pt:1rem] @min-[48rem]/app:px-8 @min-[48rem]/app:[--pb:1.25rem] @min-[48rem]/app:[--pt:1.375rem]"
        style={{ paddingTop: "calc(var(--pt) - (var(--pt) - 0.625rem) * var(--p))", paddingBottom: "calc(var(--pb) - (var(--pb) - 0.625rem) * var(--p))" }}
      >
        <div className={cn("flex min-w-0 items-center gap-2 @min-[48rem]/app:gap-5", column)}>
          <MenuButton />
          <div className="relative min-w-0 flex-1">
            {back ? (
              <>
                {/* The way back's row, folding away as it moves beside the title (one link throughout: focus on it stays). */}
                <div aria-hidden style={{ height: "calc(1.5rem * (1 - var(--p)))" }} />
                <Link
                  href={back.href}
                  className="absolute top-0 left-0 flex h-8 max-w-full items-center gap-1 rounded-full text-sm text-muted-foreground transition-colors hover:text-foreground group-data-compact/header:hover:bg-muted"
                  style={{ transform: "translate(calc(-0.4375rem * var(--p)), calc(-0.375rem + 0.5rem * var(--p)))", paddingInline: "calc(0.4375rem * var(--p))" }}
                >
                  <ChevronLeftIcon aria-hidden className="size-4 shrink-0" />
                  {/* Narrowing as it fades: once gone, only the arrow takes a click, not the title it moves beside. */}
                  <span className="truncate group-data-compact/header:sr-only" style={{ opacity: fold.opacity, maxWidth: "calc((1 - 2 * var(--p)) * 30rem)" }}>
                    {back.label}
                  </span>
                </Link>
              </>
            ) : (
              eyebrow && (
                <p data-fold className="overflow-hidden accent-label group-data-compact/header:sr-only" style={{ ...fold, marginBottom: "calc(0.25rem * (1 - var(--p)))" }}>
                  {eyebrow}
                </p>
              )
            )}
            {/* With a field, the heading is for screen readers (the title, not the field's draft) and the field takes its place and look. */}
            {field && <h1 className="sr-only">{title}</h1>}
            {(() => {
              const Title = field ? "div" : "h1";
              return (
                <Title
                  // Over the way back as it moves down beside it: a click on the title is the title's; beside the arrow once shrunk.
                  className={cn("relative font-serif font-normal tracking-[-0.025em]", !field && "truncate")}
                  style={{ fontSize: "calc(1.75rem - 0.5rem * var(--p))", lineHeight: "calc(2.065rem + 0.185rem * var(--p))", marginLeft: back ? "calc(1.75rem * var(--p))" : undefined }}
                >
                  {field ?? title}
                </Title>
              );
            })()}
            {description && (
              <p data-fold className="overflow-hidden text-[0.875rem] text-muted-foreground group-data-compact/header:sr-only" style={{ ...fold, marginTop: "calc(0.25rem * (1 - var(--p)))" }}>
                {description}
              </p>
            )}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
        </div>
        {below && <div className={column}>{below}</div>}
      </div>
    </header>
  );
}

/**
 * Shrinks the header as what scrolls its page leaves the top: its pane's body, Portal settings' column (or, narrower,
 * what holds it and its preview), or the window on phones; not a field or a preview scrolling inside it. Its size
 * follows the scroll (`--p`: from none to as far as it shrinks, over as many pixels), and nothing on the page moves as
 * it does: as much room as the header gives up goes at the top of what scrolls, out of sight above (where the window
 * scrolls, at the top of the pane, above the header in the page). Not left to the browser's scroll anchoring, which
 * Safari doesn't do, and never by scrolling, which would stop a smooth scroll on its way (Page Down, a wheel). Its size
 * a matter of where the page is alone, Back and Forward land where they left, and a page never scrolls itself back.
 */
const PAGE_SCROLLERS = "[data-slot=pane-body], [data-slot=portal-settings]";
// What holds one of them directly (Portal settings' column and preview, narrower): not the pane, which `scrollIntoView` can scroll too.
const PAGE_SCROLLER_HOLDERS = ":scope > [data-slot=pane-body], :scope > [data-slot=portal-settings]";

function useShrinkOnScroll(header: { current: HTMLElement | null }) {
  useLayoutEffect(() => {
    const element = header.current!;
    const pane = element.closest<HTMLElement>("[data-slot=pane]");
    // What scrolled it from its full height, where its room goes (its padding then), and the header's height and how
    // much it can give up.
    let shrinking: { box: HTMLElement; room: HTMLElement; padding: number; full: number; range: number; p: number } | null = null;
    const show = (p: number) => {
      element.style.setProperty("--p", String(p));
      if (p === 1) element.setAttribute("data-compact", "true");
      else element.removeAttribute("data-compact");
    };
    const takeBack = () => {
      if (!shrinking) return;
      shrinking.room.style.paddingTop = shrinking.box.style.overflowAnchor = "";
      shrinking = null;
      // Its own height again: what it takes can change before it next shrinks (a narrower window wrapping the line).
      for (const fold of element.querySelectorAll<HTMLElement>("[data-fold]")) fold.style.removeProperty("--h");
      show(0);
    };
    const follow = (box: HTMLElement) => {
      if (shrinking && shrinking.box !== box) takeBack();
      if (!shrinking) {
        const room = box === document.scrollingElement ? pane : box;
        if (box.scrollTop <= 0 || !room) return;
        // Its scroll anchoring off: it would scroll the page down by the room, putting back the shrink.
        box.style.overflowAnchor = "none";
        for (const fold of element.querySelectorAll<HTMLElement>("[data-fold]")) fold.style.setProperty("--h", `${fold.offsetHeight}px`);
        const padding = parseFloat(getComputedStyle(room).paddingTop);
        const full = element.offsetHeight;
        // Measured shrunk with room to spare: near the bottom, the box growing would otherwise pull the scroll up.
        room.style.paddingTop = `${padding + full}px`;
        show(1);
        shrinking = { box, room, padding, full, range: full - element.offsetHeight, p: -1 };
      }
      const p = Math.min(1, box.scrollTop / Math.max(1, shrinking.range));
      if (p <= 0) return takeBack();
      if (p === shrinking.p) return;
      const { room, padding, full } = shrinking;
      shrinking.p = p;
      room.style.paddingTop = `${padding + full}px`;
      show(p);
      room.style.paddingTop = `${padding + full - element.offsetHeight}px`;
    };
    const onScroll = (event: Event) => {
      const box = event.target instanceof Document ? event.target.scrollingElement : event.target;
      if (!(box instanceof HTMLElement)) return;
      if (box === document.scrollingElement || (pane?.contains(box) && (box.matches(PAGE_SCROLLERS) || box.querySelector(PAGE_SCROLLER_HOLDERS)))) follow(box);
    };
    // The pane resized (the window, the sidebar opened or closed): measured afresh, its lines maybe wrapping differently,
    // where the page is (growing back and shrinking again move nothing). What scrolls can change with it too (Portal
    // settings' column from 61rem): a box that no longer scrolls has no room to give.
    const resized = new ResizeObserver(() => {
      if (!shrinking) return;
      const { box } = shrinking;
      takeBack();
      if (box === document.scrollingElement || /auto|scroll/.test(getComputedStyle(box).overflowY)) follow(box);
    });
    // Its border box: on phones the pane's padding and its header trade height on every step, which changes nothing there.
    if (pane) resized.observe(pane, { box: "border-box" });
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      resized.disconnect();
      // Leaving the page shrunk: the room goes with it.
      takeBack();
    };
  }, [header]);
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
