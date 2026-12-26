"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Reads the page again every 3 seconds for `ms`, then stops: what it waits for comes within seconds, or much later. */
export function RefreshFor({ ms }: { ms: number }) {
  const router = useRouter();
  useEffect(() => {
    const until = Date.now() + ms;
    const timer = setInterval(() => (Date.now() > until ? clearInterval(timer) : router.refresh()), 3_000);
    return () => clearInterval(timer);
  }, [ms, router]);
  return null;
}
