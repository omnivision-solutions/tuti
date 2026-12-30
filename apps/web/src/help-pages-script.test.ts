import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { expect, test } from "vitest";

/**
 * What the help center's pages make a reader download: the packages their client modules import, followed from each page
 * file as the bundler does (type-only imports erased, an `import()` left out: it's fetched when it runs).
 */

const portal = fileURLToPath(new URL("./app/portal/[project]/", import.meta.url));
const options: ts.CompilerOptions = {
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  resolveJsonModule: true,
  paths: { "@/*": [fileURLToPath(new URL("./*", import.meta.url))] },
};
const resolutions = ts.createModuleResolutionCache(portal, (name) => name, options);

/** `import type`, `export type`, or every name in the braces a `type`: erased as the module is compiled. */
function onlyTypes(statement: ts.ImportDeclaration | ts.ExportDeclaration) {
  if (ts.isExportDeclaration(statement)) {
    const names = statement.exportClause && ts.isNamedExports(statement.exportClause) ? statement.exportClause.elements : [];
    return statement.isTypeOnly || (names.length > 0 && names.every((name) => name.isTypeOnly));
  }
  const clause = statement.importClause;
  const names = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : [];
  return clause?.phaseModifier === ts.SyntaxKind.TypeKeyword || (!clause?.name && names.length > 0 && names.every((name) => name.isTypeOnly));
}

/** A module's own imports, as they run: our files by path, packages by name. And whether it starts the browser's part. */
function read(file: string) {
  const { statements } = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.ESNext);
  const [first] = statements;
  const client = !!first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === "use client";
  const files: string[] = [];
  const packages: string[] = [];
  for (const statement of statements) {
    const from = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && !onlyTypes(statement) && statement.moduleSpecifier;
    if (!from || !ts.isStringLiteral(from) || from.text.endsWith(".css")) {
      continue;
    }
    const found = ts.resolveModuleName(from.text, file, options, ts.sys, resolutions).resolvedModule;
    if (found && !found.resolvedFileName.includes("/node_modules/")) {
      files.push(found.resolvedFileName);
    } else if (/^(@\/|\.|@tuti\/)/.test(from.text)) {
      throw new Error(`${file} imports ${from.text}, which this test can't find`);
    } else {
      packages.push(from.text.split("/", from.text.startsWith("@") ? 2 : 1).join("/"));
    }
  }
  return { client, files, packages };
}

const modules = new Map<string, ReturnType<typeof read>>();

/** The packages the browser gets with these pages: those of every module from each "use client" one on. */
function packagesSent(...pages: string[]) {
  const packages = new Set<string>();
  const seen = new Set<string>();
  const waiting = pages.map((page) => ({ file: `${portal}${page}`, inBrowser: false }));
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    const { file } = next;
    // Not code; or the operations and the database a page reads through: no components there, and most of the walk.
    if (!/\.tsx?$/.test(file) || (!next.inBrowser && /\/(src\/server|packages\/db)\//.test(file))) {
      continue;
    }
    const its = modules.get(file) ?? read(file);
    modules.set(file, its);
    const inBrowser = next.inBrowser || its.client;
    if (seen.has(`${inBrowser}:${file}`)) {
      continue;
    }
    seen.add(`${inBrowser}:${file}`);
    if (inBrowser) {
      its.packages.forEach((name) => packages.add(name));
    }
    waiting.push(...its.files.map((imported) => ({ file: imported, inBrowser })));
  }
  return [...packages];
}

const EDITOR = /^(@tiptap\/|prosemirror-)/;
const PARSERS = /^(yaml|marked|graphql)$/;

test("reading the help center downloads neither the rich text editor nor the API references' parsers", { timeout: 60_000 }, () => {
  const sent = packagesSent("(site)/layout.tsx", ...["help/page.tsx", "help/[slug]/page.tsx", "help/[slug]/[operation]/page.tsx"].flatMap((page) => [`(site)/${page}`, `(site)/@docsTabs/${page}`]));
  expect(sent.filter((name) => EDITOR.test(name) || PARSERS.test(name))).toEqual([]);
  // The walk does find the editor on a page that has it, and what the help pages do use.
  expect(packagesSent("../../../components/rich-editor.tsx").filter((name) => EDITOR.test(name))).toContain("@tiptap/react");
  expect(sent).toContain("next-intl");
});

test("opening the widget's panel downloads neither the editor (fetched as its forms show) nor a parser", { timeout: 60_000 }, () => {
  expect(packagesSent("widget/page.tsx").filter((name) => EDITOR.test(name) || PARSERS.test(name))).toEqual([]);
});
