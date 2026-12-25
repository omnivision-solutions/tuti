import type { PostStatus } from "@tuti/db";
import { ChevronRightIcon } from "lucide-react";
import Link from "@/components/link";
import type { ReactNode } from "react";

import { StatusLabel } from "@/components/post-status-badge";
import { HeldBadge, SampleBadge } from "@/components/sample-badge";
import { VoteTally } from "@/components/vote-button";
import { cn } from "@/lib/utils";

/** Home's cards: white on the panel's page colour, as the portal's cards. */
export const WIDGET_CARD = "rounded-xl bg-card px-4 shadow-card ring-1 ring-card-edge";
/**
 * A row of a card (`overflow-hidden`) reaching its edges, so its hover fills the card to its rounded corners; its focus ring
 * inside it, where the card doesn't clip it.
 */
export const WIDGET_CARD_ROW =
  "widget-hover flex items-center gap-3 px-4 text-left outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset";

/** A Home card's header (an ideas card's, the latest update's): its heading, what's beside it (`children`), and "See all" where it has one. */
export function WidgetCardHeader({ heading, seeAll, children }: { heading: string; seeAll?: { href: string; label: string }; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-4 pt-3 pb-1">
      <h2 className="min-w-0 flex-1 text-sm font-semibold">{heading}</h2>
      {children}
      {seeAll && (
        <Link href={seeAll.href} className="widget-press flex shrink-0 items-center rounded-sm text-sm font-medium text-primary hover:underline">
          {seeAll.label}
          <ChevronRightIcon aria-hidden className="size-4" />
        </Link>
      )}
    </div>
  );
}

/** Every ideas card on Home (Trending, In progress, Your ideas): its header, then its rows (`WidgetIdeaRow`). */
export function WidgetIdeaCard({ heading, seeAll, className, children }: { heading: string; seeAll?: { href: string; label: string }; className?: string; children: ReactNode }) {
  return (
    <section aria-label={heading} className={cn(WIDGET_CARD, "overflow-hidden px-0", className)}>
      <WidgetCardHeader heading={heading} seeAll={seeAll} />
      <ul className="flex flex-col pb-1">{children}</ul>
    </section>
  );
}

/**
 * An idea on a Home card, as the Feedback tab's rows in their compact form (as the inbox's details panel: the status over
 * the title, the votes on the right), opening in the panel (`href`). `when`: beside the status (Your ideas' "2d ago").
 */
export function WidgetIdeaRow({
  idea,
  href,
  lang,
  first,
  when,
}: {
  /** `voteCount`: none from an older server mid-deploy (its Your ideas news had none), and no vote box then. */
  idea: { status: PostStatus; title: string; voteCount?: number; held?: boolean; sample?: boolean };
  href: string;
  /** The title's: its people's words, in the team's language. */
  lang: string | undefined;
  first: boolean;
  when?: ReactNode;
}) {
  return (
    // A held or focused row's hairlines fade, its own and the next's, as the Feedback tab's.
    <li className="[&:has(a:hover,a:focus-visible)+li_[data-hairline]]:border-transparent">
      <Link href={href} className={cn(WIDGET_CARD_ROW, "group")}>
        <span data-hairline className={cn("flex min-w-0 flex-1 items-center gap-2.5 self-stretch py-2.5 transition-colors group-hover:border-transparent group-focus-visible:border-transparent", !first && "border-t")}>
          <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
            {/* The status where it says something and awaiting approval (their own, held), as the Feedback tab's; Sample, as the portal's board. */}
            {(idea.status !== "OPEN" || idea.held || idea.sample || when) && (
              <span className="flex items-center gap-2">
                {idea.status !== "OPEN" && <StatusLabel status={idea.status} className="gap-1.25 text-xs leading-4 [&>svg]:size-3" />}
                {idea.held && <HeldBadge />}
                {idea.sample && <SampleBadge />}
                {when && <span className="text-xs leading-4 text-muted-foreground">{when}</span>}
              </span>
            )}
            <span lang={lang} className="max-w-full text-sm leading-[1.35] font-semibold wrap-anywhere">
              {idea.title}
            </span>
          </span>
          {/* Never as voted: the page's read knows only the portal's session, not whom the customer's page signs in. */}
          {idea.voteCount !== undefined && (
            <VoteTally count={idea.voteCount} voted={false} shape="compact" className="h-[2.625rem] w-[2.375rem] text-[0.8125rem] [&_svg]:size-3.5" />
          )}
        </span>
      </Link>
    </li>
  );
}
