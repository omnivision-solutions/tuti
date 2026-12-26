import type { Metadata } from "next";
import { cache } from "react";

import { type PageSite, pageMetadata } from "@/lib/portal-page-metadata";
import { portalLanguage } from "@/lib/portal-request";
import { serverCaller } from "@/server/trpc/server";

/** The portal's shell for this request (portal.shell), once per request. */
export const portalShell = cache(async () => (await serverCaller()).portal.shell({}));

/**
 * Starts the shell's read beside a page's own, for the metadata that needs it after (shellPageMetadata). A failure is
 * thrown where the shell is awaited, not here.
 */
export const startPortalShell = () => void portalShell().catch(() => {});

/**
 * A portal page's search listing and link card (pageMetadata), its portal's shell read through the router (portal.shell).
 * Apart from the builder: the server's own callers of it (server/portal-metadata.ts) mustn't reach the router.
 */
export async function shellPageMetadata(page: Parameters<typeof pageMetadata>[2]): Promise<Metadata> {
  const [shell, request] = await Promise.all([portalShell(), portalLanguage()]);
  return pageMetadata(shell as PageSite, request, page);
}
