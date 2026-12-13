"use client";

import type { Heading } from "@tuti/content";
import { useTranslations } from "next-intl";
import { TableOfContentsIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

/** Where the line runs beside a heading's link: a subheading's steps in under it. */
const lineX = (level: Heading["level"]) => (level === 3 ? 15 : 3);

/**
 * An article's sections beside it, a line down their left that steps in at subheadings. The sections whose headings are
 * on screen are in the accent, that stretch of the line too, sliding as the reader moves on; with none on screen, the one
 * being read: the one just linked to while it's near the top (or in view at the bottom of the page), else the last heading
 * above the top third of the screen (none yet: the first; at the bottom of the page, the last one).
 */
export function OnThisPage({ headings, lang }: { headings: Heading[]; /** What the headings are in (the article's text's language). */ lang?: string }) {
  // The section being read, and the first and last in the accent (indexes into headings).
  const [shown, setShown] = useState<{ current: string; from: number; to: number } | null>(null);
  const t = useTranslations("docs");
  const list = useRef<HTMLUListElement>(null);
  const lines = useRef<SVGSVGElement>(null);
  const dot = useRef<HTMLSpanElement>(null);
  // The line, and over it the same line in the accent: dashed so only its stretch beside the sections in the accent shows, a
  // dot riding the line at that stretch's end. Both are lengths along the line, so the dot keeps to the stretch's end as
  // they slide. Placed again whenever the list's size changes, which is also when it shows after being hidden (reading
  // mode, a narrower window).
  useLayoutEffect(() => {
    const place = () => {
      if (!list.current || !lines.current || !dot.current) return;
      const [track, accent] = lines.current.children as unknown as [SVGPathElement, SVGPathElement];
      // Hidden (nothing to measure): the stretch goes too, so it shows again in place rather than sliding there.
      if (!list.current.getClientRects().length || !shown) {
        accent.style.display = dot.current.style.display = "none";
        return;
      }
      // Beside each link's text, its padding (py-1) left out: the line bends between links. How far along the line
      // each one starts and ends.
      let d = "";
      let length = 0;
      let last: { x: number; y: number } | undefined;
      const spans = [...list.current.querySelectorAll<HTMLElement>("a")].map((link, i) => {
        const x = lineX(headings[i]!.level);
        const top = link.offsetTop + 4;
        const bottom = link.offsetTop + link.offsetHeight - 4;
        if (last) length += Math.hypot(x - last.x, top - last.y);
        d += `${last ? "L" : "M"}${x} ${top}L${x} ${bottom}`;
        last = { x, y: bottom };
        return { start: length, end: (length += bottom - top) };
      });
      lines.current.setAttribute("height", `${list.current.offsetHeight}`);
      track.setAttribute("d", d);
      accent.setAttribute("d", d);
      const start = spans[shown.from]?.start;
      const end = spans[shown.to]?.end;
      // Fewer sections than were marked (the article changed under the page): nothing until they're worked out again.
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
    if (list.current) observer.observe(list.current);
    return () => observer.disconnect();
  }, [shown, headings]);
  useEffect(() => {
    const update = () => {
      const elements = headings.map((heading) => document.getElementById(heading.id)).filter((element) => element !== null);
      const inTopThird = (element: HTMLElement) => element.getBoundingClientRect().top < window.innerHeight / 3;
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      // A section linked to (picked here) while it's near the top, or anywhere in view once the page can't scroll farther.
      const linked = elements.find((element) => {
        const { top } = element.getBoundingClientRect();
        return `#${element.id}` === window.location.hash && top >= 0 && (inTopThird(element) || (atBottom && top < window.innerHeight));
      });
      // Above the first, the first: it's what's next.
      const current = (linked ?? (atBottom ? elements.at(-1) : (elements.filter(inTopThird).at(-1) ?? elements[0])))?.id;
      if (!current) return setShown(null);
      // In the accent: the sections whose headings are on screen, below the header. None (a long section): the one being read.
      const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--portal-header-height")) || 0;
      const onScreen = elements
        .filter((element) => element.getBoundingClientRect().bottom > top && element.getBoundingClientRect().top < window.innerHeight)
        .map((element) => headings.findIndex((heading) => heading.id === element.id));
      const at = headings.findIndex((heading) => heading.id === current);
      const from = onScreen[0] ?? at;
      const to = onScreen.at(-1) ?? at;
      setShown((was) => (was?.current === current && was.from === from && was.to === to ? was : { current, from, to }));
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    // Picking a section already in view scrolls nothing.
    window.addEventListener("hashchange", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      window.removeEventListener("hashchange", update);
    };
  }, [headings]);
  const slide = "motion-safe:duration-200 motion-safe:ease-[cubic-bezier(0.25,0.75,0.2,1)]";
  return (
    <nav aria-label={t("onThisPage")} className="flex flex-col gap-2 text-sm">
      <p className="flex items-center gap-2 font-medium text-muted-foreground">
        <TableOfContentsIcon aria-hidden className="size-3.5" />
        {t("onThisPage")}
      </p>
      <ul ref={list} lang={lang} className="relative flex flex-col">
        <svg ref={lines} aria-hidden width="20" fill="none" className="pointer-events-none absolute top-0 left-0">
          <path strokeWidth="1" className="stroke-border" />
          <path strokeWidth="1.5" className={cn("stroke-primary motion-safe:transition-[stroke-dasharray,stroke-dashoffset]", slide)} style={{ display: "none" }} />
        </svg>
        <span ref={dot} aria-hidden data-toc-dot className={cn("absolute top-0 left-0 size-1.5 rounded-full bg-primary motion-safe:transition-[offset-distance]", slide)} style={{ display: "none" }} />
        {headings.map((heading, i) => (
          <li key={heading.id}>
            <a
              href={`#${heading.id}`}
              aria-current={heading.id === shown?.current ? "location" : undefined}
              data-on-screen={shown && i >= shown.from && i <= shown.to ? "" : undefined}
              className={cn(
                "block py-1 pl-4 leading-6 break-words text-muted-foreground transition-colors hover:text-foreground data-on-screen:text-primary",
                heading.level === 3 && "pl-7",
              )}
            >
              {heading.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
