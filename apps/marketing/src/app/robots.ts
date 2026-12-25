import type { MetadataRoute } from "next";

import { SITE_URL } from "./metadata";

// Written when the site is built (a static export), with the build's APP_URL.
export const dynamic = "force-static";

/**
 * Not the API, nor the way through sign-in and back: each /continue makes a new `state`, so its pages never run out. Only addresses
 * that carry a way back: the plain sign-in pages stay readable (link previews, their own noindex), and the `?` keeps an article such as
 * /support/help/continue-with-google open.
 */
const DISALLOW = ["/api/", "/app/auth/continue", "/app/auth/*next=", "/support/continue", "/support/*/continue?"];

/** tuti.so/robots.txt: the whole domain, the app's paths too (/support is Tuti's own help center). The help center's
 * own sitemap is named here too: crawlers never read /support/robots.txt, which points to it. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/", disallow: DISALLOW }, sitemap: [`${SITE_URL}/sitemap.xml`, `${SITE_URL}/support/sitemap.xml`] };
}
