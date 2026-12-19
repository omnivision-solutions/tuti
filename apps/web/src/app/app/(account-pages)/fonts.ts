import localFont from "next/font/local";

// The fonts of tuti.so's home page, for these pages (account-look.css reads their CSS variables; the files are in `_fonts`,
// a folder Next keeps out of the routes): Roboto for text and
// headings, Libre Baskerville's italic for the accent sentence, Urbanist's black for the word "tuti". The same files
// as the site's (apps/marketing, (home)/fonts), each with its licence: Roboto cut down to latin; the italic to basic
// Latin letters, digits and . , ' + ! ? -; the wordmark's to the letters of "tuti".
const text = localFont({ src: "./_fonts/roboto.woff2", weight: "400 700", variable: "--font-account-text" });

const accent = localFont({
  src: "./_fonts/libre-baskerville-italic-wide.woff2",
  weight: "400",
  style: "italic",
  variable: "--font-account-accent",
  declarations: [{ prop: "unicode-range", value: "U+20-21, U+27, U+2B-2E, U+30-39, U+3F, U+41-5A, U+61-7A, U+2019" }],
});

const wordmark = localFont({
  src: "./_fonts/urbanist-black.woff2",
  weight: "900",
  variable: "--font-account-wordmark",
  // Three letters: a fallback font sized to match would be measured on letters the file doesn't have.
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+69, U+74-75" }],
});

/** The account pages' fonts' CSS variables, for their wrapper. */
export const accountFonts = `${text.variable} ${accent.variable} ${wordmark.variable}`;
