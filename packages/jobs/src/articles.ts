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
  // Its search words, the same way (fillSearchWords): search builds them itself until then.
  await storeArticleWords(articleId).catch((error: unknown) => log.warn(`Storing article ${articleId}'s search words failed: ${String(error)}`));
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
  const translation = await prisma.articleTranslation.findUnique({ where: { id: translationId }, select: translationSelect });
  if (translation) {
    // Its search words first, as an article's: with embeddings or without.
    await storeTranslationWords({ id: translationId, language: translation.language }).catch((error: unknown) => log.warn(`Storing translation ${translationId}'s search words failed: ${String(error)}`));
  }
  if (!translation || !embeddingsEnabled()) {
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

/** The rows with words of their own, in SQL: an article (`a`), a translation (`t`), or either as a subquery's row (`f`). */
type WordsRow = "a" | "t" | "f";

/**
 * A row's words as search matches them, built from its text by a Postgres text search configuration: its title counts most
 * (A), then its keywords (B), then its body (D). What's stored, and what search builds itself for a row without them.
 */
export function builtWords(config: string, row: WordsRow): Prisma.Sql {
  const [title, keywords, body] = ["title", "keywords", "body"].map((column) => Prisma.raw(`${row}.${column}`));
  return Prisma.sql`(setweight(to_tsvector(${config}::regconfig, ${title}), 'A')
    || setweight(to_tsvector(${config}::regconfig, coalesce(array_to_string(${keywords}, ' '), '')), 'B') || to_tsvector(${config}::regconfig, ${body}))`;
}

/**
 * Stores an article's search words where it has none: `searchWords`, stemmed, and `searchStarts`, as written. Built before
 * its row is locked, so no save waits for them, and written only while it still has the text they're from (a save in
 * between clears them, a trigger, and queues this again). Raw, so its `updatedAt` stays.
 */
const storeArticleWords = (articleId: string) => prisma.$executeRaw`
  UPDATE article SET "searchWords" = built.words, "searchStarts" = built.starts
  FROM (
    SELECT a.id, a.title, a.keywords, a.body, ${builtWords("english", "a")} AS words, ${builtWords("simple", "a")} AS starts
    FROM article a WHERE a.id = ${articleId} AND a."searchWords" IS NULL OFFSET 0
  ) built
  WHERE article.id = built.id AND (article.title, article.keywords, article.body) IS NOT DISTINCT FROM (built.title, built.keywords, built.body)`;

/** storeArticleWords for a translation, stemmed in its language; none for one searched by trigrams (searchConfig). */
async function storeTranslationWords({ id, language }: { id: string; language: string }) {
  const config = searchConfig(language);
  return config === null ? 0 : prisma.$executeRaw`
    UPDATE article_translation SET "searchWords" = built.words
    FROM (
      SELECT t.id, t.title, t.keywords, t.body, ${builtWords(config, "t")} AS words
      FROM article_translation t WHERE t.id = ${id} AND t."searchWords" IS NULL OFFSET 0
    ) built
    WHERE article_translation.id = built.id AND article_translation.language = ${language}
      AND (article_translation.title, article_translation.keywords, article_translation.body) IS NOT DISTINCT FROM (built.title, built.keywords, built.body)`;
}

/**
 * Stores the search words of every article and translation without them: ones from before they were stored, and ones whose
 * text changed in a write that queued no job (a draft's, the previous release's during a deploy). When the server starts
 * and hourly, as fillSourceHashes; one at a time, so a run cut short leaves the rest to the next.
 * ponytail: two servers starting at once may build the same ones twice.
 */
export async function fillSearchWords(log: JobLogger) {
  const byTrigrams = LANGUAGE_CODES.filter((language) => searchConfig(language) === null);
  const articles = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM article WHERE "searchWords" IS NULL`;
  const translations = await prisma.$queryRaw<{ id: string; language: string }[]>`
    SELECT id, language FROM article_translation WHERE "searchWords" IS NULL AND language <> ALL(${byTrigrams}::text[])`;
  let stored = 0;
  const store = async (id: string, words: Promise<number>) => {
    stored += await words.catch((error: unknown) => (log.warn(`${id}'s search words weren't stored: ${String(error)}`), 0));
  };
  for (const { id } of articles) await store(id, storeArticleWords(id));
  for (const translation of translations) await store(translation.id, storeTranslationWords(translation));
  return stored;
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
 * hashes articles are missing (fillSourceHashes), and the search words (fillSearchWords).
 */
export async function purgeArticles(_input: JobInput<"purgeArticles">, log: JobLogger): Promise<JobResult> {
  const cutoff = new Date(Date.now() - DELETED_ARTICLE_DAYS * 24 * 60 * 60 * 1000);
  const { count } = await prisma.article.deleteMany({ where: { deletedAt: { lt: cutoff } } });
  log.info(`purged ${count} article(s) deleted more than ${DELETED_ARTICLE_DAYS} days ago`);
  return { purged: count, hashed: await fillSourceHashes(log), worded: await fillSearchWords(log) };
}
