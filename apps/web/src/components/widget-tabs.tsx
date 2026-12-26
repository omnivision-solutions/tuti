"use client";

import Link from "@/components/link";
import { useRouter } from "next/navigation";
import { type ComponentProps, createContext, type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

/** A tab shown from a prefetch older than this is read again as it arrives. */
const FRESH_MS = 30_000;

const Lit = createContext<{ lit: string; press: (tab: string) => void; prefetch: boolean }>({ lit: "", press: () => {}, prefetch: false });

/** The fewest milliseconds seen between a view's render on the server and its arrival here: the clocks' difference. */
let lag = Infinity;
/** A refresh this asked for is on its way: the view it brings was read just now, whatever the clocks say. */
let refreshing = false;

/**
 * The tab bar's links (WidgetTabLink), each prefetched in full while the bar shows, so another tab opens without the
 * server. The clicked one lights at once (its pill sliding to it), before its screen arrives; the open tab (`tab`, the
 * address's) lights again as the next view arrives, by a click, Back or Forward or a link in the screen. A tab shown from a prefetch
 * older than FRESH_MS (`renderedAt`, when the server rendered it) is read again, so it's as fresh as when every click
 * asked the server. A panel in the page (`inline`, on every page view of it) prefetches them only once the visitor
 * comes to it: a pointer moving in it, a press or focus in it.
 */
export function WidgetTabs({ tab, renderedAt, inline, children }: { tab: string; renderedAt: number; inline: boolean; children: ReactNode }) {
  const router = useRouter();
  const [prefetch, setPrefetch] = useState(!inline);
  useEffect(() => {
    if (prefetch) {
      return;
    }
    const used = () => setPrefetch(true);
    // A pointer moving, not just over it: a resting one is "over" whatever is laid out or scrolled under it.
    const events = ["pointermove", "pointerdown", "focusin"] as const;
    events.forEach((event) => document.addEventListener(event, used, { once: true }));
    return () => events.forEach((event) => document.removeEventListener(event, used));
  }, [prefetch]);
  // The view shown: two tabs read ahead together can be rendered in the same millisecond, but not one tab twice.
  const view = `${tab}:${renderedAt}`;
  // Lit until the next view arrives (its render), whichever it is: one within the same tab (a search) replacing the click too.
  const [state, setState] = useState({ at: view, lit: tab });
  if (state.at !== view) {
    setState({ at: view, lit: tab });
  }
  // Where the pill was as the click came: it slides from there (a FLIP: the browser's view transitions come only with a screen).
  const from = useRef<number | null>(null);
  const lit = state.at === view ? state.lit : tab;
  useLayoutEffect(() => {
    const pill = document.querySelector<HTMLElement>(".widget-tab-pill");
    const left = from.current;
    from.current = null;
    if (!pill || left === null || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    const by = left - pill.getBoundingClientRect().left;
    if (by !== 0) {
      // Out of the view transition the screen's arrival starts meanwhile: as its own layer there, it would stop where it
      // was as that began and jump to the tab as it ended. Left in the tab bar's, it slides on. Named again once that's
      // over: named between its two captures, it would fade in as if the bar had just come.
      pill.style.viewTransitionName = "none";
      pill.animate([{ translate: `${by}px 0` }, { translate: "0 0" }], { duration: 200, easing: "cubic-bezier(0.32, 0.72, 0, 1)" }).onfinish = () => {
        (document.activeViewTransition?.finished ?? Promise.resolve()).finally(() => {
          pill.style.viewTransitionName = "";
        });
      };
    }
  }, [lit]);
  // As the bar shows (back from an item too, whose Back may bring a tab's prefetch again) and as its view changes.
  useEffect(() => {
    const since = Date.now() - renderedAt;
    // The view its own refresh brought sets the clocks' difference afresh (the panel's clock may have jumped since):
    // at most one refresh for each stale view, never one after another.
    lag = refreshing ? since : Math.min(lag, since);
    refreshing = false;
    let shown = true;
    if (since - lag > FRESH_MS) {
      const refresh = () => {
        // Not once another view, or one without the bar (an item), has taken its place.
        if (shown) {
          refreshing = true;
          router.refresh();
        }
      };
      // After its move: a refresh's commit would cut it short.
      const moving = document.activeViewTransition;
      if (moving) {
        moving.finished.finally(refresh);
      } else {
        refresh();
      }
    }
    return () => {
      shown = false;
    };
  }, [view, renderedAt, router]);
  // Gone (an item opened) before its refresh came back, which then never shows here: the next bar's view isn't that refresh's.
  useEffect(
    () => () => {
      refreshing = false;
    },
    [],
  );
  const press = (key: string) => {
    if (key !== lit) {
      from.current = document.querySelector(".widget-tab-pill")?.getBoundingClientRect().left ?? null;
      setState({ at: view, lit: key });
    }
  };
  return <Lit value={{ lit, press, prefetch }}>{children}</Lit>;
}

/**
 * A tab's link, prefetched in full (once WidgetTabs says so): `litClassName` from its click (its `aria-current` stays the address's: what's shown),
 * else `unlitClassName`.
 */
export function WidgetTabLink({
  tab,
  className,
  litClassName,
  unlitClassName,
  onClick,
  ...props
}: ComponentProps<typeof Link> & { tab: string; litClassName: string; unlitClassName: string }) {
  const { lit, press, prefetch } = useContext(Lit);
  return (
    <Link
      {...props}
      prefetch={prefetch}
      className={`${className ?? ""} ${lit === tab ? litClassName : unlitClassName}`}
      onClick={(event) => {
        onClick?.(event);
        // A click that opens a new tab or window (or one stopped) leaves this one where it is.
        if (!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
          press(tab);
        }
      }}
    />
  );
}

/** What shows only on the lit tab (its pill). */
export function WidgetTabLit({ tab, children }: { tab: string; children: ReactNode }) {
  return useContext(Lit).lit === tab ? children : null;
}
