/**
 * The anonymous docs reader's id (server/docs-asker.ts: readerId): a random id in a first-party cookie, set by proxy.ts
 * on the portal's and the widget's pages when the browser has none, so no call that follows has to make one up (two
 * made at once, a question's and an article's answer, would be two readers). In the widget (an iframe on the
 * customer's site) a Lax cookie is neither sent nor stored, so there it's `SameSite=None` and partitioned (CHIPS): kept
 * per embedding site, never shared across sites.
 */
export const READER_COOKIE = "tuti_reader";

/** What a reader id looks like (a UUID): anything else in the cookie is no id. */
export const READER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** How long the reader cookie lasts (a year), and the widget guest's token, its key where a cookie is third-party. */
export const READER_LIFETIME_SECONDS = 60 * 60 * 24 * 365;

/** The cookie's attributes: the widget's (`widget`), or the portal's, Secure where it's served over HTTPS (`https`). */
export const readerCookieOptions = (widget: boolean, https: boolean) => ({
  httpOnly: true,
  // SameSite=None and Partitioned need Secure (browsers accept it from http://localhost too).
  ...(widget ? { sameSite: "none" as const, secure: true, partitioned: true } : { sameSite: "lax" as const, secure: https }),
  maxAge: READER_LIFETIME_SECONDS,
  path: "/",
});
