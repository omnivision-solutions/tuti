import { prisma } from "@tuti/db";
import { type ApiDoc, apiDocIn, type ApiOperation, type ApiReferenceState, type ApiReferenceTranslations, onHelpCenter } from "@tuti/shared/api-reference";
import { cache } from "react";

import { locks, readable, restricted } from "@/lib/read-access";
import type { SpecWords } from "@/lib/api-reference";
import { portalLanguage } from "@/lib/portal-request";
import { levelSelect } from "@/lib/reader-groups";

import { firstTabLevel } from "./docs-queries";
import { currentReader } from "./portal-access";

/** Reads for the portal's API reference pages (docs/plan.md, API reference in Docs). */

/**
 * What reference `slug` is to this reader, once per request (the page, its metadata and the tabs' row):
 * what `onHelpCenter` gives of it (its operations in the tree's order), when it's published and has an operation there; null otherwise. It
 * has no access of its own: it's read by whoever may read its tab, as an article in that tab is (one
 * in no tab, like an article in no collection, is under the first). To everyone else it's as good as
 * missing, unless the tab shows what's in it with a lock: then `locked`, with its operations' titles
 * and nothing they say.
 *
 * `operationSlug`: for what shows that one operation. It comes whole, the others only as the tree lists them, without the
 * spec's types: translating a text reads its Markdown, so a big spec's every text would hold the server up on each view.
 */
export const apiReferencePage = cache(async (projectSlug: string, slug: string, operationSlug?: string) => {
  const row = await prisma.apiReference.findFirst({
    where: { project: { slug: projectSlug }, slug, publishedAt: { not: null }, shownCount: { gt: 0 } },
    select: {
      id: true,
      projectId: true,
      tabId: true,
      slug: true,
      name: true,
      baseUrl: true,
      treeStyle: true,
      tryIt: true,
      doc: true,
      state: true,
      tab: { select: { slug: true, ...levelSelect } },
    },
  });
  if (!row) {
    return null;
  }
  // The spec's words in the address's language where they're translated (docs/plan.md, Languages, L18), the rest as written.
  const { language, defaultLanguage } = await portalLanguage().catch(() => ({ language: null, defaultLanguage: null }));
  const translated = language && language !== defaultLanguage ? await translationIn(row.id, language) : null;
  const spec = row.doc as unknown as ApiDoc;
  const help = shownInOrder(spec, row.state);
  // Only what's on the help center: never an operation, group or type the team hid, nor what the reader warned the team of,
  // nor a signing scheme only hidden operations use (the help center shows the schemes its operations name). Translated
  // after that, so nothing else's words come with it.
  const used = new Set(help.operations.flatMap((operation) => operation.auth.flat()));
  const all: ApiDoc = { ...spec, auth: spec.auth.filter((scheme) => used.has(scheme.key)), ...help, warnings: [] };
  const onIt = operationSlug === undefined ? all : { ...all, types: [], operations: all.operations.map((operation) => (operation.slug === operationSlug ? operation : listed(operation))) };
  // The words made before a Retranslate or a glossary change are shown until theirs replace them.
  const shown = translated ? apiDocIn(onIt, { ...translated.old, ...translated.words }) : { doc: onIt, whole: new Set<string>() };
  const { doc } = shown;
  const { groups, operations } = doc;
  const level = row.tab ?? (await firstTabLevel(row.projectId));
  const isRestricted = restricted([level]);
  const reader = isRestricted ? await currentReader(row.projectId) : null;
  const words: SpecWords = { translated: [...shown.whole], language: language ?? undefined, team: defaultLanguage ?? undefined };
  const reference = { slug: row.slug, name: row.name };
  const tab = row.tab?.slug ?? null;
  if (!readable(reader, level)) {
    if (!locks(level)) {
      return null;
    }
    // Picked field by field: nothing of what they say.
    // Its words' languages too, of the titles alone.
    const titles = words.translated.filter((text) => operations.some((operation) => operation.title === text));
    return { kind: "locked" as const, reference, tab, words: { ...words, translated: titles }, operations: operations.map(({ slug, title }) => ({ slug, title })), signedIn: reader?.signedIn ?? false };
  }
  return {
    kind: "reference" as const,
    reference: { ...reference, baseUrl: row.baseUrl, treeStyle: row.treeStyle, tryIt: row.tryIt },
    tab,
    words,
    doc,
    groups,
    operations,
    /** For some readers only: never for search engines. */
    restricted: isRestricted,
  };
});

/** A reference's words in `language` alone: the column has every language's, which together can outweigh the spec. */
async function translationIn(id: string, language: string) {
  const [row] = await prisma.$queryRaw<{ translation: ApiReferenceTranslations[string] | null }[]>`
    SELECT translations -> ${language}::text AS translation FROM api_reference WHERE id = ${id}`;
  return row?.translation;
}

/** An operation as the tree lists it: nothing it says, takes or answers. */
const listed = (operation: ApiOperation): ApiOperation => ({ ...operation, description: "", params: [], body: null, responses: [], query: undefined });

/**
 * What `onHelpCenter` gives, its operations as the tree lists them: by group in the team's order (the sort is stable: the
 * spec's order within one). The first is where the reference's own address goes.
 */
function shownInOrder(doc: ApiDoc, state: unknown) {
  const { groups, operations, types } = onHelpCenter(doc, state as ApiReferenceState);
  const place = new Map(groups.map((group, at) => [group.key, at]));
  return { groups, operations: operations.toSorted((a, b) => place.get(a.group)! - place.get(b.group)!), types };
}

/**
 * These references' docs, by slug, with the operations on the help center in the tree's order and when the spec last
 * changed them (llms.txt, llms-full.txt and the sitemap). Only references `docsContents` listed to the reader go in: this
 * checks nothing itself. ponytail: loads each one's whole doc; read the operations from inside it if docs get huge.
 */
export async function shownOperations(projectSlug: string, slugs: string[]) {
  const rows =
    slugs.length === 0
      ? []
      : await prisma.apiReference.findMany({
          where: { project: { slug: projectSlug }, slug: { in: slugs }, publishedAt: { not: null } },
          select: { slug: true, baseUrl: true, changedAt: true, doc: true, state: true },
        });
  return new Map(
    rows.map((row) => {
      const doc = row.doc as unknown as ApiDoc;
      return [row.slug, { doc, baseUrl: row.baseUrl, changedAt: row.changedAt, operations: shownInOrder(doc, row.state).operations }] as const;
    }),
  );
}

export type ApiReferencePage = NonNullable<Awaited<ReturnType<typeof apiReferencePage>>>;

export { firstLine, markdownDoc } from "@/lib/api-reference-markdown";
