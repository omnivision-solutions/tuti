"use client";

import { use, useEffect } from "react";

import { WIDGET_FRAME_NAME, WIDGET_PANEL_NAME, WIDGET_RESIZED_MESSAGE, WIDGET_WIDE_MESSAGE, widgetShowsOneItem } from "@/lib/widget-messages";

type Panel = Pick<Window, "addEventListener" | "removeEventListener"> & { parent: Pick<Window, "postMessage"> };

/**
 * The latest word the page sent the loader (wide or not) and how many it has sent: one still waiting for a move
 * (announceWide) is dropped once a newer one is said, from a click too (announceWideEarly).
 */
const said = { wide: false, count: 0 };
function tell(window: Panel, wide: boolean) {
  said.wide = wide;
  window.parent.postMessage({ type: WIDGET_WIDE_MESSAGE, wide }, "*");
}

/**
 * Tells the loader the panel's page shows one item, so it widens the floating panel, and that it's gone once it is: the
 * page going away, or the item (unmounted). A page the browser kept (back/forward) says so again as it's shown. Returns the cleanup.
 */
export function announceWide(window: Panel & { document?: Pick<Document, "activeViewTransition"> }) {
  // Once the move to the item or away from it has finished animating (WidgetScreen): the panel changing size cuts it short.
  // The page unloading (pagehide) says so at once: a transition's end may never come. Only the latest word is sent: one
  // still waiting for a move when a newer one is said (wide, then the page gone) never comes after it.
  const say = (wide: boolean, now = false) => {
    const count = ++said.count;
    const post = () => count === said.count && tell(window, wide);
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

/** The panel changing size, until the loader says it's done; null when it isn't. */
let resizing: Promise<void> | null = null;

/** The panel's size changing, until the loader says it has its new one (or 500ms at most: a browser's copy of an older loader, kept an hour, never says). */
function resized(window: Panel) {
  const promise = new Promise<void>((resolve) => {
    const done = () => {
      window.removeEventListener("message", heard);
      clearTimeout(timer);
      if (resizing === promise) resizing = null;
      resolve();
    };
    const heard = (event: Event) => {
      const { source, data } = event as MessageEvent<{ type?: unknown } | null>;
      if (source === window.parent && data?.type === WIDGET_RESIZED_MESSAGE) done();
    };
    window.addEventListener("message", heard);
    const timer = setTimeout(done, 500);
  });
  return promise;
}

/**
 * On the floating panel's page: a link clicked in it (or the browser's Back or Forward) to a screen that's wide where the
 * last word was narrow, or the other way round (widgetShowsOneItem, the page's own rule), tells the loader at once, so the
 * panel changes size while the screen loads, not after it (announceWide says so again once it's there). Not a link
 * opened elsewhere (a new tab, a modifier held), nor another page. Returns the cleanup.
 */
export function announceWideEarly(window: Panel & { location: Pick<Location, "href" | "origin" | "pathname"> }) {
  const toward = (to: URL) => {
    if (to.origin !== window.location.origin || to.pathname !== window.location.pathname) return;
    const wide = widgetShowsOneItem(to.searchParams.get("tab"), to.searchParams.get("article"), to.searchParams.get("entry"));
    if (wide === said.wide) return;
    said.count++;
    tell(window, wide);
    resizing = resized(window);
  };
  const click = (event: Event) => {
    const { button, metaKey, ctrlKey, shiftKey, altKey, target } = event as MouseEvent;
    if (button !== 0 || metaKey || ctrlKey || shiftKey || altKey) return;
    const link = (target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null | undefined;
    if (!link || typeof link.href !== "string" || (link.target !== "" && link.target !== "_self") || link.hasAttribute("download")) return;
    toward(new URL(link.href));
  };
  const moved = () => toward(new URL(window.location.href));
  window.addEventListener("click", click, true);
  window.addEventListener("popstate", moved);
  return () => {
    window.removeEventListener("click", click, true);
    window.removeEventListener("popstate", moved);
  };
}

/**
 * On every screen of the panel's page. In the floating panel (a sidebar's too), it changes size as the link to a screen
 * is clicked (announceWideEarly), and the screen arriving meanwhile waits (suspended, the one before still shown) until it
 * has its size: the panel changing size skips a view transition that's running, so the screen's move would be lost.
 */
export function WidgetResizing() {
  useEffect(() => (WIDGET_FRAME_NAME.exec(window.name)?.[1] === WIDGET_PANEL_NAME ? announceWideEarly(window) : undefined), []);
  if (resizing) use(resizing);
  return null;
}
