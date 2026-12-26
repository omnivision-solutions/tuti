import { cn } from "cn";
import Link from "@/components/link";
import type { ReactNode } from "react";

// One card from the width its numbers need side by side: 40rem for four (Home's), 26rem for up to three (the Inbox
// overview's, as narrow as its pane gets). Literal classes, for Tailwind to find.
const ROW = {
  four: {
    strip: "@min-[40rem]/stats:flex @min-[40rem]/stats:gap-0 @min-[40rem]/stats:rounded-xl @min-[40rem]/stats:bg-card @min-[40rem]/stats:py-4 @min-[40rem]/stats:shadow-xs @min-[40rem]/stats:ring-1 @min-[40rem]/stats:ring-border",
    item: "@min-[40rem]/stats:flex-1 @min-[40rem]/stats:shadow-none @min-[40rem]/stats:rounded-none @min-[40rem]/stats:px-5 @min-[40rem]/stats:py-0 @min-[40rem]/stats:ring-0 @min-[40rem]/stats:not-first:border-l",
  },
  three: {
    strip: "@min-[26rem]/stats:flex @min-[26rem]/stats:gap-0 @min-[26rem]/stats:rounded-xl @min-[26rem]/stats:bg-card @min-[26rem]/stats:py-4 @min-[26rem]/stats:shadow-xs @min-[26rem]/stats:ring-1 @min-[26rem]/stats:ring-border",
    item: "@min-[26rem]/stats:flex-1 @min-[26rem]/stats:shadow-none @min-[26rem]/stats:rounded-none @min-[26rem]/stats:px-5 @min-[26rem]/stats:py-0 @min-[26rem]/stats:ring-0 @min-[26rem]/stats:not-first:border-l",
  },
};

/**
 * A page's numbers in one strip (Home's, the Inbox's, Docs' overview, Reporting): one card, the numbers side by side
 * between lines (from 40rem for four, 26rem for up to three); narrower, tiles two to a row. With `href`, the whole number (label and all) opens its list.
 * `spoken`: how screen readers hear a value shown short ("< 5 min" as "a few minutes"), for a number that isn't a link
 * (a link's name keeps what it shows, so voice control finds it by its words).
 * `attention`: people wait on the team (Needs reply above 0), its dot (`unread`, ringed in the text's colour in light) beside the number.
 */
export function StatStrip({ items, className }: { items: { label: string; value: string | number; spoken?: string; detail?: ReactNode; href?: string; attention?: boolean }[]; className?: string }) {
  const row = ROW[items.length > 3 ? "four" : "three"];
  return (
    <div className={cn("@container/stats", className)}>
      <dl className={cn("grid grid-cols-2 gap-2", row.strip)}>
        {items.map((item) => (
          <div key={item.label} className={cn("relative flex min-w-0 flex-col-reverse justify-end rounded-xl bg-card p-3 shadow-xs ring-1 ring-border", row.item)}>
            <dt className="text-sm text-muted-foreground">
              {item.label}
              {item.detail && <span className="block text-xs">{item.detail}</span>}
            </dt>
            <dd className="flex items-center gap-2 font-heading text-2xl font-semibold tracking-tight tabular-nums">
              {item.href ? (
                <Link href={item.href} aria-label={`${item.label}: ${item.value}`} className="hover:underline after:absolute after:inset-0 after:rounded-[inherit]">
                  {item.value}
                </Link>
              ) : item.spoken ? (
                <>
                  <span aria-hidden>{item.value}</span>
                  <span className="sr-only">{item.spoken}</span>
                </>
              ) : (
                item.value
              )}
              {/* Ringed in the text's colour in light: a pale `unread` (the app's lime) alone is too faint on a card. */}
              {item.attention && <span aria-hidden className="size-2 rounded-full bg-unread ring-1 ring-foreground dark:ring-0" />}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
