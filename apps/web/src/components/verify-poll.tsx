"use client";

import { TRPCClientError } from "@trpc/client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { useTRPCClient } from "@/components/trpc";

/** How often the Verify panel asks while a run goes. */
export const VERIFY_POLL_MS = 5_000;

/**
 * While an article's latest Verify run goes, the panel asks every few seconds (articles.settleVerifications, which marks
 * one whose job died as not finished) and reads the page again once it's over, till the page shows it over (this goes,
 * or comes back for a newer run: keyed on the run). The page's read writes nothing, so this is what settles a stopped
 * run.
 */
export function VerifyPoll({ projectSlug, slug }: { projectSlug: string; slug: string }) {
  const client = useTRPCClient();
  const router = useRouter();
  useEffect(() => {
    // Left (another page, the panel closed) while an answer is on its way: it's not acted on there.
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    // The next ask a while after this one's answer, never while one is on its way (a slow server gets one at a time).
    const ask = async () => {
      const answer = await client.articles.settleVerifications.mutate({ project: projectSlug, slug }).then(
        (result) => result,
        // The article gone, off the team now, or signed out: nothing more to ask. A dropped connection is asked again.
        (error: unknown) => (error instanceof TRPCClientError && [401, 403, 404].includes(error.data?.httpStatus) ? { running: false, gone: true } : null),
      );
      if (cancelled || (answer && "gone" in answer)) {
        return;
      }
      if (answer && !answer.running) {
        // Over: the page read again, and asked again until it shows so (a refresh that didn't arrive is tried again).
        router.refresh();
      }
      timer = setTimeout(ask, VERIFY_POLL_MS);
    };
    timer = setTimeout(ask, VERIFY_POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, router, projectSlug, slug]);
  return null;
}
