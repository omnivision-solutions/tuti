"use client";

import { useEffect } from "react";

import { useDocsSearch } from "@/components/docs-search-calls";

/** history.state's mark that this entry's search was counted: Back to it (restored, mounted again) counts nothing. */
const LOGGED = "docsSearchLogged";

/**
 * Counts /docs?q='s search in the team's insights (readerDocs.logSearch) once the reader has its results: from the
 * browser, once per visit to the results (one history entry), so the page's read changes nothing. `results`: how many
 * the page shows (a failed search is none).
 */
export function DocsSearchLog({ project, q, results }: { project: string; q: string; results: number }) {
  const { log } = useDocsSearch();
  useEffect(() => {
    if (window.history.state?.[LOGGED] === q) {
      return;
    }
    // Next keeps its own keys in the state (app-router.js copies them into what's replaced).
    window.history.replaceState({ ...window.history.state, [LOGGED]: q }, "");
    log(project, q, results);
  }, [log, project, q, results]);
  return null;
}
