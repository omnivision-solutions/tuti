"use client";

import { XIcon } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { WIDGET_CLOSABLE_MESSAGE, WIDGET_CLOSE_MESSAGE, WIDGET_FRAME_NAME, widgetFrame } from "@/lib/widget-messages";
import { useTranslations } from "next-intl";

/** A string as a script's literal: JSON's quoting, and nothing that could end the script tag or the line. */
const literal = (value: string) =>
  JSON.stringify(value).replace(/[<>/\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/**
 * Escape anywhere in the panel (one no control has handled: closing the details' / menu closes only that), or a click on its Close, asks the loader on the customer's page to close it. In the
 * page's HTML, so it works from the moment the panel shows: a press before the page's scripts run isn't lost. Nor one
 * while React is hydrating the page, which stops a key press bound for a part it hasn't hydrated from going further:
 * Escape is caught on its way in and judged once it's been handled. Not in an inline panel (its frame's name says so).
 */
const CLOSE_SCRIPT = `(function(){var m=${WIDGET_FRAME_NAME}.exec(window.name);if(m&&m[1]==="tuti-inline")return;function c(){parent.postMessage(${literal(WIDGET_CLOSE_MESSAGE)},"*")}addEventListener("keydown",function(e){if(e.key==="Escape")setTimeout(function(){if(!e.defaultPrevented)c()})},true);addEventListener("click",function(e){var t=e.target;if(t&&t.closest&&t.closest("[data-widget-close]"))c()})})()`;

const noSubscription = () => () => {};

/**
 * Tells the loader its Close is here (on a phone it hides its own, kept for a page that never comes),
 * and that it's gone once it is: the page goes away (a tab loading as a whole new page, which may fail),
 * or this Close does (the page's error screen took its place). A page the browser kept (back/forward)
 * says it's here again when it's shown. Returns the cleanup.
 */
export function announceClose(window: Pick<Window, "addEventListener" | "removeEventListener"> & { parent: Pick<Window, "postMessage"> }) {
  const here = () => window.parent.postMessage(WIDGET_CLOSABLE_MESSAGE, "*");
  const gone = () => window.parent.postMessage({ type: WIDGET_CLOSABLE_MESSAGE, closable: false }, "*");
  const back = (event: Event) => (event as PageTransitionEvent).persisted && here();
  here();
  window.addEventListener("pagehide", gone);
  window.addEventListener("pageshow", back);
  return () => {
    window.removeEventListener("pagehide", gone);
    window.removeEventListener("pageshow", back);
    gone();
  };
}

/**
 * The widget's close button; Escape anywhere in the panel closes it too (both CLOSE_SCRIPT's). Not in an inline
 * panel (in the customer's page, with nothing to close): the loader opens it with
 * `display=inline` (`inline`), and names its iframe, which keeps that name on the pages
 * it goes to next.
 */
export function WidgetClose({ inline, over, className }: {
  inline: boolean;
  /**
   * A second Close, over a page that has its own (the assistant's, over the tab's): the page's script hears its click, and
   * the page's own Close has told the loader, which mustn't hear it's gone as this one goes (on a phone its stand-in
   * would come up over a page that can be closed).
   */
  over?: boolean;
  className?: string;
}) {
  const t = useTranslations("widget");
  const hidden = useSyncExternalStore(
    noSubscription,
    () => inline || widgetFrame(window.name).inline,
    () => inline,
  );
  useEffect(() => {
    if (hidden || over) {
      return;
    }
    return announceClose(window);
  }, [hidden, over]);

  if (hidden) {
    return null;
  }
  return (
    <>
      {/* A fixed script: nothing in it comes from the request. Rendered by the server only (React doesn't run it after). */}
      {!over && <script dangerouslySetInnerHTML={{ __html: CLOSE_SCRIPT }} />}
      <Button variant="ghost" size="icon-sm" data-widget-close aria-label={t("close")} className={className}>
        <XIcon />
      </Button>
    </>
  );
}
