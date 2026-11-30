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
 * (words being made again, after Retranslate or a glossary change: shown until theirs replace them) and `failed` (blocks
 * whose translation failed, each with when it was last tried, a number counting up across the language's references:
 * later runs send the rest first, then these least recently tried first). Kept up to date by the
 * labels job in a language that's Automatic for new pages: the team has no editor for them.
 */
export type ApiReferenceTranslations = Record<string, { words: ApiWords; source: string | null; old?: ApiWords; failed?: Record<string, number> }>;

/** How many lines a token's text covers (its trailing line breaks aren't lines of its own). A loop: no pattern backtracks. */
function linesIn(raw: string): number {
  let end = raw.length;
  while (end > 0 && raw[end - 1] === "\n") end--;
  return raw.slice(0, end).split("\n").length;
}

/** A token's text as it is in `text` from `from` on: its `raw`, or a paragraph's without the breaks marked added; null if neither is. */
function locate(text: string, token: Token, from: number): string | null {
  if (text.indexOf(token.raw, from) >= 0) return token.raw;
  if (token.type !== "text" && token.type !== "paragraph") return null;
  const raw = token.raw.split("\n\n").join("\n");
  return text.indexOf(raw, from) >= 0 ? raw : null;
}

/** How many line breaks `text` has from `from` to `to`, counted without copying it. */
function breaksBetween(text: string, from: number, to: number): number {
  let count = 0;
  for (let at = text.indexOf("\n", from); at !== -1 && at < to; at = text.indexOf("\n", at + 1)) count++;
  return count;
}

/**
 * Marks the lines of code (fenced or indented, at any depth) in `tokens`, read from `text` (whose first line is `line`).
 * Each code block, list and quote is found by its own text (`raw`, which marked takes from the source as it is) in `text`,
 * forward from the last one found: never by counting lines through the tokens around it, whose `raw` marked rebuilds (a
 * list item's paragraph of two lines comes back with an extra break). A list item's and a quote's own tokens are read from
 * their text less markers and indent, line for line. One that can't be found is all taken for code: never sent to be
 * translated.
 */
function markCode(tokens: Token[], text: string, line: number, code: Set<number>) {
  const all = () => {
    const lines = linesIn(text);
    for (let at = 0; at < lines; at++) code.add(line + at);
  };
  // Where the last one found ended, and its line: each search and count goes on from there, so a text is read once.
  let from = 0;
  let fromLine = line;
  for (const token of tokens) {
    // Every token moves the search on, so a code block is never found in a paragraph before it that reads the same. A
    // paragraph marked rebuilt with an extra break (a list item's of two lines) is looked for without it.
    const raw = locate(text, token, from);
    if (raw === null) return all();
    const at = text.indexOf(raw, from);
    const start = fromLine + breaksBetween(text, from, at);
    from = at + raw.length;
    fromLine = start + breaksBetween(raw, 0, raw.length);
    if (token.type !== "code" && token.type !== "list" && token.type !== "blockquote") continue;
    if (token.type === "code") {
      const lines = linesIn(token.raw);
      for (let i = 0; i < lines; i++) code.add(start + i);
    } else if (token.type === "blockquote") {
      // A quote's text is its lines less "> ": as many lines as it has.
      const quote = token as Tokens.Blockquote;
      if (linesIn(quote.text) !== linesIn(quote.raw)) return all();
      markCode(quote.tokens, quote.text, start, code);
    } else {
      let after = 0;
      let afterLine = start;
      for (const item of (token as Tokens.List).items) {
        const where = token.raw.indexOf(item.raw, after);
        if (where < 0 || linesIn(item.text) > linesIn(item.raw)) return all();
        const itemLine = afterLine + breaksBetween(token.raw, after, where);
        after = where + item.raw.length;
        afterLine = itemLine + breaksBetween(item.raw, 0, item.raw.length);
        markCode(item.tokens, item.text, itemLine, code);
      }
    }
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
    markCode(tokens, lines.join("\n"), 0, code);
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
 * that came out translated in every block, and each block translated (only those are in the other language; the rest is
 * the spec's, or partly).
 */
export function apiDocIn(doc: ApiDoc, words: ApiWords): { doc: ApiDoc; whole: Set<string> } {
  const whole = new Set<string>();
  // Its own keys only: a block that reads "toString" isn't the object's method.
  const of = (block: string) => (Object.hasOwn(words, block) ? words[block] : undefined);
  const translated = mapWords(doc, (text) => {
    const blocks = wordBlocks(text);
    const out = blocks
      .map((block) => {
        const translated = block.words ? of(block.text) : undefined;
        // Each block translated is in the other language too, for what shows a text's first block alone (a card's line).
        if (translated !== undefined) whole.add(translated);
        return translated ?? block.text;
      })
      .join("");
    if (blocks.some((block) => block.words) && blocks.every((block) => !block.words || of(block.text) !== undefined)) whole.add(out);
    return out;
  });
  return { doc: translated, whole };
}
