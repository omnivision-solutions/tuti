import { prisma } from "@tuti/db";
import { liveDomain, portalAddress as lookUpPortalAddress, type PortalAddress, projectWith } from "@tuti/jobs";

import { customDomainTarget } from "@/lib/custom-domains";
import { BASE_PATTERN } from "@/lib/portal-base";
import { type HostTarget, resolveHost } from "@/lib/hosts";

/**
 * Which portal a request's host is for, custom domains included (help.acme.com once it's
 * verified): the one place proxy.ts and the sign-in flows ask.
 */
export async function requestTarget(host: string | null): Promise<RequestTarget> {
  const target = resolveHost(host);
  if (target.kind !== "unknown" || !host || !customDomainTarget()) {
    return target;
  }
  const hostname = hostnameOf(host);
  const slug = await customDomainSlug(hostname);
  return slug ? { kind: "portal", slug, customDomain: hostname } : target;
}

/**
 * What a session started on a request's host is bound to (see server/auth/auth.ts): the project whose portal it is,
 * or "app" (Tuti's own portal under its path is the app host's); null, working nowhere, for a portal that
 * doesn't exist, an unknown host or none.
 */
export async function sessionBinding(host: string | null): Promise<string | null> {
  const target = await requestTarget(host);
  if (target.kind === "app") {
    return "app";
  }
  if (target.kind !== "portal") {
    return null;
  }
  const project = await prisma.project.findUnique({ where: { slug: target.slug }, select: { id: true } });
  return project?.id ?? null;
}

/** Whether a session bound to `boundTo` (see sessionBinding) works on `host`: the app's anywhere, a portal's on that portal only. */
export async function sessionWorksOn(boundTo: string | null | undefined, host: string | null): Promise<boolean> {
  return boundTo === "app" || (!!boundTo && boundTo === (await sessionBinding(host)));
}

/** A portal on its custom domain says which (its hostname). */
export type RequestTarget = Exclude<HostTarget, { kind: "portal" }> | { kind: "portal"; slug: string; customDomain?: string };

/** The host without its port, lowercase (help.acme.com:443 → help.acme.com). */
function hostnameOf(host: string) {
  return host.toLowerCase().replace(/:\d+$/, "");
}

/**
 * Lookups are kept for a few seconds, answers for unknown hosts too: every request to a custom
 * domain asks, and anyone can send any Host. So a removed domain stops (and a verified one starts)
 * within CACHE_MS on every server.
 */
const CACHE_MS = 10_000;
const MAX_CACHED = 5_000;
/**
 * On globalThis, not the module: Next.js bundles the proxy apart from the routes that change domains and sites (tRPC's),
 * each with its own copy of this module, so a change forgets the proxy's copy too on the server that made it (others
 * catch up within CACHE_MS). `forgets` counts forgetCustomDomain calls: a lookup that started before one doesn't keep
 * what it read.
 */
const shared = ((
  globalThis as {
    tutiCustomDomains?: {
      cache: Map<string, { slug: string | null; until: number }>;
      addresses: Map<string, { address: PortalAddress; until: number }>;
      mounts: Map<string, { mount: { origin: string; path: string } | null; until: number }>;
      forgets: number;
    };
  }
).tutiCustomDomains ??= { cache: new Map(), addresses: new Map(), mounts: new Map(), forgets: 0 });
const cache = shared.cache;

async function customDomainSlug(hostname: string): Promise<string | null> {
  const cached = cache.get(hostname);
  if (cached && cached.until > Date.now()) {
    return cached.slug;
  }
  const started = shared.forgets;
  const domain = await prisma.customDomain.findFirst({
    // Live ones only, on a plan with custom domains: the same ones links go to (see liveDomain, portalAddress).
    where: { hostname, ...liveDomain, project: projectWith("customDomain") },
    select: { project: { select: { slug: true } } },
  });
  if (cache.size >= MAX_CACHED) {
    cache.clear();
  }
  const slug = domain?.project.slug ?? null;
  if (shared.forgets === started) {
    cache.set(hostname, { slug, until: Date.now() + CACHE_MS });
  }
  return slug;
}

/**
 * A portal's public address, for every link Tuti makes to it: its custom domain once that's live,
 * else its Tuti address (see portalAddress in @tuti/jobs). Kept as long as host lookups.
 */
const addresses = shared.addresses;

export async function portalAddress(projectSlug: string): Promise<PortalAddress> {
  const cached = addresses.get(projectSlug);
  if (cached && cached.until > Date.now()) {
    return cached.address;
  }
  const started = shared.forgets;
  const address = await lookUpPortalAddress(projectSlug);
  if (shared.forgets === started) {
    if (addresses.size >= MAX_CACHED) {
      addresses.clear();
    }
    addresses.set(projectSlug, { address, until: Date.now() + CACHE_MS });
  }
  return address;
}
/**
 * Where a portal is on its team's site, once that's verified (see SiteMount): the site's origin and
 * the path; null for none. Kept as long as host lookups.
 */
export async function siteMount(projectSlug: string): Promise<{ origin: string; path: string } | null> {
  const cached = mounts.get(projectSlug);
  if (cached && cached.until > Date.now()) {
    return cached.mount;
  }
  const started = shared.forgets;
  // On a plan with it, like portalAddress.
  const row = await prisma.siteMount.findFirst({
    where: { project: { slug: projectSlug, ...projectWith("sitePath") }, verifiedAt: { not: null } },
    select: { origin: true, path: true },
  });
  const mount = row && BASE_PATTERN.test(row.path) ? row : null;
  if (shared.forgets === started) {
    if (mounts.size >= MAX_CACHED) {
      mounts.clear();
    }
    mounts.set(projectSlug, { mount, until: Date.now() + CACHE_MS });
  }
  return mount;
}
const mounts = shared.mounts;

/** Forgets what this server knows about `hostname` (after it's verified, removed or its certificate changed here). */
export function forgetCustomDomain(hostname: string) {
  shared.forgets++;
  cache.delete(hostname);
  // Which portal it was is gone with it: every address is looked up again.
  addresses.clear();
  mounts.clear();
}

/**
 * The answers of `type` at `name` (TXT, MX), from a DNS-over-HTTPS resolver (DNS_LOOKUP_URL,
 * Cloudflare's by default): fresh answers right after someone adds a record, whatever this server's
 * own resolver has kept. Throws when the resolver can't be asked.
 */
async function lookUp(name: string, type: "TXT" | "MX"): Promise<string[]> {
  const url = new URL(process.env.DNS_LOOKUP_URL || "https://cloudflare-dns.com/dns-query");
  url.searchParams.set("name", name);
  url.searchParams.set("type", type);
  const response = await fetch(url, { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(5_000) });
  if (!response.ok) {
    throw new Error(`DNS lookup answered ${response.status}`);
  }
  const { Status, Answer } = (await response.json()) as { Status: number; Answer?: { type: number; data: string }[] };
  // 3 is NXDOMAIN: no such name, so no records (yet).
  if (Status !== 0 && Status !== 3) {
    throw new Error(`DNS lookup failed (status ${Status})`);
  }
  return (Answer ?? []).filter((answer) => answer.type === (type === "TXT" ? 16 : 15)).map((answer) => answer.data);
}

/** The TXT records at `name`, each with its strings joined. */
export async function txtRecords(name: string): Promise<string[]> {
  return (await lookUp(name, "TXT")).map((data) => {
    // Quoted strings ("a" "b" is "ab"), as Cloudflare answers; some resolvers leave the quotes out.
    const parts = [...data.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((part) => part[1]!.replace(/\\(.)/g, "$1"));
    return parts.length > 0 ? parts.join("") : data;
  });
}

/** The mail servers `domain`'s MX records name ("10 aspmx.l.google.com." is aspmx.l.google.com), lowercase. */
export async function mxHosts(domain: string): Promise<string[]> {
  return (await lookUp(domain, "MX")).map((data) => data.split(/\s+/).at(-1)!.replace(/\.$/, "").toLowerCase()).filter(Boolean);
}

/** Where the site's check asks for the token, under the path (proxy.ts answers it). */
export const CHECK_PATH = "/.well-known/tuti-site";

/**
 * What the portal's Tuti address answers at <path>/.well-known/tuti-site, for `slug`'s site mount at
 * `path` (verified or not); without `path`, at /_tuti/.well-known/tuti-site, for its mount wherever it is.
 */
export async function siteCheckToken(slug: string, path?: string): Promise<string | null> {
  const mount = await prisma.siteMount.findFirst({ where: { project: { slug }, ...(path && { path }) }, select: { verificationToken: true } });
  return mount && `tuti-site=${mount.verificationToken}`;
}
