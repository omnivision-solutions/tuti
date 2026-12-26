"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";

import { COMMAND_MENU_NAVIGATE } from "@/lib/command-menu-event";
import type { View } from "@/components/inbox/inbox-panes";
import { INBOX_REFRESH_COOKIE } from "@/lib/inbox-details";
import { feedbackStep } from "@/lib/feedback-steps";
import { pageShortcut } from "@/lib/shortcut-keys";

/** Where the list was scrolled to, per project and view: each conversation's page renders it anew. */
const places = new Map<string, number>();
/** The list (its conversations' numbers) as it was when the open one opened, and which (`place`). */
let known = { place: "", order: [] as number[] };
/** A list's row links, and their conversations' numbers. */
const rowLinks = (list: HTMLElement | null) => [...(list?.querySelectorAll<HTMLAnchorElement>("a[data-row-link]") ?? [])];
const rowNumbers = (list: HTMLElement | null) => rowLinks(list).map((link) => Number(link.dataset.rowLink));

/** Whether the list opened the conversation (a click or a key): its row has focus again once it's there. */
let opening = false;

/** The list's conversations' numbers as it last rendered (opening, or refreshed). */
let rows: number[] = [];
/** Navigations the team member started (a link, J or K, Back): one after an action started is theirs, not its move. */
let picks = 0;
/** The page a navigation from here opens (a click waits for a save in flight), till a conversation or a list has come. */
let heading: string | null = null;
/** The page they're on, or on their way to. */
export const pageAhead = () => heading ?? window.location.pathname;
/**
 * The open conversation acted on, the list as it was as the action started, `picks` then, and its refresh's time
 * (refreshAfterAction): the list's render of that refresh checks.
 */
let acted: { number: number; from: number[]; picks: number; after: number } | null = null;
/** The latest refresh an action asked for (refreshAfterAction). */
let lastRefresh = 0;

/**
 * The page refreshed after one of the Inbox's actions saved (through tRPC), numbered by time in a cookie its page renders
 * back to the list: tRPC calls run side by side, unlike server actions, so a refresh asked for before this one (opening a
 * conversation marks it read) can land after the action, with the list as it was before it.
 */
export function refreshAfterAction(router: { refresh: () => void }) {
  lastRefresh = Math.max(Date.now(), lastRefresh + 1);
  document.cookie = `${INBOX_REFRESH_COOKIE}=${lastRefresh}; path=/; samesite=lax`;
  router.refresh();
}
/**
 * The list on the page's: opens the next one once the open one (`number`) has left it (see actOn), or, `done` with, before
 * the list says so; whether it did.
 */
let moveOn: ((number: number, from: number[], done?: Done) => boolean) | null = null;

/** Done with by Close or Snooze. */
type Done = "closed" | "snoozed";
/** The views one stays in, or comes into, once it's `done` with (viewWhere): only the list after it says whether it's gone. */
const KEPT_IN: Record<Done, View[]> = { closed: ["closed", "spam"], snoozed: ["closed", "spam", "snoozed", "ai"] };

/** Close or Snooze being saved, then the one it opened being on its way: till that's on the page (or somewhere they went instead is). */
let moving = Promise.resolve();
let landed = () => {};
/** At most this long: a save or a page that never answers mustn't stop the live refresh, in the whole project. */
const HOLD_MS = 5_000;
/** Holds refreshes (refreshOnceStill) till `landed`, or HOLD_MS; one held before it is let go. */
function hold() {
  landed();
  moving = new Promise((resolve) => {
    landed = resolve;
    setTimeout(resolve, HOLD_MS);
  });
}
let refreshing = false;
/**
 * The page refreshed once the Inbox isn't moving on, however many ask meanwhile: a refresh asked for before would hold the
 * next one back till it's answered too (Next shows the two together), or be dropped for it.
 */
export async function refreshOnceStill(router: { refresh: () => void }) {
  if (refreshing) {
    return;
  }
  refreshing = true;
  for (let last; last !== moving; ) {
    last = moving;
    await last;
  }
  refreshing = false;
  router.refresh();
}

/**
 * Called as the team member's own action on the open conversation (`number`) starts (Close, Assign, Send and close, …);
 * the function it returns, once it's done. Moved out of the view by it, the next one down from where it stood in the list
 * as it was opens (the first, with none below it), or none with none left. Already out of it (answered with Send, which
 * keeps it open), only an action `done` with it (Close, Snooze, Mark as spam, Send and close) moves on, from where it
 * stood as it opened, once the list after it shows it gone: not one that keeps it open (Assign) or brings it back (Mark
 * as open). Not for a change someone else made, which
 * the live refresh shows: jumping away while they read or type would be wrong. Nor once they've gone somewhere
 * themselves while it saved (another row, a tab, J or K): that's where they go.
 *
 * Next resolves an action before it applies the refreshed page its response carries, so the list's next render after
 * the action is its refresh: it's checked then, and only then. Already gone from the list as last rendered (a live
 * refresh, read after the action was saved, got there first), it moves on right away; still in it then (one read
 * before), the next render decides.
 */
export function actOn(number: number, done = false) {
  const gone = done && !rows.includes(number) && known.order.includes(number);
  const from = gone ? known.order : rows;
  const at = picks;
  return () => {
    // Not in the list as the action started (opened from who they are): it hasn't left it.
    if (!from.includes(number) || picks !== at) {
      return;
    }
    if (gone || rows.includes(number)) {
      acted = { number, from, picks: at, after: lastRefresh };
    } else {
      moveOn?.(number, from);
    }
  };
}

/**
 * Called as Close or Snooze (`done`) starts; the function it returns, once it's answered. `saved`, the next one opens at
 * once, not after a refresh has shown this one gone from the list (a round trip more). Whether it did: not where it may stay
 * in the list (a search, KEPT_IN), nor after the last one shown with more to load, nor once they've gone somewhere
 * themselves; then the caller refreshes, and actOn's decides.
 */
export function opensNext(number: number, done: Done) {
  const from = rows.includes(number) ? rows : known.order;
  const at = picks;
  hold();
  // Or the page they open themselves meanwhile, as it comes (the effect that calls `landed`).
  const answered = landed;
  return (saved: boolean) => {
    const opens = saved && picks === at && from.includes(number) && !!moveOn?.(number, from, done);
    answered();
    return opens;
  };
}

/**
 * The Inbox's list, beside the conversation (`open`, the one open): `j` and `k` open the next and the previous
 * conversation in its rows (`data-row-link`, each its number), `j` the first with none open; from where the open one
 * stood in the list as it opened, however it's moved since (answered, to the top; closed, out of it), as Feedback's
 * pane does. Not while typing, nor with a dialog or menu open;
 * a select of the conversation's, focused after a pick, doesn't keep them. Where it scrolls on its own, it stays where
 * it was in the project's view (`place`) as another conversation opens, the open one in sight.
 */
export function ListKeys({
  place,
  view,
  more,
  open,
  none,
  className,
  children,
  "aria-label": label,
  refreshed = 0,
}: {
  place: string;
  /** Null for a search's results. */
  view: View | null;
  /** It has more than it shows ("Load more"). */
  more: boolean;
  /** The latest action's refresh this render has (INBOX_REFRESH_COOKIE, as the page read it). */
  refreshed?: number;
  open: number | null;
  /** The view's address with none open: where its numbers show. */
  none: string;
  className?: string;
  children: ReactNode;
  "aria-label": string;
}) {
  const ref = useRef<HTMLElement>(null);
  const router = useRouter();

  useLayoutEffect(() => {
    const list = ref.current!;
    list.scrollTop = places.get(place) ?? 0;
    const current = list.querySelector<HTMLAnchorElement>('a[data-row-link][aria-current="page"]');
    current?.scrollIntoView({ block: "nearest" });
    if (opening) {
      // Its row; none open (none left in the view), the view's link in the section pane. Where that's hidden (a phone, a conversation
      // open), the conversation's title: the button that had focus went away with the page it was on.
      const to = current ?? document.querySelector<HTMLElement>('[data-slot="section-pane"] [aria-current="page"]');
      // None open on a phone: the list's own heading.
      const title = document.querySelector<HTMLElement>("[data-inbox-conversation] h1, .inbox-list-body h1");
      // Shown (laid out at all): getClientRects, as checkVisibility isn't in Safari before 17.4.
      if (to && to.getClientRects().length > 0) {
        to.focus({ preventScroll: true });
      } else if (title) {
        title.tabIndex = -1;
        title.focus();
      }
      opening = false;
    }
    const keep = () => places.set(place, list.scrollTop);
    // A plain click on another row, which opens it here (not one opening a new tab, nor the open row again).
    const click = (event: MouseEvent) => {
      // Any link in a row (its name's, or its age's): the row's own link is the one focused once it's open.
      const link = (event.target as Element).closest("a");
      const row = link?.closest("li")?.querySelector<HTMLAnchorElement>("a[data-row-link]") ?? null;
      // The age's link is hidden from screen readers: the row's own has focus instead, the open row's too.
      if (row && link !== row) row.focus({ preventScroll: true });
      opening =
        row !== null &&
        !event.defaultPrevented &&
        event.button === 0 &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey &&
        row.getAttribute("aria-current") !== "page";
    };
    list.addEventListener("scroll", keep);
    list.addEventListener("click", click);
    return () => {
      list.removeEventListener("scroll", keep);
      list.removeEventListener("click", click);
    };
  }, [place]);

  // Somewhere they go themselves (any link, ⌘K's menu, Back or Forward): an action still saving doesn't move them on after it.
  // ⌘K's: Next drops a held action's refresh once its navigation starts, so the action's own render never checks; it's
  // for a live refresh rendering the list before that navigation lands, which no journey can time. The reset as the
  // list mounts (below) covers the way back.
  useEffect(() => {
    const picked = (event: Event) => {
      // A link opening here: not one to a new tab or window (a modifier, target=_blank), nor a download, where they stay.
      const link = event instanceof MouseEvent ? (event.target as Element).closest?.<HTMLAnchorElement>("a[href]") : null;
      const here = link && !link.hasAttribute("download") && (!link.target || link.target === "_self");
      if (event.type === "popstate" || event.type === COMMAND_MENU_NAVIGATE || (here && event instanceof MouseEvent && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey)) {
        picks++;
        // Back or Forward: the address is that page's already.
        heading = here ? link.pathname : event instanceof CustomEvent ? new URL(String(event.detail), window.location.origin).pathname : null;
      }
    };
    document.addEventListener("click", picked, true);
    window.addEventListener("popstate", picked);
    window.addEventListener(COMMAND_MENU_NAVIGATE, picked);
    return () => {
      document.removeEventListener("click", picked, true);
      window.removeEventListener("popstate", picked);
      window.removeEventListener(COMMAND_MENU_NAVIGATE, picked);
    };
  }, []);

  // The list as it was when this one opened: answered (moved up, or out of the view), J and K go on from where it stood.
  useEffect(() => {
    known = { place, order: rowNumbers(ref.current) };
    heading = null;
  }, [place, open]);

  // A list that's just come (another page): an action that finished as the last one went (the team moved on
  // meanwhile, some way `picks` doesn't count) isn't this one's to act on. Not the same list with no `more` to load now:
  // that's what the action's own refresh can bring.
  useEffect(() => {
    acted = null;
  }, [open, none]);

  useEffect(() => {
    const go = (number: number, from: number[], done?: Done) => {
      const leaves = !!done && !!view && !KEPT_IN[done].includes(view);
      const now = rowNumbers(ref.current).filter((row) => !leaves || row !== number);
      const below = feedbackStep(now, from, number, 1);
      if (number !== open || now.includes(number) || (done && (!leaves || (below === null && more)))) {
        return false;
      }
      const to = below ?? now[0];
      const link = rowLinks(ref.current).find((link) => Number(link.dataset.rowLink) === to);
      opening = true;
      heading = new URL(link?.href ?? none, window.location.origin).pathname;
      // Moved on: nothing else of this action's does.
      picks++;
      hold();
      router.replace(link?.href ?? none, { scroll: false });
      return true;
    };
    moveOn = go;
    return () => {
      if (moveOn === go) {
        moveOn = null;
      }
    };
  }, [router, open, none, view, more]);

  // Another conversation or list has come, or a page without one: not a refresh of this one, asked for before.
  useEffect(() => () => landed(), [open, none]);

  // Each render (each refresh of the list): the open one acted on, gone from it, moves on (see actOn).
  useEffect(() => {
    rows = rowNumbers(ref.current);
    const checking = acted;
    // A render from before the action's refresh (asked for earlier, still on its way): its answer is still to come.
    if (checking && refreshed < checking.after) {
      return;
    }
    acted = null;
    if (checking && checking.picks === picks && !rows.includes(checking.number)) {
      moveOn?.(checking.number, checking.from);
    }
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.key !== "j" && event.key !== "k") || !pageShortcut(event, { closedChoicesIn: "[data-inbox-conversation]" })) {
        return;
      }
      // The list's, also with nowhere to go: a select that has focus would otherwise pick an option by them.
      event.preventDefault();
      event.stopPropagation();
      const now = rowNumbers(ref.current);
      // Stepped through the list as it was (the open one left out of it as it is now, wherever it's moved), past its end
      // to rows that came in since.
      const before = known.place === place ? known.order : now;
      const to = feedbackStep(
        now.filter((number) => number !== open),
        before,
        open,
        event.key === "j" ? 1 : -1,
      );
      const link = rowLinks(ref.current).find((link) => Number(link.dataset.rowLink) === to);
      if (link) {
        picks++;
        heading = link.pathname;
        opening = true;
        router.replace(link.href, { scroll: false });
      }
    };
    // Caught first: before a focused select's own keys.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [router, place, open]);

  return (
    <section ref={ref} aria-label={label} className={className}>
      {children}
    </section>
  );
}
