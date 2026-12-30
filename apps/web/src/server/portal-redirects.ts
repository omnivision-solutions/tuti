import { prisma } from "@tuti/db";

import { redirectFrom, redirectKey } from "@/lib/portal-redirects";

/**
 * A portal's redirects (Settings → Address → Redirects), for proxy.ts on every portal request: kept for a
 * few seconds per portal. On globalThis, not the module: Next.js bundles the proxy apart from the routes
 * that change them (tRPC's), each with its own copy of this module, so forgetting them reaches the
 * proxy's copy too on the server that made the change (others catch up within CACHE_MS).
 */
const CACHE_MS = 10_000;
const IMPORTING_MS = 1_000;
const MAX_CACHED = 5_000;
/** A portal's team rules, and (`imported`) its project when it has an import's (null: none, so no lookup needed). */
type Cached = { rules: Map<string, string>; imported: string | null; until: number };
const shared = ((globalThis as { tutiPortalRedirects?: { cache: Map<string, Cached>; forgets: number } }).tutiPortalRedirects ??= {
  cache: new Map(),
  forgets: 0,
});
const cache = shared.cache;

/**
 * The portal's redirects as cached: read again after CACHE_MS, or once forgotten. While an import runs (it's adding
 * them, from the worker, which can't forget them here) after IMPORTING_MS, so old addresses answer about as soon as they're in.
 */
async function portalRedirects(slug: string): Promise<Cached> {
  let cached = cache.get(slug);
  if (!cached || cached.until <= Date.now()) {
    const started = shared.forgets;
    const project = await prisma.project.findUnique({
      where: { slug },
      select: {
        id: true,
        portalRedirects: { select: { from: true, to: true } },
        // In its index's order: with none given Prisma asks for them by id, and Postgres reads every project's.
        importedRedirects: { orderBy: { from: "asc" }, take: 1, select: { id: true } },
        dataImports: { where: { state: "RUNNING" }, take: 1, select: { id: true } },
      },
    });
    // Not a rule saved before its address became one of the portal's own (e.g. /llms-full.txt): the portal's wins.
    const rules = (project?.portalRedirects ?? []).filter((row) => "from" in redirectFrom(row.from)).map((row) => [row.from, row.to] as const);
    cached = { rules: new Map(rules), imported: project?.importedRedirects.length ? project.id : null, until: Date.now() + (project?.dataImports.length ? IMPORTING_MS : CACHE_MS) };
    if (shared.forgets === started) {
      if (cache.size >= MAX_CACHED) {
        cache.clear();
      }
      cache.set(slug, cached);
    }
  }
  return cached;
}

/** Where a request for `path` on `slug`'s portal goes, or null when no rule takes it. */
export async function redirectFor(slug: string, path: string): Promise<string | null> {
  const { rules } = await portalRedirects(slug);
  return rules.size > 0 ? (rules.get(redirectKey(path)) ?? null) : null;
}

/** After a portal's redirects change (the team's, or an import's removed), and as an import starts (what was kept is from before it). */
export function forgetRedirects(slug: string) {
  shared.forgets++;
  cache.delete(slug);
}

/**
 * Where an API import's old address (docs/plan.md L19) sends `path`, the request's whole path (a language's prefix and
 * all), or null: one exact rule, by the (projectId, from) index, never a scan; none asked for a portal without any (as
 * cached with its rules, so an import's first ones answer within CACHE_MS). proxy.ts asks only for a path the portal has
 * no page for and no team rule takes.
 */
/** Whether `slug`'s portal has any imported redirect, as cached: none, and nothing need be looked up. */
export async function hasImportedRedirects(slug: string): Promise<boolean> {
  return (await portalRedirects(slug)).imported !== null;
}

export async function importedRedirect(slug: string, path: string): Promise<string | null> {
  const { imported } = await portalRedirects(slug);
  if (!imported) {
    return null;
  }
  const rule = await prisma.importedRedirect.findUnique({ where: { projectId_from: { projectId: imported, from: redirectKey(path) } }, select: { to: true } });
  return rule?.to ?? null;
}
