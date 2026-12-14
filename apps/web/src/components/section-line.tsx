"use client";

import { useLayoutEffect, useRef } from "react";

import { cn } from "@/lib/utils";

/**
 * A line down the left of a list of links (its parent, which is `relative`), and over it the same line in the accent
 * beside the links `shown` spans (indexes among the list's links), a dot at that stretch's end, sliding as it changes.
 * The line runs 3px in; a link's `data-line-x` puts it elsewhere beside that link. Links folded away (a closed
 * `<details>`) are left out: the stretch stops at the last link shown.
 */
export function SectionLine({ shown }: { shown: { from: number; to: number } | null }) {
  const lines = useRef<SVGSVGElement>(null);
  const dot = useRef<HTMLSpanElement>(null);
  // The accent line is dashed so only its stretch shows, the dot riding the line at the stretch's end. Both are lengths
  // along the line, so the dot keeps to the stretch's end as they slide. Placed after every render (the links may have
  // changed) and whenever the list's size changes, which is also when it shows after being hidden (reading mode, a
  // narrower window).
  useLayoutEffect(() => {
    const list = lines.current?.parentElement;
    const place = () => {
      if (!list || !lines.current || !dot.current) return;
      const [track, accent] = lines.current.children as unknown as [SVGPathElement, SVGPathElement];
      // Hidden (nothing to measure): the stretch goes too, so it shows again in place rather than sliding there.
      if (!list.getClientRects().length || !shown) {
        accent.style.display = dot.current.style.display = "none";
        return;
      }
      // Beside each link's text, its padding (py-1) left out: the line bends between links. How far along the line
      // each one starts and ends.
      let d = "";
      let length = 0;
      let last: { x: number; y: number } | undefined;
      const spans = [...list.querySelectorAll<HTMLElement>("a")].map((link) => {
        if (link.closest("details:not([open])")) return undefined;
        const x = Number(link.dataset.lineX ?? 3);
        const top = link.offsetTop + 4;
        const bottom = link.offsetTop + link.offsetHeight - 4;
        if (last) length += Math.hypot(x - last.x, top - last.y);
        d += `${last ? "L" : "M"}${x} ${top}L${x} ${bottom}`;
        last = { x, y: bottom };
        return { start: length, end: (length += bottom - top) };
      });
      track.setAttribute("d", d);
      accent.setAttribute("d", d);
      // Of the links it spans, those that are there: folded away past its end, the stretch stops at the last one shown.
      const there = spans.slice(shown.from, shown.to + 1).filter((span) => span !== undefined);
      const start = there[0]?.start;
      const end = there.at(-1)?.end;
      // None (the list changed under the page, or they're all folded away): nothing until it's worked out again.
      if (start === undefined || end === undefined) {
        accent.style.display = dot.current.style.display = "none";
        return;
      }
      accent.style.strokeDasharray = `${end - start} ${length}`;
      accent.style.strokeDashoffset = `${-start}`;
      dot.current.style.offsetPath = `path("${d}")`;
      dot.current.style.offsetDistance = `${end}px`;
      accent.style.display = dot.current.style.display = "";
    };
    place();
    const observer = new ResizeObserver(place);
    if (list) observer.observe(list);
    return () => observer.disconnect();
  });
  const slide = "motion-safe:duration-200 motion-safe:ease-[cubic-bezier(0.25,0.75,0.2,1)]";
  return (
    <>
      <svg ref={lines} aria-hidden width="20" fill="none" className="pointer-events-none absolute top-0 left-0 h-full">
        <path strokeWidth="1" className="stroke-border" />
        <path strokeWidth="1.5" className={cn("stroke-primary motion-safe:transition-[stroke-dasharray,stroke-dashoffset]", slide)} style={{ display: "none" }} />
      </svg>
      <span ref={dot} aria-hidden data-toc-dot className={cn("absolute top-0 left-0 size-1.5 rounded-full bg-primary motion-safe:transition-[offset-distance]", slide)} style={{ display: "none" }} />
    </>
  );
}
