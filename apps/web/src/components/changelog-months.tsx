"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { SectionLine } from "@/components/section-line";

type Month = { key: string; href: string; label: string; count: string; /** "October 2026, 3 entries". */ name: string };

/**
 * The changelog's month index: a line down its left, the months whose entries (`[data-month]`) are on screen in the
 * accent, their stretch of the line too, sliding as the reader moves on. Before the page has measured (and without
 * JavaScript) that's `current`, the month the page opens on.
 */
export function ChangelogMonths({ months, current }: { months: Month[]; current?: string }) {
  const at = months.findIndex((month) => month.key === current);
  const [shown, setShown] = useState(at < 0 ? null : { from: at, to: at });
  // The months in the accent kept in view in the index's own scroll (a long history in a short window), never the window's.
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const nav = list.current?.closest("nav");
    const marked = [...(list.current?.querySelectorAll("a[data-on-screen]") ?? [])];
    if (!nav || !marked.length) return;
    const view = nav.getBoundingClientRect();
    const bottom = marked.at(-1)!.getBoundingClientRect().bottom;
    const top = marked[0]!.getBoundingClientRect().top;
    if (bottom > view.bottom) nav.scrollTop += bottom - view.bottom;
    else if (top < view.top) nav.scrollTop -= view.top - top;
  }, [shown]);
  useEffect(() => {
    const update = () => {
      // On screen, below the header. Entries are newest first, as the months are.
      const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--portal-header-height")) || 0;
      const onScreen = [...document.querySelectorAll<HTMLElement>("[data-month]")]
        .filter((entry) => entry.getBoundingClientRect().bottom > top && entry.getBoundingClientRect().top < window.innerHeight)
        .map((entry) => months.findIndex((month) => month.key === entry.dataset.month))
        .filter((i) => i >= 0);
      const from = onScreen[0];
      const to = onScreen.at(-1);
      if (from === undefined || to === undefined) return;
      setShown((was) => (was?.from === from && was.to === to ? was : { from, to }));
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [months]);
  return (
    <div ref={list} className="relative flex flex-col">
      <SectionLine shown={shown} />
      {months.map((month, i) => (
        <Link
          key={month.key}
          href={month.href}
          // Read out as "October 2026, 3 entries", not "October 20263".
          aria-label={month.name}
          data-on-screen={shown && i >= shown.from && i <= shown.to ? "" : undefined}
          className="flex items-center gap-2 py-1 pl-4 text-sm leading-6 text-muted-foreground transition-colors hover:text-foreground data-on-screen:text-primary"
        >
          <span className="min-w-0 flex-1">{month.label}</span>
          <span className="text-xs tabular-nums">{month.count}</span>
        </Link>
      ))}
    </div>
  );
}
