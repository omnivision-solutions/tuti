"use client";

import { type ReactNode, useLayoutEffect, ViewTransition } from "react";
import { flushSync } from "react-dom";

/**
 * The panel's view last on screen: which (`screen`), its tab, how deep it is (a list 0, a collection, a search or a new
 * message 1, an item 2) and whether it has the tab bar (an item and a new message don't).
 */
let shown: { screen: string; tab: string; depth: number; tabBar: boolean } | null = null;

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
  useLayoutEffect(() => {
    shown = { screen, tab, depth, tabBar };
  });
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
