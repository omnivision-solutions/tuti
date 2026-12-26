import { type NextRequest, NextResponse } from "next/server";

import { appPortalMount } from "@/lib/app-portal";
import { appUrl, portalUrl } from "@/lib/hosts";
import { ASSET_PATH, BASE_HEADER, BASE_PATTERN, CUSTOMIZE, PREVIEW, SAME_FOR_EVERYONE, WIDGET_PANEL } from "@/lib/portal-base";
import { LAST_PROJECT_COOKIE } from "@/lib/last-project";
import { READER_COOKIE, READER_ID, readerCookieOptions } from "@/lib/reader-cookie";
import { isUsableSlug, SLUG_PATTERN } from "@/lib/project-slugs";
import { CHECK_PATH, portalAddress, requestTarget, siteCheckToken, siteMount } from "@/server/custom-domains";
import { isArticleSlug, isHelpCenterSlug, isShownReference } from "@/server/docs-queries";
import { isRendering, keptPage, markRendered } from "@/server/kept-pages";
import { productsOffAt } from "@/server/portal-products";
import { portalPathProduct } from "@/lib/portal-products";
import { atHelp, destinationKey, helpCenterPage, redirectKey, redirectLocation } from "@/lib/portal-redirects";
import { PREVIEW_TOKEN_PARAM, PREVIEW_TTL_SECONDS } from "@/server/auth/preview-session";
import { PREVIEW_READER_COOKIE, portalVisitor, previewTokenFor, teamPreview, WIDGET_READER_COOKIE } from "@/server/auth/portal-readers";
import { hasImportedRedirects, importedRedirect, redirectFor } from "@/server/portal-redirects";
import { LANGUAGE, languagePrefix, ownAddress, preferredLanguage, prefixedTarget, splitLanguage, withLanguage } from "@/lib/language-addresses";
import { LANGUAGE_COOKIE } from "@/lib/reader-language";
import { inDefaultLanguage, portalLanguages } from "@/server/language-addresses";
import type { Language } from "@tuti/shared/languages";

/**
 * Routes requests by host:
 * - app host (tuti.so): served as-is; internal /portal routes are hidden.
 * - portal hosts (<project>.tuti.so, or a verified custom domain like help.acme.com):
 *   rewritten to /portal/<project>/…, so
 *   acme.tuti.so/b/ideas renders app/portal/[project]/(site)/b/[board].
 *   An article's Markdown, /help/<slug>.md, goes to help/[slug]/md, an API operation's,
 *   /help/<reference>/<operation>.md, to help/[slug]/[operation]/md, a changelog
 *   entry's, /changelog/<slug>.md (or its old <number>.md), to changelog/[number]/md, and a post's,
 *   <its path>.md, to feedback/[board]/[post]/md (a route segment can't be part
 *   dynamic, part ".md"). The help center's old address, /docs/…, goes on to /help/… for good.
 * The auth API (/api/*) is served on every host so sessions stay per host.
 * Pages can't be framed by other sites (clickjacking), except a portal's
 * /widget, which customers embed with the widget script; the app may frame
 * portal pages (Customize's preview).
 *
 * A private portal (server/portal-access.ts) is enforced here, the one way into every portal
 * page and file: visitors who may not read it go to its sign-in page, with `next` to come back.
 * (Not in the portal's layout: layouts don't run for every request, and files bypass them.)
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // An address cut off mid-escape ("/users/50%") is no page; Next.js would fail decoding it (a 500) before any page runs.
  try {
    decodeURIComponent(pathname);
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }
  // Health checks come from inside the host (e.g. localhost:3000), not a known hostname.
  if (pathname === "/api/health") {
    return NextResponse.next();
  }
  // Next.js's files, which pages load from /_tuti/_next (see next.config.ts): a team's site forwards /_tuti with its portal.
  if (pathname.startsWith(`${ASSET_PATH}/_next/`)) {
    const url = request.nextUrl.clone();
    url.pathname = pathname.slice(ASSET_PATH.length);
    return NextResponse.rewrite(url);
  }
  const host = request.headers.get("host");
  const target = await requestTarget(host);

  if (target.kind === "portal") {
    if (isSharedApi(pathname)) {
      return NextResponse.next({ request: { headers: withoutLanguage(request.headers) } });
    }
    // "Check setup" for a portal under a path of the team's site: the site forwards <path>/.well-known/tuti-site here.
    if (pathname.endsWith(CHECK_PATH)) {
      const path = pathname.slice(0, -CHECK_PATH.length);
      // Under the mount's path, or under /_tuti (the site forwards both: "Check setup" asks through each).
      const token = path === ASSET_PATH ? await siteCheckToken(target.slug) : BASE_PATTERN.test(path) ? await siteCheckToken(target.slug, path) : null;
      if (token) {
        return new NextResponse(token, { headers: { "content-type": "text/plain", "cache-control": "no-store" } });
      }
    }
    // Under a path of the team's own site (acme.com/portal, forwarded here path and all): the portal,
    // with that path added back to its links (see lib/portal-base.ts). Not sent on anywhere else.
    const mount = await siteMount(target.slug);
    if (mount && (pathname === mount.path || pathname.startsWith(`${mount.path}/`))) {
      return mounted(request, target.slug, mount, pathname.slice(mount.path.length) || "/");
    }
    // A portal with a live custom domain answers there: its Tuti address sends pages on to it (not
    // the widget's panel, which customers' sites embed from here, nor forms posted from an open page,
    // nor Customize's preview, which shows the portal here whatever its address). Only the app frames
    // pages other than /widget, so a framed one is the preview's: a page's own redirect (the home's to
    // the part it opens) drops the preview's param, and Next.js then loads the page it goes to afresh.
    const customizing = request.nextUrl.searchParams.get(CUSTOMIZE.param) === CUSTOMIZE.value || request.headers.get("sec-fetch-dest") === "iframe";
    if (!target.customDomain && !customizing && pathname !== "/widget" && (request.method === "GET" || request.method === "HEAD")) {
      const address = await portalAddress(target.slug);
      // Not to localhost (Tuti's own portal on a local app): Next.js turns a redirect to the origin it
      // serves into a bare path, which would send the browser round in circles; it reads it here then.
      if (address !== portalUrl(target.slug) && new URL(address).hostname !== "localhost") {
        // The address can have a path (a portal under its site's /portal): the page's goes after it.
        const response = NextResponse.redirect(`${address}${pathname}${request.nextUrl.search}`, 308);
        // Permanent for search engines, but not kept by browsers: if the domain is removed, the Tuti address is the portal again.
        response.headers.set("cache-control", "no-store");
        return response;
      }
    }
    // On its own domain the portal stays there (help.acme.com/sign-in).
    const origin = target.customDomain ? `${new URL(portalUrl(target.slug)).protocol}//${host}` : portalUrl(target.slug);
    // Customize's preview, with the token of the team member it reads the portal as: kept as a cookie
    // (partitioned to the app's site, which frames it), and out of the address.
    const token = request.nextUrl.searchParams.get(PREVIEW_TOKEN_PARAM);
    if (token !== null) {
      const url = new URL(`${pathname}${request.nextUrl.search}`, origin);
      url.searchParams.delete(PREVIEW_TOKEN_PARAM);
      const response = NextResponse.redirect(url);
      response.headers.set("cache-control", "no-store");
      if (await previewTokenFor(target.slug, token)) {
        response.cookies.set(PREVIEW_READER_COOKIE, token, {
          httpOnly: true,
          secure: true,
          sameSite: "none",
          partitioned: true,
          path: "/",
          maxAge: PREVIEW_TTL_SECONDS,
        });
      }
      return framedByApp(response);
    }
    return servePortal(request, target.slug, origin);
  }

  if (target.kind === "app") {
    // Tuti's own portal, under its path (tuti.so/support/…; see lib/app-portal.ts): like a team's site.
    const own = appPortalMount();
    if (own && (pathname === own.path || pathname.startsWith(`${own.path}/`))) {
      return mounted(request, own.slug, own, pathname.slice(own.path.length) || "/");
    }
    // Its old path (tuti.so/help/…, before ST35) goes on to the same page at its path, for good. And while it's still there
    // (the slug renamed after this deploys), its new path's links go back to it, for now.
    const moved = own?.path === OWN_PORTAL_PATH ? OWN_PORTAL_OLD_PATH : own?.path === OWN_PORTAL_OLD_PATH ? OWN_PORTAL_PATH : null;
    if (own && moved && (pathname === moved || pathname.startsWith(`${moved}/`))) {
      const response = NextResponse.redirect(new URL(`${own.path}${pathname.slice(moved.length)}${request.nextUrl.search}`, own.origin), moved === OWN_PORTAL_OLD_PATH ? 308 : 307);
      // Not kept by browsers: the config file decides where the portal is.
      response.headers.set("cache-control", "no-store");
      return response;
    }
    if (pathname === "/portal" || pathname.startsWith("/portal/")) {
      return new NextResponse(null, { status: 404 });
    }
    // The help center was at /docs (ST4): its old addresses go on, for good. Only on the app's host: a site whose
    // portal is under /app has /app/<x>/docs links of its own, which go on to the portal's /help.
    const oldDocs = /^\/app\/([^/]+)\/docs(\/.*)?$/.exec(pathname);
    if (oldDocs) {
      return NextResponse.redirect(new URL(`/app/${oldDocs[1]}/help-center${oldDocs[2] ?? ""}${request.nextUrl.search}`, appUrl().origin), 308);
    }
    const response = NextResponse.next({ request: { headers: withoutLanguage(request.headers) } });
    const project = /^\/app\/([^/]+)/.exec(pathname)?.[1];
    if (project && SLUG_PATTERN.test(project) && isUsableSlug(project)) {
      response.cookies.set(LAST_PROJECT_COOKIE, project, {
        path: "/app",
        httpOnly: true,
        sameSite: "lax",
        maxAge: 60 * 60 * 24 * 365,
      });
    }
    return noFraming(response);
  }

  // Unknown host: nothing (custom domains are portals once verified).
  return new NextResponse(null, { status: 404 });
}

/** Tuti's own portal's path on tuti.so (ownPortal.project), and the one it had before (docs/plan.md, ST35). */
const OWN_PORTAL_PATH = "/support";
const OWN_PORTAL_OLD_PATH = "/help";

/** The API, on every host. */
const isSharedApi = (path: string) => path.startsWith("/api/");

/**
 * The request's headers without the portal language's: only servePortal says them (a page's address decides its
 * language), so anywhere else, /api/trpc included, the ones a request brings are dropped, never read as the page's.
 */
function withoutLanguage(headers: Headers): Headers {
  const own = new Headers(headers);
  for (const name of Object.values(LANGUAGE)) {
    own.delete(name);
  }
  return own;
}

/** A request under a portal's path on a site (`path`: the portal's own path of it). */
function mounted(request: NextRequest, slug: string, mount: { origin: string; path: string }, path: string) {
  // Signing in there: the auth API, under the path too; and Tuti's icon.
  if (isSharedApi(path) || path === "/icon.svg") {
    const url = request.nextUrl.clone();
    url.pathname = path;
    return NextResponse.rewrite(url, { request: { headers: withoutLanguage(fromSite(request, mount)) } });
  }
  return servePortal(request, slug, `${mount.origin}${mount.path}`, path, mount);
}

/**
 * A request that came through the team's site: the path it's under (BASE_HEADER), and the site as
 * the host it came to, as a proxy says (X-Forwarded-Host), whatever the site's own proxy sent: so
 * forms posted from the site's pages count as posted to it (Next.js's server action check).
 */
function fromSite(request: NextRequest, mount: { origin: string; path: string }) {
  const headers = new Headers(request.headers);
  const site = new URL(mount.origin);
  headers.set(BASE_HEADER, mount.path);
  headers.set("x-forwarded-host", site.host);
  headers.set("x-forwarded-proto", site.protocol.replace(":", ""));
  return headers;
}

/** A path segment decoded, or null for one with a stray % (a rule's target may have one). */
function decoded(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/**
 * A portal page or file, for `slug`'s portal at `origin`: its readers only, if it's private.
 * `pathname` is the portal's own path; `mount`, where it is on the team's site, when the request came through it.
 */
async function servePortal(request: NextRequest, slug: string, origin: string, address = request.nextUrl.pathname, mount?: { origin: string; path: string }) {
  const reading = request.method === "GET" || request.method === "HEAD";
  // A language's prefix (docs/plan.md, Languages; lib/language-addresses.ts): /de/help/billing is /help/billing in German.
  const languages = await portalLanguages(slug);
  const inLanguage = splitLanguage(address);
  const live = !!inLanguage && !!languages?.live.includes(inLanguage.code);
  // The team's redirects (Settings → Address → Redirects) first: an old address goes on, whoever's asking. Under a live
  // language's prefix a rule can't hide the portal's own addresses (/de/help/<slug>), and a path with no rule of its own
  // takes the rule of the path without the prefix, in the language (/de/help/billing → /de/help/payments). The exact rules
  // come first under any other prefix too (an imported /fr/articles/… while French is offline). Without a prefix, a help
  // center page wins over a rule from its address (an old help center's /help/<slug>, saved before the help center was
  // there: docs/plan.md ST6). A rule's target at /docs is its /help address (atHelp, as rules are read).
  if (reading) {
    const isLive = (code: Language) => !!languages?.live.includes(code);
    // An API operation's page (`/help/<reference>/<operation>`, or its `.md`), a published reference's with one shown.
    // A rule's target may hold a stray % (/help/50%off/x): undecodable, so no reference's.
    const isOperation = async (path: string) => {
      const reference = /^\/help\/([^/]+)\/[^/]+$/.exec(path)?.[1];
      const name = reference ? decoded(reference) : null;
      return !!name && (await isShownReference(slug, name));
    };
    // One of the help center's pages (or its .md), which wins over a team's rule from its address.
    const isHelpPage = (path: string) =>
      helpCenterPage(
        redirectKey(path),
        (name) => isHelpCenterSlug(slug, name),
        (reference) => isShownReference(slug, reference),
      );
    // A portal page's own address, which no rule takes: under /help only one of the help center's pages, so a rule saved or
    // imported from an old help center's /help/<slug> before it was the portal's still applies where no page is.
    // An old /docs address is no page now (the blanket /docs redirect comes after the rules), so a rule from it applies.
    const pageAt = async (path: string) =>
      ownAddress(path) && !/^\/docs(\/|$)/.test(redirectKey(path)) && (!/^\/help\//.test(redirectKey(path)) || (await isHelpPage(path)));
    // A team rule's target, one at /docs at its /help address.
    const teamRule = async (path: string) => {
      const to = await redirectFor(slug, path);
      return to && atHelp(to);
    };
    // The rule a path takes, as above.
    const ruleFor = async (path: string) => {
      const split = splitLanguage(path);
      if (!split || !isLive(split.code)) {
        const rule = await teamRule(path);
        return rule && !split && (await isHelpPage(path)) ? null : rule;
      }
      const own = await teamRule(path);
      if (own && !(await pageAt(split.path)) && !(await isOperation(split.path))) {
        return own;
      }
      // The path's own rule in the language, but not one that lands on the path itself (/help/billing → /de/help/billing,
      // taken at /de/help/billing): that's no rule there. Nor one a help center page hides, as without the prefix.
      const bare = await teamRule(split.path);
      const rule = bare && !(await isHelpPage(split.path)) ? bare : null;
      const target = rule && prefixedTarget(rule, languagePrefix(split.code));
      return target && destinationKey(target) !== redirectKey(path) ? target : null;
    };
    // Never round in circles: a rule is skipped (the page shows) when its chain, followed as requests go (each address's
    // own rule first, else an offline language's address going on to the default's; a whole address or a page ends it),
    // goes round anywhere. Then every chain a request follows has no circle in it: each address on it keeps its rule, and
    // one whose rule is skipped either shows its page or, under an offline prefix, goes on to an address whose chain goes
    // round too, which shows its page. Rules can't be saved as a chain, but a prefix's rules and a language going offline
    // make ones no save could check (/kb → /fr/legacy, /legacy → /fr/kb while French is offline; /help/billing →
    // /de/help/billing, asked at /de/help/billing). ponytail: follows up to 20 addresses, as many as browsers do before
    // giving up; a chain still going after them counts as going round.
    // An API import's old address (docs/plan.md L19), by the whole path, prefix and all (an old /de/articles/…), only where
    // the portal has no page (nor its home or own addresses, under a prefix or not) and no team rule takes it. In the chain
    // below too, so a team rule and an import's can't send each other round.
    const importedFor = async (path: string) => {
      // A portal without any (most) answers from the cache: no lookup, nor the API references' read below.
      if (!(await hasImportedRedirects(slug))) {
        return null;
      }
      const bare = splitLanguage(path)?.path ?? path;
      if (ownAddress(bare) && !/^\/(help|docs)(\/|$)/.test(redirectKey(bare))) {
        return null;
      }
      // The indexed lookup first: the help center's pages are looked up only for a path that has a rule (they win).
      const rule = await importedRedirect(slug, path);
      return rule && !(await pageAt(bare)) && !(await isOperation(bare)) ? atHelp(rule) : null;
    };
    const own = await ruleFor(address);
    let to = own ?? (await importedFor(address));
    const seen = new Set([redirectKey(address)]);
    for (let next = to && destinationKey(to), hops = 0; to && next; hops++) {
      if (seen.has(next) || hops === 20) {
        to = null;
        break;
      }
      seen.add(next);
      const rule = (await ruleFor(next)) ?? (await importedFor(next));
      const split = splitLanguage(next);
      next = rule ? destinationKey(rule) : split && !isLive(split.code) ? redirectKey(await inDefaultLanguage(slug, split.code, split.path)) : null;
    }
    if (to) {
      // An import's target in a language that isn't live goes on to the default language's page, as the language's own
      // address would: for now (307). Not one with a team rule of its own: the chain checked above went on by that rule, so
      // the response does too (sent to the target, whose rule then answers), never round past it.
      const target = own ? null : splitLanguage(to);
      const offline = !!target && !isLive(target.code) && !(await ruleFor(to));
      const location = offline ? await inDefaultLanguage(slug, target.code, target.path) : to;
      const response = NextResponse.redirect(redirectLocation(location, origin, request.nextUrl.search), offline ? 307 : 308);
      // Permanent for search engines, but not kept by browsers: the team can change it.
      response.headers.set("cache-control", "no-store");
      return framedByApp(response);
    }
  }
  // The help center's old address (docs/plan.md ST6): every /docs address, in any language, goes on to its /help one for good,
  // after the team's and an import's rules from it (above), so an old address saved there still goes where it was sent.
  const moved = atHelp(address);
  if (moved !== address) {
    const response = NextResponse.redirect(redirectLocation(moved, origin, request.nextUrl.search), 308);
    // Not kept by browsers either: a rule the team saves from it later must still apply.
    response.headers.set("cache-control", "no-store");
    return framedByApp(response);
  }
  // A language that isn't live (offline, removed, never added, or the default's own code): the same page in the default
  // language, a temporary redirect (it may come back), never a 404. Except for the team's preview of one they have
  // (marked "Not live yet" and kept from search engines by the pages). Forms posted there are the default language's.
  const preview =
    !!inLanguage && !live && !!languages?.stored.includes(inLanguage.code) && (await teamPreview(slug, request.headers, request.cookies.get(PREVIEW_READER_COOKIE)?.value));
  if (inLanguage && !live && !preview && reading) {
    // An article by that language's slug goes to its default-language slug.
    const response = NextResponse.redirect(redirectLocation(await inDefaultLanguage(slug, inLanguage.code, inLanguage.path), origin, request.nextUrl.search), 307);
    response.headers.set("cache-control", "no-store");
    return framedByApp(response);
  }
  // "Send visitors to their language" (off by default): a first visit to the portal's home (no language chosen in this
  // browser yet) goes to the live language the browser asks for (Accept-Language); never other pages, nor Customize's
  // preview. Kept as this browser's choice (the switcher's cookie), so the visit after stays where the reader went. Only a
  // page the browser says it loads itself (Sec-Fetch-Dest: document, or Sec-Fetch-Mode: navigate), never the router's
  // prefetches or client navigations, which would use up the first visit or show /de inside the layout as it was (both
  // addresses are one route to it). Next keeps its own router headers from the proxy, so the browser's are all there is to
  // go by, and one that says neither isn't sent anywhere.
  const framed = request.nextUrl.searchParams.get(CUSTOMIZE.param) === CUSTOMIZE.value || request.headers.get("sec-fetch-dest") === "iframe";
  const pageLoad = request.headers.get("sec-fetch-dest") === "document" || request.headers.get("sec-fetch-mode") === "navigate";
  if (reading && address === "/" && pageLoad && languages?.sendVisitors && !request.cookies.has(LANGUAGE_COOKIE) && !framed) {
    const wanted = preferredLanguage(request.headers.get("accept-language"), [languages.default, ...languages.live]);
    if (wanted && wanted !== languages.default) {
      const response = NextResponse.redirect(redirectLocation(languagePrefix(wanted), origin, request.nextUrl.search), 307);
      response.headers.set("cache-control", "no-store");
      response.cookies.set(LANGUAGE_COOKIE, wanted, { httpOnly: true, sameSite: "lax", secure: origin.startsWith("https:"), maxAge: 60 * 60 * 24 * 365, path: "/" });
      return framedByApp(response);
    }
  }
  const language = inLanguage && (live || preview) ? inLanguage.code : null;
  const prefix = language ? languagePrefix(language) : "";
  const pathname = inLanguage ? inLanguage.path : address;
  const visitor = OPEN_PORTAL_PATHS.test(pathname)
    ? "public"
    : await portalVisitor(slug, request.headers, { preview: request.cookies.get(PREVIEW_READER_COOKIE)?.value, widgetReader: request.cookies.get(WIDGET_READER_COOKIE)?.value });
  if (visitor === "refused") {
    // A script's request (a client navigation: the page's router asking for the next page's payload) gets no redirect:
    // followed, it would show the sign-in page inside the layout as it was for someone who could read the portal (its
    // parts, its widget). Refused, the router loads the address as a page instead, which comes back here and is sent to
    // sign in. (Next keeps its own router headers from the proxy; the browser says what kind of request it is.)
    if (request.headers.get("sec-fetch-dest") === "empty") {
      return framedByApp(new NextResponse(null, { status: 403, headers: { "cache-control": "private, no-store" } }));
    }
    const signIn = new URL(`${new URL(origin).pathname.replace(/\/$/, "")}${prefix}/sign-in`, origin);
    // In the page's language: signing in comes back to it, a language's home too (every way of signing in goes to / without one).
    const back = withLanguage(prefix, pathname);
    if (back !== "/") {
      signIn.searchParams.set("next", back + request.nextUrl.search);
    }
    const response = NextResponse.redirect(signIn);
    response.headers.set("cache-control", "private, no-store");
    return framedByApp(response);
  }
  // An off product's pages and files (docs/plan.md ST37): missing, as an address with no page is (the portal's own page not
  // found, from its [...missing] route). Its operations refuse too; this is the one way into its pages.
  const product = portalPathProduct(pathname);
  const off = !!product && (await productsOffAt(slug)).includes(product);
  const url = request.nextUrl.clone();
  // An article's page asked for as Markdown (an AI agent's Accept header): its .md, the same route. A tab's or
  // collection's page (the same kind of path) has no Markdown: the page.
  // A changelog entry's page likewise (one that isn't published: its Markdown is a 404 as the page is), and a post's: every
  // /feedback/<board>/<post> is one, as every /help/<reference>/<operation> is an API operation's.
  const docsPage = /^\/help\/[^/]+$/.test(pathname) && !pathname.endsWith(".md");
  const operationPage = /^\/help\/[^/]+\/[^/]+$/.test(pathname) && !pathname.endsWith(".md");
  // Its slug, or its old number (no entry's slug is one of the changelog's own pages').
  const entryPage = /^\/changelog\/(?!(?:page|subscription)$)[a-z0-9-]+$/.test(pathname);
  const postPage = /^\/feedback\/[^/]+\/[^/]+$/.test(pathname) && !pathname.endsWith(".md");
  const markdown =
    !off &&
    (docsPage || entryPage || postPage || operationPage) &&
    (request.method === "GET" || request.method === "HEAD") &&
    prefersMarkdown(request.headers.get("accept")) &&
    (entryPage || postPage || operationPage || (await isArticleSlug(slug, decodeURIComponent(pathname.slice("/help/".length)))));
  const path = markdown ? `${pathname}/md` : pathname.replace(/^\/(help\/[^/]+(?:\/[^/]+)?|changelog\/(?!(?:page|subscription)\.md$)[a-z0-9-]+|feedback\/[^/]+\/[^/]+)\.md$/, "/$1/md");
  url.pathname = off ? `/portal/${slug}/${OFF_PRODUCT_PAGE}` : `/portal/${slug}${path === "/" ? "" : path}`;
  // Always set, so a request can't say a path of its own.
  const forwarded = mount ? fromSite(request, mount) : new Headers(request.headers);
  if (!mount) {
    forwarded.set(BASE_HEADER, "");
  }
  // "Preview as a reader": always set here, so only the page's own query can ask for it (see currentReader).
  forwarded.set(LANGUAGE.header, language ?? languages?.default ?? "");
  forwarded.set(LANGUAGE.prefix, prefix);
  forwarded.set(LANGUAGE.default, languages?.default ?? "");
  forwarded.set(PREVIEW.header, request.nextUrl.searchParams.get(PREVIEW.param) === PREVIEW.value ? PREVIEW.value : "");
  // The widget's panel: never as the reader cookie's guest (see WIDGET_PANEL).
  forwarded.set(WIDGET_PANEL.header, pathname === "/widget" ? WIDGET_PANEL.value : "");
  // Customize's preview: its param (on the links it follows) or a framed page; always set here too.
  const customizing = request.nextUrl.searchParams.get(CUSTOMIZE.param) === CUSTOMIZE.value || request.headers.get("sec-fetch-dest") === "iframe";
  forwarded.set(CUSTOMIZE.header, customizing ? CUSTOMIZE.value : "");
  // The help center and the changelog of a public portal, read signed out: the same page for everyone (not a board or the
  // roadmap, which show a guest their own posts). Held to it: the page gets no cookie but the language's.
  const everyones = visitor === "public" && request.method === "GET" && /^\/(help|changelog)(\/|$)/.test(pathname) && !request.nextUrl.search && signedOut(request);
  if (everyones) {
    const chosen = request.cookies.get(LANGUAGE_COOKIE);
    if (chosen) {
      forwarded.set("cookie", `${LANGUAGE_COOKIE}=${encodeURIComponent(chosen.value)}`);
    } else {
      forwarded.delete("cookie");
    }
  }
  // An article's page on a public portal, already made and unchanged since; else null (server/kept-pages.ts), and it's made here.
  const kept = docsPage && !markdown && !off && !preview && visitor === "public" ? await keptPage(request, slug, pathname) : null;
  const response = kept ? new NextResponse(kept.body, { headers: kept.headers }) : NextResponse.rewrite(url, { request: { headers: forwarded } });
  if (everyones) {
    response.headers.set(SAME_FOR_EVERYONE.header, SAME_FOR_EVERYONE.value);
  }
  if (isRendering(request.headers)) {
    markRendered(response.headers, slug);
  }
  if (visitor === "allowed" || preview) {
    // A private portal's feeds and files are for this reader only, and the team's preview of a language that isn't live for
    // the team only (kept, it would be served to readers in place of the redirect): no shared cache may keep them.
    // (Set here, it wins over the routes' own public cache-control.)
    response.headers.set("cache-control", "private, no-store");
  }
  if ((docsPage || entryPage || postPage || operationPage) && !kept) {
    // HTML or Markdown by the Accept header: caches keep them apart.
    response.headers.set("vary", "Accept");
  }
  // The anonymous docs reader's id, set as a page or the widget loads (its document), when the browser has none: no call
  // from the page then has to make one up (lib/reader-cookie.ts). Never on a file (robots.txt, the sitemap, the feed,
  // llms.txt, a page's Markdown, the link card), even opened as a document, nor on anything a shared cache may keep: one
  // kept would hand the same reader id to everyone it's served to. Where it's set, no shared cache keeps the response.
  // (A page's slug may have a dot in it, v2.1 or node.js: only the files below are files.)
  const dest = request.headers.get("sec-fetch-dest");
  const file = markdown || path.endsWith("/md") || PORTAL_FILES.has(pathname) || pathname === "/og" || pathname.startsWith("/og/");
  const shared = /\b(public|s-maxage)\b/i.test(response.headers.get("cache-control") ?? "");
  if ((dest === "document" || dest === "iframe") && !file && !shared && !READER_ID.test(request.cookies.get(READER_COOKIE)?.value ?? "")) {
    response.cookies.set(READER_COOKIE, crypto.randomUUID(), readerCookieOptions(pathname === "/widget", origin.startsWith("https:")));
    // Private: never stored by a shared cache (set here, it wins over the page's own), while the browser's back and
    // forward cache still keeps it.
    response.headers.set("cache-control", "private");
  }
  return pathname === "/widget" ? response : framedByApp(response);
}

/** Whether none of Tuti's cookies on a request may say who it's from: only the anonymous reader's id and the language, by name, so a new cookie counts as someone's. */
const signedOut = (request: NextRequest) =>
  request.cookies.getAll().every(({ name }) => name === READER_COOKIE || name === LANGUAGE_COOKIE || !/tuti/i.test(name));

/** Where an off product's addresses go (ST37): a path no portal route has, so the [...missing] route answers it. */
const OFF_PRODUCT_PAGE = "_off";

/** The portal's site-wide files, as their addresses are (pages' Markdown and the link card are told apart by their routes). */
const PORTAL_FILES = new Set(["/robots.txt", "/sitemap.xml", "/changelog/rss.xml", "/llms.txt", "/llms-full.txt"]);

/**
 * Whether an Accept header asks for Markdown (text/markdown, named) at least as much as HTML
 * (text/html, else text/*, else *\/*). Browsers never name text/markdown, so they get HTML.
 */
export function prefersMarkdown(accept: string | null): boolean {
  const q = new Map<string, number>();
  for (const part of (accept ?? "").split(",")) {
    const [type, ...params] = part.split(";").map((s) => s.trim().toLowerCase());
    const value = params.find((p) => p.startsWith("q="));
    const weight = value ? Number(value.slice(2)) : 1;
    if (type && !q.has(type)) {
      q.set(type, Number.isFinite(weight) ? weight : 0);
    }
  }
  const markdown = q.get("text/markdown") ?? 0;
  const html = q.get("text/html") ?? q.get("text/*") ?? q.get("*/*") ?? 0;
  return markdown > 0 && markdown >= html;
}

/**
 * What anyone may open on a private portal: signing in (every way, and its emailed links), the
 * SSO and email links, robots.txt (which says keep out), and the widget's panel (which asks
 * people to sign in itself, since the customer's site signs them in there). Sign-up is open
 * here only to say it's off.
 */
const OPEN_PORTAL_PATHS =
  /^\/(sign-in|sign-in\/link|sign-up|forgot-password|reset-password|sso|sso\/error|continue|unsubscribe|unsubscribe\/confirm|changelog\/subscription|changelog\/subscription\/unsubscribe|changelog\/subscription\/confirm|changelog\/subscription\/emails-on|robots\.txt|widget)$/;

/** Portal pages: only the app may frame them (Customize's preview of the portal). */
function framedByApp(response: NextResponse): NextResponse {
  response.headers.set("Content-Security-Policy", `frame-ancestors ${appUrl().origin}`);
  return response;
}

function noFraming(response: NextResponse): NextResponse {
  response.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
  response.headers.set("X-Frame-Options", "DENY");
  return response;
}

export const config = {
  // Everything except Next.js internals, static files and what anyone may post to (webhooks, the licence server). For a
  // proxy, Next.js reads a request's whole body (keeping up to 10 MB) before the route runs, so those routes' own limits
  // (server/read-body.ts) would come too late; nothing here applies to them.
  matcher: ["/((?!_next/|favicon.ico|api/(?:github/webhook|stripe/webhook|appsumo/webhook|slack/interactivity|email/events(?:/[a-z]+)?|inbound/email(?:/postshiba)?|license/refresh)$).*)"],
};
