"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { usePortalHref } from "@/components/portal-base";
import { buttonVariants } from "@/components/ui/button";
import { WIDGET_IDENTIFY_MESSAGE, WIDGET_READY_MESSAGE } from "@/lib/widget-messages";
import { pagesMoved } from "@/lib/widget-nobody-shown";
import { alone, useTRPCClient } from "@/components/trpc";
import { useTranslations } from "next-intl";

/**
 * The widget's panel for a private portal, to someone who may not read it. When the customer's
 * page signs its users in (Tuti.identify), its token signs them in here too (widgetSignIn sets the
 * panel's reader cookie) and the panel reloads to show the portal; otherwise they can sign in on
 * the portal in a new tab.
 */
export function WidgetLocked() {
  const t = useTranslations("widget");
  const router = useRouter();
  const client = useTRPCClient();
  const at = usePortalHref();

  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      const data = event.data as { type?: unknown; token?: unknown } | null;
      if (event.source !== window.parent || data?.type !== WIDGET_IDENTIFY_MESSAGE || typeof data.token !== "string") {
        return;
      }
      pagesMoved();
      // On the portal the panel is (widgetSession.signIn); refused or unreached, it stays locked.
      const signed = await client.widgetSession.signIn.mutate({ token: data.token }, alone).catch(() => null);
      if (signed?.person) {
        router.refresh();
      }
    };
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ type: WIDGET_READY_MESSAGE }, "*");
    return () => window.removeEventListener("message", onMessage);
  }, [client, router]);

  return (
    <div className="flex flex-col items-start gap-3">
      <p className="text-sm text-muted-foreground">{t("lockedLine")}</p>
      <a href={at("/sign-in")} target="_blank" rel="noreferrer" className={buttonVariants()}>
        {t("signIn")}
      </a>
    </div>
  );
}
