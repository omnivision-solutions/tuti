import { prisma } from "@tuti/db";
import { isLanguage } from "@tuti/shared";
import { headers } from "next/headers";
import { z } from "zod";

import { languagePrefix } from "@/lib/language-addresses";
import { visibleArticleSql } from "@/lib/reader-groups";

import { readerCookieId, readerId } from "../docs-asker";
import { logSearch, searchForReader } from "../docs-search";
import { canActIn } from "../membership";
import { languageOfPage } from "../portal-language";
import { currentReader } from "../portal-access";
import { widgetPersonOf } from "../widget-person";
import { type Context, defineOperation, OperationError } from "./define";
import { answerOutput, answerQuestion, askFields, rateAnswer } from "./docs-ask";
import { escalateFields, escalateQuestion } from "./docs-escalate";
import { answerFields, saveAnswer } from "./docs-insights";
import { SEARCH_PAGE_RESULTS } from "./docs-portal";

/**
 * "Ask AI" on the portal (its search box's assistant, /help?q=) and in the widget, for anyone who may read the portal,
 * signed in or not: an answer from the articles they may read, a thumbs up or down on it, and "Ask a person" after one
 * that didn't help. The asker is the signed-in user, else an anonymous reader known by a random id in a first-party
 * cookie (readerId). Internal: the public API's are docs.ask and docs.escalate, which a key asks as itself.
 */

const from = z.enum(["portal", "widget"]).default("portal");

/** A key asks as itself, through docs.ask and docs.escalate: these are people's, on the portal and in the widget. */
function peopleOnly({ actor }: Context) {
  if (actor.kind === "apiKey") {
    throw new OperationError(403, "people_only", "Keys ask through docs.ask and docs.escalate");
  }
}

const slugOf = async (projectId: string) => (await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } })).slug;

/**
 * Who's asking (readerId's rule): someone signed in on the portal or in the app, by their account (the router's caller);
 * the widget's person as the panel's questions have them, which it asks with its cookies, not their token (readerId: the
 * portal's session if there's one, else the reader's cookie), so asking and Ask a person find the same asker; and someone
 * signed out by the reader's cookie.
 */
async function askerOf({ actor, projectId }: Context, widget: boolean) {
  if (actor.kind === "user" && !actor.viaWidget) {
    return actor.userId;
  }
  const slug = await slugOf(projectId);
  return actor.kind === "user" ? readerId(projectId, slug, widget) : readerCookieId(slug, widget);
}

/** The page's language (its call says so, checked by the router: a live one, or the team's preview), with its address's prefix. */
const pageLanguageOf = ({ pageLanguage }: Context) => (pageLanguage && isLanguage(pageLanguage) ? { code: pageLanguage, prefix: languagePrefix(pageLanguage) } : null);

export const askReaderDocs = defineOperation({
  name: "readerDocs.ask",
  title: "Ask AI",
  summary: "Ask the docs a question, as the portal's or the widget's reader: an answer from the articles they may read, or “I don't know”.",
  // A POST: it spends the project's credits.
  method: "POST",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404, 429, 503],
  input: askFields.extend({
    from,
    article: z.string().trim().min(1).max(200).optional().describe("The slug of the article the reader has open as they ask: a question that doesn't say what it's about is about it"),
  }),
  output: answerOutput,
  run: async (context, { q, followUpTo, from, article }) => {
    peopleOnly(context);
    return answerQuestion(
      context.projectId,
      await askerOf(context, from === "widget"),
      q,
      from === "widget" ? "WIDGET" : "PORTAL",
      await currentReader(context.projectId),
      // In the page's language (docs/plan.md L10): at another language's address, its translations, its pages.
      { followUpTo, language: pageLanguageOf(context), article },
    );
  },
});

export const rateReaderDocs = defineOperation({
  name: "readerDocs.rate",
  title: "Rate an AI answer",
  summary: "Thumbs up or down on an AI answer. Rating again replaces it.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "reader",
  errors: [404],
  input: z.object({ questionId: z.string().max(100), helpful: z.boolean() }),
  output: z.object({}),
  run: async (context, { questionId, helpful }) => {
    peopleOnly(context);
    await rateAnswer(context.projectId, questionId, helpful);
    return {};
  },
});

export const escalateReaderDocs = defineOperation({
  name: "readerDocs.escalate",
  title: "Ask a person",
  summary:
    "\"Ask a person\" after an AI answer that didn't help: a conversation in the support inbox with whoever's here (the widget's person, the portal's signed-in reader, a visitor), or, signed out, a new visitor with the address typed (their token comes back).",
  method: "POST",
  internal: true,
  scope: "write",
  access: "reader",
  errors: [404, 409, 429],
  input: escalateFields.extend({ from }),
  output: z.object({ conversation: z.number().int(), visitor: z.string().optional() }),
  run: async (context, { from, ...input }) => {
    peopleOnly(context);
    // A widget token that doesn't check out is nobody, not a new visitor.
    if (context.actor.kind === "visitor" && context.actor.staleWidget) {
      throw new OperationError(403, "forbidden", "Sign in again to ask a person");
    }
    const askerId = await askerOf(context, from === "widget");
    // Signed in on the portal by someone who can't act in the project (another project's single sign-on user): as
    // before, their question goes as a new visitor's, with the address they typed.
    const { actor } = context;
    const person = actor.kind === "user" && !actor.viaWidget && !(await canActIn(actor.userId, context.projectId)) ? null : await widgetPersonOf(context);
    const escalated = await escalateQuestion(context.projectId, askerId, input, await headers(), { person, pageLanguage: await languageOfPage(context.projectId, context.pageLanguage) });
    return { conversation: escalated.conversation, ...(escalated.visitor && { visitor: escalated.visitor }) };
  },
});

/** Crawlers and link previews, by user agent. Most don't run the page's script, which counts views, anyway. */
const BOT = /bot|crawl|spider|slurp|preview/i;

export const answerReaderArticle = defineOperation({
  name: "readerDocs.answer",
  title: "Answer “Was this helpful?”",
  summary: "“Yes” or “No” under an article, then (after a “No”) what was missing, as the portal's reader. Answering again replaces the answer.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "reader",
  errors: [404],
  input: answerFields,
  output: z.object({}),
  run: async (context, input) => {
    peopleOnly(context);
    const { projectId } = context;
    await saveAnswer(projectId, await readerId(projectId, await slugOf(projectId)), input, await currentReader(projectId));
    return {};
  },
});

export const countReaderArticleView = defineOperation({
  name: "readerDocs.view",
  title: "Count an article's view",
  summary: "A view of a published article whose page is served (listed everywhere or unlisted), as the portal's reader: one counter per article and day (UTC). Crawlers aren't counted.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "reader",
  input: z.object({ slug: z.string().max(200) }),
  output: z.object({}),
  run: async (context, { slug }) => {
    peopleOnly(context);
    if (BOT.test((await headers()).get("user-agent") ?? "")) {
      return {};
    }
    const reader = await currentReader(context.projectId);
    await prisma.$executeRaw`
      INSERT INTO article_view_day ("articleId", day, views)
      SELECT a.id, ${new Date().toISOString().slice(0, 10)}::date, 1
      FROM article a
      WHERE a."projectId" = ${context.projectId} AND a.slug = ${slug} AND a."publishedAt" IS NOT NULL AND a."deletedAt" IS NULL
        AND a.listing IN ('EVERYWHERE', 'UNLISTED') AND ${visibleArticleSql(reader)}
      ON CONFLICT ("articleId", day) DO UPDATE SET views = article_view_day.views + 1`;
    return {};
  },
});

/** How many articles the search box shows as the reader types. */
const AS_TYPED_RESULTS = 8;
/** Meaning (embeddings) from this many characters on: before that, the words being typed are all there is to go by. */
const AS_TYPED_MEANING_FROM = 3;

export const searchReaderDocs = defineOperation({
  name: "readerDocs.search",
  title: "Search the docs as the reader types",
  summary:
    "The search box's results as the portal's or the widget's reader types: what they may read that matches, up to 8, by meaning once there are a few characters to go by. Not counted in the team's insights: every keystroke would be (readerDocs.logSearch counts what they searched for).",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({ q: z.string().max(1000), operations: z.boolean().optional() }),
  output: z.object({
    results: z.array(z.object({ slug: z.string(), title: z.string(), snippet: z.string(), locked: z.literal(true).optional(), method: z.string().optional(), lang: z.string().optional() })),
  }),
  run: async (context, { q: typed, operations }) => {
    peopleOnly(context);
    const q = typed.trim().slice(0, 200);
    if (!q) {
      return { results: [] };
    }
    const pageLanguage = pageLanguageOf(context);
    // API references' operations on the portal's box (the widget lists articles only); found only where the reader may read them.
    const results = await searchForReader(context.projectId, await slugOf(context.projectId), q, AS_TYPED_RESULTS, {
      log: false,
      meaning: q.length >= AS_TYPED_MEANING_FROM,
      operations: operations === true,
      // The page's, as its call says (its own address isn't the page's).
      page: pageLanguage ? { language: pageLanguage.code, prefix: pageLanguage.prefix } : { language: null, prefix: "" },
    });
    return { results };
  },
});

export const logReaderDocsSearch = defineOperation({
  name: "readerDocs.logSearch",
  title: "Count a search",
  summary: "A search from the search box, counted in the team's insights once the reader stops typing: picks a result, asks the AI or closes it.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "reader",
  input: z.object({ q: z.string().max(1000), results: z.number() }),
  output: z.object({}),
  run: async (context, { q, results }) => {
    peopleOnly(context);
    // As many as a search shows at most (the results page's): a count it couldn't have shown is taken as the nearest it could.
    logSearch(context.projectId, q.slice(0, 200), Math.min(Math.max(Math.trunc(results) || 0, 0), SEARCH_PAGE_RESULTS));
    return {};
  },
});
