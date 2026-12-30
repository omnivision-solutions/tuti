"use client";

import Link from "@/components/link";
import { useEffect, useRef, useState } from "react";

import { SectionLine } from "@/components/section-line";

type Month = { key: string; href: string; label: string; count: string; /** "October 2026, 3 entries". */ name: string };

/**
 * The changelog's month index: a line down its left, the months whose entries (`[data-month]`) are on screen in the
 * accent, their stretch of the line too, sliding as the reader moves on. Before the page has measured (and without
 * JavaScript) that's `current`, the month the page opens on. Longer than the room it has (its parent's), it scrolls in
 * itself, without a scrollbar.
 */
export function ChangelogMonths({ months, current }: { months: Month[]; current?: string }) {
  const at = months.findIndex((month) => month.key === current);
  // `tabbed`: a month took the focus as they changed (tabbing to one can scroll the window too).
  const [shown, setShown] = useState<{ from: number; to: number; tabbed?: boolean } | null>(at < 0 ? null : { from: at, to: at });
  const tabbed = useRef(false);
  // The months in the accent kept in view in the index's own scroll (a long history in a short window), never the window's:
  // clear of its faded edges.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = scroller.current;
    const marked = [...(view?.querySelectorAll("a[data-on-screen]") ?? [])];
    if (!view || !marked.length) return;
    // How far an edge fades: its scroll padding (in rem, as the fade is).
    const fade = parseFloat(getComputedStyle(view).scrollPaddingBottom) || 0;
    const { top, bottom } = view.getBoundingClientRect();
    const last = marked.at(-1)!.getBoundingClientRect().bottom;
    const first = marked[0]!.getBoundingClientRect().top;
    let by = last > bottom - fade ? last - (bottom - fade) : Math.min(0, first - (top + fade));
    // The month that took the focus stays clear of the edges, where it was just brought.
    const focused = shown?.tabbed && view.querySelector("a:focus")?.getBoundingClientRect();
    if (focused) by = Math.min(Math.max(by, focused.bottom - (bottom - fade)), focused.top - (top + fade));
    if (by !== 0) view.scrollTop += by;
  }, [shown]);
  // It has no scrollbar (it follows the reader, and one would sit over the counts): an edge fades where months are cut off past it.
  const [cut, setCut] = useState({ above: false, below: false });
  useEffect(() => {
    const view = scroller.current;
    if (!view) return;
    const update = () => {
      const above = view.scrollTop > 0;
      const below = view.scrollTop + view.clientHeight < view.scrollHeight - 1;
      setCut((was) => (was.above === above && was.below === below ? was : { above, below }));
    };
    update();
    view.addEventListener("scroll", update, { passive: true });
    // Its own size (the window's), and its months' (another page's list).
    const observer = new ResizeObserver(update);
    observer.observe(view);
    if (view.firstElementChild) observer.observe(view.firstElementChild);
    return () => {
      view.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, []);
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
      const next = { from, to, tabbed: tabbed.current };
      setShown((was) => (was?.from === from && was.to === to ? was : next));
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
    <div
      ref={scroller}
      onFocus={() => {
        tabbed.current = true;
        // The scroll it makes is heard of in the next frame, before that frame's callbacks.
        requestAnimationFrame(() => {
          tabbed.current = false;
        });
      }}
      data-more-above={cut.above ? "" : undefined}
      data-more-below={cut.below ? "" : undefined}
      // Its scroll padding keeps a month tabbed to clear of a fade.
      className="min-h-0 scroll-py-7 overflow-y-auto [mask-image:linear-gradient(to_bottom,var(--above),#000_1.75rem,#000_calc(100%-1.75rem),var(--below))] [scrollbar-width:none] [--above:#000] [--below:#000] data-more-above:[--above:transparent] data-more-below:[--below:transparent] [&::-webkit-scrollbar]:hidden"
    >
      <div className="relative flex flex-col">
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
    </div>
  );
}
