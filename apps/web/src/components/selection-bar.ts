"use client";

import { type RefObject, useEffect } from "react";

import { focusClearOfFade, showMore, wheelSideways } from "@tuti/ui/scrolling-row";

/**
 * A selection bar's actions in one row (Feedback's, the Inbox's): which ends have more past them, for the fade there (as
 * it's shown, scrolled, resized). A mouse's wheel scrolls them sideways, and a button tabbed to under the fade comes
 * clear of it, as the tabs'. `showing`: re-attached as the bar comes and goes.
 */
export function useFadingRow(ref: RefObject<HTMLElement | null>, showing: unknown) {
  useEffect(() => {
    const row = ref.current;
    if (!row) return;
    const update = () => showMore(row);
    const wheel = wheelSideways(row);
    const observer = new ResizeObserver(update);
    observer.observe(row);
    row.addEventListener("scroll", update, { passive: true });
    row.addEventListener("wheel", wheel, { passive: false });
    row.addEventListener("focusin", focusClearOfFade);
    return () => {
      observer.disconnect();
      row.removeEventListener("scroll", update);
      row.removeEventListener("wheel", wheel);
      row.removeEventListener("focusin", focusClearOfFade);
    };
  }, [ref, showing]);
}

/**
 * Toasts appear top-center, where a selection bar is: while it shows, they go below its pane's header (`header`), off
 * its actions (globals.css). The header's bottom edge, kept as the page or its pane scrolls and the header resizes.
 */
export function useToastsBelow(header: RefObject<HTMLElement | null>, showing: boolean) {
  useEffect(() => {
    const element = header.current;
    if (!showing || !element) return;
    const root = document.documentElement;
    const place = () => root.style.setProperty("--pane-header-bottom", `${element.getBoundingClientRect().bottom}px`);
    place();
    root.dataset.selectionBar = "";
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener("scroll", place, { passive: true, capture: true });
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", place, { capture: true });
      window.removeEventListener("resize", place);
      delete root.dataset.selectionBar;
      root.style.removeProperty("--pane-header-bottom");
    };
  }, [header, showing]);
}
