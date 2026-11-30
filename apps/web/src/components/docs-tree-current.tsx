"use client";

import { useEffect, useRef } from "react";

/**
 * In the portal's docs tree (every collection open, so it runs long): its current page scrolled into view in the
 * tree's own scroll (the sidebar's column, the phone menu). A hidden copy (the other of the two) has no box: no scroll.
 */
export function DocsTreeCurrentInView({ current }: { current: string | null }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    ref.current?.closest("nav")?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [current]);
  return <span ref={ref} hidden />;
}
