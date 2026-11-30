"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { refusalOr, useTRPCClient } from "@/components/trpc";
import { Button } from "@/components/ui/button";

/** "Add to my account" on the redeem page: claims the license, then Licenses, or says why not. */
export function RedeemLicense({ claim }: { claim: string }) {
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const trpc = useTRPCClient();
  const router = useRouter();
  const add = () =>
    startTransition(async () => {
      try {
        await trpc.account.claimLicense.mutate({ claim });
      } catch (error) {
        setError(refusalOr(error, "Couldn't reach Tuti. Try again."));
        return;
      }
      router.push("/app/licenses");
    });
  return (
    <div className="flex flex-col gap-3">
      <Button className="self-start" disabled={pending} focusableWhenDisabled onClick={add}>
        {pending ? "Adding…" : "Add to my account"}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
