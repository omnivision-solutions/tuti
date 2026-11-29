"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { useTRPCClient } from "@/components/trpc";

/**
 * Screenshots a run took but didn't put in the text (an older worker's, during a deploy, or a job that died): placed
 * once as the editor opens (articles.screenshotsStatus places them), and the page refreshed if that saved a new version
 * (`revision`: the one it shows). The page's read writes nothing, so this is what places them.
 */
export function LeftoverScreenshots({ projectSlug, slug, revision }: { projectSlug: string; slug: string; revision: string | null }) {
  const client = useTRPCClient();
  const router = useRouter();
  useEffect(() => {
    let current = true;
    client.articles.screenshotsStatus.mutate({ project: projectSlug, slug }).then(
      ({ savedAt }) => {
        if (current && savedAt !== revision) {
          router.refresh();
        }
      },
      // Not placed now (the connection, the article gone): the next look at the editor tries again.
      () => {},
    );
    return () => {
      current = false;
    };
  }, [client, router, projectSlug, slug, revision]);
  return null;
}
