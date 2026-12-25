import { type ArticleListing, Prisma, prisma } from "@tuti/db";
import { FAILED_SEARCHES_PER_DAY } from "@tuti/jobs";
import { ANSWER_MIN_SIMILARITY, ANSWERABLE_MIN_SIMILARITY, decisionsAvailable, embed, embeddingsEnabled, type Language, log, SEARCH_MIN_SIMILARITY, toVectorLiteral } from "@tuti/shared";

import { type Reader, SIGNED_OUT } from "@/lib/read-access";
import { visibleArticleSql, visibleReferenceSql } from "@/lib/reader-groups";

import { docsContents, everyCollection } from "./docs-queries";
import { productsOff } from "./operations/products";
import { currentReader, readerOf } from "./portal-access";
import { canReadPortal } from "@/server/auth/portal-readers";
import { portalLanguage } from "@/lib/portal-request";
import { currentVersionSql, searchTranslatedDocs } from "./translated-search";

/**
 * `locked`: an article this reader may not read, found by its title alone (no snippet). An API reference's operation has
 * its `method` (GET, or GraphQL's query) and a slug that's its path under /help: "<reference>/<operation>".
 */
export type DocsSearchResult = {
  slug: string;
  title: string;
  snippet: string;
  locked?: true;
  method?: string;
  /** The language its title and snippet are in, where it's an article's translation into the page's (docs/plan.md L10); else the team's. */
  lang?: string;
};

const SNIPPET_LENGTH = 200;
/** How long a search waits for its query's embedding before it matches words only. */
const SEARCH_EMBED_TIMEOUT_MS = 2000;

/** A search's query as a vector (SearchOptions's `vector` shares one between searches). */
export async function queryVector(query: string): Promise<string> {
  const [embedding] = await embed([query], AbortSignal.timeout(SEARCH_EMBED_TIMEOUT_MS));
  return toVectorLiteral(embedding!);
}

/**
 * How a search runs: whether it's counted in the team's insights, whether it matches by
 * meaning at all, whether unlisted articles are found too (what the team can send a link to; never on the portal), and
 * whether API references' operations are (the portal's search: the widget lists articles only).
 */
export type SearchOptions = {
  log?: boolean;
  meaning?: boolean;
  unlisted?: boolean;
  operations?: boolean;
  /**
   * The query's vector, already being embedded (queryVector): at a language's address the default language's search and the
   * reader's language's share one, so the provider is asked once and both match by meaning, or neither. A failed one: words.
   */
  vector?: Promise<string>;
  /**
   * The page's language and its address's prefix, where the call says it (a tRPC call: context.pageLanguage; its own
   * address isn't the page's). Without it, the request's own (the page's, as the proxy says).
   */
  page?: { language: Language | null; prefix: string };
  /**
   * At a language's address, an article found by its English keeps its own slug (the API's: a slug articles.get reads),
   * rather than its translation's there (the portal's, which links to its page there). Found by its translation, it's that one's.
   */
  ownSlugs?: boolean;
};

/**
 * A project's listed docs articles (published, listed everywhere; unlisted ones too with `unlisted`) that match a query, best first, each with a
 * snippet. With OPENAI_API_KEY set, articles with a section that means the same
 * (embeddings, see the articleChanged job) come first, with that section. Then come
 * articles that contain the query's words (Postgres full-text search), with the
 * passage around them: all there is without a key, and with one it still finds exact
 * terms, articles not embedded yet, and everything while OpenAI is down or slow.
 * Only articles `reader` may read (null: the team, everything).
 */
export async function searchDocs(
  projectId: string,
  query: string,
  limit: number,
  reader: Reader,
  { log = true, meaning = true, unlisted = false, operations = false, vector }: SearchOptions = {},
): Promise<DocsSearchResult[]> {
  const listed = unlisted ? WITH_A_PAGE : Prisma.sql`a.listing = 'EVERYWHERE'`;
  const [byMeaning, byWords] = await Promise.all([
    meaning && embeddingsEnabled() ? meaningMatches(projectId, query, limit, reader, vector ?? queryVector(query), listed, operations) : [],
    wordMatches(projectId, query, limit, reader, listed, operations),
  ]);
  const found = new Set(byMeaning.map((result) => result.slug));
  const results = [...byMeaning, ...byWords.filter((result) => !found.has(result.slug))].slice(0, limit);
  if (log) {
    logSearch(projectId, query, results.length);
  }
  return results;
}

/** Listings with a page a link can go to. */
const WITH_A_PAGE = Prisma.sql`a.listing IN ('EVERYWHERE', 'UNLISTED')`;

/**
 * How someone the team writes to reads the docs, for the links "Insert article" puts in a reply: as they would signed in
 * (or signed out, known only by their address), and false on a private portal they can't get into, where no link would open.
 */
export async function readerToSend(projectId: string, userId: string | null): Promise<Reader | false> {
  if (!(await canReadPortal({ id: projectId }, userId))) {
    return false;
  }
  return userId ? readerOf(projectId, userId) : SIGNED_OUT;
}

/** Whether a published article with a page is there for `reader` (readerToSend): what a search for them can find. */
export async function anyArticleToSend(projectId: string, reader: Reader | false): Promise<boolean> {
  if (reader === false) {
    return false;
  }
  const [row] = await prisma.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM article a
      WHERE a."projectId" = ${projectId} AND a."publishedAt" IS NOT NULL AND a."deletedAt" IS NULL AND ${WITH_A_PAGE} AND ${visibleArticleSql(reader)}
    ) AS found`;
  return row!.found;
}

/**
 * Search on the portal and in the widget, for whoever's reading: what they may read (searchDocs),
 * then the articles listed to them with a lock (see docsContents) whose titles match. Those are
 * matched by their title alone and come without a snippet, so nothing of what they say is searched or shown.
 */
export async function searchForReader(
  projectId: string,
  projectSlug: string,
  query: string,
  limit: number,
  options: SearchOptions = {},
): Promise<DocsSearchResult[]> {
  const reader = await currentReader(projectId);
  const [results, docs] = await Promise.all([searchFor(projectId, query, limit, reader, options), docsContents(projectSlug)]);
  const locked = [...everyCollection(docs.collections).flatMap((c) => c.articles), ...docs.uncollected].filter((a) => a.locked).map((a) => a.slug);
  if (locked.length === 0 || results.length >= limit) {
    return results;
  }
  const byTitle = await prisma.$queryRaw<{ slug: string; title: string }[]>`
    SELECT a.slug, a.title
    FROM article a
    CROSS JOIN websearch_to_tsquery('english', ${query}) q
    CROSS JOIN to_tsquery('simple', ${prefixQuery(query)}::text) pq
    WHERE a."projectId" = ${projectId} AND a."publishedAt" IS NOT NULL AND a."deletedAt" IS NULL AND a.listing = 'EVERYWHERE'
      AND a.slug = ANY(${locked}::text[])
      -- Whole words, or the start of each word as typed, like wordMatches.
      AND (to_tsvector('english', a.title) @@ q OR coalesce(to_tsvector('simple', a.title) @@ pq, false))
    ORDER BY ts_rank(to_tsvector('english', a.title), q) + coalesce(ts_rank(to_tsvector('simple', a.title), pq), 0) DESC, a.title
    LIMIT ${limit - results.length}`;
  return [...results, ...byTitle.map(({ slug, title }) => ({ slug, title, snippet: "", locked: true as const }))];
}

/**
 * searchDocs in the page's language (docs/plan.md L10): at another language's address, the articles found by their
 * translations there (current ones only: never a version made from an older English text), at their slug there and marked
 * as in it; then the rest the default language's search finds (and API references' operations): one with a current version
 * there listed as that version (ownSlugs: in the team's words), the others in the team's words. At the default language's
 * address, searchDocs as it is.
 */
export async function searchFor(projectId: string, query: string, limit: number, reader: Reader, options: SearchOptions): Promise<DocsSearchResult[]> {
  const { language, prefix } = options.page ?? (await portalLanguage());
  if (!language || !prefix) {
    return searchDocs(projectId, query, limit, reader, options);
  }
  // Twice as many in the default language: those found by their translation (at most `limit`) leave room. The query
  // embedded once for both (a failure there leaves both matching words).
  const vector = options.meaning !== false && embeddingsEnabled() ? queryVector(query) : undefined;
  vector?.catch(() => {});
  const [translated, inDefault] = await Promise.all([
    searchTranslatedDocs(projectId, language, query, limit, reader, { ...options, vector }),
    searchDocs(projectId, query, limit * 2, reader, { ...options, log: false, vector }),
  ]);
  const slugs = [...new Set([...translated, ...inDefault].filter((result) => !result.method).map((result) => result.slug))];
  // The article's slug → its current version there. A translated result without one any more (its English changed since
  // it was found) is left out: found by its English instead, where that matches.
  const there = await currentVersions(projectId, slugs, language);
  const byTranslation = translated.filter((result) => there.has(result.slug));
  const found = new Set(byTranslation.map((result) => result.slug));
  const results = [
    ...byTranslation.map((result) => ({ ...result, slug: there.get(result.slug)!.slug, lang: language })),
    // Found by its English, one with a current version there is listed as that version: its title, and its description or
    // opening text (the passage matched is English), at its slug there. The API's (ownSlugs) keep the English with their slug.
    ...inDefault
      .filter((result) => result.method || !found.has(result.slug))
      .map((result) => {
        const version = !options.ownSlugs && !result.method ? there.get(result.slug) : undefined;
        return version ? { ...result, ...version, lang: language } : result;
      }),
  ].slice(0, limit);
  if (options.log !== false) {
    logSearch(projectId, query, results.length);
  }
  return results;
}

/**
 * These live articles' slugs → their current published version in `language` (currentVersionSql), where they have one: its
 * slug, title and snippet (its description, or its text's start).
 */
async function currentVersions(projectId: string, slugs: string[], language: string): Promise<Map<string, { slug: string; title: string; snippet: string }>> {
  if (slugs.length === 0) {
    return new Map();
  }
  const rows = await prisma.$queryRaw<{ slug: string; there: string; title: string; description: string; body: string }[]>`
    SELECT a.slug, coalesce(t.slug, a.slug) AS there, t.title, t.description, left(t.body, ${SNIPPET_LENGTH * 2}) AS body
    FROM article_translation t
    JOIN article a ON a.id = t."articleId"
    WHERE a."projectId" = ${projectId} AND a.slug = ANY(${slugs}::text[]) AND a."deletedAt" IS NULL
      AND t.language = ${language} AND t."publishedAt" IS NOT NULL AND ${currentVersionSql}`;
  return new Map(rows.map((row) => [row.slug, { slug: row.there, title: row.title, snippet: snippet(row.description || row.body) }]));
}

/** A query as the team's insights count it: trimmed, one space between words, lower case. */
const normalizeQuery = (query: string) => query.trim().replace(/\s+/g, " ").toLowerCase().slice(0, 200);

/**
 * Counts a search in the team's insights (no results is a failed search): the day's counters,
 * and for a failed search its words with how often, up to FAILED_SEARCHES_PER_DAY different ones
 * a day (more still count, without their words). A search that found something keeps no words.
 * Not awaited and never throws, so logging can't slow search down or break it.
 */
export function logSearch(projectId: string, query: string, results: number) {
  const normalized = normalizeQuery(query);
  if (!normalized) {
    return;
  }
  const failed = results === 0;
  // One day (UTC) for both, so a search near midnight counts on one, and the app's, as the insights read it.
  const today = Prisma.sql`${new Date().toISOString().slice(0, 10)}::date`;
  const writing = prisma
    .$transaction([
      prisma.$executeRaw`
        INSERT INTO docs_search_day ("projectId", day, searches, failed)
        VALUES (${projectId}, ${today}, 1, ${failed ? 1 : 0}::int)
        ON CONFLICT ("projectId", day) DO UPDATE SET searches = docs_search_day.searches + 1, failed = docs_search_day.failed + EXCLUDED.failed`,
      ...(failed
        ? [
            // Counted if it's kept already; else kept while the day has room (a few over under concurrency).
            prisma.$executeRaw`
              WITH bumped AS (
                UPDATE docs_failed_search_day SET count = count + 1
                WHERE "projectId" = ${projectId} AND day = ${today} AND query = ${normalized}
                RETURNING 1
              )
              INSERT INTO docs_failed_search_day ("projectId", day, query, count)
              SELECT ${projectId}, ${today}, ${normalized}, 1
              WHERE NOT EXISTS (SELECT 1 FROM bumped)
                AND (SELECT count(*) FROM docs_failed_search_day WHERE "projectId" = ${projectId} AND day = ${today}) < ${FAILED_SEARCHES_PER_DAY}
              ON CONFLICT ("projectId", day, query) DO UPDATE SET count = docs_failed_search_day.count + 1`,
          ]
        : []),
    ])
    .catch((error: unknown) => log.warn("Logging a docs search failed", { projectId, error }));
  searchesLogging.add(writing);
  void writing.finally(() => searchesLogging.delete(writing));
}

/** Searches' counts still being written (logSearch isn't awaited). */
const searchesLogging = new Set<Promise<unknown>>();

/** Resolves once every search counted so far is written. For tests. */
export async function searchesLogged() {
  while (searchesLogging.size > 0) {
    await Promise.all([...searchesLogging]);
  }
}

async function meaningMatches(
  projectId: string,
  query: string,
  limit: number,
  reader: Reader,
  embedding: Promise<string>,
  listed: Prisma.Sql,
  operations: boolean,
): Promise<DocsSearchResult[]> {
  let vector: string;
  try {
    vector = await embedding;
  } catch (error) {
    log.warn("Embedding a docs search failed; matching words only", { error });
    return [];
  }
  // Each article's closest section, then the articles by how close it is.
  // ponytail: scans all of the project's chunks; fine for docs, add an HNSW index past ~100k chunks.
  const articles = prisma.$queryRaw<{ slug: string; title: string; heading: string; text: string; distance: number }[]>`
    SELECT a.slug, a.title, best.heading, best.text, best.distance
    FROM (
      SELECT DISTINCT ON (c."articleId") c."articleId", c.heading, c.text, c.embedding <=> ${vector}::vector AS distance
      FROM article_chunk c
      WHERE c."projectId" = ${projectId}
      ORDER BY c."articleId", distance, c.position
    ) best
    JOIN article a ON a.id = best."articleId"
    WHERE a."publishedAt" IS NOT NULL AND a."deletedAt" IS NULL AND ${listed} AND best.distance <= ${1 - SEARCH_MIN_SIMILARITY}
      AND ${visibleArticleSql(reader)}
    ORDER BY best.distance, a.title
    LIMIT ${limit}`;
  // And operations, closest first among them; both by how close they are.
  const [rows, entries] = await Promise.all([articles, operations ? operationsByMeaning(projectId, vector, SEARCH_MIN_SIMILARITY, limit, reader) : []]);
  return [
    ...rows.map(({ slug, title, heading, text, distance }) => ({ distance, result: { slug, title, snippet: snippet(text || heading) } })),
    ...entries.map((entry) => ({ distance: entry.distance, result: operationResult(entry) })),
  ]
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit)
    .map(({ result }) => result);
}

/** An operation as search finds it: its reference's slug, its own, its method or GraphQL kind, and its words. */
type OperationRow = { reference: string; slug: string; title: string; kind: string; path: string; description: string; text: string; id: string };

/** Operations on the help center (kept by the apiReferenceChanged job, never a hidden one), `e`, with their reference, `r`. */
const OPERATIONS = Prisma.sql`api_operation_entry e JOIN api_reference r ON r.id = e."referenceId"`;

/** One of the project's operations (OPERATIONS) whose reference is published and in a tab `reader` may read (the first tab's, in none). */
const operationFound = (projectId: string, reader: Reader) =>
  Prisma.sql`e."projectId" = ${projectId} AND r."projectId" = ${projectId} AND r."publishedAt" IS NOT NULL AND ${visibleReferenceSql(reader)}`;

/** Operations at least `similarity` alike to a query's embedding (`vector`), closest first. */
function operationsByMeaning(projectId: string, vector: string, similarity: number, limit: number, reader: Reader) {
  return prisma.$queryRaw<(OperationRow & { distance: number })[]>`
    SELECT r.slug AS reference, e.slug, e.title, e.kind, e.path, e.description, e.text, e.id, e.embedding <=> ${vector}::vector AS distance
    FROM ${OPERATIONS}
    WHERE ${operationFound(projectId, reader)}
      AND e.embedding IS NOT NULL AND e.embedding <=> ${vector}::vector <= ${1 - similarity}
    ORDER BY distance, e.title
    LIMIT ${limit}`;
}

const operationResult = (row: OperationRow): DocsSearchResult => ({
  slug: `${row.reference}/${row.slug}`,
  title: row.title,
  snippet: snippet(row.description || row.path),
  method: row.kind,
});

/**
 * A section AI answers may use: an article's, or an API reference's operation (`operation`: its Markdown's start, `articleId`
 * the operation's entry, `slug` its path under /help, and its method and path after its title, for the sources).
 */
export type AnswerSection = {
  articleId: string;
  slug: string;
  title: string;
  listing: ArticleListing;
  heading: string;
  text: string;
  operation?: true;
  /** A translation's section (docs/plan.md L10): the language it's in (its slug and title are its own there). */
  language?: string;
  /**
   * A knowledge source's section (a website's page or a file, docs/plan.md KS2): its source, `articleId` its source and page
   * (one citation a page), `slug` the page's address or the file's name.
   */
  knowledge?: { sourceId: string; kind: "WEBSITE" | "FILE" };
  /** The open article's section below ANSWER_MIN_SIMILARITY (answerSections' `reading`): there because the reader has it open, whatever the decision model says. */
  far?: boolean;
  /** Below ANSWER_MIN_SIMILARITY: found for the decision model to judge (answerFloor), never used without its word. */
  loose?: true;
  /** A section of the article the reader has open (answerSections' `reading`): kept whatever the decision model says. */
  open?: true;
};

/** A section `distance` from the question: loose where it's below ANSWER_MIN_SIMILARITY (AnswerSection's `loose`). */
const looseAt = (distance: number) => (distance > 1 - ANSWER_MIN_SIMILARITY ? { loose: true as const } : {});

/**
 * How alike a section must be to what's asked to go further: where the server has a decision model, which then reads the
 * sections and says whether they answer it (answeringSections), ANSWERABLE_MIN_SIMILARITY; else the cutoff, ANSWER_MIN_SIMILARITY.
 */
export const answerFloor = () => (decisionsAvailable() ? ANSWERABLE_MIN_SIMILARITY : ANSWER_MIN_SIMILARITY);

/**
 * The published sections closest to a question, at least answerFloor() alike, best
 * first: what AI answers may use (docs.ask), once the decision model says they answer it where the server has one. Every listing but hidden: unlisted articles are
 * public at their link anyway, and AI-only ones are there for this. Only articles the asker,
 * `reader` may read. API references' operations on the help center too, by the same measure, from references they may
 * read. Null if the question couldn't be embedded in time.
 */
export async function answerSections(
  projectId: string,
  question: string,
  limit: number,
  reader: Reader,
  timeoutMs: number,
  /** The reader's language, where it isn't the default one: articles translated there answer from their translation. */
  language?: string | null,
  /** The article the reader has open as they ask (its id): its sections closest to the question count however far they are, after those close enough. */
  reading?: string | null,
): Promise<AnswerSection[] | null> {
  const floor = answerFloor();
  let vector: string;
  try {
    const [embedding] = await embed([question], AbortSignal.timeout(timeoutMs));
    vector = toVectorLiteral(embedding!);
  } catch (error) {
    log.warn("Embedding a docs question failed", { projectId, error });
    return null;
  }
  // While the help center is off (Project.productsOff), its articles and API references aren't Tuti AI's knowledge: only the team's websites and files are.
  if ((await productsOff(projectId)).includes("HELP_CENTER")) {
    return (await knowledgeSections(projectId, vector, limit, floor)).map(({ distance: _, ...section }) => section);
  }
  // ponytail: scans all of the project's chunks, like meaningMatches.
  // In the reader's language: an article whose current translation there has sections close enough answers from them (never
  // from a version made from an older English text, nor from its English as well); the others (one not translated, or not
  // embedded there yet, or whose translation's sections aren't close enough) from the default language's. Those answering
  // from their translation are left out of the English's sections in the query, before its limit, so their English can't
  // crowd the others out.
  // The open article (`reading`) counts as answering from its translation only where that's close enough; else its English below.
  // A translation close by ANSWER_MIN_SIMILARITY takes its article over in the query; a looser one (found for the decision
  // model) does below, unless its English is that close: a loose translation never hides a close English. The query takes
  // twice the places, as the English of those taken over below is dropped after it.
  const found = language ? await translatedSections(projectId, language, vector, limit * 2, reader, floor) : [];
  const there = new Set(found.filter((section) => section.distance <= 1 - ANSWER_MIN_SIMILARITY).map((section) => section.articleId));
  const sections = prisma.$queryRaw<(AnswerSection & { distance: number })[]>`
    SELECT a.id AS "articleId", a.slug, a.title, a.listing, c.heading, c.text, c.embedding <=> ${vector}::vector AS distance,
      (a.id = ${reading ?? null}::text AND c.embedding <=> ${vector}::vector > ${1 - ANSWER_MIN_SIMILARITY}) IS TRUE AS far
    FROM article_chunk c
    JOIN article a ON a.id = c."articleId"
    WHERE c."projectId" = ${projectId} AND a."projectId" = ${projectId} AND a."publishedAt" IS NOT NULL AND a."deletedAt" IS NULL
      AND a.listing <> 'HIDDEN' AND ${visibleArticleSql(reader)}
      AND a.id <> ALL(${[...there]}::text[])
      AND (c.embedding <=> ${vector}::vector <= ${1 - floor} OR a.id = ${reading ?? null}::text)
    ORDER BY CASE WHEN c.embedding <=> ${vector}::vector <= ${1 - ANSWER_MIN_SIMILARITY} THEN 0 WHEN a.id = ${reading ?? null}::text THEN 1 ELSE 2 END,
      c.embedding <=> ${vector}::vector, a.title, c.position
    LIMIT ${limit * 2}`;
  const [english, operations, knowledge] = await Promise.all([
    sections,
    operationsByMeaning(projectId, vector, floor, limit, reader),
    knowledgeSections(projectId, vector, limit, floor),
  ]);
  const closeEnglish = new Set(english.filter((section) => section.distance <= 1 - ANSWER_MIN_SIMILARITY).map((section) => section.articleId));
  const translated = found.filter((section) => there.has(section.articleId) || (section.articleId !== reading && !closeEnglish.has(section.articleId)));
  const fromTranslation = new Set(translated.map((section) => section.articleId));
  const articles = english.filter((section) => !fromTranslation.has(section.articleId));
  // Up to SOURCE_SLOTS for the sources' closest sections, the rest for articles (and operations), closest first; either
  // side fills what the other leaves empty. Neither crowds the other out, and where both answer the articles come first.
  // Only sections passing ANSWER_MIN_SIMILARITY are shared out so; looser ones (found for the decision model) fill what's
  // left after the open article's, closest first, whatever their kind: a loose article never takes a close page's place.
  const ranked = [
    ...articles.map(({ distance, ...section }) => ({ distance, section: { ...section, ...looseAt(distance) } as AnswerSection })),
    ...translated.map(({ distance, ...section }) => ({ distance, section: { ...section, ...looseAt(distance) } as AnswerSection })),
    ...operations.map((entry) => ({ distance: entry.distance, section: { ...operationSection(entry), ...looseAt(entry.distance) } as AnswerSection })),
  ].sort((a, b) => a.distance - b.distance);
  const sources = knowledge.map(({ distance, ...section }) => ({ distance, section: section as AnswerSection }));
  const closeSources = sources.filter(({ section }) => !section.loose);
  const docs = ranked.filter(({ section }) => !section.far && !section.loose).slice(0, limit - Math.min(SOURCE_SLOTS, closeSources.length));
  const close = [...docs, ...closeSources.slice(0, limit - docs.length)];
  // The open article's sections that aren't close enough: in what's left, never in the place of a close one, and before
  // any loose one. Every section of it is marked `open`: a question there is about it, whatever the decision model says.
  const far = ranked.filter(({ section }) => section.far).slice(0, limit - close.length);
  const loose = [...ranked.filter(({ section }) => !section.far && section.loose), ...sources.filter(({ section }) => section.loose)]
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit - close.length - far.length);
  return [...close, ...far, ...loose].map(({ section }) => section).map((section) =>
    reading && section.articleId === reading && !section.knowledge && !section.operation ? { ...section, open: true as const } : section,
  );
}

/** How many of an answer's sections are kept for the team's websites and files, when theirs pass the threshold. */
const SOURCE_SLOTS = 2;

/**
 * The project's knowledge sources' sections (websites' pages and files) closest to the question's `vector`, as answerSections's.
 * Every reader's: the team added them for the AI to answer from. ponytail: scans all of the project's chunks, like meaningMatches.
 */
async function knowledgeSections(projectId: string, vector: string, limit: number, floor: number): Promise<(AnswerSection & { distance: number })[]> {
  const rows = await prisma.$queryRaw<{ sourceId: string; kind: "WEBSITE" | "FILE"; page: string; title: string; heading: string; text: string; distance: number }[]>`
    SELECT c."sourceId", s.kind, c.page, c.title, c.heading, c.text, c.embedding <=> ${vector}::vector AS distance
    FROM knowledge_chunk c
    JOIN knowledge_source s ON s.id = c."sourceId"
    WHERE c."projectId" = ${projectId} AND s."projectId" = ${projectId}
      AND c.embedding <=> ${vector}::vector <= ${1 - floor}
    ORDER BY c.embedding <=> ${vector}::vector, c.title, c.position
    LIMIT ${limit * 2}`;
  // A website's page two sources both read (a site and a page of it) takes one slot: the closest source's section. Not a
  // file's: two files of the same name are two files.
  const seen = new Set<string>();
  return rows
    .filter(({ kind, page, heading, text }) => kind !== "WEBSITE" || (!seen.has(`${page}\n${heading}\n${text}`) && seen.add(`${page}\n${heading}\n${text}`)))
    .slice(0, limit)
    .map(({ sourceId, kind, page, title, heading, text, distance }) => ({
      distance,
      articleId: `${sourceId} ${page}`,
      slug: page,
      title,
      listing: "EVERYWHERE" as const,
      heading,
      text,
      knowledge: { sourceId, kind },
      ...looseAt(distance),
    }));
}

/**
 * The sections of a language's current translations (currentVersionSql: never a version made from an older English text)
 * closest to the question's `vector`, as answerSections's: the same articles.
 */
async function translatedSections(projectId: string, language: string, vector: string, limit: number, reader: Reader, floor: number): Promise<(AnswerSection & { distance: number })[]> {
  return prisma.$queryRaw<(AnswerSection & { distance: number })[]>`
    SELECT a.id AS "articleId", coalesce(t.slug, a.slug) AS slug, t.title, a.listing, c.heading, c.text, ${language}::text AS language,
      c.embedding <=> ${vector}::vector AS distance
    FROM article_translation_chunk c
    JOIN article_translation t ON t.id = c."translationId"
    JOIN article a ON a.id = t."articleId"
    WHERE c."projectId" = ${projectId} AND c.language = ${language} AND t."publishedAt" IS NOT NULL AND ${currentVersionSql}
      AND a."projectId" = ${projectId} AND a."publishedAt" IS NOT NULL AND a."deletedAt" IS NULL
      AND a.listing <> 'HIDDEN' AND ${visibleArticleSql(reader)}
      AND c.embedding <=> ${vector}::vector <= ${1 - floor}
    ORDER BY c.embedding <=> ${vector}::vector, t.title, c.position
    LIMIT ${limit}`;
}

const operationSection = (row: OperationRow): AnswerSection => ({
  articleId: row.id,
  slug: `${row.reference}/${row.slug}`,
  title: `${row.title} (${row.kind} ${row.path})`,
  listing: "EVERYWHERE",
  heading: "",
  text: row.text,
  operation: true,
});

/** Of these operations' sections, the ones still there for `reader`: on the help center, their reference published and readable. */
export async function operationsStillThere(projectId: string, ids: string[], reader: Reader): Promise<Set<string>> {
  if (ids.length === 0) {
    return new Set();
  }
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT e.id FROM ${OPERATIONS} WHERE ${operationFound(projectId, reader)} AND e.id = ANY(${ids}::text[])`;
  return new Set(rows.map((row) => row.id));
}

/** The most words a prefix query takes: a longer query is someone pasting, not typing. */
const MAX_PREFIX_WORDS = 8;

/**
 * The query's words as a prefix query for Postgres ("sig in" → `sig:* & in:*`), so a word still
 * being typed matches the words it starts ("sig" finds "signing"). Null without any words, past 8,
 * or with web search's operators (a quoted phrase, `-word`, `or`): it would match more than they say,
 * so those queries match whole words only.
 */
export function prefixQuery(query: string): string | null {
  const lower = query.toLowerCase();
  if (/"|(^|\s)-\S|(^|\s)or(\s|$)/u.test(lower)) {
    return null;
  }
  const words = lower.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.length > 0 && words.length <= MAX_PREFIX_WORDS ? words.map((word) => `${word}:*`).join(" & ") : null;
}

async function wordMatches(projectId: string, query: string, limit: number, reader: Reader, listed: Prisma.Sql, operations: boolean): Promise<DocsSearchResult[]> {
  // The passage is a piece of the text; "…" marks where it was cut. Its title and keywords match too
  // (keywords: words readers use that the text doesn't); when the text doesn't, the team's description stands in for it.
  // Whole words (stemmed: "invites" finds "invite"), or the start of each word as typed, unstemmed (`prefixQuery`), both
  // stored on the article (article_search_words). The passage, read from the whole text, only for the articles returned.
  // The words of one from before they were stored (fillSearchWords gets to it) are built here, as its trigger would.
  const wordsOf = (row: "a" | "f") => Prisma.raw(`coalesce(${row}."searchWords", search_words('english', ${row}.title, ${row}.keywords, ${row}.body))`);
  const startsOf = (row: "a" | "f") => Prisma.raw(`coalesce(${row}."searchStarts", search_words('simple', ${row}.title, ${row}.keywords, ${row}.body))`);
  const articles = prisma.$queryRaw<
    { slug: string; title: string; passage: string; cutStart: boolean; cutEnd: boolean; description: string; inText: boolean; rank: number }[]
  >`
    SELECT f.slug, f.title, h.passage, f.description, b.whole OR b.started AS "inText", f.rank,
      left(f.body, length(h.passage)) <> h.passage AS "cutStart",
      right(f.body, length(h.passage)) <> h.passage AS "cutEnd"
    FROM (
      SELECT a.slug, a.title, a.description, a.keywords, a.body, a."searchWords", a."searchStarts", q, pq,
        ts_rank(${wordsOf("a")}, q) + coalesce(ts_rank(${startsOf("a")}, pq), 0) AS rank
      FROM article a
      CROSS JOIN websearch_to_tsquery('english', ${query}) q
      CROSS JOIN to_tsquery('simple', ${prefixQuery(query)}::text) pq
      WHERE a."projectId" = ${projectId} AND a."publishedAt" IS NOT NULL AND a."deletedAt" IS NULL AND ${listed}
        AND (${wordsOf("a")} @@ q OR ${startsOf("a")} @@ pq)
        AND ${visibleArticleSql(reader)}
      ORDER BY rank DESC, a.title
      LIMIT ${limit}
    ) f
    -- Whether the text itself matches: its words are the ones without a weight (D). OFFSET 0: worked out once, not at each use.
    CROSS JOIN LATERAL (
      SELECT ts_filter(${wordsOf("f")}, '{d}') @@ f.q AS whole, coalesce(ts_filter(${startsOf("f")}, '{d}') @@ f.pq, false) AS started OFFSET 0
    ) b
    CROSS JOIN LATERAL (
      SELECT CASE WHEN b.whole OR NOT b.started
        THEN ts_headline('english', f.body, f.q, 'MaxWords=30, MinWords=15, ShortWord=2, StartSel="", StopSel=""')
        ELSE ts_headline('simple', f.body, f.pq, 'MaxWords=30, MinWords=15, ShortWord=2, StartSel="", StopSel=""')
      END AS passage OFFSET 0
    ) h
    ORDER BY f.rank DESC, f.title`;
  // Operations by their title (weighted as an article's), method, path, description and parameters' names.
  const entries = operations
    ? prisma.$queryRaw<(OperationRow & { rank: number })[]>`
        SELECT r.slug AS reference, e.slug, e.title, e.kind, e.path, e.description, e.text, e.id,
          ts_rank(d.words, q) + coalesce(ts_rank(d.starts, pq), 0) AS rank
        FROM ${OPERATIONS}
        CROSS JOIN websearch_to_tsquery('english', ${query}) q
        CROSS JOIN to_tsquery('simple', ${prefixQuery(query)}::text) pq
        CROSS JOIN LATERAL (
          SELECT setweight(to_tsvector('english', e.title), 'A') || to_tsvector('english', e.words) AS words,
            setweight(to_tsvector('simple', e.title), 'A') || to_tsvector('simple', e.words) AS starts
        ) d
        WHERE ${operationFound(projectId, reader)} AND (d.words @@ q OR coalesce(d.starts @@ pq, false))
        ORDER BY rank DESC, e.title
        LIMIT ${limit}`
    : [];
  const [rows, found] = await Promise.all([articles, entries]);
  // Both by how well they match.
  return [
    ...rows.map(({ slug, title, passage, cutStart, cutEnd, description, inText, rank }) => ({
      rank,
      result: { slug, title, snippet: snippet(!inText && description ? description : `${cutStart ? "…" : ""}${passage.trim()}${cutEnd ? "…" : ""}`) },
    })),
    ...found.map((entry) => ({ rank: entry.rank, result: operationResult(entry) })),
  ]
    .sort((a, b) => b.rank - a.rank)
    .slice(0, limit)
    .map(({ result }) => result);
}

/** On one line, cut at a word near SNIPPET_LENGTH. */
export function snippet(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= SNIPPET_LENGTH) {
    return line;
  }
  const cut = line.lastIndexOf(" ", SNIPPET_LENGTH);
  return `${line.slice(0, cut > 0 ? cut : SNIPPET_LENGTH)}…`;
}
