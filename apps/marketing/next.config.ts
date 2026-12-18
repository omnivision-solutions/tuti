import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

const nextConfig = (phase: string): NextConfig => ({
  // Static files (out/), served by a Cloudflare Worker (wrangler.jsonc), so tuti.so's pages stay up when the app's
  // server is down. Its redirects are public/_redirects: a static export has no server to send them.
  output: "export",
  // The 404 page (src/app/global-not-found.tsx): the app has two documents, the home page's and the other pages'.
  experimental: { globalNotFound: true },
  // As the app's (apps/web/next.config.ts): the dev server used from the dev box's domains.
  allowedDevOrigins:
    process.env.ALLOWED_DEV_ORIGINS?.split(",")
      .map((host) => host.trim())
      .filter(Boolean) ?? [],
  env: {
    // Where links to the app go (src/app/links.ts). In production nowhere else: the domain sends /app, /api, /_tuti,
    // /support (and /help, its old path) to the app, the rest here (docs/self-hosting.md, "Production routing"). In development the app is its own dev server.
    APP_LINKS: phase === PHASE_DEVELOPMENT_SERVER ? new URL(process.env.APP_URL || "http://localhost:3100").origin : "",
  },
});

export default nextConfig;
