import localFont from "next/font/local";

/**
 * Bricolage Grotesque cut down to the letters of Next.js's own 404 (scripts/fetch-fonts.mjs), for the pages without the
 * app's fonts (app/layout.tsx): a page can't know it will be a 404 before it's sent, so every page preloads it, 8 KB
 * instead of the whole font's 77.
 */
export const notFoundFont = localFont({
  src: "../fonts/bricolage-grotesque-404.woff2",
  weight: "200 800",
  variable: "--font-not-found",
  // Measured on the few letters it has, the fallback would be the wrong size: globals.css has the whole font's.
  adjustFontFallback: false,
});
