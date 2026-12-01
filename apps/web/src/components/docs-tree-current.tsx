"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * In the portal's docs tree (every collection open, so it runs long): its current page scrolled into view in the
 * tree's own scroll (the sidebar's column, the phone menu), never the window's. A hidden copy has no box: no scroll.
 * Again on each page (an API operation's too, whose current row is the reference's own tree).
 */
export function DocsTreeCurrentInView() {
  const ref = useRef<HTMLSpanElement>(null);
  const path = usePathname();
  useEffect(() => {
    const link = ref.current?.closest("nav")?.querySelector('[aria-current="page"]');
    if (!link || link.getClientRects().length === 0) {
      return;
    }
    let box = link.parentElement;
    while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) {
      box = box.parentElement;
    }
    if (!box) {
      return;
    }
    const row = link.getBoundingClientRect();
    const view = box.getBoundingClientRect();
    if (row.bottom > view.bottom) {
      box.scrollTop += row.bottom - view.bottom;
    } else if (row.top < view.top) {
      box.scrollTop -= view.top - row.top;
    }
  }, [path]);
  return <span ref={ref} hidden />;
}
