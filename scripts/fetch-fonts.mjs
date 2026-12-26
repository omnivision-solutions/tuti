// Downloads the brand's fonts into packages/ui/src/fonts (the app's and the marketing site's) and the portals' into
// apps/web/src/fonts (committed), so builds don't
// fetch them from Google Fonts: one failed request there failed the whole build. The same files
// next/font/google asked for: the latin subset, variable where it was variable. Each family's
// licence (all are SIL Open Font License) goes with it, from the google/fonts repository.
// Run it again after adding a font here: `node scripts/fetch-fonts.mjs`.
//
// Then the symbols fallback: Noto Sans Math, cut down with fontTools' pyftsubset (`pip install fonttools brotli`) to the
// symbols none of the fonts above has (arrows, math operators like "⋯", shapes, ✓), so a page that uses one downloads
// about 32 kB. packages/ui/src/base-fonts.ts loads it for those ranges (SYMBOLS here; fonts.test.ts checks they match).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// pyftsubset first: without it, nothing is downloaded.
execFileSync("pyftsubset", ["--help"], { stdio: "ignore" });

const OUT = new URL("../apps/web/src/fonts/", import.meta.url);
const BRAND = new URL("../packages/ui/src/fonts/", import.meta.url);
// A browser's user agent, so the CSS lists woff2 files.
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

// [family, Google Fonts axes (css2 syntax), google/fonts directory, where it goes (the portals' by default)]
const FONTS = [
  ["Figtree", "wght@300..900", "figtree", BRAND],
  ["Bricolage Grotesque", "opsz,wght@12..96,200..800", "bricolagegrotesque", BRAND],
  ["Geist Mono", "wght@100..900", "geistmono", BRAND],
  ["STIX Two Text", "wght@400", "stixtwotext", BRAND],
  ["Inter", "wght@100..900", "inter"],
  ["Roboto", "wght@100..900", "roboto"],
  ["Open Sans", "wght@300..800", "opensans"],
  ["Lato", "wght@400;700", "lato"],
  ["Montserrat", "wght@100..900", "montserrat"],
  ["Poppins", "wght@400;500;600;700", "poppins"],
  ["Source Sans 3", "wght@200..900", "sourcesans3"],
  ["Nunito", "wght@200..1000", "nunito"],
  ["Work Sans", "wght@100..900", "worksans"],
  ["DM Sans", "wght@100..1000", "dmsans"],
  ["Manrope", "wght@200..800", "manrope"],
  ["IBM Plex Sans", "wght@400;500;600;700", "ibmplexsans"],
  ["Space Grotesk", "wght@300..700", "spacegrotesk"],
  ["Merriweather", "wght@400;700", "merriweather"],
  ["Lora", "wght@400..700", "lora"],
  ["Playfair Display", "wght@400..900", "playfairdisplay"],
];

async function get(url, as = "text") {
  const response = await fetch(url, { headers: { "user-agent": UA } });
  if (!response.ok) {
    throw new Error(`${url}: ${response.status}`);
  }
  return as === "text" ? response.text() : Buffer.from(await response.arrayBuffer());
}

mkdirSync(OUT, { recursive: true });
mkdirSync(BRAND, { recursive: true });
for (const [family, axes, dir, out = OUT] of FONTS) {
  const name = family.toLowerCase().replaceAll(" ", "-");
  const css = await get(`https://fonts.googleapis.com/css2?family=${family.replaceAll(" ", "+")}:${axes}&display=swap`);
  // One @font-face per weight (or one for the whole range), each subset after its comment.
  const faces = [...css.matchAll(/\/\* latin \*\/\s*@font-face\s*{([^}]*)}/g)].map(([, body]) => ({
    weight: body.match(/font-weight:\s*([^;]+);/)[1].trim(),
    url: body.match(/url\(([^)]+)\)/)[1],
  }));
  if (faces.length === 0) {
    throw new Error(`${family}: no latin subset`);
  }
  for (const { weight, url } of faces) {
    const file = faces.length === 1 ? `${name}.woff2` : `${name}-${weight}.woff2`;
    writeFileSync(new URL(file, out), await get(url, "buffer"));
    console.log(file, weight);
  }
  writeFileSync(new URL(`${name}.OFL.txt`, out), await get(`https://raw.githubusercontent.com/google/fonts/main/ofl/${dir}/OFL.txt`));
}

// The heading font cut down to the letters of Next.js's own 404 (apps/web/src/app/not-found-font.ts), which every page preloads.
const NOT_FOUND = "404 This page could not be found.";
execFileSync("pyftsubset", [
  fileURLToPath(new URL("bricolage-grotesque.woff2", BRAND)),
  `--text=${NOT_FOUND}`,
  "--layout-features=kern",
  "--flavor=woff2",
  `--output-file=${fileURLToPath(new URL("bricolage-grotesque-404.woff2", OUT))}`,
]);
writeFileSync(new URL("bricolage-grotesque.OFL.txt", OUT), readFileSync(new URL("bricolage-grotesque.OFL.txt", BRAND)));

// The symbols fallback (one subset, so no "latin" comment in its CSS). Arrows, math operators, shapes and ✓; not the
// symbols phones draw as colour emoji, alone (☀, ⚪) or with an emoji selector (▶️, ↩️, ↔️, ◻️).
const SYMBOLS = "U+2190-2193,U+219A-21A8,U+21AB-22FF,U+25A0-25A9,U+25AC-25B5,U+25B7-25BF,U+25C1-25FA,U+2713";
const mathCss = await get("https://fonts.googleapis.com/css2?family=Noto+Sans+Math&display=swap");
const mathUrls = [...mathCss.matchAll(/url\(([^)]+)\)/g)].map(([, url]) => url);
// Split into subsets one day, a subset of one of them would drop symbols without a word.
if (mathUrls.length !== 1) {
  throw new Error(`Noto Sans Math: expected one file, got ${mathUrls.length}`);
}
const math = mathUrls[0];
// The whole font in a folder of its own, never beside the bundled ones (where it could be committed), gone either way.
const work = mkdtempSync(join(tmpdir(), "noto-sans-math-"));
try {
  const full = join(work, "noto-sans-math.woff2");
  writeFileSync(full, await get(math, "buffer"));
  const symbols = fileURLToPath(new URL("noto-sans-math.woff2", BRAND));
  execFileSync("pyftsubset", [full, `--unicodes=${SYMBOLS}`, "--drop-tables+=MATH", "--flavor=woff2", `--output-file=${symbols}`]);
  // The same cut as TTF for share cards (apps/web/src/server/share-card.tsx), whose renderer can't read WOFF2.
  const cardSymbols = fileURLToPath(new URL("../apps/web/src/fonts/og/noto-sans-math.ttf", import.meta.url));
  execFileSync("pyftsubset", [full, `--unicodes=${SYMBOLS}`, "--drop-tables+=MATH", `--output-file=${cardSymbols}`]);
} finally {
  rmSync(work, { recursive: true, force: true });
}
writeFileSync(new URL("noto-sans-math.OFL.txt", BRAND), await get("https://raw.githubusercontent.com/google/fonts/main/ofl/notosansmath/OFL.txt"));
writeFileSync(new URL("../apps/web/src/fonts/og/noto-sans-math.OFL.txt", import.meta.url), readFileSync(new URL("noto-sans-math.OFL.txt", BRAND)));
console.log("noto-sans-math.woff2", SYMBOLS);

// Share cards (apps/web/src/server/share-card.tsx): static TTF cuts, since the image renderer reads neither WOFF2 nor
// variable fonts. The whole families from the google/fonts repository (every Latin script, not only the latin subset),
// and Noto Sans cut down to Cyrillic and Greek, which they lack. fontTools' instancer comes with pyftsubset.
const CARDS = new URL("../apps/web/src/fonts/og/", import.meta.url);
const CARD_FONTS = [
  ["figtree/Figtree[wght].ttf", "figtree", [["figtree-500.ttf", "wght=500"], ["figtree-700.ttf", "wght=700"]]],
  ["bricolagegrotesque/BricolageGrotesque[opsz,wdth,wght].ttf", "bricolage-grotesque", [["bricolage-grotesque-700.ttf", "wght=700 opsz=96 wdth=100"]]],
  ["notosans/NotoSans[wdth,wght].ttf", "noto-sans", [["noto-sans-500.ttf", "wght=500 wdth=100"], ["noto-sans-700.ttf", "wght=700 wdth=100"]]],
];
const CYRILLIC_GREEK = "U+0370-03FF,U+0400-052F,U+1C80-1C8F,U+2DE0-2DFF,U+A640-A69F,U+1F00-1FFF";
mkdirSync(CARDS, { recursive: true });
const cards = mkdtempSync(join(tmpdir(), "card-fonts-"));
try {
  for (const [source, name, cuts] of CARD_FONTS) {
    const full = join(cards, `${name}.ttf`);
    writeFileSync(full, await get(`https://raw.githubusercontent.com/google/fonts/main/ofl/${encodeURI(source)}`, "buffer"));
    for (const [file, axes] of cuts) {
      const out = fileURLToPath(new URL(file, CARDS));
      const cut = name === "noto-sans" ? join(cards, file) : out;
      execFileSync("fonttools", ["varLib.instancer", full, ...axes.split(" "), "--output", cut, "-q"]);
      if (name === "noto-sans") {
        execFileSync("pyftsubset", [cut, `--unicodes=${CYRILLIC_GREEK}`, "--layout-features=*", `--output-file=${out}`]);
      }
      console.log(file, axes);
    }
    writeFileSync(new URL(`${name}.OFL.txt`, CARDS), await get(`https://raw.githubusercontent.com/google/fonts/main/ofl/${source.split("/")[0]}/OFL.txt`));
  }
} finally {
  rmSync(cards, { recursive: true, force: true });
}
