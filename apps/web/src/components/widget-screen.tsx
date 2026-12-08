"use client";

import { type ReactNode, useLayoutEffect, ViewTransition } from "react";
import { flushSync } from "react-dom";

/**
 * The panel's view last on screen: which (`screen`), its tab, and how deep it is (a list 0, a collection or a search 1, an
 * item 2, which has no tab bar).
 */
let shown: { screen: string; tab: string; depth: number } | null = null;

/**
 * One view in the panel, keyed by the page, animating as it comes (globals.css): another tab's from the tab bar (from a
 * view with the bar, not an item's), or one as deep, a crossfade; deeper than the one before, into it (rising); shallower,
 * back (dropping a little). The one before fades out.
 * Worked out from the views, not from what was clicked, so the browser's Back and Forward, and links that aren't
 * prefetched (whose views come in a later update), move the same way. Nothing for a refresh of the same view.
 */
export function WidgetScreen({ screen, tab, depth, children }: { screen: string; tab: string; depth: number; children: ReactNode }) {
  const move =
    !shown || shown.screen === screen
      ? "none"
      : depth === shown.depth || (tab !== shown.tab && depth === 0 && shown.depth < 2)
        ? "widget-tab"
        : depth > shown.depth
          ? "widget-forward"
          : "widget-back";
  useLayoutEffect(() => {
    shown = { screen, tab, depth };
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
