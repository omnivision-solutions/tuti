"use client";

import { PanelRightCloseIcon, PanelRightOpenIcon } from "lucide-react";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useSidebar } from "@/components/ui/sidebar";
import { DETAILS_HIDDEN_COOKIE } from "@/lib/inbox-details";

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const hiddenNow = () => document.cookie.split("; ").includes(`${DETAILS_HIDDEN_COOKIE}=1`);
const useHidden = (server: boolean) => useSyncExternalStore(subscribe, hiddenNow, () => server);
const OPEN_DETAILS = "tuti:conversation-details";
// CSS decides from the actual Inbox container; the toggle and sheet use the same decision.
const wide = () => {
  const workspace = document.querySelector(".inbox-workspace");
  return !!workspace && getComputedStyle(workspace).getPropertyValue("--inbox-details-beside").trim() === "1";
};
// Whether folding the sidebar to its icons (3rem) would give the Inbox the room for details beside: 480px + 38rem, as in its CSS.
const fitsWithSidebarFolded = () => {
  const inbox = document.querySelector(".inbox-workspace")?.parentElement;
  const gap = document.querySelector<HTMLElement>("[data-slot=sidebar-gap]");
  if (!inbox || !gap) return false;
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  // Unrounded widths, as the container query compares them (zoom gives fractional pixels).
  return inbox.getBoundingClientRect().width + gap.getBoundingClientRect().width - 3 * rem >= 480 + 38 * rem;
};
const subscribeWidth = (listener: () => void) => {
  const sizes = new ResizeObserver(listener);
  const workspace = document.querySelector(".inbox-workspace");
  if (workspace) sizes.observe(workspace);
  let fontSize = document.documentElement.style.fontSize;
  const font = new MutationObserver((records) => {
    const next = document.documentElement.style.fontSize;
    // Width preference writes do not change whether details fit.
    if (next === fontSize && records.every((record) => record.attributeName !== "class")) return;
    fontSize = next;
    listener();
  });
  font.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
  return () => {
    sizes.disconnect();
    font.disconnect();
  };
};

export function ConversationDetails({ hidden, children }: { hidden: boolean; children: ReactNode }) {
  return (
    <div className="inbox-thread group/thread grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] @min-[calc(480px_+_38rem)]/inbox:grid-cols-[minmax(480px,1fr)_minmax(15rem,18.75rem)] grid-rows-[minmax(0,1fr)] gap-x-2 data-[details=hidden]:grid-cols-[minmax(0,1fr)] has-[>.inbox-overview]:flex" data-details={useHidden(hidden) ? "hidden" : "shown"}>
      {children}
    </div>
  );
}

/** The same details and controls, in a card when the inset has room and a sheet otherwise. */
export function DetailsPanel({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const beside = useSyncExternalStore(subscribeWidth, wide, () => true);
  // Phones get a bottom sheet; wider screens without room beside the conversation get a panel from the right.
  const phone = useIsMobile();
  // Reset during the breakpoint render so narrowing cannot resurrect a sheet from the previous phone view.
  if (beside && open) setOpen(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_DETAILS, show);
    return () => window.removeEventListener(OPEN_DETAILS, show);
  }, []);
  return (
    <>
      <aside id="conversation-details" aria-label="Conversation details" className="group/details inbox-details col-start-2 row-start-1 hidden min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl bg-card ring-1 ring-border group-data-[details=hidden]/thread:hidden @min-[calc(480px_+_38rem)]/inbox:flex">
        <div className="flex h-15 shrink-0 items-center border-b px-4.5">
          <h2 className="text-[1.0625rem] font-semibold tracking-[-0.01em]">Details</h2>
        </div>
        <div className="inbox-details-scroll min-h-0 overflow-y-auto px-4.5 pt-3 pb-4.5 [scrollbar-width:thin]">{children}</div>
      </aside>
      <Sheet open={open && !beside} onOpenChange={setOpen}>
        {phone ? (
          <SheetContent side="bottom" className="inbox-details-sheet group/details inset-x-2! top-17.5 bottom-2! h-auto gap-0 rounded-t-3xl rounded-b-xl border-0! bg-card [&>[data-slot=sheet-close]]:top-5 [&>[data-slot=sheet-close]]:right-4.5">
            <div className="inbox-sheet-handle mx-auto mt-2.5 h-1 w-8.5 flex-none rounded-sm bg-input" />
            <SheetHeader className="min-h-12 justify-center px-4.5 pt-2 pb-2.5">
              <SheetTitle className="font-sans text-[1.0625rem] leading-[normal] font-semibold">Conversation details</SheetTitle>
            </SheetHeader>
            <div className="inbox-details-scroll min-h-0 overflow-y-auto px-4.5 pb-4.5 [scrollbar-width:thin] group-[.inbox-details-sheet]/details:px-5">{children}</div>
          </SheetContent>
        ) : (
          <SheetContent side="right" className="group/details w-[22rem]! gap-0 bg-card [&>[data-slot=sheet-close]]:top-3.5 [&>[data-slot=sheet-close]]:right-3.5">
            <SheetHeader className="h-15 shrink-0 justify-center border-b px-4.5 py-0">
              <SheetTitle className="font-sans text-[1.0625rem] font-semibold tracking-[-0.01em]">Conversation details</SheetTitle>
            </SheetHeader>
            <div className="inbox-details-scroll min-h-0 overflow-y-auto px-4.5 pt-3 pb-4.5 [scrollbar-width:thin]">{children}</div>
          </SheetContent>
        )}
      </Sheet>
    </>
  );
}

export function DetailsToggle({ hidden: server }: { hidden: boolean }) {
  const hidden = useHidden(server);
  const sidebar = useSidebar();
  const beside = useSyncExternalStore(subscribeWidth, wide, () => true);
  const label = !beside || hidden ? "Show details" : "Hide details";
  return (
    <Button
      variant="outline"
      size="icon-sm"
      aria-label={label}
      title={label}
      aria-expanded={beside ? !hidden : undefined}
      aria-haspopup={beside ? undefined : "dialog"}
      aria-controls={beside ? "conversation-details" : undefined}
      onClick={() => {
        if (!beside) {
          // On a desktop, fold an open sidebar when that makes room for the details beside; otherwise they slide in from the right.
          if (sidebar.isMobile || !sidebar.open || !fitsWithSidebarFolded()) {
            window.dispatchEvent(new Event(OPEN_DETAILS));
            return;
          }
          sidebar.setOpen(false);
          // Folding can reveal panes the estimate misses (the section pane): once the fold settles, a sheet if still no room.
          requestAnimationFrame(() => {
            const gap = document.querySelector("[data-slot=sidebar-gap]");
            void Promise.allSettled((gap?.getAnimations() ?? []).map((animation) => animation.finished)).then(() => {
              if (!wide()) window.dispatchEvent(new Event(OPEN_DETAILS));
            });
          });
        }
        document.cookie = !beside || hidden ? `${DETAILS_HIDDEN_COOKIE}=; path=/; max-age=0` : `${DETAILS_HIDDEN_COOKIE}=1; path=/; max-age=31536000; samesite=lax`;
        listeners.forEach((listener) => listener());
      }}
    >
      {!beside || hidden ? <PanelRightOpenIcon /> : <PanelRightCloseIcon />}
    </Button>
  );
}
