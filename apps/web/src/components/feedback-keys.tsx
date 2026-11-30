"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

import { feedbackStep, sameFeedbackList } from "@/lib/feedback-steps";
import { restoredPlace } from "@/components/pane";
import { pageShortcut } from "@/lib/shortcut-keys";

/**
 * On a full load, the last key pressed before the page's scripts run (a slow machine): FeedbackKeys takes it once it
 * listens, as if pressed then, so a J, K or Esc isn't lost. Only the last: a second press, as nothing happened,
 * doesn't step twice, and one moved on from (typing after it, a click or tap, a scroll of the wheel) isn't taken.
 */
const EARLY_KEY = `(function(){var e;function k(v){e=v}function c(){e=undefined}addEventListener("keydown",k,true);addEventListener("pointerdown",c,true);addEventListener("wheel",c,{capture:true,passive:true});window.tutiFeedbackKey=function(){removeEventListener("keydown",k,true);removeEventListener("pointerdown",c,true);removeEventListener("wheel",c,true);return e}})()`;

/**
 * Feedback's keys: J and K open the next and the previous post of the list in its pane (J the first, with
 * none open), Esc closes the pane. Not while typing, nor with a dialog, menu or list of choices open; a
 * select of the pane's, focused after a pick, doesn't keep them (`data-feedback-pane`).
 * `order`: the list's post numbers; `base`: the list's address with none open. On a phone, the pane is brought
 * into view as a post opens, and the list back to where it was as the pane closes.
 */
export function FeedbackKeys({ order, open, base }: { order: number[]; open: number | null; base: string }) {
  const router = useRouter();
  // The list as it was while the open post was in it: triaged (a new status, say), it leaves the list, and
  // J and K go on from where it stood. Only for that list (more of it loaded too): filtered otherwise, J opens the first.
  const known = useRef({ base, order });
  useEffect(() => {
    if (open === null || order.includes(open)) {
      known.current = { base, order };
    }
  }, [base, order, open]);

  // On a phone the pane takes the list's place, where the list was scrolled to: it's brought into view, from its
  // top; closed, the list goes back to where it was. Kept as a post is opened (a click on the list, or J), before
  // the pane hides the list (and the browser moves the page up). (Where the list is beside the pane, in a window
  // under 64rem, the window doesn't scroll: both are no-ops there, and the list's pane keeps its own place.)
  const listScroll = useRef<number | null>(null);
  useEffect(() => {
    const phone = window.matchMedia("(max-width: 63.99rem)").matches;
    if (open !== null) {
      if (phone) {
        document.querySelector("[data-feedback-pane]")?.scrollIntoView({ block: "start" });
      }
      return;
    }
    if (phone && listScroll.current !== null) {
      window.scrollTo(0, listScroll.current);
    }
    // Opened from the list (a click), or again by Forward.
    const keep = () => {
      listScroll.current = window.scrollY;
    };
    window.addEventListener("click", keep, true);
    window.addEventListener("popstate", keep);
    return () => {
      window.removeEventListener("click", keep, true);
      window.removeEventListener("popstate", keep);
    };
  }, [open]);

  useEffect(() => {
    const href = (number: number | null) => (number === null ? base : `${base}${base.includes("?") ? "&" : "?"}post=${number}`);
    const step = (by: 1 | -1) => feedbackStep(order, sameFeedbackList(known.current.base, base) ? known.current.order : order, open, by);
    const onKey = (event: KeyboardEvent) => {
      if (!pageShortcut(event, { closedChoicesIn: "[data-feedback-pane]" })) {
        return;
      }
      // J and K are the list's, also with nowhere to go (the last post, the first): a pane select that has focus
      // would otherwise pick an option by them (June, a teammate's name), and save it.
      if (event.key === "j" || event.key === "k") {
        event.preventDefault();
        event.stopPropagation();
      }
      const to = event.key === "j" ? step(1) : event.key === "k" ? step(-1) : event.key === "Escape" && open !== null ? href(null) : null;
      if (to === null) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (open === null) {
        listScroll.current = window.scrollY;
      }
      router.replace(typeof to === "number" ? href(to) : to, { scroll: false });
    };
    // Caught first: before a focused select's own keys.
    window.addEventListener("keydown", onKey, true);
    // A key pressed before the page hydrated, once (the same checks: not one typed into the search, say).
    const early = window as { tutiFeedbackKey?: () => KeyboardEvent | undefined };
    const pressed = early.tutiFeedbackKey?.();
    delete early.tutiFeedbackKey;
    if (pressed) onKey(pressed);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [router, order, open, base]);
  return <script dangerouslySetInnerHTML={{ __html: EARLY_KEY }} />;
}

/**
 * The list back at its top (its pane body, or the window where that scrolls it) as the list itself changes (a view, a status, a board, a search, the sort), which
 * keeps the page and so the pane's scroll: not as a post opens or closes beside it (`list` leaves out `post`), nor as
 * more of it loads (nor `page`), nor where Back or Forward put it back (`restoredPlace`). Put first in its PaneBody.
 */
export function ListScrollReset({ list }: { list: string }) {
  const marker = useRef<HTMLSpanElement>(null);
  const shown = useRef(list);
  useEffect(() => {
    if (shown.current !== list) {
      shown.current = list;
      // Not where PaneBody has just put the list back where it was on this address (Back or Forward to a place it
      // saved); Back with none saved (after a reload) starts at the top too. A passive effect: after PaneBody's.
      const body = marker.current?.parentElement;
      if (!body || restoredPlace(body)) return;
      // What scrolls the list: its pane body where the pane is the window's height, else (under 48rem of the shell,
      // its header stuck to the top) the window.
      if (body.scrollHeight > body.clientHeight) body.scrollTo({ top: 0 });
      else window.scrollTo({ top: 0 });
    }
  }, [list]);
  return <span ref={marker} hidden />;
}
