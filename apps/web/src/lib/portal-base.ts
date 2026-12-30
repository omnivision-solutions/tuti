/**
 * A portal under a path of the team's own site (acme.com/portal; see SiteMount): proxy.ts strips the
 * path from the request and says what it was in BASE_HEADER, and the portal adds it back to every
 * link and redirect it makes there. Empty everywhere else.
 */
export const BASE_HEADER = "x-tuti-base";

/**
 * "Preview as a reader": the app links to a portal page with `?preview=signed-out`; proxy.ts says in
 * `header` whether the request had it (always set there, so a request can't say so itself), and
 * currentReader (server/portal-access.ts) shows the team the page as people signed out see it.
 */
export const PREVIEW = { param: "preview", value: "signed-out", header: "x-tuti-preview" } as const;
/**
 * The widget's panel (/widget): its page's request (set by proxy.ts) and every call from it (the tRPC client) say so, so
 * none of them is the reader cookie's guest (server/guests.ts: the widget's guest is its guest token's only). Trusted from
 * the browser: it can only ever show less.
 */
export const WIDGET_PANEL = { header: "x-tuti-widget", value: "1" } as const;

/** "Preview as a reader": page `path` on the portal (`portal`: its address) as people signed out see it. */
export const previewUrl = ({ portal }: { portal: string }, path: string) => `${portal}${path}?${new URLSearchParams({ [PREVIEW.param]: PREVIEW.value })}`;

/**
 * Customize's preview of the portal (the app frames it): its Tuti address shows the portal even when
 * it has an address of its own, which would send the page there. proxy.ts says in `header` whether a
 * portal page is the preview's (its param, kept on its links, or framed; always set there), for what
 * pages look up only when the saved settings show it.
 */
export const CUSTOMIZE = { param: "customize", value: "1", header: "x-tuti-customize" } as const;

/**
 * A portal page that is the same for everyone: proxy.ts says so on its response, and gives the page no cookie to read
 * anyone by. Next's server then compresses the page as a whole (patches/next.patch reads this header, by name); any other
 * response's pieces are each compressed on their own, so its size says nothing about words in one that are in another.
 */
export const SAME_FOR_EVERYONE = { header: "x-tuti-same-for-everyone", value: "1" } as const;

/** Where Customize's preview puts the token that reads the portal as the team member looking (server/auth/preview-session.ts). */
export const PREVIEW_TOKEN_PARAM = "preview-token";
/** How long a preview token, and the cookie the portal keeps it in, lasts. */
export const PREVIEW_TTL_SECONDS = 60 * 60;

/** Where pages load Next.js's files from (next.config.ts's assetPrefix): a path of its own on every host, so a team's site forwards it too. */
export const ASSET_PATH = "/_tuti";

/** One or more lowercase segments, e.g. /portal or /support/center. */
export const BASE_PATTERN = /^(\/[a-z0-9][a-z0-9-]*)+$/;

/** `path` (root-relative, e.g. /help/x) where the portal is under `base`. */
export function withBase(base: string, path: string): string {
  if (!base || !path.startsWith("/") || path.startsWith("//")) {
    return path;
  }
  return path === "/" ? base : `${base}${path}`;
}

/**
 * The portal's own first path segments. A site's path can't start with one: the portal at its own
 * address answers those (acme.tuti.so/help), so they can't also mean "under the site's path".
 */
export const PORTAL_PAGES = new Set([
  "help", "docs", "feedback", "roadmap", "changelog", "account", "sign-in", "sign-up", "forgot-password", "reset-password",
  "continue", "sso", "unsubscribe", "widget", "api", "llms.txt", "llms-full.txt", "robots.txt", "sitemap.xml", "og", "_next",
]);

/** The path a request came under (BASE_HEADER, set by proxy.ts), for code that only has its headers. */
export function baseFrom(headers: Headers | undefined | null): string {
  const base = headers?.get(BASE_HEADER) ?? "";
  return BASE_PATTERN.test(base) ? base : "";
}
