import { ChevronRightIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { RememberedDetails } from "./remembered-details";

/** The card a conversation's sections share, a line between each. */
export function DetailSections({ children }: { children: ReactNode }) {
  return <div className="inbox-detail-sections flex flex-col divide-y overflow-hidden rounded-xl border bg-muted/30">{children}</div>;
}

/** A list in a section that scrolls past its height, its last row fading while there's more (`inbox-scroll-fade`). */
export const SCROLL_LIST = "inbox-scroll-fade max-h-60 overflow-y-auto [scrollbar-width:thin]";

/**
 * A part of a conversation's details, folded or open as this browser last left it; until then, `open`. Its count shows
 * either way.
 */
export function DetailSection({
  title,
  count,
  icon: Icon,
  open = false,
  children,
}: {
  title: string;
  count: number;
  icon: LucideIcon;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <RememberedDetails title={title} open={open} className="inbox-detail-section group/section">
      <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3 py-2.5 text-[0.8125rem] leading-5 font-medium transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden group-[.inbox-details-sheet]/details:py-3 group-[.inbox-details-sheet]/details:text-[0.875rem]">
        <Icon aria-hidden className="size-4 flex-none text-muted-foreground" />
        <span className="min-w-0 flex-1">{title}</span>
        <small className="rounded-full bg-muted px-1.75 text-xs leading-4.5 font-normal text-muted-foreground tabular-nums">{count}</small>
        <ChevronRightIcon aria-hidden className="section-chevron size-3.5 flex-none text-muted-foreground transition-transform duration-200 group-open/section:rotate-90" />
      </summary>
      <div className="inbox-section-body border-t bg-card/60 px-3 pt-1 pb-2.5">{children}</div>
    </RememberedDetails>
  );
}
