import { type Doc, fromPlainText, toChunks } from "@tuti/content";
import { Prisma, prisma } from "@tuti/db";
import { articleChunkText, contentHash, embed, EMBEDDING_MODEL, embeddingsEnabled, type JobInput, toVectorLiteral } from "@tuti/shared";
import { LANGUAGE_CODES, searchConfig } from "@tuti/shared/languages";

import { queueArticleTranslations, translationSource } from "./article-translation";
import type { JobLogger, JobResult } from "./index";

const articleSelect = { projectId: true, title: true, body: true, content: true, keywords: true, publishedAt: true, sample: true } as const;
type ArticleText = { projectId: string; title: string; body: string; content: unknown; keywords: string[]; publishedAt: Date | null; sample: boolean };

/** What a published article's chunks should be, with their hash; null for a draft, a deleted article or sample content (never embedded). */
function chunksOf(article: ArticleText | null) {
  if (!article?.publishedAt || article.sample) {
    return null;
  }
  // Its keywords go with its first section: words readers use that the text doesn't.
  const chunks = toChunks((article.content as Doc | null) ?? fromPlainText(article.body)).map((chunk, i) => ({
    ...chunk,
    embedText: articleChunkText(article.title, chunk, i === 0 ? article.keywords : []),
  }));
  return { projectId: article.projectId, chunks, hash: contentHash(chunks.map((c) => c.embedText).join("\n\u0000\n")) };
}

/**
 * Embeds a published article's sections for search, replacing its old chunks, or
 * removes them once it's unpublished or deleted. Safe to run late, twice or out of
 * order: chunks are only written while the article still has the text they came from.
 */
export async function articleChanged({ articleId }: JobInput<"articleChanged">, log: JobLogger): Promise<JobResult> {
  // A failure here (its lock waited on past the transaction's timeout) holds up nothing else: the startup and hourly fill
  // (fillSourceHashes) stores it, and until then its versions kept up to date just aren't counted current.
  await storeSourceHash(articleId).catch((error: unknown) => log.warn(`Storing article ${articleId}'s hash failed: ${String(error)}`));
  // Its languages kept up to date follow (each its own job: a failure there never holds up search).
  await queueArticleTranslations(articleId).catch((error: unknown) => log.warn(`Queuing article ${articleId}'s translations failed: ${String(error)}`));
  if (!embeddingsEnabled()) {
    log.info("OPENAI_API_KEY not set: docs search matches words only");
    return { skipped: true };
  }
  const next = chunksOf(await prisma.article.findUnique({ where: { id: articleId }, select: articleSelect }));
  if (next) {
    const stored = await prisma.articleChunk.findFirst({ where: { articleId }, select: { contentHash: true } });
    if (stored?.contentHash === next.hash) {
      return { skipped: false, embedded: 0 };
    }
  }
  const vectors = next ? await embed(next.chunks.map((c) => c.embedText)) : [];

  const written = await prisma.$transaction(async (tx) => {
    // Locked, so a save, unpublish or delete can't slip in between this check and the write.
    await tx.$queryRaw`SELECT 1 FROM article WHERE id = ${articleId} FOR UPDATE`;
    const latest = chunksOf(await tx.article.findUnique({ where: { id: articleId }, select: articleSelect }));
    if (latest?.hash !== next?.hash) {
      return false;
    }
    await tx.articleChunk.deleteMany({ where: { articleId } });
    for (const [position, chunk] of (next?.chunks ?? []).entries()) {
      await tx.$executeRaw`
        INSERT INTO article_chunk (id, "articleId", "projectId", position, heading, text, model, "contentHash", embedding)
        VALUES (gen_random_uuid()::text, ${articleId}, ${next!.projectId}, ${position}, ${chunk.heading}, ${chunk.text},
          ${EMBEDDING_MODEL}, ${next!.hash}, ${toVectorLiteral(vectors[position]!)}::vector)`;
    }
    return true;
  });
  if (!written) {
    // The job queued by that change writes the newer chunks.
    log.info(`article ${articleId} changed while it was being embedded; left to the newer job`);
    return { skipped: true };
  }
  return { skipped: false, embedded: next?.chunks.length ?? 0 };
}

const translationSelect = {
  articleId: true,
  projectId: true,
  language: true,
  title: true,
  body: true,
  content: true,
  keywords: true,
  publishedAt: true,
  article: { select: { publishedAt: true, deletedAt: true, sample: true } },
} as const;
type TranslationText = {
  projectId: string;
  title: string;
  body: string;
  content: unknown;
  keywords: string[];
  publishedAt: Date | null;
  article: { publishedAt: Date | null; deletedAt: Date | null; sample: boolean };
};

/** A translation's chunks as chunksOf makes an article's: only while both it and its article are published (and not sample content). */
const translationChunksOf = (translation: TranslationText | null) =>
  translation && !translation.article.deletedAt && translation.article.publishedAt
    ? chunksOf({ ...translation, sample: translation.article.sample })
    : null;

/**
 * Embeds a published translation's sections for search in its language (docs/plan.md L7), as articleChanged does an
 * article's: replacing its old chunks, or removing them once it or its article isn't published. Run as the translate job
 * writes a version; safe to run late or twice: chunks are only written while the version still has the text they came from.
 */
export async function embedTranslation(translationId: string, log: JobLogger): Promise<JobResult> {
  if (!embeddingsEnabled()) {
    return { skipped: true };
  }
  const translation = await prisma.articleTranslation.findUnique({ where: { id: translationId }, select: translationSelect });
  if (!translation) {
    return { skipped: true };
  }
  const next = translationChunksOf(translation);
  if (next) {
    const stored = await prisma.articleTranslationChunk.findFirst({ where: { translationId }, select: { contentHash: true } });
    if (stored?.contentHash === next.hash) {
      return { skipped: false, embedded: 0 };
    }
  }
  let vectors: number[][];
  try {
    vectors = next ? await embed(next.chunks.map((c) => c.embedText)) : [];
  } catch (error) {
    // Sections of a version it no longer has go at once: search by meaning never answers with text the version no longer
    // has (its words still find it, and its sections come with the retry). Under the same locks as the write, against the
    // version as it is then: a newer one written meanwhile keeps its sections.
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM article WHERE id = ${translation.articleId} FOR UPDATE`;
      await tx.$queryRaw`SELECT 1 FROM article_translation WHERE id = ${translationId} FOR UPDATE`;
      const current = translationChunksOf(await tx.articleTranslation.findUnique({ where: { id: translationId }, select: translationSelect }));
      await tx.articleTranslationChunk.deleteMany({ where: { translationId, ...(current && { contentHash: { not: current.hash } }) } });
    });
    throw error;
  }
  const written = await prisma.$transaction(async (tx) => {
    // The article, then the version (articleChanged's order, the article first), locked: an unpublish, a delete or a newer
    // version can't commit between this check and the write.
    await tx.$queryRaw`SELECT 1 FROM article WHERE id = ${translation.articleId} FOR UPDATE`;
    await tx.$queryRaw`SELECT 1 FROM article_translation WHERE id = ${translationId} FOR UPDATE`;
    const latest = translationChunksOf(await tx.articleTranslation.findUnique({ where: { id: translationId }, select: translationSelect }));
    if (latest?.hash !== next?.hash) {
      return false;
    }
    await tx.articleTranslationChunk.deleteMany({ where: { translationId } });
    for (const [position, chunk] of (next?.chunks ?? []).entries()) {
      await tx.$executeRaw`
        INSERT INTO article_translation_chunk (id, "translationId", "articleId", "projectId", language, position, heading, text, model, "contentHash", embedding)
        VALUES (gen_random_uuid()::text, ${translationId}, ${translation.articleId}, ${translation.projectId}, ${translation.language}, ${position},
          ${chunk.heading}, ${chunk.text}, ${EMBEDDING_MODEL}, ${next!.hash}, ${toVectorLiteral(vectors[position]!)}::vector)`;
    }
    return true;
  });
  if (!written) {
    log.info(`translation ${translationId} changed while it was being embedded; left to the newer run`);
    // `changed`: what it embedded isn't the version's text any more (not a skip because embeddings are off).
    return { skipped: true, changed: true };
  }
  return { skipped: false, embedded: next?.chunks.length ?? 0 };
}

/**
 * Stores the hash of an article's text as the translate job reads it (`article.sourceHash`, docs/plan.md L10), so a
 * version kept up to date is known current in a query. Under the article's lock: a save can't slip in between the read
 * and the write (one that does clears the hash, a trigger, and queues this again). Raw, so its `updatedAt` (the
 * sitemap's lastmod) stays.
 */
export async function storeSourceHash(articleId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM article WHERE id = ${articleId} FOR UPDATE`;
    const article = await tx.article.findUnique({ where: { id: articleId }, select: { title: true, description: true, keywords: true, body: true, content: true, sourceHash: true } });
    const hash = article && translationSource(article).hash;
    if (article && hash !== article.sourceHash) {
      await tx.$executeRaw`UPDATE article SET "sourceHash" = ${hash} WHERE id = ${articleId}`;
    }
  });
}

/**
 * Stores the hash of every article without one (storeSourceHash): ones from before it was stored, and ones whose text
 * changed in a write that queued no articleChanged (the previous release's, during a deploy). When the server starts, and
 * hourly (with purgeArticles on Hatchet; the server's own timer with jobs inline).
 * ponytail: reads every hashless article's id at once; batches if projects ever hold many thousands of new ones an hour.
 */
export async function fillSourceHashes(log: JobLogger) {
  const articles = await prisma.article.findMany({ where: { sourceHash: null }, select: { id: true } });
  for (const { id } of articles) {
    await storeSourceHash(id).catch((error: unknown) => log.warn(`article ${id}'s hash wasn't stored: ${String(error)}`));
  }
  return articles.length;
}

/**
 * A row's words as search matches them, built from its text by a Postgres text search configuration: its title counts most
 * (A), then its keywords (B), then its body (D). What storeSearchWords stores, and what search builds itself for a row
 * without them. `row`: an article (`a`), a translation (`t`), or either as a subquery's row (`f`).
 */
export function builtWords(config: string, row: "a" | "t" | "f"): Prisma.Sql {
  const [title, keywords, body] = ["title", "keywords", "body"].map((column) => Prisma.raw(`${row}.${column}`));
  return Prisma.sql`(setweight(to_tsvector(${config}::regconfig, ${title}), 'A')
    || setweight(to_tsvector(${config}::regconfig, coalesce(array_to_string(${keywords}, ' '), '')), 'B') || to_tsvector(${config}::regconfig, ${body}))`;
}

/** An article's words (`searchWords`, stemmed, and `searchStarts`, as written), stored as storeSearchWords says. */
const storeArticleWords = (tx: Prisma.TransactionClient, id: string) => tx.$executeRaw`
  UPDATE article SET "searchWords" = built.words, "searchStarts" = built.starts
  FROM (
    SELECT a.id, a.title, a.keywords, a.body, ${builtWords("english", "a")} AS words, ${builtWords("simple", "a")} AS starts
    FROM article a WHERE a.id = ${id} AND a."searchWords" IS NULL OFFSET 0
  ) built
  WHERE article.id = built.id AND (article.title, article.keywords, article.body) IS NOT DISTINCT FROM (built.title, built.keywords, built.body)`;

/** The same for a translation, stemmed in its language (`config`, its searchConfig). */
const storeTranslationWords = (tx: Prisma.TransactionClient, id: string, language: string, config: string) => tx.$executeRaw`
  UPDATE article_translation SET "searchWords" = built.words
  FROM (
    SELECT t.id, t.title, t.keywords, t.body, ${builtWords(config, "t")} AS words
    FROM article_translation t WHERE t.id = ${id} AND t."searchWords" IS NULL OFFSET 0
  ) built
  WHERE article_translation.id = built.id AND article_translation.language = ${language}
    AND (article_translation.title, article_translation.keywords, article_translation.body) IS NOT DISTINCT FROM (built.title, built.keywords, built.body)`;

/** How long a run goes on to another row, and how long one row may take: together within the minute Hatchet gives a job. */
const WORDS_RUN_MS = 30_000;
const WORDS_ROW_MS = 25_000;
/** How often a row whose words couldn't be stored is tried, as its text is. */
const WORDS_TRIES = 3;
/** Those rows' tries, in this process. */
const wordsTries = new Map<string, number>();

/**
 * Stores the search words of the articles and translations without them: every new or changed text's (a trigger clears
 * them), and those from before they were stored. Every 5 minutes, and never in a save: search builds them itself until
 * then. One row at a time, built before the row is locked, so no save waits, and written only while it still has the text
 * they're from; raw, so its `updatedAt` stays. A run cut short leaves the rest to the next. A row that fails (Postgres
 * can take half a minute over 50,000 characters joined by underscores) goes behind the others, and after WORDS_TRIES waits for its text to
 * change, or a restart. Languages searched by trigrams have none.
 */
export async function storeSearchWords(_input: JobInput<"storeSearchWords">, log: JobLogger): Promise<JobResult> {
  const until = Date.now() + WORDS_RUN_MS;
  const byTrigrams = LANGUAGE_CODES.filter((language) => searchConfig(language) === null);
  const missing = await prisma.$queryRaw<{ id: string; language: string | null; updatedAt: Date }[]>`
    SELECT id, NULL AS language, "updatedAt" FROM article WHERE "searchWords" IS NULL
    UNION ALL
    SELECT id, language, "updatedAt" FROM article_translation WHERE "searchWords" IS NULL AND language <> ALL(${byTrigrams}::text[])`;
  const due = missing
    .map((row) => ({ ...row, key: `${row.id} ${row.updatedAt.getTime()}` }))
    .map((row) => ({ ...row, tries: wordsTries.get(row.key) ?? 0 }))
    .filter((row) => row.tries < WORDS_TRIES)
    .sort((a, b) => a.tries - b.tries);
  let stored = 0;
  for (const { id, language, key, tries } of due) {
    if (Date.now() > until) {
      break;
    }
    try {
      stored += await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT set_config('statement_timeout', ${String(WORDS_ROW_MS)}, true)`;
          return language === null ? storeArticleWords(tx, id) : storeTranslationWords(tx, id, language, searchConfig(language)!);
        },
        // Postgres's limit is the one that ends it: Prisma's own (5 seconds unless said) would only undo what's done.
        { timeout: WORDS_ROW_MS + 5_000 },
      );
    } catch (error) {
      wordsTries.set(key, tries + 1);
      log.warn(`${id}'s search words weren't stored: ${String(error)}`);
    }
  }
  return { missing: missing.length, stored };
}

/** For the backfill: embeds every published article (unchanged ones are skipped), carrying on past failures. */
export async function embedPublishedArticles(log: JobLogger, { projectId }: { projectId?: string } = {}): Promise<{ articles: number; embedded: number; failed: string[]; translations: number; translationsEmbedded: number; translationsFailed: string[] }> {
  const articles = await prisma.article.findMany({
    // Not sample content, which is never embedded (chunksOf).
    where: { publishedAt: { not: null }, sample: false, ...(projectId && { projectId }) },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  const failed: string[] = [];
  let embedded = 0;
  for (const { id } of articles) {
    try {
      const result = await articleChanged({ articleId: id }, log);
      if (Number(result.embedded) > 0) {
        embedded++;
      }
    } catch (error) {
      log.warn(`article ${id} wasn't embedded: ${error instanceof Error ? error.message : String(error)}`);
      failed.push(id);
    }
  }
  // And their published translations, each in its language.
  const translations = await prisma.articleTranslation.findMany({
    where: { publishedAt: { not: null }, article: { publishedAt: { not: null }, deletedAt: null, sample: false }, ...(projectId && { projectId }) },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  const translationsFailed: string[] = [];
  let translationsEmbedded = 0;
  for (const { id } of translations) {
    try {
      if (Number((await embedTranslation(id, log)).embedded) > 0) {
        translationsEmbedded++;
      }
    } catch (error) {
      log.warn(`translation ${id} wasn't embedded: ${error instanceof Error ? error.message : String(error)}`);
      translationsFailed.push(id);
    }
  }
  return { articles: articles.length, embedded, failed, translations: translations.length, translationsEmbedded, translationsFailed };
}

/** How long a deleted article can be restored; then `purgeArticles` removes it for good. */
export const DELETED_ARTICLE_DAYS = 30;

/**
 * Removes articles deleted more than DELETED_ARTICLE_DAYS ago, with their revisions, feedback and
 * views; `releaseMedia` then frees the uploads only they used. A restore racing this wins or
 * loses cleanly: Postgres re-checks `deletedAt` on a row restored while the delete waited for it. Then stores the
 * hashes articles are missing (fillSourceHashes).
 */
export async function purgeArticles(_input: JobInput<"purgeArticles">, log: JobLogger): Promise<JobResult> {
  const cutoff = new Date(Date.now() - DELETED_ARTICLE_DAYS * 24 * 60 * 60 * 1000);
  const { count } = await prisma.article.deleteMany({ where: { deletedAt: { lt: cutoff } } });
  log.info(`purged ${count} article(s) deleted more than ${DELETED_ARTICLE_DAYS} days ago`);
  return { purged: count, hashed: await fillSourceHashes(log) };
}
