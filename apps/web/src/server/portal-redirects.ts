import { prisma } from "@tuti/db";

import { redirectFrom, redirectKey } from "@/lib/portal-redirects";

/**
 * A portal's redirects (Settings → Domain → Redirects), for proxy.ts on every portal request: kept for a
 * few seconds per portal. On globalThis, not the module: Next.js bundles the proxy apart from the routes
 * that change them (tRPC's), each with its own copy of this module, so forgetting them reaches the
 * proxy's copy too on the server that made the change (others catch up within CACHE_MS).
 */
const CACHE_MS = 10_000;
const MAX_CACHED = 5_000;
const shared = ((globalThis as { tutiPortalRedirects?: { cache: Map<string, { rules: Map<string, string>; until: number }>; forgets: number } }).tutiPortalRedirects ??= {
  cache: new Map(),
  forgets: 0,
});
const cache = shared.cache;

/** Where a request for `path` on `slug`'s portal goes, or null when no rule takes it. */
export async function redirectFor(slug: string, path: string): Promise<string | null> {
  let cached = cache.get(slug);
  if (!cached || cached.until <= Date.now()) {
    const started = shared.forgets;
    const rows = await prisma.portalRedirect.findMany({ where: { project: { slug } }, select: { from: true, to: true } });
    // Not a rule saved before its address became one of the portal's own (e.g. /llms-full.txt): the portal's wins.
    const rules = rows.filter((row) => "from" in redirectFrom(row.from)).map((row) => [row.from, row.to] as const);
    cached = { rules: new Map(rules), until: Date.now() + CACHE_MS };
    if (shared.forgets === started) {
      if (cache.size >= MAX_CACHED) {
        cache.clear();
      }
      cache.set(slug, cached);
    }
  }
  return cached.rules.size > 0 ? (cached.rules.get(redirectKey(path)) ?? null) : null;
}

/** After a portal's redirects change. */
export function forgetRedirects(slug: string) {
  shared.forgets++;
  cache.delete(slug);
}
