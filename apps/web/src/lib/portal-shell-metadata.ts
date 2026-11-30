import type { Metadata } from "next";

import { type PageSite, pageMetadata } from "@/lib/portal-page-metadata";
import { portalLanguage } from "@/lib/portal-request";
import { serverCaller } from "@/server/trpc/server";

/**
 * A portal page's search listing and link card (pageMetadata), its portal's shell read through the router (portal.shell).
 * Apart from the builder: the server's own callers of it (server/portal-metadata.ts) mustn't reach the router.
 */
export async function shellPageMetadata(page: Parameters<typeof pageMetadata>[2]): Promise<Metadata> {
  const [shell, request] = await Promise.all([(await serverCaller()).portal.shell({}), portalLanguage()]);
  return pageMetadata(shell as PageSite, request, page);
}
