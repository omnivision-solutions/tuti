#!/usr/bin/env node
// Which journeys' locators a visible name would match: node scripts/e2e-names.mjs "Edit cover" ["Change cover" …]
// Playwright matches a name or text as a case-insensitive substring unless it's `exact`, so a new button or link can answer a
// locator written for another one, and the journey then fails on two matches.
import { globSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const LOCATOR = /(?:name:\s*|getBy(?:Text|Label|Title|Placeholder|AltText)\(\s*|hasText:\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`|\/(?:[^/\\\n]|\\.)+\/[a-z]*)/g;

/** The locators in `source` that `name` answers: [{ line, text }]. */
export function matches(source, name) {
  const plain = (s) => s.replace(/\s+/g, " ").trim().toLowerCase();
  return source.split("\n").flatMap((text, i) =>
    [...text.matchAll(LOCATOR)].some(([whole, value], n, all) => {
      const rest = text.slice(all[n].index + whole.length);
      if (value.startsWith("/")) {
        const pattern = new RegExp(value.slice(1, value.lastIndexOf("/")), value.slice(value.lastIndexOf("/") + 1).replace("g", ""));
        // One that takes any text says nothing about this name.
        return pattern.test(name) && !pattern.test("\u0000");
      }
      // A template's parts, whatever fills its holes.
      const parts = plain(value.slice(1, -1).replace(/\\(.)/g, "$1")).split(/\$\{[^}]*\}/);
      if (/^\s*,?\s*\{?\s*exact:\s*true/.test(rest)) return parts.length === 1 && parts[0] === plain(name);
      return parts.some((p) => p.trim()) && parts.every((p) => plain(name).includes(p.trim()));
    })
      ? [{ line: i + 1, text: text.trim() }]
      : [],
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const name of process.argv.slice(2)) {
    // By spec, the most alike first: a spec that opens the changed screen is one to fix, the rest are other screens.
    const specs = globSync("e2e/**/*.ts").map((file) => ({ file, found: matches(readFileSync(file, "utf8"), name).filter(({ text }) => !/\bapi\(/.test(text)) }));
    const hits = specs.filter(({ found }) => found.length).sort((a, b) => b.found.length - a.found.length || a.file.localeCompare(b.file));
    console.log(`"${name}" answers locators in ${hits.length} specs. Read each that opens the changed screen:`);
    for (const { file, found } of hits) {
      console.log(`${file}: ${found.map(({ line }) => line).join(", ")}`);
      for (const text of new Set(found.map(({ text }) => text.match(/(?:getBy|filter|locator)\w*\(.*/)?.[0] ?? text).map((t) => t.slice(0, 110)))) console.log(`    ${text}`);
    }
  }
}
