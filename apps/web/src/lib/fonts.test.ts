import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import NotFound from "next/dist/client/components/builtin/not-found";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { portalFontStyle } from "./portal-fonts";

const src = fileURLToPath(new URL("..", import.meta.url));
// The brand fonts, the app's and the marketing site's: in the shared UI package.
const ui = fileURLToPath(new URL("../../../../packages/ui/src", import.meta.url));
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });

test("fonts come from files in the repository (src/fonts, the UI package's fonts), so a build never downloads them (one failed download failed it)", () => {
  const files = [...sources(src), ...sources(ui)];
  expect(files.filter((file) => readFileSync(file, "utf8").includes('"next/font/google"'))).toEqual([]);
  // Every file a font names is there (next/font/local paths are relative to the file naming them).
  const named = files.flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(/"(\.\.?\/fonts\/[^"]+\.woff2)"/g)].map(([, path]) => join(file, "..", path!)),
  );
  expect(named.length).toBeGreaterThan(0);
  expect(named.filter((path) => !existsSync(path))).toEqual([]);
});

test("a symbol none of the fonts has (an AI-written \"⋯\") falls back to the bundled symbols font after each of them, never an empty box", () => {
  const layout = readFileSync(join(ui, "base-fonts.ts"), "utf8");
  const loader = layout.match(/localFont\({\s*src: "\.\/fonts\/noto-sans-math\.woff2",[^]*?}\);/)![0];
  expect(loader).toContain('variable: "--font-symbols"');
  // Its ranges: the ones the file was cut to (scripts/fetch-fonts.mjs), with "⋯" (U+22EF) in them.
  const range = loader.match(/prop: "unicode-range", value: "([^"]+)"/)![1]!;
  const script = readFileSync(join(src, "../../../scripts/fetch-fonts.mjs"), "utf8");
  expect(range.replaceAll(" ", "")).toBe(script.match(/const SYMBOLS = "([^"]+)"/)![1]);
  const ranges = range.split(",").map((part) => part.trim().slice(2).split("-").map((hex) => parseInt(hex, 16)));
  expect(ranges.some(([from, to = from]) => from! <= 0x22ef && 0x22ef <= to!)).toBe(true);
  // Not ▶ (U+25B6), which phones draw as colour emoji with an emoji selector (▶️).
  expect(ranges.some(([from, to = from]) => from! <= 0x25b6 && 0x25b6 <= to!)).toBe(false);
  expect(layout).toContain("${symbols.variable}");
  const css = readFileSync(join(ui, "globals.css"), "utf8");
  for (const font of ["sans", "mono", "heading", "serif"]) {
    expect(css).toMatch(new RegExp(`--font-${font}: var\\([^)]+\\), var\\(--font-symbols\\);`));
  }
  // The portals' own fonts too: the default Inter and a team's pick (Customize → Branding), heading and text.
  expect(portalFontStyle({ heading: null, body: null })).toEqual({
    "--font-sans": "var(--portal-font-inter)",
    fontFamily: "var(--portal-font-inter), var(--font-symbols)",
    "--font-heading": "var(--portal-font-inter)",
  });
  expect(portalFontStyle({ heading: "lora", body: "dm-sans" }).fontFamily).toBe("var(--portal-font-dm-sans), var(--font-symbols)");
  expect(portalFontStyle({ heading: "lora", body: "dm-sans" })["--font-heading"]).toBe("var(--portal-font-lora)");
});

test("Next.js's own 404 shows only letters the font cut down for it has, in the headings globals.css gives that font", () => {
  const page = renderToStaticMarkup(createElement(NotFound));
  expect(page).toMatch(/<h1 class="next-error-h1"[^>]*>[^<]+<\/h1><div[^>]*><h2/);
  const shown = [...page.matchAll(/<h[12][^>]*>([^<]+)/g)].map(([, text]) => text).join(" ");
  const cut = readFileSync(join(src, "../../../scripts/fetch-fonts.mjs"), "utf8").match(/const NOT_FOUND = "([^"]+)"/)![1]!;
  expect([...shown].filter((letter) => !cut.includes(letter))).toEqual([]);
});
