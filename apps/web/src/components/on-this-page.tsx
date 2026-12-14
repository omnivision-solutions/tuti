"use client";

import type { Heading } from "@tuti/content";
import { useTranslations } from "next-intl";
import { TableOfContentsIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { SectionLine } from "@/components/section-line";
import { cn } from "@/lib/utils";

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
  return (
    <nav aria-label={t("onThisPage")} className="flex flex-col gap-2 text-sm">
      <p className="flex items-center gap-2 font-medium text-muted-foreground">
        <TableOfContentsIcon aria-hidden className="size-3.5" />
        {t("onThisPage")}
      </p>
      <ul lang={lang} className="relative flex flex-col">
        <SectionLine shown={shown} />
        {headings.map((heading, i) => (
          <li key={heading.id}>
            <a
              href={`#${heading.id}`}
              aria-current={heading.id === shown?.current ? "location" : undefined}
              data-on-screen={shown && i >= shown.from && i <= shown.to ? "" : undefined}
              // A subheading's stretch of the line steps in under it.
              data-line-x={heading.level === 3 ? 15 : undefined}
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
