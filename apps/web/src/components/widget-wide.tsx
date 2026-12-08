"use client";

import { useEffect } from "react";

import { WIDGET_WIDE_MESSAGE } from "@/lib/widget-messages";

/**
 * Tells the loader the panel's page shows one item, so it widens the floating panel, and that it's gone once it is: the
 * page going away, or the item (unmounted). A page the browser kept (back/forward) says so again as it's shown. Returns the cleanup.
 */
export function announceWide(
  window: Pick<Window, "addEventListener" | "removeEventListener"> & { parent: Pick<Window, "postMessage">; document?: Pick<Document, "activeViewTransition"> },
) {
  // Once the move to the item or away from it has finished animating (WidgetScreen): the panel changing size cuts it short.
  // The page unloading (pagehide) says so at once: a transition's end may never come. Only the latest word is sent: one
  // still waiting for a move when a newer one is said (wide, then the page gone) never comes after it.
  let latest = 0;
  const say = (wide: boolean, now = false) => {
    const said = ++latest;
    const post = () => said === latest && window.parent.postMessage({ type: WIDGET_WIDE_MESSAGE, wide }, "*");
    const moving = !now && window.document?.activeViewTransition;
    if (moving) {
      moving.finished.then(post, post);
    } else {
      post();
    }
  };
  const gone = () => say(false, true);
  const back = (event: Event) => (event as PageTransitionEvent).persisted && say(true);
  say(true);
  window.addEventListener("pagehide", gone);
  window.addEventListener("pageshow", back);
  return () => {
    window.removeEventListener("pagehide", gone);
    window.removeEventListener("pageshow", back);
    say(false);
  };
}

/** On the panel's page while it shows one item (an article, an API operation, a changelog entry): the floating panel is wider. */
export function WidgetWide() {
  useEffect(() => announceWide(window), []);
  return null;
}
