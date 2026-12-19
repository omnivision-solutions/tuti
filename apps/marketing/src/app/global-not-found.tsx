import type { Metadata } from "next";

import { SITE_URL } from "./metadata";

export const metadata: Metadata = { metadataBase: new URL(SITE_URL), title: "Page not found · Tuti" };

/**
 * An address that's no page of the site (the static site's 404.html). The app has three documents ((home)/layout.tsx,
 * (site)/layout.tsx and (old)/layout.tsx), so there is no one layout Next could put its 404 page in: this is its own small document.
 * No fonts or styles of either: a font a 404 page names is preloaded on every page of the site.
 */
export default function GlobalNotFound() {
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100vh", display: "grid", placeContent: "center", gap: 20, textAlign: "center", fontFamily: "system-ui, sans-serif", color: "#1c2119", background: "#f6f8f2" }}>
        <h1 style={{ margin: 0, fontSize: 24, fontWeight: 500 }}>This page could not be found.</h1>
        {/* A plain link: a full load into the home page's document. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/" style={{ color: "inherit", fontSize: 16 }}>
          Go to Tuti&apos;s home page
        </a>
      </body>
    </html>
  );
}
