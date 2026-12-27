"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore, useTransition } from "react";

import { refreshOnceStill } from "@/components/inbox/list-keys";

/** How often the page refreshes where a live stream can't stay open. */
const POLL_MS = 10_000;
/**
 * After a refresh the page rests as long as the refresh took, within these: every open tab reads its whole page for each,
 * and the slower the server, the more room it leaves the others.
 */
const REST_MS = 2_000;
const REST_MAX_MS = 10_000;
/** A refresh unanswered this long is lost: it's asked again. */
const LOST_MS = 60_000;

const neverChanges = () => () => {};

/** The number of the conversation a page has open; NaN with none. */
const openOn = (path: string) => Number(/\/inbox\/(\d+)$/.exec(path)?.[1]);

/** Whether a page shows that people came online: a conversation of theirs ("Online"), or the Users list ("Last seen"). */
const showsArrival = (path: string, online: Set<number>) => path.endsWith("/users") || online.has(openOn(path));

/**
 * Keeps the project's pages current with its support inbox (/api/live): a change refreshes the page's
 * server components (lists, counts, the conversation), and so does the stream opening or reopening,
 * since changes from the page's render (or the drop) until then were missed. Not when a page just loaded
 * from the server opens its first stream and the server knows it missed none (`heard`, where the server's
 * listener was before the page was read: server/live.ts). Someone coming online
 * (`online`: their conversations' numbers) refreshes only a page that shows it. Where the stream keeps
 * failing, it refreshes every 10 seconds instead.
 *
 * A change after a quiet spell shows at once; those during a refresh or the rest after it make one more, as the rest
 * ends (at once, for the open conversation's own on a tab that's seen). Never two at a time: React shows only the last one asked for, so with
 * changes coming faster than answers, none would show. A hidden tab, whose title still counts the open conversations,
 * rests REST_MAX_MS, and refreshes as it's seen again if it missed any.
 */
export function LiveRefresh({ projectSlug, heard }: { projectSlug: string; heard?: string }) {
  const router = useRouter();
  // Only the page the server sent as HTML: on a layout the router brings (from its cache, Back), the page may be older than `heard`.
  const hydrating = useSyncExternalStore(neverChanges, () => false, () => true);
  const loaded = useRef(hydrating ? heard : undefined);
  const path = usePathname();
  const soon = useRef<ReturnType<typeof setTimeout>>(undefined);
  // By performance.now(). What the page missed: from when, and whether it can't wait for the rest.
  const missed = useRef<{ since: number; urgent: boolean }>(null);
  // The last refresh: when it began, when it's in (LOST_MS after that, until it is), and the rest after it.
  const last = useRef({ began: 0, over: -Infinity, rest: 0 });
  // From a refresh being asked for until its page is shown.
  const [refreshing, startRefresh] = useTransition();
  // Who came online since the last refresh, by their conversations: a page opened after (Back shows it as it was) may show it.
  const arrived = useRef<Set<number>>(null);
  // Sets the next refresh's time, anew whenever anything it hangs on changes. Several changes at once make one refresh.
  const plan = useEffectEvent(() => {
    clearTimeout(soon.current);
    if (!missed.current) {
      return;
    }
    const { since, urgent } = missed.current;
    const { over, rest } = last.current;
    const at = Math.max(since + 200, over + (document.visibilityState === "hidden" ? REST_MAX_MS : urgent ? 0 : rest));
    function ask() {
      missed.current = null;
      arrived.current = null;
      const began = performance.now();
      last.current = { began, over: began + LOST_MS, rest: 0 };
      void refreshOnceStill({ refresh: () => startRefresh(() => router.refresh()) });
      // Again if it's never answered, and no change since planned the next. (Its answer clears this: refreshed.)
      soon.current = setTimeout(ask, LOST_MS);
    }
    soon.current = setTimeout(ask, at - performance.now());
  });
  const refresh = useEffectEvent((urgent = false) => {
    missed.current = { since: missed.current?.since ?? performance.now(), urgent: urgent || !!missed.current?.urgent };
    plan();
  });
  const refreshed = useEffectEvent(() => {
    const { began } = last.current;
    const over = performance.now();
    last.current = { began, over, rest: Math.min(REST_MAX_MS, Math.max(REST_MS, over - began)) };
    plan();
  });
  useEffect(() => {
    if (!refreshing && last.current.began) {
      refreshed();
    }
  }, [refreshing]);
  const changed = useEffectEvent((conversation?: number) => refresh(conversation === openOn(path)));
  const refreshIfShown = useEffectEvent(() => {
    if (arrived.current && showsArrival(path, arrived.current)) {
      refresh();
    }
  });
  useEffect(() => refreshIfShown(), [path]);
  useEffect(() => {
    let polling: ReturnType<typeof setInterval> | undefined;
    // For the first stream's first opening alone: one opened again, after its `error`, refreshes whatever it says.
    let since = loaded.current;
    loaded.current = undefined;
    const source = new EventSource(`/api/live?project=${encodeURIComponent(projectSlug)}${since ? `&heard=${since}` : ""}`);
    source.addEventListener("ready", (event) => {
      clearInterval(polling);
      polling = undefined;
      const { current } = JSON.parse(event.data) as { current?: boolean };
      if (!since || !current) {
        // A refresh on its way may have gone with the connection: not waited for.
        last.current.over = -Infinity;
        refresh(true);
      }
    });
    source.addEventListener("change", (event) => {
      const { online, conversation } = JSON.parse(event.data) as { online?: number[]; conversation?: number };
      if (!online) {
        return changed(conversation);
      }
      arrived.current = new Set([...(arrived.current ?? []), ...online]);
      refreshIfShown();
    });
    source.addEventListener("error", () => {
      since = undefined;
      polling ??= setInterval(() => void refreshOnceStill({ refresh: () => startRefresh(() => router.refresh()) }), POLL_MS);
    });
    // What it missed: at once as the tab is seen again, and only after the longer rest once it's hidden.
    const seen = () => {
      if (missed.current) {
        refresh(document.visibilityState === "visible");
      }
    };
    document.addEventListener("visibilitychange", seen);
    return () => {
      source.close();
      document.removeEventListener("visibilitychange", seen);
      clearTimeout(soon.current);
      missed.current = null;
      clearInterval(polling);
    };
  }, [projectSlug, router]);
  return null;
}
