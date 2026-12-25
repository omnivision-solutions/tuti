#!/usr/bin/env node
// Which journeys' locators a visible name would match: node scripts/e2e-names.mjs "Edit cover" ["Change cover" …]
// Playwright matches a name or text as a case-insensitive substring unless it's `exact`, so a new button or link can answer a
// locator written for another one, and the journey then fails on two matches.
import { globSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";

const LOCATOR = /(?:name:\s*|getBy(?:Text|Label|Title|Placeholder|AltText)\(\s*|hasText:\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`|\/(?:[^/\\\n]|\\.)+\/[a-z]*)/g;

// Every quoted text, read whole so the next one starts where it does, with the call before it when that takes a role, key, address or
// selector. However a name gets to a locator (a variable, a list, a helper), it's written somewhere in the spec.
const TEXT = /(\b(?:getByRole|getByTestId|press|goto|locator)\(\s*)?("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\\n]|\\.)*`)/g;

// The same for a regex, `openView(/^Closed/)`; not one that cuts up text or checks an address.
const REGEX = /(\b(?:replace|replaceAll|split|match|matchAll|search|toHaveURL|waitForURL)\(\s*)?(?<=[(,[=:?]\s*)(\/(?![/*])(?:[^/\\\n]|\\.)+\/[a-z]*)/g;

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
  // A literal's parts: a template's, whatever fills its holes, else the text alone.
  const partsOf = (value) => {
    const text = plain(value.slice(1, -1).replace(/\\(.)/g, "$1"));
    return value.startsWith("`") ? text.split(/\$\{[^}]*\}/) : [text];
  };
  const inName = (parts, least = 1) => parts.some((p) => p.trim().length >= least) && parts.every((p) => plain(name).includes(p.trim()));
  // Where a match's literal, its last group, starts.
  const start = (match) => match.index + match[0].length - match.at(-1).length;
  // The whole source, not line by line: a long call has its text on the line after the bracket.
  const locators = [...source.matchAll(LOCATOR)];
  const judged = new Set(locators.map(start));
  const found = [
    ...locators.filter((match) => {
      const value = match[1];
      if (value.startsWith("/")) return takes(value, name);
      const parts = partsOf(value);
      // Exact, unless a hole in it could be filled to make this name.
      const exact = /^\s*,?\s*\{?\s*exact:\s*true/.test(source.slice(start(match) + value.length));
      return parts.length === 1 && exact ? parts[0] === plain(name) : inName(parts);
    }),
    ...[...source.matchAll(TEXT)].filter((match) => !match[1] && !judged.has(start(match)) && inName(partsOf(match[2]), 3)),
    ...[...source.matchAll(REGEX)].filter((match) => !match[1] && !judged.has(start(match)) && takes(match[2], name)),
  ];
  const at = new Set(found.map((match) => source.slice(0, start(match)).split("\n").length));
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
