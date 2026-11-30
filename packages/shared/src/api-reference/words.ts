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

/** A list item's first line: a bullet, or a number with "." or ")". */
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?: |\t|$)/;
/** A line indented as code (four spaces or a tab), or blank. */
const indented = (line: string) => !line.trim() || line.startsWith("    ") || line.startsWith("\t");

/**
 * A Markdown text's blocks, in order, joined back exactly: each with whether it's words to translate. Code isn't: a fenced
 * block, or an indented one, unless it's indented under a list item (a paragraph or list of the item's own, as CommonMark
 * reads it). Line by line, with no pattern that backtracks: a spec is anyone's input.
 */
export function wordBlocks(text: string): { text: string; words: boolean }[] {
  const out: { text: string; words: boolean }[] = [];
  // Whether the last block of words was a list's (or indented under one): an indented block after it is the item's.
  let inList = false;
  const push = (part: string, words: boolean) => {
    if (!part) return;
    const lines = part.split("\n");
    const code = lines.every(indented) && !inList;
    if (!words || !part.trim() || code) {
      out.push({ text: part, words: false });
      return;
    }
    if (!lines.every(indented)) inList = LIST_ITEM.test(lines.find((line) => line.trim())!);
    // The whitespace around it isn't its own.
    const body = part.trim();
    const lead = part.slice(0, part.length - part.trimStart().length);
    if (lead) out.push({ text: lead, words: false });
    out.push({ text: body, words: true });
    const trail = part.slice(lead.length + body.length);
    if (trail) out.push({ text: trail, words: false });
  };
  let block = "";
  let fence: string | null = null;
  for (const line of text.split(/(?<=\n)/)) {
    // A fence may be indented under a list item.
    const marker = /^[ \t]*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      block += line;
      if (marker?.startsWith(fence)) {
        push(block, false);
        [block, fence] = ["", null];
      }
    } else if (marker) {
      push(block, true);
      [block, fence] = [line, marker];
    } else if (!line.trim()) {
      push(block, true);
      push(line, false);
      block = "";
    } else {
      block += line;
    }
  }
  push(block, fence === null);
  return out;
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
