import localFont from "next/font/local";

// Brand type (docs/design.md): Figtree for text, Bricolage Grotesque for headings. Preloaded wherever a layout imports this file.
const figtree = localFont({ src: "./fonts/figtree.woff2", weight: "300 900", variable: "--font-sans" });

const bricolage = localFont({ src: "./fonts/bricolage-grotesque.woff2", weight: "200 800", variable: "--font-heading" });

/** Their CSS variables, as classes for the root `<html>`. */
export const textFonts = `${figtree.variable} ${bricolage.variable}`;

/** The same as a rule, for a layout under the root one: on the root, so what opens at the end of `<body>` (dialogs, toasts) has them too. */
export const textFontsCss = `html:root{--font-sans:${figtree.style.fontFamily};--font-heading:${bricolage.style.fontFamily}}`;
