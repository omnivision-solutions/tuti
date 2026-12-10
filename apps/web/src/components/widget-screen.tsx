"use client";

import { type ReactNode, useLayoutEffect, useSyncExternalStore, ViewTransition } from "react";
import { flushSync } from "react-dom";

/**
 * The panel's view last on screen: which (`screen`), its tab, how deep it is (a list 0, a collection, a search or a new
 * message 1, an item 2) and whether it has the tab bar (an item and a new message don't).
 */
let shown: { screen: string; tab: string; depth: number; tabBar: boolean } | null = null;
const arrivals = new Set<() => void>();
const onArrival = (listener: () => void) => (arrivals.add(listener), () => void arrivals.delete(listener));

/**
 * One view in the panel, keyed by the page, animating as it comes (globals.css): another tab's from the tab bar (from a
 * view with the bar: leaving one without it is Back), or one as deep, a crossfade; deeper than the one before, into it (rising); shallower,
 * back (dropping a little). The one before fades out. A new message's screen becoming the conversation it started stays put.
 * Worked out from the views, not from what was clicked, so the browser's Back and Forward, and links that aren't
 * prefetched (whose views come in a later update), move the same way. Nothing for a refresh of the same view.
 */
export function WidgetScreen({ screen, tab, depth, tabBar, children }: { screen: string; tab: string; depth: number; tabBar: boolean; children: ReactNode }) {
  const move =
    !shown || shown.screen === screen
      ? "none"
      : // The same place regaining the tab bar (a new message sent, its conversation open in place): only the bar moves.
        tab === shown.tab && depth === shown.depth && tabBar && !shown.tabBar
        ? "widget-stay"
        : depth === shown.depth || (tab !== shown.tab && depth === 0 && shown.tabBar)
        ? "widget-tab"
        : depth > shown.depth
          ? "widget-forward"
          : "widget-back";
  // Its move is for the commit that brings it. React animates a later commit that changes only what's inside (Next
  // following an address the panel set itself, a form's answer) with the last class it was given: rendered again once
  // here, with none.
  useSyncExternalStore(onArrival, () => shown?.screen, () => undefined);
  // As it arrives, not as the same view renders again (a refresh): that would undo the depth a move in the panel's own
  // state recorded (moveScreen).
  useLayoutEffect(() => {
    // For the view before's way out (globals.css): in the commit, before the move's animations start.
    document.documentElement.dataset.widgetMove = move;
    shown = { screen, tab, depth, tabBar };
    arrivals.forEach((listener) => listener());
    // Not its move: that turns to none as it's rendered again for having arrived, in this same commit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, tab, depth, tabBar]);
  return (
    <ViewTransition enter={move} exit="widget-leave" update={move} default="none">
      {children}
    </ViewTransition>
  );
}

/**
 * A move to another screen the panel makes in its own state (Messages' conversation, Feedback's new post), animated as
 * its views are: what scrolls is the screen, `forward` into one, `back` out. Without view transitions in the browser,
 * just the move.
 */
export function moveScreen(direction: "forward" | "back", move: () => void) {
  // As deep as it went, for the next view's move: the address (which WidgetScreen reads) didn't change.
  if (shown) {
    shown = { ...shown, depth: Math.max(0, shown.depth + (direction === "forward" ? 1 : -1)) };
  }
  const screen = document.querySelector<HTMLElement>("[data-widget-scroll]");
  if (!screen || !document.startViewTransition || document.activeViewTransition) {
    move();
    return;
  }
  screen.style.viewTransitionName = "widget-screen";
  screen.style.viewTransitionClass = `widget-${direction}`;
  document.startViewTransition(() => flushSync(move)).finished.finally(() => {
    screen.style.viewTransitionName = "";
    screen.style.viewTransitionClass = "";
  });
}
