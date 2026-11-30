import { Marked, type Token, type Tokens } from "marked";

import { type ApiReferenceState, onHelpCenter } from "./settle";
import type { ApiDoc, ApiSchema, ApiServer } from "./types";

/**
 * An API reference's words in another language (docs/plan.md, Languages, L18): the spec's descriptions, an OpenAPI
 * operation's summary and its tags' names, translated on sync, only what changed. Paths, names (fields', parameters',
 * types', a GraphQL field's), code and examples never are: they aren't walked at all.
 *
 * The words go to the model a block at a time (a Markdown paragraph, list or heading; a code block and an indented one
 * are left out), so a sync that rewords one paragraph sends that paragraph alone. A translation is kept by the block's
 * text (`ApiWords`): a block missing from it shows as written.
 */
export type ApiWords = Record<string, string>;

/**
 * A reference's `translations` column: by language, `words` (each block on the help center by its text, translated; a sync
 * sends only the blocks it doesn't have, and drops the ones the spec no longer has) and `source` (the reference's
 * `updatedAt` when they were made from it, so any change to it is looked at again; null while some are missing) and `old`
 * (words being made again, after Retranslate or a glossary change: shown until theirs replace them). Kept up to date by the
 * labels job in a language that's Automatic for new pages: the team has no editor for them.
 */
export type ApiReferenceTranslations = Record<string, { words: ApiWords; source: string | null; old?: ApiWords }>;

/** How many lines a token's text covers (its trailing line breaks aren't lines of its own). A loop: no pattern backtracks. */
function linesIn(raw: string): number {
  let end = raw.length;
  while (end > 0 && raw[end - 1] === "\n") end--;
  return raw.slice(0, end).split("\n").length;
}

const breaksIn = (raw: string) => raw.split("\n").length - 1;

/**
 * Marks the lines of code (fenced or indented, at any depth) in `tokens`, whose texts join into lines starting at `line`.
 * marked keeps each token's text whole (`raw`), and a list item's or quote's own tokens are its text less its marker and
 * indent, line for line, so lines are counted through them.
 */
function markCode(tokens: Token[], line: number, code: Set<number>) {
  for (const token of tokens) {
    if (token.type === "code") {
      for (let at = 0; at < linesIn(token.raw); at++) code.add(line + at);
    } else if (token.type === "list") {
      let at = line;
      for (const item of (token as Tokens.List).items) {
        markCode(item.tokens, at, code);
        at += breaksIn(item.raw);
      }
    } else if (token.type === "blockquote") {
      markCode((token as Tokens.Blockquote).tokens, line, code);
    }
    line += breaksIn(token.raw);
  }
}

/**
 * A Markdown text's blocks, in order, joined back exactly: each with whether it's words to translate. Code isn't (a fenced
 * block, or an indented one, wherever it is), as marked reads it (the reader the pages render with, CommonMark's rules), so
 * a list item's own paragraphs are words and a fence inside another fence or an indented block isn't one. A block of words
 * is a run of lines between blank lines and code.
 */
export function wordBlocks(text: string): { text: string; words: boolean }[] {
  // Its lines and the breaks between them, as written (marked reads \r\n and \r as \n: one break each, so lines line up).
  const parts = text.split(/(\r\n|\r|\n)/);
  const lines = parts.filter((_, i) => i % 2 === 0);
  const code = new Set<number>();
  const tokens = new Marked({ gfm: true }).lexer(lines.join("\n"));
  if (tokens.map((token) => token.raw).join("") === lines.join("\n")) {
    markCode(tokens, 0, code);
  } else {
    // Read some other way than it's written: nothing of it is taken for words (never code sent to be translated).
    lines.forEach((_, i) => code.add(i));
  }
  const out: { text: string; words: boolean }[] = [];
  let block = "";
  let pending = "";
  const flush = () => {
    if (block) {
      // The whitespace around it isn't its own.
      const body = block.trim();
      const lead = block.slice(0, block.length - block.trimStart().length);
      if (lead) out.push({ text: lead, words: false });
      out.push({ text: body, words: true });
      const trail = block.slice(lead.length + body.length);
      if (trail) out.push({ text: trail, words: false });
    }
    if (pending) out.push({ text: pending, words: false });
    [block, pending] = ["", ""];
  };
  lines.forEach((line, i) => {
    const after = parts[2 * i + 1] ?? "";
    if (code.has(i) || !line.trim()) {
      flush();
      out.push({ text: line + after, words: false });
    } else {
      block += pending + line;
      pending = after;
    }
  });
  flush();
  return out.filter((part) => part.text);
}

/** `doc` with each of its words' texts put through `map` (the rest as it is), shared by apiWords and apiDocIn. */
function mapWords(doc: ApiDoc, map: (text: string) => string): ApiDoc {
  const text = (value: string) => (value ? map(value) : value);
  const schema = (value: ApiSchema): ApiSchema => ({
    ...value,
    ...(value.description !== undefined && { description: text(value.description) }),
    ...(value.properties && { properties: value.properties.map((property) => ({ ...property, ...schema(property) })) }),
    ...(value.items && { items: schema(value.items) }),
    ...(value.oneOf && { oneOf: value.oneOf.map(schema) }),
  });
  const servers = (list: ApiServer[]) =>
    list.map((server) => ({
      ...server,
      description: text(server.description),
      ...(server.variables && {
        variables: Object.fromEntries(Object.entries(server.variables).map(([name, variable]) => [name, { ...variable, description: text(variable.description) }])),
      }),
    }));
  const openapi = doc.format === "openapi";
  return {
    ...doc,
    description: text(doc.description),
    servers: servers(doc.servers),
    auth: doc.auth.map((auth) => ({ ...auth, description: text(auth.description) })),
    // GraphQL's groups are Queries, Mutations and Subscriptions: the page's own words, not the spec's.
    groups: doc.groups.map((group) => ({ ...group, ...(openapi && { name: text(group.name) }), description: text(group.description) })),
    operations: doc.operations.map((operation) => ({
      ...operation,
      // A summary; not GraphQL's field name, nor the method and path an operation without one is titled by.
      ...(openapi && operation.title !== `${operation.kind} ${operation.path}` && { title: text(operation.title) }),
      description: text(operation.description),
      ...(operation.servers && { servers: servers(operation.servers) }),
      params: operation.params.map((param) => ({ ...param, description: text(param.description), schema: schema(param.schema) })),
      body: operation.body && { ...operation.body, schema: schema(operation.body.schema) },
      responses: operation.responses.map((response) => ({ ...response, description: text(response.description), schema: response.schema && schema(response.schema) })),
    })),
    types: doc.types.map((type) => ({ ...type, schema: schema(type.schema) })),
  };
}

/** The words of what's on the help center (onHelpCenter), each block once: what the translate job keeps translated. */
export function apiWords(doc: ApiDoc, state: ApiReferenceState): string[] {
  const words = new Set<string>();
  const shown = onHelpCenter(doc, state);
  // Only the signing schemes its shown operations use, as the page shows them.
  const used = new Set(shown.operations.flatMap((operation) => operation.auth.flat()));
  mapWords({ ...doc, ...shown, auth: doc.auth.filter((scheme) => used.has(scheme.key)) }, (text) => {
    for (const block of wordBlocks(text)) {
      if (block.words) words.add(block.text);
    }
    return text;
  });
  return [...words];
}

/**
 * `doc` in another language: each block of its words that `words` has, translated; the rest as written. `whole`: the texts
 * that came out translated in every block (only those are in the other language; the rest is the spec's, or partly).
 */
export function apiDocIn(doc: ApiDoc, words: ApiWords): { doc: ApiDoc; whole: Set<string> } {
  const whole = new Set<string>();
  // Its own keys only: a block that reads "toString" isn't the object's method.
  const of = (block: string) => (Object.hasOwn(words, block) ? words[block] : undefined);
  const translated = mapWords(doc, (text) => {
    const blocks = wordBlocks(text);
    const out = blocks.map((block) => (block.words ? (of(block.text) ?? block.text) : block.text)).join("");
    if (blocks.some((block) => block.words) && blocks.every((block) => !block.words || of(block.text) !== undefined)) whole.add(out);
    return out;
  });
  return { doc: translated, whole };
}
