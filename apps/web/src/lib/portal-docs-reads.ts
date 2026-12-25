import { headers } from "next/headers";
import { cache } from "react";

import { CUSTOMIZE } from "@/lib/portal-base";
import { startPortalShell } from "@/lib/portal-shell-metadata";
import { MAX_DOCS_SLUG } from "@/server/operations/docs-portal";
import { serverCaller, unlessForbidden } from "@/server/trpc/server";

/** Whether an address's part could name a docs page: not too long, and no NUL (Postgres can't hold one). */
export const docsName = (part: string) => part.length <= MAX_DOCS_SLUG && !part.includes("\0");

/**
 * A docs page as this reader sees it (docs.portalPage), once per request (the page, its metadata and the tabs' row): none
 * for /help/<slug> with no page they may see, or a slug no page could have.
 */
export const portalDocsPage = cache(async (project: string, slug: string | null) => {
  if (slug !== null && !docsName(slug)) {
    return null;
  }
  startPortalShell();
  // Customize's preview shows Popular articles as its unsaved setting says.
  const preview = (await headers()).get(CUSTOMIZE.header) === CUSTOMIZE.value;
  return unlessForbidden((caller) => caller.docs.portalPage({ project, slug, preview }));
});

/** An API reference's operation as this reader sees it (docs.portalOperation), once per request; none for a name no page could have. */
export const portalDocsOperation = cache(async (project: string, reference: string, operation: string) => {
  if (!docsName(reference) || !docsName(operation)) {
    return null;
  }
  startPortalShell();
  return unlessForbidden((caller) => caller.docs.portalOperation({ project, reference, operation }));
});

/** `?q=` on /help, as its search takes it: up to 200 characters, without a NUL (Postgres can't hold one); none, "". */
export const docsSearchQuery = (q: string | string[] | undefined) => (typeof q === "string" ? q.replaceAll("\0", "").trim().slice(0, 200) : "");

/** /help?q='s search as this reader sees it (docs.portalSearch), once per request: the page and the tabs' row beside it. */
export const portalDocsSearch = cache(async (project: string, q: string) => (await serverCaller()).docs.portalSearch({ project, q }));

export type PortalDocsPage = NonNullable<Awaited<ReturnType<typeof portalDocsPage>>>;
export type PortalDocsView = PortalDocsPage["view"];
export type PortalDocsOperation = NonNullable<Awaited<ReturnType<typeof portalDocsOperation>>>;
