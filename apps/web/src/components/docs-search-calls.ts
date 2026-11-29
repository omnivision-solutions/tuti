"use client";

import { useMemo } from "react";

import { useTRPCClient } from "@/components/trpc";

/**
 * The portal's and the widget's search box (readerDocs.search and readerDocs.logSearch through /api/trpc), as the page's
 * reader (its cookies): `search` answers what they may read that matches, or throws when it couldn't search (offline, a
 * refusal); `log` counts what they searched for in the team's insights, never failing the page.
 */
export function useDocsSearch() {
  const client = useTRPCClient();
  return useMemo(
    () => ({
      search: (project: string, q: string, operations?: boolean) => client.readerDocs.search.query({ project, q, operations }).then(({ results }) => results),
      log: (project: string, q: string, results: number) => void client.readerDocs.logSearch.mutate({ project, q, results }).catch(() => {}),
    }),
    [client],
  );
}
