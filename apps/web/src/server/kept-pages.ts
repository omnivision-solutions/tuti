import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";
import http from "node:http";
import { buffer } from "node:stream/consumers";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

import { prisma } from "@tuti/db";
import { config, log } from "@tuti/shared";
import type { NextRequest } from "next/server";

import { portalUrl } from "@/lib/hosts";
import { LANGUAGE_COOKIE } from "@/lib/reader-language";
import { READER_COOKIE } from "@/lib/reader-cookie";

import { forgetPortal } from "./custom-domains";
import { forgetLanguages } from "./language-addresses";
import { renewLicenseDaily } from "./license-renewal";

/**
 * Help center articles' pages as this server sends them to someone signed out, kept in its memory and sent again while
 * nothing they're made of has changed: making one takes most of the server's one thread for 50 to 300 ms. Never by the
 * clock: the database is asked on every request (CHECK), after everything proxy.ts checks as always. A kept page is only
 * ever what this server answered itself (render) to a request with no session, nor anything else of a visitor's, so
 * nobody's request can put something in it. Whatever is in doubt, the page is made as always.
 */
type Page = { body: Buffer<ArrayBuffer>; headers: Record<string, string> };
/** A page asked for at `version` (`page`: from the second time on; null for one that isn't kept), until `until` at most. */
type Entry = { version: string; until: number; bytes: number; page?: Promise<Page | null> };

/** Least recently used first. In the proxy's module, which alone uses it: a new process (a release, new settings) starts empty. */
const entries = new Map<string, Entry>();
let used = 0;

/**
 * Made again after this whatever the check says: for what changes by the clock with nothing written (a licence's end), and
 * so images' signed links, which last an hour or more, never run out.
 */
const KEEP_MS = 5 * 60_000;
/** After a page couldn't be made to keep. */
const RETRY_MS = 10_000;
/** How long the check may take, and making a page to keep: past it, the page is made as always. */
const CHECK_MS = 2_000;
const RENDER_MS = 15_000;
/** What an entry takes besides its page: its key and headers. */
const ENTRY_BYTES = 2_000;

/** `project`'s columns that writes change often and no article's page shows. Any other, a new one too, changes the version. */
const NOT_SHOWN =
  "{updatedAt,conversationCount,postCount,changelogCount,widgetSeenAt,aiCreditDebt,licenseCheckedAt,changelogAiCount,changelogAiHour,aiImagesCount,aiImagesHour}";
/**
 * Rows' ids with their `xmin`, the transaction that wrote each: every committed write to a row changes it, whoever makes it
 * (this app, the worker, the release before, psql), and a deleted or added row changes the count.
 */
const rows = (table: string, id = "t.id", from = `${table} t WHERE t."projectId" = p.id`) =>
  `(SELECT count(*) || ':' || bit_xor(hashtextextended(${id}, t.xmin::text::bigint)) FROM ${from})`;
const groupsOf = (table: string, key: string) => rows(table, `t."${key}" || t."groupId"`, `reader_group r JOIN ${table} t ON t."groupId" = r.id WHERE r."projectId" = p.id`);
/**
 * The version of everything an article's page is made of, for a public portal's published article ($2: its slug, in any
 * language); no row for anything else. kept-pages.db.test.ts fails on a table or a column a page reads that isn't here. Not
 * a slug that's a tab's too: a tab's page shows more. The server's start: two databases (one restored, or taking over) can
 * give the same numbers to different writes.
 */
const CHECK = `
SELECT p."trialEndsAt", md5(concat_ws('|', pg_postmaster_start_time(), (to_jsonb(p) - '${NOT_SHOWN}'::text[])::text,
  (SELECT string_agg(xmin::text, ',') FROM installation),
  ${["article", "article_translation", "article_old_slug", "collection", "docs_tab", "docs_redirect", "api_reference", "board", "reader_group", "custom_domain", "site_mount"].map((table) => rows(table)).join(",\n  ")},
  ${rows("project_language", "t.code")},
  ${groupsOf("article_group", "articleId")}, ${groupsOf("collection_group", "collectionId")}, ${groupsOf("tab_group", "tabId")},
  ${rows("media", "t.id", `media t WHERE t.id IN (p."brandLogoId", p."brandLogoDarkId", p."brandFaviconId", p."seoImageId")`)}
)) AS version
FROM project p
WHERE p.slug = $1 AND p."portalAccess" = 'PUBLIC'
  AND NOT EXISTS (SELECT 1 FROM docs_tab WHERE "projectId" = p.id AND slug = $2)
  AND (EXISTS (SELECT 1 FROM article WHERE "projectId" = p.id AND slug = $2 AND "publishedAt" IS NOT NULL AND "deletedAt" IS NULL AND listing IN ('EVERYWHERE', 'UNLISTED'))
    OR EXISTS (SELECT 1 FROM article_translation WHERE "projectId" = p.id AND slug = $2 AND "publishedAt" IS NOT NULL))`;

async function versionOf(project: string, article: string): Promise<string | null> {
  const [found] = await prisma.$queryRawUnsafe<{ version: string; trialEndsAt: Date | null }[]>(CHECK, project, article);
  // A trial ends with nothing written: by this server's clock, as the page has it (effectivePlan).
  return found ? `${found.version} ${!!found.trialEndsAt && found.trialEndsAt > new Date()}` : null;
}

/** The header with which this server asks itself for a page to keep (render), and proxy.ts answers which portal's it is. */
const RENDERING = "x-tuti-kept-page";
const secret = randomUUID();
/** For proxy.ts: whether a request is render's own. */
export const isRendering = (headers: Headers) => headers.get(RENDERING) === secret;
/** For proxy.ts: marks the answer to one, as `slug`'s portal's. */
export const markRendered = (headers: Headers, slug: string) => headers.set(RENDERING, slug);

const COOKIES = new RegExp(`^(${READER_COOKIE}|${LANGUAGE_COOKIE})=[\\w-]*$`);

/**
 * Whether a request for an article's page (`article`: its slug, `segment` as the address has it) may get a kept one: only
 * a browser opening it as a page at its plain address, carrying nothing but the two cookies its page doesn't read.
 */
function mayGetKept({ method, headers, nextUrl }: NextRequest, slug: string, segment: string, article: string): boolean {
  const cookies = headers.get("cookie");
  const host = /^[a-z0-9.-]+(?::(\d+))?$/.exec(headers.get("host") ?? "");
  return (
    process.env.NODE_ENV === "production" &&
    method === "GET" &&
    // Not the router's requests, which want something else at the same address: Next.js keeps its own headers from the proxy.
    headers.get("sec-fetch-dest") === "document" &&
    !nextUrl.search &&
    !headers.has("authorization") &&
    (!cookies || cookies.split("; ").every((cookie) => COOKIES.test(cookie))) &&
    // One spelling of each address, so a page is kept once: the host's (a custom domain answers on any port), and the slug's.
    !!host &&
    (host[1] ?? "") === new URL(portalUrl(slug)).port &&
    encodeURIComponent(article) === segment &&
    !article.includes("\0") &&
    !isRendering(headers)
  );
}

/**
 * The kept page for a request proxy.ts would send on to an article's page, which anyone may read (`path`: the portal's own
 * path of it); null to make it as always. The first request for a page at a version makes it as always and keeps nothing, so
 * a crawler reading each page once costs nothing; the second makes it to keep, once however many ask meanwhile.
 */
export async function keptPage(request: NextRequest, slug: string, path: string): Promise<{ body: Buffer<ArrayBuffer>; headers: Record<string, string> } | null> {
  // Off unless the config file turns it on: nothing asked, looked up or listened to.
  if (config().portal.keptPagesMb === 0) {
    return null;
  }
  const segment = path.slice("/help/".length);
  const article = decodeURIComponent(segment);
  if (!mayGetKept(request, slug, segment, article)) {
    return null;
  }
  listen();
  let late: NodeJS.Timeout | undefined;
  try {
    const version = await Promise.race([versionOf(slug, article), new Promise<null>((resolve) => (late = setTimeout(resolve, CHECK_MS, null)))]);
    if (!version) {
      return null;
    }
    const host = request.headers.get("host")!;
    const key = `${slug} ${host}${request.nextUrl.pathname}`;
    const entry = entries.get(key);
    if (entry?.version !== version || entry.until <= Date.now()) {
      forget(key);
      put(key, { version, until: Date.now() + KEEP_MS, bytes: ENTRY_BYTES });
      return null;
    }
    forget(key);
    put(key, entry);
    const page = await (entry.page ??= make(key, entry, slug, host, request.nextUrl.pathname));
    if (!page) {
      return null;
    }
    // What the page's layout does besides showing it.
    void renewLicenseDaily(slug);
    return { body: compressedAsIs(request.headers) ? page.body : await promisify(gunzip)(page.body), headers: page.headers };
  } catch (error) {
    log.warn("Couldn't look for an article's kept page: made as always", { slug, error });
    return null;
  } finally {
    clearTimeout(late);
  }
}

/** Each request's own Node response, while it's answered. */
const responses = new AsyncLocalStorage<http.ServerResponse>();
let listening = false;
/** From the first page that may be kept on, so nothing is listened to while it's off. A request already under way then isn't known (compressedAsIs). */
function listen() {
  if (!listening) {
    listening = true;
    subscribe("http.server.request.start", (message) => responses.enterWith((message as { response: http.ServerResponse }).response));
  }
}

/**
 * Marks the request's response as gzip, so a kept page goes out as it's kept. Next.js takes that header off what a proxy
 * answers (server/lib/server-ipc/utils.js) and compresses it itself, which for a big help center's page is a tenth of a
 * second of processor time; what's on Node's response already it leaves, and doesn't compress again. False for a browser
 * that doesn't take gzip, or if the response isn't known: the page is sent as HTML, for Next.js to compress.
 */
function compressedAsIs(headers: Headers): boolean {
  const response = responses.getStore();
  if (!response || response.headersSent || !/(^|,) *gzip *(,|$)/.test(headers.get("accept-encoding") ?? "")) {
    return false;
  }
  response.setHeader("content-encoding", "gzip");
  return true;
}

function forget(key: string) {
  used -= entries.get(key)?.bytes ?? 0;
  entries.delete(key);
}

/** Adds an entry as the last used; the first used go while they take more than they may. */
function put(key: string, entry: Entry) {
  entries.set(key, entry);
  used += entry.bytes;
  for (const oldest of entries.keys()) {
    if (used <= config().portal.keptPagesMb * 1024 * 1024) {
      break;
    }
    forget(oldest);
  }
}

/** The page to keep at `entry`'s version, read before this: made after it, the page is as new or newer, never older. Never rejects. */
async function make(key: string, entry: Entry, slug: string, host: string, pathname: string): Promise<Page | null> {
  try {
    // What this server remembers for some seconds (addresses, languages) may be from before the version: read again.
    forgetPortal(slug, host);
    forgetLanguages(slug);
    const page = await render(slug, host, pathname);
    // One so large that a few would push out all the others isn't kept.
    if (!page || page.body.length > (config().portal.keptPagesMb * 1024 * 1024) / 4) {
      return null;
    }
    // Unless it's gone since, or another version's in its place.
    if (entries.get(key) === entry) {
      forget(key);
      entry.bytes += page.body.length;
      put(key, entry);
    }
    return page;
  } catch (error) {
    log.warn("Couldn't make an article's page to keep", { slug, error });
    entry.until = Date.now() + RETRY_MS;
    return null;
  }
}

/** The page as this server answers someone signed out, by asking itself; null for anything but a whole page. */
async function render(slug: string, host: string, path: string): Promise<Page | null> {
  const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const headers = {
      host,
      accept: "text/html",
      "sec-fetch-dest": "document",
      // Next.js writes a page a little differently for a request without one; for any there is, the same.
      "user-agent": "tuti",
      cookie: `${READER_COOKIE}=00000000-0000-4000-8000-000000000000`,
      [RENDERING]: secret,
    };
    http.get({ host: "127.0.0.1", port: process.env.PORT, path, headers, agent: false, signal: AbortSignal.timeout(RENDER_MS) }, resolve).on("error", reject);
  });
  const html = await buffer(response);
  const { "content-type": type, "cache-control": cache, vary, link, ...others } = response.headers;
  if (
    response.statusCode !== 200 ||
    // This process answered, for this portal.
    others[RENDERING] !== slug ||
    type !== "text/html; charset=utf-8" ||
    others["set-cookie"] ||
    others["content-encoding"] ||
    // A part of the page that failed after its start was sent: the browser tries it again.
    html.includes("data-dgst=") ||
    html.includes(':E{\\"')
  ) {
    return null;
  }
  return { body: await promisify(gzip)(html), headers: { "content-type": type, ...(cache && { "cache-control": cache }), ...(vary && { vary }), ...(typeof link === "string" && { link }) } };
}
