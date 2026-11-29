"use server";

import { prisma } from "@tuti/db";
import { headers } from "next/headers";

import { visibleArticleSql } from "@/lib/reader-groups";

import type { FormState } from "./form-state";
import { type DocsSearchResult, logSearch, searchForReader } from "./docs-search";
import { readerId } from "./docs-asker";
import { answerFields, saveAnswer } from "./operations/docs-insights";
import { OperationError } from "./operations";
import { currentReader, readableProject } from "./portal-access";

/**
 * Readers' actions on the portal's docs (and the widget's): answering "Was this helpful?", counting the view and
 * searching (asking the AI is readerDocs.*). Anyone who may read the portal may, signed in or not; most docs readers are
 * anonymous.
 */

/** Crawlers and link previews, by user agent. Most don't run the page's script, which counts views, anyway. */
const BOT = /bot|crawl|spider|slurp|preview/i;

/** "Yes" or "No" under article `slug`, then (after a "No") what was missing. Answering again replaces the answer. */
export async function answerArticle(projectSlug: string, slug: string, helpful: boolean, comment?: string): Promise<FormState> {
  const input = answerFields.safeParse({ slug, helpful, comment });
  if (!input.success) {
    return { error: input.error.issues[0]?.message ?? "Invalid input" };
  }
  const project = await readableProject(projectSlug);
  if (!project) {
    return { error: "Article not found" };
  }
  try {
    await saveAnswer(project.id, await readerId(project.id, String(projectSlug)), input.data, await currentReader(project.id));
  } catch (error) {
    if (error instanceof OperationError) {
      return { error: error.message };
    }
    throw error;
  }
  return {};
}

/**
 * Counts a view of a published article whose page is served (listed everywhere or unlisted): one
 * counter per article and day (UTC). Skips crawlers.
 */
export async function countArticleView(projectSlug: string, slug: string): Promise<void> {
  const project = BOT.test((await headers()).get("user-agent") ?? "") ? null : await readableProject(projectSlug);
  if (!project) {
    return;
  }
  const reader = await currentReader(project.id);
  await prisma.$executeRaw`
    INSERT INTO article_view_day ("articleId", day, views)
    SELECT a.id, (now() AT TIME ZONE 'UTC')::date, 1
    FROM article a JOIN project p ON p.id = a."projectId"
    WHERE p.slug = ${String(projectSlug)} AND a.slug = ${String(slug)} AND a."publishedAt" IS NOT NULL AND a."deletedAt" IS NULL
      AND a.listing IN ('EVERYWHERE', 'UNLISTED') AND ${visibleArticleSql(reader)}
    ON CONFLICT ("articleId", day) DO UPDATE SET views = article_view_day.views + 1`;
}

/** How many articles the search box shows as the reader types. */
const AS_TYPED_RESULTS = 8;
/** Meaning (embeddings) from this many characters on: before that, the words being typed are all there is to go by. */
const AS_TYPED_MEANING_FROM = 3;

/**
 * The search box's results as the reader types: what they may read that matches (searchForReader),
 * up to 8, by meaning once there are a few characters to go by. Not counted in the team's insights:
 * every keystroke would be (logDocsSearch counts what they searched for).
 */
export async function searchDocsAsTyped(projectSlug: string, query: string, { operations = false }: { operations?: boolean } = {}): Promise<DocsSearchResult[]> {
  const q = String(query).trim().slice(0, 200);
  const project = q ? await readableProject(String(projectSlug)) : null;
  if (!project) {
    return [];
  }
  // API references' operations on the portal's box (the widget lists articles only); found only where the reader may read them.
  return searchForReader(project.id, String(projectSlug), q, AS_TYPED_RESULTS, {
    log: false,
    meaning: q.length >= AS_TYPED_MEANING_FROM,
    // No article's English read per keystroke (the results page checks a translation is current).
    fresh: false,
    operations: operations === true,
  });
}

/** Counts a search from the search box in the team's insights, once the reader stops typing: picks a result, asks the AI or closes it. */
export async function logDocsSearch(projectSlug: string, query: string, results: number): Promise<void> {
  const project = await readableProject(String(projectSlug));
  if (project) {
    logSearch(project.id, String(query).slice(0, 200), Math.min(Math.max(Math.trunc(Number(results)) || 0, 0), AS_TYPED_RESULTS));
  }
}
