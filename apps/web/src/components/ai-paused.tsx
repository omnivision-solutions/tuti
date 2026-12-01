import { PauseCircleIcon } from "lucide-react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A project out of credits: one strip across the top of the app on every page (above the sidebar too; the shell starts
 * under it, globals.css `--app-top`), and Billing for owners and admins. `stops` says everything that's paused, for
 * screen readers and on hover.
 */
export function AiPaused({ projectSlug, stops, admin }: { projectSlug: string; stops: string; admin: boolean }) {
  return (
    <div
      data-slot="out-of-credits"
      role="alert"
      title={`${stops} until it has more.`}
      className="fixed inset-x-0 top-0 z-20 flex h-(--app-top) items-center justify-center gap-3 border-b border-status-under-review/40 bg-[color-mix(in_oklch,var(--color-status-under-review)_18%,var(--background))] px-4 text-sm font-medium"
    >
      <PauseCircleIcon aria-hidden className="size-4 flex-none text-status-under-review" />
      <span className="truncate">
        This project is out of credits.<span className="max-sm:hidden"> {stops.includes("emails") ? "AI features, translation and emails past the plan's allowance are paused." : "AI features and translation are paused."}</span>
        <span className="sr-only"> {stops} until it has more.</span>
      </span>
      {admin ? (
        <Link href={`/app/${projectSlug}/settings/billing`} className={cn(buttonVariants({ size: "sm" }), "h-7 flex-none")}>
          Add credits
        </Link>
      ) : (
        <span className="flex-none font-normal text-muted-foreground max-sm:hidden">An owner or admin can add credits.</span>
      )}
    </div>
  );
}
