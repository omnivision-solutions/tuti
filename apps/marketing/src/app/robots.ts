import type { MetadataRoute } from "next";

import { SITE_URL } from "./metadata";

// Written when the site is built (a static export), with the build's APP_URL.
export const dynamic = "force-static";

/** tuti.so/robots.txt: the whole domain, the app's paths too (/support is Tuti's own help center); not its API. The help center's
 * own sitemap is named here too: crawlers never read /support/robots.txt, which points to it. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/", disallow: "/api/" }, sitemap: [`${SITE_URL}/sitemap.xml`, `${SITE_URL}/support/sitemap.xml`] };
}
