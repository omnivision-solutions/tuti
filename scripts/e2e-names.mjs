#!/usr/bin/env node
// Which journeys' locators a visible name would match: node scripts/e2e-names.mjs "Edit cover" ["Change cover" …]
// Playwright matches a name or text as a case-insensitive substring unless it's `exact`, so a new button or link can answer a
// locator written for another one, and the journey then fails on two matches.
import { globSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";

const LOCATOR = /(?:name:\s*|getBy(?:Text|Label|Title|Placeholder|AltText)\(\s*|hasText:\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`|\/(?:[^/\\\n]|\\.)+\/[a-z]*)/g;

// Text handed to a function or kept in a list, `column("Planned")`, `["Contacts", …]`: it may be looked up by name where no locator shows it.
// Not a role, key, address or selector.
const ARGUMENT = /(?<!\b(?:getByRole|getByTestId|press|goto|locator))[([,]\s*("(?:[^"\\\n]|\\.){3,}"|'(?:[^'\\\n]|\\.){3,}')(?=\s*[,)\]])/g;

/** Whether a journey's regex takes this name and not just any text. One that can't be judged (it stalls, or isn't read whole) counts, so it's listed. */
function takes(value, name) {
  const end = value.lastIndexOf("/");
  try {
    return runInNewContext(
      'const pattern = new RegExp(source, flags); pattern.test(name) && !pattern.test("\\u0000")',
      { source: value.slice(1, end), flags: value.slice(end + 1).replace("g", ""), name },
      { timeout: 200 },
    );
  } catch {
    return true;
  }
}

/** The locators in `source` that `name` answers: [{ line, text }]. */
export function matches(source, name) {
  const plain = (s) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const lines = source.split("\n");
  // The whole source, not line by line: a long call has its text on the line after the bracket.
  const found = [...source.matchAll(LOCATOR)].filter(([whole, value], n, all) => {
    if (value.startsWith("/")) return takes(value, name);
    // A template's parts, whatever fills its holes.
    const parts = plain(value.slice(1, -1).replace(/\\(.)/g, "$1")).split(/\$\{[^}]*\}/);
    // Exact, unless a hole in it could be filled to make this name.
    if (parts.length === 1 && /^\s*,?\s*\{?\s*exact:\s*true/.test(source.slice(all[n].index + whole.length))) return parts[0] === plain(name);
    return parts.some((p) => p.trim()) && parts.every((p) => plain(name).includes(p.trim()));
  });
  const inHelpers = [...source.matchAll(ARGUMENT)].filter(([, value]) => plain(name).includes(plain(value.slice(1, -1).replace(/\\(.)/g, "$1")) || "\0"));
  // An exact locator's own text is an argument too, and was judged above.
  const judged = new Set([...source.matchAll(LOCATOR)].map(({ 0: whole, 1: value, index }) => index + whole.length - value.length));
  found.push(...inHelpers.filter(({ 0: whole, 1: value, index }) => !judged.has(index + whole.length - value.length)));
  const at = new Set(found.map(({ 0: whole, 1: value, index }) => source.slice(0, index + whole.length - value.length).split("\n").length));
  // Printed to a terminal, so no control characters.
  return [...at].sort((a, b) => a - b).map((line) => ({ line, text: lines[line - 1].trim().replace(/\p{Cc}/gu, "�") }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const name of process.argv.slice(2)) {
    // By spec, the most alike first: a spec that opens the changed screen is one to fix, the rest are other screens.
    const specs = globSync("e2e/**/*.ts").map((file) => ({ file, found: matches(readFileSync(file, "utf8"), name).filter(({ text }) => !/\bapi\(/.test(text)) }));
    const hits = specs.filter(({ found }) => found.length).sort((a, b) => b.found.length - a.found.length || a.file.localeCompare(b.file));
    console.log(`"${name}" answers locators in ${hits.length} specs. Read each that opens the changed screen (names put together with new RegExp(…) aren't read):`);
    for (const { file, found } of hits) {
      console.log(`${file}: ${found.map(({ line }) => line).join(", ")}`);
      for (const text of new Set(found.map(({ text }) => text.replace(/^(?:await |expect\()+/, "").slice(0, 130)))) console.log(`    ${text}`);
    }
  }
}
