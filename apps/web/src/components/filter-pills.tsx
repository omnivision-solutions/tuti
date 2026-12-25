"use client";

import { SCROLLING_ROW, useScrollingRow } from "@tuti/ui/scrolling-row";
import { cn } from "cn";
import Link from "@/components/link";
import { usePathname, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import { activeView } from "@/lib/active-link";

/**
 * A pill's classes (a filter, or a button that opens one's menu): rounded, outlined, the picked one a neutral fill. On the
 * portal, no outline: the others muted text on the paper, the picked one the neutral fill (never the accent).
 */
export const pillClass = (picked = false, className?: string) =>
  cn(
    "inline-flex h-8 shrink-0 scroll-mx-12 items-center gap-1.5 rounded-full border bg-card px-3 text-sm font-medium whitespace-nowrap transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&_svg]:size-3.5 [&_svg]:shrink-0",
    "portal:border-transparent portal:bg-transparent portal:text-muted-foreground portal:hover:bg-muted portal:hover:text-foreground",
    picked && "border-input bg-accent hover:bg-accent portal:bg-accent portal:text-foreground portal:hover:bg-accent",
    className,
  );

/**
 * A page's views as pills in its pane header ("All 38", "Mine 4"): links, the open one filled (views in the query string
 * too: `activeView`). One row that doesn't wrap (unless `className` says so, as a portal board's sorts on phones);
 * with too little room it scrolls sideways, faded at the end that has more (`useScrollingRow`).
 */
export function FilterPills({
  label,
  items,
  current: given,
  className,
}: {
  label: string;
  items: { title: ReactNode; href: string; count?: ReactNode }[];
  current?: string;
  className?: string;
}) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const current = given ?? activeView(pathname, search, items.map((item) => item.href));
  const nav = useScrollingRow(current, items);
  return (
    <nav ref={nav} aria-label={label} className={cn("flex min-w-0 gap-1.5", SCROLLING_ROW, className)}>
      {items.map((item) => {
        const active = item.href === current;
        return (
          <Link key={item.href} href={item.href} scroll={false} aria-current={active ? "page" : undefined} data-active={active || undefined} className={pillClass(active)}>
            {item.title}
            {/* A space for its name ("All 38"); a flex row drops it from the layout. */}
            {item.count != null && " "}
            {item.count != null && <span className="text-muted-foreground tabular-nums">{item.count}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
