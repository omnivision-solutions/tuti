"use client";

import { SCROLLING_ROW, useScrollingRow } from "@tuti/ui/scrolling-row";
import { ChevronDownIcon, CopyIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { copyText } from "@/components/copy-button";
import { cn } from "@/lib/utils";

/**
 * An API operation's example card (Mintlify's): a header (its `title`, then the examples as a compact dropdown, or as
 * tabs when there's no title, and Copy), then the picked example's code in a white panel inside the card's grey. Long
 * lines are cut at the edge from 1280px (still selectable, and Copy copies them whole); a card shorter than its code
 * scrolls the code inside itself.
 */
export function ApiExampleCard({ label, title, examples }: { label: string; title?: { text: string; lang?: string }; examples: { name: string; code: string }[] }) {
  const t = useTranslations("docs");
  const name = useId();
  const [picked, setPicked] = useState(0);
  const shown = examples[picked] ?? examples[0]!;
  // The tabs' row, too narrow for them all: it scrolls sideways (the wheel too), faded at the end with more, the picked one in view
  // (relative: the tabs' offsets are measured from the row).
  const tabs = useScrollingRow(picked, examples);
  return (
    <section
      aria-label={label}
      className={cn(
        "flex min-h-36 min-w-0 flex-col overflow-hidden rounded-xl border bg-secondary",
        // The request (the titled card), when a card follows it, keeps its height up to half the sticky column, so a long
        // response can't squeeze it; on its own it takes the whole column.
        title && "[&:has(+section)]:shrink-0 xl:[&:has(+section)]:max-h-[calc((100dvh-var(--portal-header-height,0px)-3rem)/2)]",
      )}
    >
      <div className="flex min-h-11 shrink-0 items-center gap-3 px-3.5 text-[0.8125rem] text-muted-foreground">
        {title ? (
          <>
            <span lang={title.lang} className="min-w-0 flex-1 truncate font-medium text-foreground">{title.text}</span>
            {examples.length > 1 && (
              <span className="relative flex shrink-0 items-center">
                <select
                  aria-label={label}
                  value={picked}
                  onChange={(event) => setPicked(Number(event.target.value))}
                  className="cursor-pointer appearance-none rounded-md bg-transparent py-1 pr-5 pl-1.5 text-base md:text-[0.8125rem] hover:text-foreground [&>option]:bg-popover [&>option]:text-popover-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  {examples.map((example, i) => (
                    <option key={example.name} value={i}>
                      {example.name}
                    </option>
                  ))}
                </select>
                <ChevronDownIcon aria-hidden className="pointer-events-none absolute right-0.5 size-3.5" />
              </span>
            )}
          </>
        ) : examples.length > 1 ? (
          // Radio buttons as tabs: arrow keys switch them, as an article's code tabs.
          <div ref={tabs as React.RefObject<HTMLDivElement>} className={cn("relative -mb-px flex min-w-0 flex-1 gap-4 self-stretch", SCROLLING_ROW)}>
            {examples.map((example, i) => (
              <label
                key={example.name}
                data-active={i === picked || undefined}
                className="relative flex shrink-0 scroll-mx-12 cursor-pointer items-center border-b-2 border-transparent whitespace-nowrap hover:text-foreground has-checked:border-primary has-checked:text-primary has-focus-visible:rounded-sm has-focus-visible:ring-2 has-focus-visible:ring-ring"
              >
                <input type="radio" name={name} checked={i === picked} onChange={() => setPicked(i)} className="absolute inset-0 m-0 cursor-pointer appearance-none opacity-0" />
                {example.name}
              </label>
            ))}
          </div>
        ) : (
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">{shown.name}</span>
        )}
        <button
          type="button"
          aria-label={t("copyCode")}
          onClick={() => copyText(shown.code, { copied: t("copied"), failed: t("couldntCopy") })}
          className="-mr-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-secondary-hover hover:text-foreground"
        >
          <CopyIcon aria-hidden className="size-3.5" />
        </button>
      </div>
      <pre className="mx-1 mb-1 min-h-0 overflow-x-auto overflow-y-auto rounded-lg border bg-card px-4 py-3.5 font-mono text-[0.78125rem] leading-[1.3125rem] text-foreground xl:overflow-x-hidden">
        <code>{shown.code}</code>
      </pre>
    </section>
  );
}
