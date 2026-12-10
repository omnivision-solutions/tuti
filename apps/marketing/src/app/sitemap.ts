import type { MetadataRoute } from "next";

import { FEATURES } from "./features";
import { SITE_URL } from "./metadata";

// Written when the site is built (a static export).
export const dynamic = "force-static";

/** This site's pages (Tuti's help center, at /support, is the app's). */
export default function sitemap(): MetadataRoute.Sitemap {
  return ["/", "/pricing", ...FEATURES.map(({ slug }) => `/features/${slug}`), "/privacy", "/terms"].map((path) => ({ url: `${SITE_URL}${path === "/" ? "" : path}` }));
}
