"use client";

import { createContext, type ReactNode, use, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { ChangelogSeen } from "@/components/changelog-seen";
import { type Fresh, laterSeen, seenByOpening, unreadSlugs } from "@/lib/whats-new";
import { WIDGET_SEEN_BEFORE_MESSAGE, WIDGET_SEEN_MESSAGE } from "@/lib/widget-messages";
import { useTranslations } from "next-intl";

const Unread = createContext<string[]>([]);

/**
 * What's unread in What's new: the fresh entries published after the visitor last saw them. The widget's
 * script says when that was (this browser's, or for someone the page signs in, any device's); `seen` is the
 * portal's signed-in reader's, and the later of the two counts (as it was when this opened: recording the visit
 * refreshes the page with the new one, which would unmark everything at once). With `at` (What's new itself), it then tells
 * the script they've now seen everything up to `at`. With `opened` (one update, opened from Home), once the script has
 * answered, up to that update's own announcement where that marks nothing else unshown (seenByOpening), on the server too for
 * the portal's signed-in reader; on its own page, where no script will answer, by the server's record alone. Nothing is unread
 * until the script answers (none answers a panel opened outside it).
 */
export function WidgetUnread({
  fresh,
  seen,
  at,
  opened,
  children,
}: {
  fresh: Fresh[];
  seen: string | null;
  at?: string | null;
  opened?: { slug: string; projectSlug: string; signedIn: boolean };
  children: ReactNode;
}) {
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
  const unread = useMemo(() => (before === undefined ? [] : unreadSlugs(fresh, laterSeen(seenBefore, before))), [fresh, seenBefore, before]);
  // On its own page (not in a page's frame): no script, so nothing will answer.
  const alone = useSyncExternalStore(noChanges, () => window.parent === window, () => false);
  const openedAt = !opened ? null : before !== undefined ? seenByOpening(fresh, laterSeen(seenBefore, before), opened.slug) : alone ? seenByOpening(fresh, seenBefore, opened.slug) : null;
  useEffect(() => {
    if (openedAt && window.parent !== window) {
      window.parent.postMessage({ type: WIDGET_SEEN_MESSAGE, at: openedAt }, "*");
    }
  }, [openedAt]);
  return (
    <Unread value={unread}>
      {opened && <ChangelogSeen projectSlug={opened.projectSlug} at={openedAt} signedIn={opened.signedIn} />}
      {children}
    </Unread>
  );
}

const noChanges = () => () => {};

/** An entry's unread dot, with "Unread" for screen readers. */
export function UnreadDot({ slug }: { slug: string }) {
  const t = useTranslations("widget");
  if (!use(Unread).includes(slug)) {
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
export function NewBadge({ slug }: { slug: string }) {
  const t = useTranslations("widget");
  if (!use(Unread).includes(slug)) {
    return null;
  }
  return <span className="rounded-full bg-soft px-2 text-xs font-semibold text-soft-foreground">{t("newUpdate")}</span>;
}
