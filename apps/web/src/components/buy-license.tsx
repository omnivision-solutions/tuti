"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { refusalOr, useTRPCClient } from "@/components/trpc";
import { Button } from "@/components/ui/button";

/**
 * tuti.so/app/license's Buy buttons: on to Stripe's checkout for the licence the link names, or why not (a page from
 * before it was licensed, say: refreshed, it shows how it is now).
 */
export function BuyLicense({ ids, month, year }: { ids: { installation: string; project: string; claim?: string }; month: number | null; year: number | null }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const buy = (interval: "month" | "year") =>
    startTransition(async () => {
      setError(undefined);
      try {
        const { url } = await trpc.licenseCheckout.start.mutate({ installation: ids.installation, projectId: ids.project, claim: ids.claim, interval });
        window.location.assign(url);
      } catch (error) {
        setError(refusalOr(error, "Couldn't open Stripe's checkout. Try again in a moment."));
        router.refresh();
      }
    });
  return (
    <>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {month !== null && (
          <Button disabled={pending} focusableWhenDisabled onClick={() => buy("month")}>
            Buy for ${month} a month
          </Button>
        )}
        {year !== null && (
          <Button disabled={pending} focusableWhenDisabled variant={month !== null ? "outline" : "default"} onClick={() => buy("year")}>
            Buy for ${year} a year
          </Button>
        )}
      </div>
    </>
  );
}
