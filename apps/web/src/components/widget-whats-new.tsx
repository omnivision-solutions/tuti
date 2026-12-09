"use client";

import { createContext, type ReactNode, use, useEffect, useMemo, useState } from "react";

import { type Fresh, laterSeen, unreadNumbers } from "@/lib/whats-new";
import { WIDGET_SEEN_BEFORE_MESSAGE, WIDGET_SEEN_MESSAGE } from "@/lib/widget-messages";
import { useTranslations } from "next-intl";

const Unread = createContext<number[]>([]);

/**
 * What's unread in What's new: the fresh entries published after the visitor last saw them. The widget's
 * script says when that was (this browser's, or for someone the page signs in, any device's); `seen` is the
 * portal's signed-in reader's, and the later of the two counts (as it was when this opened: recording the visit
 * refreshes the page with the new one, which would unmark everything at once). With `at` (What's new itself), it then tells
 * the script they've now seen everything up to `at`. Nothing is unread until the script answers (none
 * answers a panel opened outside it).
 */
export function WidgetUnread({ fresh, seen, at, children }: { fresh: Fresh[]; seen: string | null; at?: string | null; children: ReactNode }) {
  const [before, setBefore] = useState<string | null | undefined>(undefined);
  const [seenBefore] = useState(seen);
  useEffect(() => {
    if (window.parent === window) {
      return;
    }
    const listen = (event: MessageEvent) => {
      if (event.source === window.parent && event.data?.type === WIDGET_SEEN_BEFORE_MESSAGE) {
        setBefore(typeof event.data.seen === "string" ? event.data.seen : null);
      }
    };
    window.addEventListener("message", listen);
    // Only a time: any page may hear it.
    window.parent.postMessage({ type: WIDGET_SEEN_MESSAGE, ask: true, ...(at && { at }) }, "*");
    return () => window.removeEventListener("message", listen);
  }, [at]);
  const unread = useMemo(() => (before === undefined ? [] : unreadNumbers(fresh, laterSeen(seenBefore, before))), [fresh, seenBefore, before]);
  return <Unread value={unread}>{children}</Unread>;
}

/** An entry's unread dot, with "Unread" for screen readers. */
export function UnreadDot({ number }: { number: number }) {
  const t = useTranslations("widget");
  if (!use(Unread).includes(number)) {
    return null;
  }
  return (
    <span className="size-2.5 shrink-0 rounded-full bg-unread">
      <span className="sr-only">{t("unread")}</span>
    </span>
  );
}

/** Home's What's new card: "2 new". */
export function UnreadCount() {
  const count = use(Unread).length;
  const t = useTranslations("widget");
  if (count === 0) {
    return null;
  }
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
      <span aria-hidden className="size-2 rounded-full bg-unread" />
      {t("newCount", { count })}
    </span>
  );
}

/** Updates' latest card: "New" while it's unread (in place of its dot). */
export function NewBadge({ number }: { number: number }) {
  const t = useTranslations("widget");
  if (!use(Unread).includes(number)) {
    return null;
  }
  return <span className="rounded-full bg-soft px-2 text-xs font-semibold text-soft-foreground">{t("newUpdate")}</span>;
}
