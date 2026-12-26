import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

const nextConfig = (phase: string): NextConfig => ({
  // Lets the dev server be used from the dev box's domains (ALLOWED_DEV_ORIGINS, comma-separated):
  // Next.js blocks its dev resources (/_next chunks, HMR) on any other host, so client code wouldn't
  // run there.
  allowedDevOrigins:
    process.env.ALLOWED_DEV_ORIGINS?.split(",")
      .map((host) => host.trim())
      .filter(Boolean) ?? [],
  // Pages load Next.js's files from /_tuti/_next (proxy.ts serves them there): a path of its own on
  // every host, so a team's site that has its portal under a path (acme.com/portal) forwards /_tuti
  // too, instead of answering /_next itself (it may be a Next.js site). Not in development.
  ...(phase !== PHASE_DEVELOPMENT_SERVER && { assetPrefix: "/_tuti" }),
  // Metadata in the <head> as sent, for every browser, never streamed into the <body> after the page: a streamed copy
  // stays in the page when React renders its part again before it arrives (anything updating as the page hydrates), so
  // the page would have two of each tag (two RSS links on the changelog).
  htmlLimitedBots: /.*/,
  // Large server-only packages, loaded from node_modules at run time (as the worker does) rather than bundled into
  // every route that reaches them: bundled, they took a quarter of the production build's memory.
  serverExternalPackages: ["@hatchet-dev/typescript-sdk", "graphql", "happy-dom"],
  // Autopilot is Code changes now, and Docs the Help center: every old address (a link in an email sent before, a
  // bookmark) opens its new one, its query kept. Here, before any layout runs: signed out, the app's layout would send an
  // email button's link (`…/act?token=`) to the sign-in page without it.
  redirects: async () => [
    { source: "/app/:project/autopilot/:path*", destination: "/app/:project/code-changes/:path*", permanent: true },
  ],
  // CI's journeys build the app on ten runners, and `pnpm typecheck` checks its types beside them on one: not ten times
  // more, a third of each build. Every other build (the production one, the Docker image's) checks them.
  typescript: { ignoreBuildErrors: process.env.TYPES_CHECKED_ELSEWHERE === "true" },
  experimental: {
    // Workers that collect page data and prerender: one per core by default, each holding the server's code. On a
    // 20-core machine that took more memory than compiling; 37 pages are prerendered, so 4 cost no noticeable time.
    cpus: 4,
    // CI's runners are thrown away, and Turbopack's cache with them: writing it is a fifth of the build. Elsewhere it
    // makes the next build about twice as fast.
    turbopackFileSystemCacheForBuild: !process.env.CI,
  },
});

export default nextConfig;
