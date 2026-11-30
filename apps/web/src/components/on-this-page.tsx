"use client";

import type { Heading } from "@tuti/content";
import { useTranslations } from "next-intl";
import { TableOfContentsIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

/** An article's sections beside it, the one being read marked: the one just linked to while it's near the top (or in view at the bottom of the page), else the last heading above the top third of the screen (none yet: the first; at the bottom of the page, the last one). */
export function OnThisPage({ headings, lang }: { headings: Heading[]; /** What the headings are in (the article's text's language). */ lang?: string }) {
  const [current, setCurrent] = useState<string | null>(null);
  const t = useTranslations("docs");
  const list = useRef<HTMLUListElement>(null);
  const dot = useRef<HTMLSpanElement>(null);
  // The dot beside the section being read, on its first line: it slides there as the reader moves on. Placed again
  // whenever the list's size changes, which is also when it shows after being hidden (reading mode, a narrower window).
  useLayoutEffect(() => {
    const place = () => {
      if (!dot.current) return;
      // Hidden (nothing to measure): the dot goes too, so it shows again in place rather than sliding there.
      if (!list.current?.getClientRects().length) {
        dot.current.hidden = true;
        return;
      }
      const link = list.current.querySelector<HTMLElement>("[aria-current=location]");
      if (!link) return;
      const style = getComputedStyle(link);
      dot.current.style.top = `${link.offsetTop + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2 - 3}px`;
      dot.current.hidden = false;
    };
    place();
    const observer = new ResizeObserver(place);
    if (list.current) observer.observe(list.current);
    return () => observer.disconnect();
  }, [current, headings]);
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
      setCurrent((linked ?? (atBottom ? elements.at(-1) : (elements.filter(inTopThird).at(-1) ?? elements[0])))?.id ?? null);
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
  return (
    <nav aria-label={t("onThisPage")} className="flex flex-col gap-2 text-sm">
      <p className="flex items-center gap-2 font-medium text-muted-foreground">
        <TableOfContentsIcon aria-hidden className="size-3.5" />
        {t("onThisPage")}
      </p>
      {/* The section being read in the accent, a dot beside it. */}
      <ul ref={list} lang={lang} className="relative flex flex-col">
        <span ref={dot} hidden aria-hidden data-toc-dot className="absolute left-0 size-1.5 rounded-full bg-primary motion-safe:transition-[top] motion-safe:duration-[160ms] motion-safe:ease-[cubic-bezier(0.25,0.75,0.2,1)]" />
        {headings.map((heading) => (
          <li key={heading.id}>
            <a
              href={`#${heading.id}`}
              aria-current={heading.id === current ? "location" : undefined}
              className={cn(
                "block py-1 pl-4 leading-6 break-words text-muted-foreground transition-colors hover:text-foreground aria-[current=location]:text-primary",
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
