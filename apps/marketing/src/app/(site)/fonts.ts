import localFont from "next/font/local";

// The fonts of the site's pages (all but the home page): the home page's ((home)/fonts.ts, the same files and CSS
// variables), but the accent italic in a wider cut. The home page's file holds only the letters its own accent words
// draw; these pages' accent phrases have capitals too ("Keeps up with your code.", "rest of Tuti."), so their file
// holds A to Z as well. From Google Fonts' css2 with `text=`, as the home page's.
const roboto = localFont({ src: "../(home)/fonts/roboto.woff2", weight: "400 700", variable: "--font-home-text" });

const accent = localFont({
  src: "../(home)/fonts/libre-baskerville-italic-wide.woff2",
  weight: "400",
  style: "italic",
  variable: "--font-home-accent",
  declarations: [{ prop: "unicode-range", value: "U+20-21, U+27, U+2B-2E, U+30-39, U+3F, U+41-5A, U+61-7A, U+2019" }],
});

const wordmark = localFont({
  src: "../(home)/fonts/urbanist-black.woff2",
  weight: "900",
  variable: "--font-home-wordmark",
  // Three letters: a fallback font sized to match would be measured on letters the file doesn't have.
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+69, U+74-75" }],
});

/** The site's pages' fonts' CSS variables, for their `<html>` (site.css reads them). */
export const siteFonts = `${roboto.variable} ${accent.variable} ${wordmark.variable}`;
