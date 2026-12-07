"use client";

import { useEffect } from "react";

import { WIDGET_WIDE_MESSAGE } from "@/lib/widget-messages";

/** Asks the loader to widen the floating panel while this is on the panel's page (one item showing), and to narrow it as it goes. */
export function WidgetWide() {
  useEffect(() => {
    const say = (wide: boolean) => window.parent.postMessage({ type: WIDGET_WIDE_MESSAGE, wide }, "*");
    const gone = () => say(false);
    say(true);
    window.addEventListener("pagehide", gone);
    return () => {
      window.removeEventListener("pagehide", gone);
      gone();
    };
  }, []);
  return null;
}
