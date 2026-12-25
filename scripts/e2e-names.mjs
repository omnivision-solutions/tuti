#!/usr/bin/env node
// Which journeys' locators a visible name would match: node scripts/e2e-names.mjs "Edit cover" ["Change cover" …]
// Playwright matches a name or text as a case-insensitive substring unless it's `exact`, so a new button or link can answer a
// locator written for another one, and the journey then fails on two matches.
import { globSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { parseAst } from "vitest/node";

// Calls whose first argument isn't a name: a role, id, key, address or selector, or a pattern that cuts up text.
const NOT_NAMES = /^(getByRole|getByTestId|press|goto|locator|replace|replaceAll|split|match|matchAll|search|toHaveURL|waitForURL)$/;
const BY_TEXT = /^getBy(Text|Label|Title|Placeholder|AltText)$/;

/** Whether a journey's regex takes this name and not just any text. One that stalls can't be judged, so it counts and is listed. */
function takes({ pattern, flags }, name) {
  try {
    return runInNewContext(
      'const regex = new RegExp(pattern, flags); regex.test(name) && !regex.test("\\u0000")',
      { pattern, flags: flags.replace("g", ""), name },
      { timeout: 200 },
    );
  } catch {
    return true;
  }
}

/** The locators in `source` that `name` answers: [{ line, text }]. */
export function matches(source, name) {
  const plain = (s) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const isExact = (options) => options?.properties?.some((p) => p.key?.name === "exact" && p.value.value === true);
  const at = new Set();
  // However a name gets to a locator (a variable, a list, a helper), it's written somewhere in the spec: every text and regex is judged.
  const visit = (node, parent, options) => {
    if (node.type === "ImportDeclaration") return;
    const callee = parent?.type === "CallExpression" && parent.arguments[0] === node ? (parent.callee.property?.name ?? parent.callee.name) : undefined;
    const text = node.type === "TemplateLiteral" ? node.quasis.map((q) => q.value.cooked) : typeof node.value === "string" && node.type === "Literal" ? [node.value] : undefined;
    if ((text || node.regex) && !NOT_NAMES.test(callee ?? "")) {
      const key = parent?.type === "Property" && parent.value === node ? parent.key.name : undefined;
      const locator = BY_TEXT.test(callee ?? "") || key === "name" || key === "hasText";
      const parts = text?.map(plain);
      // Exact, unless a hole in it could be filled to make this name.
      const exact = parts?.length === 1 && isExact(callee ? parent.arguments[1] : options);
      const answers = node.regex
        ? takes(node.regex, name)
        : exact
          ? parts[0] === plain(name)
          : parts.some((p) => p.length >= (locator ? 1 : 3)) && parts.every((p) => plain(name).includes(p));
      if (answers) at.add(source.slice(0, node.start).split("\n").length);
    }
    for (const child of Object.values(node).flat()) if (child?.type) visit(child, node, node.type === "ObjectExpression" ? node : options);
  };
  visit(parseAst(source, { lang: "ts" }));
  const lines = source.split("\n");
  // Printed to a terminal, so no control characters.
  return [...at].sort((a, b) => a - b).map((line) => ({ line, text: lines[line - 1].trim().replace(/\p{Cc}/gu, "�") }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = globSync("e2e/**/*.ts");
  // From another folder there are none, and "no matches" would read as "nothing breaks".
  if (!files.length) {
    console.error("No journeys here: run it from the repository's root.");
    process.exit(1);
  }
  const read = (file, name) => {
    try {
      return matches(readFileSync(file, "utf8"), name);
    } catch (error) {
      // Half-written, most likely: the others are still worth reading.
      console.log(`${file}: NOT CHECKED (${String(error.message).split("\n")[0]})`);
      return [];
    }
  };
  for (const name of process.argv.slice(2)) {
    // By spec, the most alike first: a spec that opens the changed screen is one to fix, the rest are other screens.
    const specs = files.map((file) => ({ file, found: read(file, name).filter(({ text }) => !/\bapi\(/.test(text)) }));
    const hits = specs.filter(({ found }) => found.length).sort((a, b) => b.found.length - a.found.length || a.file.localeCompare(b.file));
    console.log(`"${name}" answers locators in ${hits.length} specs. Read each that opens the changed screen (names put together with new RegExp(…) aren't read):`);
    for (const { file, found } of hits) {
      console.log(`${file}: ${found.map(({ line }) => line).join(", ")}`);
      for (const text of new Set(found.map(({ text }) => text.replace(/^(?:await |expect\()+/, "").slice(0, 130)))) console.log(`    ${text}`);
    }
  }
}
