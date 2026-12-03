"use client";

import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import { toast } from "sonner";

import { useRefreshingSave } from "@/components/refreshing-save";
import { Button } from "@/components/ui/button";

/** Reporting → Broken links' "Check now" (docs.checkLinks); while a check runs, the page is read again every few seconds till it ends. */
export function CheckLinksButton({ projectSlug, checking }: { projectSlug: string; checking: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { client, save } = useRefreshingSave();
  useEffect(() => {
    if (!checking) {
      return;
    }
    const timer = setInterval(() => router.refresh(), 3_000);
    return () => clearInterval(timer);
  }, [checking, router]);
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={checking || pending}
      // Keeps focus where it was while the check runs.
      focusableWhenDisabled
      onClick={() =>
        startTransition(async () => {
          const { error } = await save(() => client.docs.checkLinks.mutate({ project: projectSlug }));
          if (error) {
            toast.error(error);
          }
        })
      }
    >
      Check now
    </Button>
  );
}
