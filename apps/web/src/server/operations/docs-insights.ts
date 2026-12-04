import { type DocsNoAnswerCause, Prisma, prisma } from "@tuti/db";
import { BROKEN_AFTER, CHECK_STALE_MS, checkedArticle, INSIGHTS_DAYS, startLinkCheck } from "@tuti/jobs";
import { z } from "zod";

import type { Reader } from "@/lib/read-access";
import { visibleArticleSql } from "@/lib/reader-groups";

import { ARTICLE_ID, ARTICLE_REF } from "../docs-queries";
import { actorReader } from "../portal-access";
import { author, authorId } from "./create";
import { defineOperation, OperationError } from "./define";
import { requirePlan } from "./plan";

/**
 * What readers make of the docs (Phase 10): their answers to "Was this helpful?",
 * article views and searches, summed up for the team. Feeds AI answers' gaps (Phase 11)
 * and the docs audit (Phase 12). Stores no IP addresses: see the models in schema.prisma.
 */

export { INSIGHTS_DAYS };
export const MAX_FEEDBACK_COMMENT = 500;

export const answerFields = z.object({
  slug: z.string().trim().min(1).max(80).describe(ARTICLE_REF).meta({ examples: ["getting-started"] }),
  helpful: z.boolean().describe("The answer to “Was this helpful?”").meta({ examples: [false] }),
  comment: z
    .string()
    .trim()
    .max(MAX_FEEDBACK_COMMENT, `Up to ${MAX_FEEDBACK_COMMENT} characters`)
    .optional()
    .describe(`What was missing, up to ${MAX_FEEDBACK_COMMENT} characters; only with \`helpful: false\`. Left out, a “No” keeps the comment they left before`),
});

/**
 * Saves a reader's answer under a published article whose page is served (not hidden or AI only). One per reader and article: answering
 * again changes it (so a retry or double click counts once). A "No" without a comment keeps
 * the comment the reader already left; a "Yes" drops it.
 */
export async function saveAnswer(projectId: string, readerId: string, input: z.infer<typeof answerFields>, reader: Reader) {
  const comment = input.comment || null;
  if (input.helpful && comment) {
    throw new OperationError(400, "invalid_input", "Only a “No” takes a comment");
  }
  // One statement: the article is checked as the answer is saved.
  // By its slug or its ID; the answer names its slug either way.
  const named = ARTICLE_ID.test(input.slug) ? Prisma.sql`a."publicId" = ${input.slug}` : Prisma.sql`a.slug = ${input.slug}`;
  const saved = await prisma.$queryRaw<{ helpful: boolean; comment: string | null; slug: string }[]>`
    WITH target AS (
      SELECT a.id, a.slug FROM article a
      WHERE a."projectId" = ${projectId} AND ${named} AND a."publishedAt" IS NOT NULL AND a."deletedAt" IS NULL
        AND a.listing IN ('EVERYWHERE', 'UNLISTED') AND ${visibleArticleSql(reader)}
    )
    INSERT INTO article_feedback ("articleId", "readerId", helpful, comment, "updatedAt")
    SELECT target.id, ${readerId}, ${input.helpful}, ${comment}, now() FROM target
    ON CONFLICT ("articleId", "readerId") DO UPDATE SET
      helpful = EXCLUDED.helpful,
      comment = CASE WHEN EXCLUDED.helpful THEN NULL ELSE coalesce(EXCLUDED.comment, article_feedback.comment) END,
      "updatedAt" = now()
    RETURNING helpful, comment, (SELECT slug FROM target)`;
  if (!saved[0]) {
    throw new OperationError(404, "not_found", `There's no article “${input.slug}”`);
  }
  return saved[0];
}

export const answerArticle = defineOperation({
  name: "articles.feedback",
  title: "Rate an article",
  summary:
    "Answer “Was this helpful?” under a published help article, as the key's creator or on behalf of someone from your app (`author`); answering again replaces the answer",
  method: "POST",
  path: "/articles/{slug}/feedback",
  scope: "write",
  access: "anyone",
  input: answerFields.extend({ author }),
  output: z
    .object({
      slug: z.string().describe("The article's slug").meta({ examples: ["getting-started"] }),
      helpful: z.boolean().describe("The answer saved").meta({ examples: [false] }),
      comment: z.string().nullable().describe("What was missing; null for none, and always for a “Yes”").meta({ examples: ["It doesn't say how to invite people by email."] }),
    })
    .describe("The answer as saved"),
  example: { helpful: false, comment: "It doesn't say how to invite people by email.", author: { id: "user-42" } },
  // Keys act for the team, which reads every article.
  run: async (context, input) => saveAnswer(context.projectId, await authorId(context, input.author), input, await actorReader(context.actor, context.projectId)),
});

/** How the Gaps list groups questions (in SQL, so grouping and dismissing can't disagree): lowercase, trimmed, spaces collapsed. */
export const normalized = (text: Prisma.Sql) => Prisma.sql`lower(btrim(regexp_replace(${text}, '[[:space:]]+', ' ', 'g')))`;

/** Where Insights' window starts: whole days (UTC), today included, so daily counts and timestamps cover the same span. */
export function insightsSince(now = new Date()): Date {
  const since = new Date(now.toISOString().slice(0, 10));
  since.setUTCDate(since.getUTCDate() - (INSIGHTS_DAYS - 1));
  return since;
}

/**
 * The searches that found nothing since `since`, one row per query (`firstDay`: the first day it did), without the days up to its
 * dismissal (docs.dismissGap, matched like Gaps), as Gaps drops what was asked before. Kept per day: searched again on the dismissal's day, it stays hidden.
 */
export const failedSearchesSql = (projectId: string, since: Date) => Prisma.sql`
  SELECT f.query, sum(f.count)::int AS count, min(f.day) AS "firstDay"
  FROM docs_failed_search_day f
  WHERE f."projectId" = ${projectId} AND f.day >= ${since}::date AND NOT EXISTS (
    SELECT 1 FROM docs_gap_dismissal d
    WHERE d."projectId" = ${projectId} AND d.question = ${normalized(Prisma.raw("f.query"))} AND d."dismissedAt"::date >= f.day
  )
  GROUP BY f.query`;

/** The team's numbers for the last INSIGHTS_DAYS days (docs.insights; Reporting has them by day: operations/reports.ts), sample articles (server/sample-content.ts) left out. */
export async function docsInsights(projectId: string) {
  const since = insightsSince();
  const [views, articles, comments, searches, topFailed, gaps] = await Promise.all([
    prisma.articleViewDay.aggregate({ where: { article: { projectId, deletedAt: null, sample: false }, day: { gte: since } }, _sum: { views: true } }),
    prisma.$queryRaw<{ slug: string; title: string; views: number; helpful: number; notHelpful: number }[]>`
      SELECT * FROM (
        SELECT a.slug, a.title,
          (SELECT coalesce(sum(v.views), 0) FROM article_view_day v WHERE v."articleId" = a.id AND v.day >= ${since}::date)::int AS views,
          (SELECT count(*) FROM article_feedback f WHERE f."articleId" = a.id AND f.helpful AND f."updatedAt" >= ${since})::int AS helpful,
          (SELECT count(*) FROM article_feedback f WHERE f."articleId" = a.id AND NOT f.helpful AND f."updatedAt" >= ${since})::int AS "notHelpful"
        FROM article a
        WHERE a."projectId" = ${projectId} AND a."deletedAt" IS NULL AND NOT a.sample
      ) s
      WHERE views + helpful + "notHelpful" > 0
      ORDER BY views DESC, helpful + "notHelpful" DESC, title
      LIMIT 20`,
    prisma.articleFeedback.findMany({
      where: { article: { projectId, deletedAt: null, sample: false }, helpful: false, comment: { not: null }, updatedAt: { gte: since } },
      orderBy: { updatedAt: "desc" },
      take: 10,
      select: { comment: true, updatedAt: true, article: { select: { slug: true, title: true } } },
    }),
    prisma.docsSearchDay.aggregate({ where: { projectId, day: { gte: since } }, _sum: { searches: true, failed: true } }),
    prisma.$queryRaw<{ query: string; count: number }[]>`SELECT query, count FROM (${failedSearchesSql(projectId, since)}) s ORDER BY count DESC, query LIMIT 10`,
    docsGaps(projectId, since),
  ]);
  return {
    since: since.toISOString(),
    views: views._sum.views ?? 0,
    articles,
    comments: comments.map(({ comment, updatedAt, article }) => ({ article, comment: comment!, at: updatedAt.toISOString() })),
    searches: {
      total: searches._sum.searches ?? 0,
      failed: searches._sum.failed ?? 0,
      topFailed,
    },
    gaps,
  };
}

/**
 * Questions the AI couldn't answer or whose answer got a thumbs-down since `since`, grouped by normalized question, without what the
 * team dismissed (as asked up to the dismissal). `cause`: why the latest "I don't know" in the group happened; `escalated`: how many
 * were passed to the team ("Ask a person"); `follows`: the question the latest one followed up on (a follow-up such as "And on my
 * phone?" means little alone), or null; `article`: the first article the latest unhelpful answer cited that's still there and not
 * sample content (the one to improve), or null. Insights' Gaps and Reporting's Unanswered questions (up to `until`, when given).
 */
export async function docsGaps(projectId: string, since: Date, until?: Date) {
  const gaps = await prisma.$queryRaw<
    {
      question: string;
      noAnswer: number;
      notHelpful: number;
      escalated: number;
      lastAsked: Date;
      answer: string | null;
      cause: string | null;
      follows: string | null;
      cited: string | null;
    }[]
  >`
    SELECT
      (array_agg(q.question ORDER BY q."createdAt" DESC))[1] AS question,
      -- What the shown asking followed: the unhelpful answer's, when there's one (its answer and article are shown with it), else the
      -- latest's. A follow-up's words ("And on my phone?") come after different questions from different readers.
      CASE WHEN bool_or(q.helpful = false)
        THEN (array_agg(p.question ORDER BY q."createdAt" DESC) FILTER (WHERE q.helpful = false))[1]
        ELSE (array_agg(p.question ORDER BY q."createdAt" DESC))[1]
      END AS follows,
      -- Every article the latest unhelpful answer cited, in order, comma-separated (ids are cuids): the first that still counts is offered.
      (array_agg(array_to_string(q."articleIds", ',') ORDER BY q."createdAt" DESC) FILTER (WHERE q.helpful = false))[1] AS cited,
      count(*) FILTER (WHERE q.status = 'NO_ANSWER')::int AS "noAnswer",
      (array_agg(q.cause::text ORDER BY q."createdAt" DESC) FILTER (WHERE q.status = 'NO_ANSWER'))[1] AS cause,
      count(*) FILTER (WHERE q.helpful = false)::int AS "notHelpful",
      count(*) FILTER (WHERE q."escalatedAt" IS NOT NULL)::int AS escalated,
      max(q."createdAt") AS "lastAsked",
      (array_agg(q.answer ORDER BY q."createdAt" DESC) FILTER (WHERE q.helpful = false))[1] AS answer
    FROM (
      SELECT *, ${normalized(Prisma.raw("question"))} AS key FROM docs_question
      WHERE "projectId" = ${projectId} AND "createdAt" >= ${since} AND (status = 'NO_ANSWER' OR helpful = false)
        ${until ? Prisma.sql`AND "createdAt" < ${until}` : Prisma.empty}
    ) q
    LEFT JOIN docs_question p ON p.id = q."followsId"
    WHERE NOT EXISTS (
      SELECT 1 FROM docs_gap_dismissal d WHERE d."projectId" = ${projectId} AND d.question = q.key AND d."dismissedAt" >= q."createdAt"
    )
    GROUP BY q.key
    ORDER BY count(*) DESC, max(q."createdAt") DESC
    LIMIT 20`;
  const cited = await prisma.article.findMany({
    // Sample content (server/sample-content.ts) left out, as Reporting leaves it out everywhere.
    where: { id: { in: gaps.flatMap((gap) => gap.cited?.split(",") ?? []) }, projectId, deletedAt: null, sample: false },
    select: { id: true, slug: true, title: true },
  });
  const articleOf = new Map(cited.map(({ id, ...article }) => [id, article]));
  return gaps.map(({ cited, ...gap }) => ({
    ...gap,
    article:
      cited
        ?.split(",")
        .map((id) => articleOf.get(id))
        .find(Boolean) ?? null,
    lastAsked: gap.lastAsked.toISOString(),
    // "no_relevant_section", "no_valid_citation", "source_unpublished", "off_limits", "unknown" (asked before causes were kept), or null (only thumbs-downs).
    cause: (gap.cause?.toLowerCase() ?? null) as Lowercase<DocsNoAnswerCause> | null,
  }));
}

export const gapFields = z.object({
  question: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe("The question, as docs.insights lists it (matched like the list groups them: case and spacing don't matter)")
    .meta({ examples: ["Can I pay with crypto?"] }),
});

/**
 * Hides a question from the Gaps list and the failed searches, as asked until now; asked again later, it's back (a search from the
 * next day on: searches are counted per day). In UTC, as Prisma keeps times and days.
 */
export async function dismissGap(projectId: string, question: string) {
  await prisma.$executeRaw`
    INSERT INTO docs_gap_dismissal ("projectId", question, "dismissedAt")
    VALUES (${projectId}, ${normalized(Prisma.sql`${question}`)}, now() AT TIME ZONE 'UTC')
    ON CONFLICT ("projectId", question) DO UPDATE SET "dismissedAt" = EXCLUDED."dismissedAt"`;
  return { dismissed: question };
}

export const dismissDocsGap = defineOperation({
  name: "docs.dismissGap",
  title: "Dismiss a docs gap",
  summary:
    "Dismiss a question from the gaps and the searches that found nothing in docs.insights; asked again later, it's back (a search from the next day on, UTC: searches are counted per day)",
  method: "POST",
  path: "/docs/gaps/dismiss",
  scope: "write",
  access: "team",
  input: gapFields,
  output: z.object({ dismissed: z.string().describe("The question dismissed, as sent").meta({ examples: ["Can I pay with crypto?"] }) }).describe("The question dismissed"),
  example: { question: "Can I pay with crypto?" },
  run: ({ projectId }, { question }) => dismissGap(projectId, question),
});

export const getDocsInsights = defineOperation({
  name: "docs.insights",
  title: "Get docs insights",
  summary: `Get how the docs did in the last ${INSIGHTS_DAYS} days: views, the top 20 articles, the latest 10 “No” comments, the top 10 searches that found nothing, and the top 20 gaps. Where plans are sold, on a plan with Reporting (402 otherwise)`,
  method: "GET",
  path: "/docs/insights",
  scope: "read",
  access: "team",
  errors: [402],
  input: z.object({}),
  output: z
    .object({
      since: z.string().describe(`Where the ${INSIGHTS_DAYS} days start: midnight UTC (ISO 8601)`).meta({ examples: ["2026-10-21T00:00:00.000Z"] }),
      views: z.number().int().describe("Article views in that time").meta({ examples: [1840] }),
      articles: z
        .array(
          z.object({
            slug: z.string().describe("The article's slug").meta({ examples: ["getting-started"] }),
            title: z.string().describe("Its title").meta({ examples: ["Getting started"] }),
            views: z.number().int().describe("Its views").meta({ examples: [412] }),
            helpful: z.number().int().describe("How many readers found it helpful").meta({ examples: [37] }),
            notHelpful: z.number().int().describe("How many didn't").meta({ examples: [4] }),
          }),
        )
        .describe("The top 20 articles, most viewed first"),
      comments: z
        .array(
          z.object({
            article: z
              .object({
                slug: z.string().describe("The article's slug").meta({ examples: ["invite-your-team"] }),
                title: z.string().describe("Its title").meta({ examples: ["Invite your team"] }),
              })
              .describe("The article it's on"),
            comment: z.string().describe("What the reader said was missing").meta({ examples: ["It doesn't say how to invite people by email."] }),
            at: z.string().describe("When (ISO 8601)").meta({ examples: ["2026-11-18T14:05:00.000Z"] }),
          }),
        )
        .describe("The latest 10 comments readers left with a “No”"),
      searches: z
        .object({
          total: z.number().int().describe("Docs searches").meta({ examples: [620] }),
          failed: z.number().int().describe("Searches that found nothing").meta({ examples: [48] }),
          topFailed: z
            .array(
              z.object({
                query: z.string().describe("What was searched for").meta({ examples: ["crypto"] }),
                count: z.number().int().describe("How often").meta({ examples: [6] }),
              }),
            )
            .describe("The 10 searches that found nothing most often, without those dismissed (docs.dismissGap)"),
        })
        .describe("Searches in the docs"),
      gaps: z
        .array(
          z.object({
            question: z.string().describe("The question, as last asked; grouped with the others like it (case and spacing don't matter)").meta({ examples: ["Can I pay with crypto?"] }),
            follows: z
              .string()
              .nullable()
              .describe("The question the latest asking followed up on (a follow-up such as “And on my phone?” means little alone), or null")
              .meta({ examples: [null] }),
            noAnswer: z.number().int().describe("How often the AI couldn't answer it").meta({ examples: [3] }),
            cause: z
              .enum(["no_relevant_section", "no_valid_citation", "source_unpublished", "off_limits", "no_credits", "unknown"])
              .nullable()
              .describe(
                "Why the latest “I don't know” happened: nothing in the docs was close enough, the AI cited nothing, an article or source it cited was unpublished or removed meanwhile, the question named an off-limits topic, out of credits, or unknown (asked before causes were kept); null when it only got thumbs-down",
              )
              .meta({ examples: ["no_relevant_section"] }),
            notHelpful: z.number().int().describe("How often its answer got a thumbs-down").meta({ examples: [1] }),
            escalated: z.number().int().describe("How many were passed to the team (docs.escalate)").meta({ examples: [1] }),
            lastAsked: z.string().describe("The latest time it was asked (ISO 8601)").meta({ examples: ["2026-11-18T16:20:00.000Z"] }),
            answer: z.string().nullable().describe("The latest answer that got a thumbs-down, or null").meta({ examples: [null] }),
            article: z
              .object({
                slug: z.string().describe("The article's slug").meta({ examples: ["billing"] }),
                title: z.string().describe("Its title").meta({ examples: ["Billing"] }),
              })
              .nullable()
              .describe("The first article that answer cited that's still there: the one to improve; null for none")
              .meta({ examples: [null] }),
          }),
        )
        .describe("Questions the AI couldn't answer or whose answer got a thumbs-down, grouped, most asked first, without those dismissed (docs.dismissGap)"),
    })
    .describe(`How the docs did in the last ${INSIGHTS_DAYS} days`),
  run: async ({ projectId }) => {
    await requirePlan(projectId, "reporting");
    return docsInsights(projectId);
  },
});

/**
 * The help center's broken links (docs/plan.md, Broken links in the help center): those the latest check found, an outside
 * page's only from its second failed check in a row; and when the last check ended, and whether one is running.
 */
export async function brokenLinks(projectId: string) {
  const [check, links] = await Promise.all([
    prisma.linkCheck.findUnique({ where: { projectId }, select: { runningSince: true, checkedAt: true } }),
    prisma.brokenLink.findMany({
      // Only articles the check still reads: one unpublished, hidden or AI only since isn't readers' any more.
      where: { projectId, article: checkedArticle, OR: [{ kind: "INTERNAL" }, { failures: { gte: BROKEN_AFTER } }] },
      orderBy: [{ article: { title: "asc" } }, { url: "asc" }],
      select: { url: true, kind: true, status: true, firstSeenAt: true, lastSeenAt: true, article: { select: { slug: true, title: true } } },
    }),
  ]);
  return {
    checkedAt: check?.checkedAt?.toISOString() ?? null,
    checking: Boolean(check?.runningSince && check.runningSince.getTime() > Date.now() - CHECK_STALE_MS),
    links: links.map(({ kind, firstSeenAt, lastSeenAt, ...link }) => ({
      ...link,
      kind: kind === "INTERNAL" ? ("internal" as const) : ("external" as const),
      firstSeen: firstSeenAt.toISOString(),
      lastSeen: lastSeenAt.toISOString(),
    })),
  };
}

export const getBrokenLinks = defineOperation({
  name: "docs.brokenLinks",
  title: "List broken links",
  summary: "List the links in published articles that lead nowhere, as the latest check found them",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z
    .object({
      checkedAt: z.string().nullable().describe("When the last check ended (ISO 8601), or null before the first"),
      checking: z.boolean().describe("Whether a check is running"),
      links: z
        .array(
          z.object({
            url: z.string().describe("The link, as the article has it"),
            kind: z.enum(["internal", "external"]).describe("A docs page of the portal's own, or another site's page"),
            status: z.number().int().nullable().describe("What came back: the HTTP status (404 for a docs page no reader finds), or null for no answer"),
            article: z.object({ slug: z.string().describe("The article's slug"), title: z.string().describe("Its title") }).describe("The article it's in"),
            firstSeen: z.string().describe("When a check first found it broken (ISO 8601)"),
            lastSeen: z.string().describe("When the latest did (ISO 8601)"),
          }),
        )
        .describe("Broken links, by article title"),
    })
    .describe("The help center's broken links"),
  run: ({ projectId }) => brokenLinks(projectId),
});

export const checkDocsLinks = defineOperation({
  name: "docs.checkLinks",
  title: "Check links",
  summary: "Start a check of the links in published articles (one at a time: while one runs, this starts none)",
  method: "POST",
  internal: true,
  scope: "write",
  access: "team",
  input: z.object({}),
  output: z.object({ started: z.boolean().describe("Whether this started a check: false when one was running") }).describe("Whether a check started"),
  run: async ({ projectId }) => ({ started: await startLinkCheck(projectId) }),
});
