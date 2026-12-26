"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef } from "react";

import { refreshOnceStill } from "@/components/inbox/list-keys";

/** How often the page refreshes where a live stream can't stay open. */
const POLL_MS = 10_000;

/** Whether a page shows that people came online: a conversation of theirs ("Online"), or the Users list ("Last seen"). */
const showsArrival = (path: string, online: Set<number>) => path.endsWith("/users") || online.has(Number(/\/inbox\/(\d+)$/.exec(path)?.[1]));

/**
 * Keeps the project's pages current with its support inbox (/api/live): a change refreshes the page's
 * server components (lists, counts, the conversation), and so does the stream opening or reopening,
 * since changes from the page's render (or the drop) until then were missed. Someone coming online
 * (`online`: their conversations' numbers) refreshes only a page that shows it. Where the stream keeps
 * failing, it refreshes every 10 seconds instead.
 */
export function LiveRefresh({ projectSlug }: { projectSlug: string }) {
  const router = useRouter();
  const path = usePathname();
  const soon = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Who came online since the last refresh, by their conversations: a page opened after (Back shows it as it was) may show it.
  const arrived = useRef<Set<number>>(null);
  // Several changes at once make one refresh.
  const refresh = useEffectEvent(() => {
    clearTimeout(soon.current);
    soon.current = setTimeout(() => {
      arrived.current = null;
      void refreshOnceStill(router);
    }, 200);
  });
  const refreshIfShown = useEffectEvent(() => {
    if (arrived.current && showsArrival(path, arrived.current)) {
      refresh();
    }
  });
  useEffect(() => refreshIfShown(), [path]);
  useEffect(() => {
    let polling: ReturnType<typeof setInterval> | undefined;
    const source = new EventSource(`/api/live?project=${encodeURIComponent(projectSlug)}`);
    source.addEventListener("ready", () => {
      clearInterval(polling);
      polling = undefined;
      refresh();
    });
    source.addEventListener("change", (event) => {
      const { online } = JSON.parse(event.data) as { online?: number[] };
      if (!online) {
        return refresh();
      }
      arrived.current = new Set([...(arrived.current ?? []), ...online]);
      refreshIfShown();
    });
    source.addEventListener("error", () => {
      polling ??= setInterval(() => void refreshOnceStill(router), POLL_MS);
    });
    return () => {
      source.close();
      clearTimeout(soon.current);
      clearInterval(polling);
    };
  }, [projectSlug, router]);
  return null;
}
