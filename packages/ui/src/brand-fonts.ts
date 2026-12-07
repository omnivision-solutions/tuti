import localFont from "next/font/local";

// Brand type (docs/design.md): Figtree for text, Bricolage Grotesque for headings, STIX Two Text for Settings' titles. The files are in
// packages/ui/src/fonts (scripts/fetch-fonts.mjs), so builds don't download them.
const figtree = localFont({ src: "./fonts/figtree.woff2", weight: "300 900", variable: "--font-sans" });

const bricolage = localFont({ src: "./fonts/bricolage-grotesque.woff2", weight: "200 800", variable: "--font-heading" });

// Settings' titles (the redesign's serif): not preloaded, so only a page that shows one downloads it.
const stixTwoText = localFont({ src: "./fonts/stix-two-text.woff2", weight: "400", variable: "--font-serif", preload: false });

const geistMono = localFont({ src: "./fonts/geist-mono.woff2", weight: "100 900", variable: "--font-geist-mono" });

// Symbols none of the fonts has (an AI-written "⋯", arrows, ✓): Noto Sans Math, cut down to these ranges
// (scripts/fetch-fonts.mjs, SYMBOLS), after each font in its stack (globals.css, PortalLook), so after the fallback each
// font has (next/font's local Arial: where the device has it, its arrows and math signs come first). Not preloaded: only a page
// that has one of them downloads it. Not the symbols phones draw as colour emoji (☀, ▶️, ↩️…): those stay the device's.
// No fallback of its own: past it is the device's fonts.
const symbols = localFont({
  src: "./fonts/noto-sans-math.woff2",
  variable: "--font-symbols",
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+2190-2193, U+219A-21A8, U+21AB-22FF, U+25A0-25A9, U+25AC-25B5, U+25B7-25BF, U+25C1-25FA, U+2713" }],
});

/** The brand fonts' CSS variables, for the root `<html>` of each app (globals.css reads them). */
export const brandFonts = `${figtree.variable} ${bricolage.variable} ${stixTwoText.variable} ${geistMono.variable} ${symbols.variable}`;
