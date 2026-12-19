import localFont from "next/font/local";

// The home page's type: Roboto for text and headlines, Libre Baskerville's italic for the accent words, Urbanist's
// black for the word "tuti". The files (fonts/, each with its licence) are cut down: Roboto to latin; the italic to
// a to z, 0 to 9 and . , ' + ! ? -; the wordmark's to the letters of "tuti". A new accent word in other letters needs
// a new file (Google Fonts' css2 with `text=`).
// Named `roboto`: next/font names the font family after this, and the pictures of other products (home.css) ask for
// "Roboto" where the device has none of their own fonts.
const roboto = localFont({ src: "./fonts/roboto.woff2", weight: "400 700", variable: "--font-home-text" });

const accent = localFont({
  src: "./fonts/libre-baskerville-italic.woff2",
  weight: "400",
  style: "italic",
  variable: "--font-home-accent",
  declarations: [{ prop: "unicode-range", value: "U+20-21, U+27, U+2B-2E, U+30-39, U+3F, U+61-7A, U+2019" }],
});

const wordmark = localFont({
  src: "./fonts/urbanist-black.woff2",
  weight: "900",
  variable: "--font-home-wordmark",
  // Three letters: a fallback font sized to match would be measured on letters the file doesn't have.
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+69, U+74-75" }],
});

/** The home page's fonts' CSS variables, for its `<html>` (home.css reads them). */
export const homeFonts = `${roboto.variable} ${accent.variable} ${wordmark.variable}`;
