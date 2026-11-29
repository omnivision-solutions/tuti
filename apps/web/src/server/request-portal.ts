import { appPortalMount } from "@/lib/app-portal";
import { BASE_HEADER } from "@/lib/portal-base";

import { requestTarget } from "./custom-domains";

/**
 * The portal a request came to: its host's (a portal's address, or its custom domain), or on the app's own host, Tuti's
 * own portal under its path (lib/app-portal.ts), which the proxy forwards with that path (BASE_HEADER), as auth.ts reads it.
 */
export async function portalOfRequest(requestHeaders: Headers): Promise<{ slug: string | null; onApp: boolean }> {
  const target = await requestTarget(requestHeaders.get("host"));
  if (target.kind === "portal") {
    return { slug: target.slug, onApp: false };
  }
  const own = appPortalMount();
  if (target.kind === "app" && own && requestHeaders.get(BASE_HEADER) === own.path) {
    return { slug: own.slug, onApp: false };
  }
  return { slug: null, onApp: target.kind === "app" };
}
