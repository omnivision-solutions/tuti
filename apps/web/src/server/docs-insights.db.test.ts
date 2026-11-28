import { randomUUID } from "node:crypto";

import { type Prisma, prisma } from "@tuti/db";
import { FAILED_SEARCHES_PER_DAY, handlers } from "@tuti/jobs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test } from "vitest";

import DocsInsightsPage from "@/app/app/(workspace)/[project]/docs/insights/page";
import ReportingSearchesPage from "@/app/app/(workspace)/[project]/reporting/searches/page";
import ReportingUnansweredPage from "@/app/app/(workspace)/[project]/reporting/unanswered/page";
import { SIGNED_OUT } from "@/lib/read-access";
import { actAs, addMember, callerNow, createProject, signUp, type TestUser } from "@/test/helpers";
import { request } from "@/test/next-headers";

import { answerArticle, countArticleView, logDocsSearch, searchDocsAsTyped } from "./docs-readers";
import { searchDocs } from "./docs-search";
import { answerArticle as answerOperation, getDocsInsights } from "./operations/docs-insights";
import { call } from "./operations/run";

/** "Dismiss" on a question, as its button sends it (docs.dismissGap through the router, as whoever actAs() signed in): nothing, or why not. */
const dismissDocsGap = async (project: string, question: string) =>
  (await callerNow()).docs.dismissGap({ project, question }).then(
    () => ({}),
    (error: Error) => ({ error: error.message }),
  );

/** Readers' answers under docs articles, article views, search logging and the team's insights. */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
  request.userAgent = "";
  await article("Inviting your team", "Owners and admins send invites from the Team page.");
});

async function article(title: string, body: string, { projectId = project.id, published = true } = {}) {
  const slug = title.toLowerCase().replaceAll(" ", "-");
  await prisma.article.create({ data: { projectId, slug, title, body, publishedAt: published ? new Date() : null } });
  return slug;
}

/** What's kept of a project's searches: each day's counts, and the words of failed ones. */
async function searchesKept(projectId = project.id) {
  const [days, failed] = await Promise.all([
    prisma.docsSearchDay.findMany({ where: { projectId }, orderBy: { day: "asc" }, select: { day: true, searches: true, failed: true } }),
    prisma.docsFailedSearchDay.findMany({ where: { projectId }, orderBy: [{ day: "asc" }, { query: "asc" }], select: { day: true, query: true, count: true } }),
  ]);
  return { days, failed };
}

/** A day (UTC) `ago` days back, as the counters store it. */
function daysAgo(ago: number) {
  const day = new Date(new Date().toISOString().slice(0, 10));
  day.setUTCDate(day.getUTCDate() - ago);
  return day;
}

/** Acts as an anonymous reader whose browser has the reader cookie `id`. */
function anonymous(id = randomUUID()) {
  actAs(null);
  request.cookie = `tuti_reader=${id}`;
  return id;
}

const feedback = () =>
  prisma.articleFeedback.findMany({ where: { article: { projectId: project.id } }, orderBy: { createdAt: "asc" }, select: { readerId: true, helpful: true, comment: true } });
const insights = (projectId = project.id) => call(getDocsInsights, { actor: { kind: "user", userId: owner.id }, projectId }, {});

test("one answer per reader and article: answering again changes it", async () => {
  const reader = anonymous();
  expect(await answerArticle(project.slug, "inviting-your-team", true)).toEqual({});
  expect(await answerArticle(project.slug, "inviting-your-team", false)).toEqual({});
  expect(await feedback()).toEqual([{ readerId: reader, helpful: false, comment: null }]);

  // Another browser is another reader; a signed-in one is known by their account.
  const other = anonymous();
  await answerArticle(project.slug, "inviting-your-team", true);
  const user = await signUp("Reader");
  actAs(user);
  await answerArticle(project.slug, "inviting-your-team", true);
  await answerArticle(project.slug, "inviting-your-team", true);
  expect(await feedback()).toEqual([
    { readerId: reader, helpful: false, comment: null },
    { readerId: other, helpful: true, comment: null },
    { readerId: user.id, helpful: true, comment: null },
  ]);
});

test("a comment only comes with a “No”, and a later “No” keeps it", async () => {
  const reader = anonymous();
  expect(await answerArticle(project.slug, "inviting-your-team", true, "Great")).toEqual({ error: "Only a “No” takes a comment" });
  expect(await feedback()).toEqual([]);

  await answerArticle(project.slug, "inviting-your-team", false);
  await answerArticle(project.slug, "inviting-your-team", false, "  How do I invite by email?  ");
  await answerArticle(project.slug, "inviting-your-team", false);
  expect(await feedback()).toEqual([{ readerId: reader, helpful: false, comment: "How do I invite by email?" }]);

  expect(await answerArticle(project.slug, "inviting-your-team", false, "x".repeat(501))).toEqual({ error: "Up to 500 characters" });
  // Changing to "Yes" drops it.
  await answerArticle(project.slug, "inviting-your-team", true);
  expect(await feedback()).toEqual([{ readerId: reader, helpful: true, comment: null }]);
});

test("only published articles of the project take answers and views", async () => {
  await article("Billing", "Draft", { published: false });
  const other = await createProject(owner);
  await article("Elsewhere", "Another project's", { projectId: other.id });
  anonymous();
  expect(await answerArticle(project.slug, "billing", false)).toEqual({ error: "There's no article “billing”" });
  expect(await answerArticle(project.slug, "elsewhere", false)).toEqual({ error: "There's no article “elsewhere”" });
  expect(await answerArticle("no-such-project", "inviting-your-team", false)).toEqual({ error: "Article not found" });
  await countArticleView(project.slug, "billing");
  await countArticleView(project.slug, "elsewhere");
  expect(await feedback()).toEqual([]);
  expect(await prisma.articleViewDay.count({ where: { article: { projectId: { in: [project.id, other.id] } } } })).toBe(0);
});

test("an API key answers for someone from its app, once per person", async () => {
  const key = { actor: { kind: "apiKey" as const, keyId: "k", projectId: project.id, scope: "write" as const, createdById: owner.id }, projectId: project.id };
  await call(answerOperation, key, { slug: "inviting-your-team", helpful: false, author: { id: "app-user-1" } });
  await call(answerOperation, key, { slug: "inviting-your-team", helpful: false, comment: "Too short", author: { id: "app-user-1" } });
  const [answer] = await feedback();
  expect(answer).toMatchObject({ helpful: false, comment: "Too short" });
  expect(await prisma.user.findUnique({ where: { id: answer!.readerId }, select: { name: true } })).not.toBeNull();
});

test("views count per article and day, skipping crawlers", async () => {
  anonymous();
  await countArticleView(project.slug, "inviting-your-team");
  await Promise.all([countArticleView(project.slug, "inviting-your-team"), countArticleView(project.slug, "inviting-your-team")]);
  request.userAgent = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
  await countArticleView(project.slug, "inviting-your-team");
  const days = await prisma.articleViewDay.findMany({ where: { article: { projectId: project.id } }, select: { views: true, day: true } });
  expect(days).toEqual([{ views: 3, day: new Date(new Date().toISOString().slice(0, 10)) }]);
});

test("searches count per day, normalized; only failed searches keep their words; empty ones don't count", async () => {
  await searchDocs(project.id, "  Send   INVITES ", 10, SIGNED_OUT);
  await searchDocs(project.id, "refunds", 10, SIGNED_OUT);
  await searchDocs(project.id, " REFUNDS", 10, SIGNED_OUT);
  await searchDocs(project.id, "   ", 10, SIGNED_OUT);
  // Logging isn't awaited by search, so wait for it.
  await expect.poll(() => searchesKept()).toEqual({
    days: [{ day: daysAgo(0), searches: 3, failed: 2 }],
    failed: [{ day: daysAgo(0), query: "refunds", count: 2 }],
  });
});

test(`failed searches keep their words for up to ${FAILED_SEARCHES_PER_DAY} different ones a day; more still count`, async () => {
  const today = daysAgo(0);
  await prisma.docsFailedSearchDay.createMany({
    data: Array.from({ length: FAILED_SEARCHES_PER_DAY }, (_, i) => ({ projectId: project.id, day: today, query: `miss ${i}`, count: 1 })),
  });
  // Yesterday's are another day's.
  await prisma.docsFailedSearchDay.create({ data: { projectId: project.id, day: daysAgo(1), query: "yesterday", count: 1 } });
  await searchDocs(project.id, "one too many", 10, SIGNED_OUT);
  await searchDocs(project.id, "miss 0", 10, SIGNED_OUT);
  await expect.poll(async () => (await searchesKept()).days).toEqual([{ day: today, searches: 2, failed: 2 }]);
  const failed = await prisma.docsFailedSearchDay.findMany({ where: { projectId: project.id, day: today } });
  expect(failed).toHaveLength(FAILED_SEARCHES_PER_DAY);
  expect(failed.find((row) => row.query === "miss 0")?.count).toBe(2);
  // Another project's day has its own room.
  const other = await createProject(owner);
  await searchDocs(other.id, "one too many", 10, SIGNED_OUT);
  await expect.poll(async () => (await searchesKept(other.id)).failed).toEqual([{ day: today, query: "one too many", count: 1 }]);
});

test("searches older than Reporting's longest range (a year) are pruned", async () => {
  const other = await createProject(owner);
  for (const [projectId, ago] of [
    [project.id, 0],
    [project.id, 364],
    [project.id, 365],
    [other.id, 400],
  ] as const) {
    await prisma.docsSearchDay.create({ data: { projectId, day: daysAgo(ago), searches: 1, failed: 1 } });
    await prisma.docsFailedSearchDay.create({ data: { projectId, day: daysAgo(ago), query: "refunds", count: 1 } });
  }
  await handlers.pruneDocsSearches({}, { info: () => {}, warn: () => {} });
  expect(await searchesKept()).toEqual({
    days: [daysAgo(364), daysAgo(0)].map((day) => ({ day, searches: 1, failed: 1 })),
    failed: [daysAgo(364), daysAgo(0)].map((day) => ({ day, query: "refunds", count: 1 })),
  });
  expect(await searchesKept(other.id)).toEqual({ days: [], failed: [] });
});

test("the search box: results as readers type, for what they may read, counted once they've searched", async () => {
  anonymous();
  await article("Billing", "Plans are billed monthly.");
  await article("Draft", "Billing drafts.", { published: false });
  expect((await searchDocsAsTyped(project.slug, "bil")).map((r) => r.slug)).toEqual(["billing"]);
  expect((await searchDocsAsTyped(project.slug, "invi")).map((r) => r.title)).toEqual(["Inviting your team"]);
  expect(await searchDocsAsTyped(project.slug, "   ")).toEqual([]);
  // Typing isn't searching: nothing in the insights yet.
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(await searchesKept()).toEqual({ days: [], failed: [] });
  // Once they've searched; a count from the browser below none is a failed search.
  await logDocsSearch(project.slug, "  Billing ", 1);
  await logDocsSearch(project.slug, "refunds", -3);
  await logDocsSearch(project.slug, "anything", 500);
  await expect.poll(() => searchesKept()).toEqual({
    days: [{ day: daysAgo(0), searches: 3, failed: 1 }],
    failed: [{ day: daysAgo(0), query: "refunds", count: 1 }],
  });
  // A private portal: nothing for people who may not read it, and nothing counted.
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
  expect(await searchDocsAsTyped(project.slug, "bil")).toEqual([]);
  await logDocsSearch(project.slug, "sneaky", 0);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(await searchesKept()).toEqual({
    days: [{ day: daysAgo(0), searches: 3, failed: 1 }],
    failed: [{ day: daysAgo(0), query: "refunds", count: 1 }],
  });
  // A project that isn't there: nothing.
  expect(await searchDocsAsTyped("no-such-project", "bil")).toEqual([]);
});

test("insights: views, helpfulness per article, the latest “No” comments and failed searches, for this project only", async () => {
  await article("Billing", "Plans and invoices.");
  const other = await createProject(owner);
  await article("Elsewhere", "Another project's", { projectId: other.id });

  anonymous();
  for (let i = 0; i < 3; i++) {
    await countArticleView(project.slug, "inviting-your-team");
  }
  await countArticleView(project.slug, "billing");
  await countArticleView(other.slug, "elsewhere");
  await answerArticle(project.slug, "inviting-your-team", true);
  anonymous();
  await answerArticle(project.slug, "inviting-your-team", false, "How do I invite by email?");
  anonymous();
  await answerArticle(project.slug, "inviting-your-team", true);
  await answerArticle(other.slug, "elsewhere", false, "Not this project's");
  // Older than 30 days: left out.
  const old = new Date(Date.now() - 40 * 86_400_000);
  const billing = await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug: "billing" } });
  await prisma.articleViewDay.create({ data: { articleId: billing.id, day: old, views: 100 } });
  await prisma.articleFeedback.create({ data: { articleId: billing.id, readerId: "old", helpful: false, comment: "Old", updatedAt: old } });
  await prisma.docsSearchDay.create({ data: { projectId: project.id, day: daysAgo(30), searches: 50, failed: 50 } });
  await prisma.docsFailedSearchDay.create({ data: { projectId: project.id, day: daysAgo(30), query: "ancient", count: 50 } });
  // Earlier days in the 30 count.
  await prisma.docsSearchDay.create({ data: { projectId: project.id, day: daysAgo(29), searches: 2, failed: 1 } });
  await prisma.docsFailedSearchDay.create({ data: { projectId: project.id, day: daysAgo(29), query: "sso", count: 1 } });

  for (const query of ["refunds", "Refunds", "sso", "send invites"]) {
    await searchDocs(project.id, query, 10, SIGNED_OUT);
  }
  await searchDocs(other.id, "other project", 10, SIGNED_OUT);
  const counted = async () =>
    (await prisma.docsSearchDay.aggregate({ where: { projectId: { in: [project.id, other.id] }, day: daysAgo(0) }, _sum: { searches: true } }))._sum.searches;
  await expect.poll(counted).toBe(5);

  expect(await insights()).toEqual({
    since: expect.any(String),
    views: 4,
    articles: [
      { slug: "inviting-your-team", title: "Inviting your team", views: 3, helpful: 2, notHelpful: 1 },
      { slug: "billing", title: "Billing", views: 1, helpful: 0, notHelpful: 0 },
    ],
    comments: [{ article: { slug: "inviting-your-team", title: "Inviting your team" }, comment: "How do I invite by email?", at: expect.any(String) }],
    searches: {
      total: 6,
      failed: 4,
      topFailed: [
        { query: "refunds", count: 2 },
        { query: "sso", count: 2 },
      ],
    },
    gaps: [],
  });
  expect((await insights(other.id)).views).toBe(1);
});

test("a dismissed failed search leaves the list until someone searches it again on a later day, counting from then", async () => {
  await prisma.docsFailedSearchDay.createMany({
    data: [
      { projectId: project.id, day: daysAgo(1), query: "hellp", count: 1 },
      { projectId: project.id, day: daysAgo(1), query: "refunds", count: 1 },
    ],
  });
  actAs(owner);
  expect(await dismissDocsGap(project.slug, "Hellp")).toEqual({});
  expect((await insights()).searches.topFailed).toEqual([{ query: "refunds", count: 1 }]);
  // Dismissed today, by the test's clock (the database's may have passed midnight).
  await prisma.docsGapDismissal.updateMany({ where: { projectId: project.id }, data: { dismissedAt: daysAgo(0) } });
  // Searched again today: on the day of the dismissal it stays hidden; tomorrow it's back.
  await prisma.docsFailedSearchDay.create({ data: { projectId: project.id, day: daysAgo(0), query: "hellp", count: 1 } });
  expect((await insights()).searches.topFailed).toEqual([{ query: "refunds", count: 1 }]);
  await prisma.docsGapDismissal.updateMany({ where: { projectId: project.id }, data: { dismissedAt: daysAgo(1) } });
  // Counting only the searches since (as Gaps counts the questions).
  expect((await insights()).searches.topFailed).toEqual([
    { query: "hellp", count: 1 },
    { query: "refunds", count: 1 },
  ]);
});

describe("gaps", () => {
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  const asked = (question: string, data: Partial<Prisma.DocsQuestionCreateManyInput> = {}) => ({
    projectId: project.id,
    askerId: randomUUID(),
    question,
    source: "PORTAL" as const,
    status: "NO_ANSWER" as const,
    ...data,
  });
  const gaps = async (projectId = project.id) => (await insights(projectId)).gaps;

  test("unanswered and thumbs-down questions of the last 30 days, grouped by normalized question, with counts, the latest date and the answer that didn't help", async () => {
    const other = await createProject(owner);
    await prisma.docsQuestion.createMany({
      data: [
        asked("Can I pay with crypto?", { createdAt: minutesAgo(30) }),
        asked("  can i PAY   with\tcrypto? ", { createdAt: minutesAgo(20) }),
        asked("Can I pay with crypto?", { status: "ANSWERED", answer: "Yes, with Bitcoin.", helpful: false, createdAt: minutesAgo(15) }),
        asked("Can I pay with crypto?", { status: "ANSWERED", answer: "Only by card.", helpful: false, createdAt: minutesAgo(10) }),
        asked("How do I export?", { status: "ANSWERED", answer: "From the board's menu.", helpful: false, createdAt: minutesAgo(5) }),
        // Not gaps: answered (helpful, or not rated), failed, too old, or another project's.
        asked("Can I pay with crypto?", { status: "ANSWERED", answer: "By card.", helpful: true }),
        asked("How do I invite?", { status: "ANSWERED", answer: "From the Team page." }),
        asked("Is there an API?", { status: "FAILED" }),
        asked("Do you have SSO?", { createdAt: new Date(Date.now() - 40 * 86_400_000) }),
        asked("Is there a dark mode?", { projectId: other.id }),
      ],
    });

    // Most asked first; each shown as last asked, with the latest answer that got a thumbs-down.
    const [crypto, exporting, ...rest] = await gaps();
    expect(crypto).toEqual({ question: "Can I pay with crypto?", noAnswer: 2, notHelpful: 2, escalated: 0, lastAsked: expect.any(String), answer: "Only by card.", cause: null, follows: null, article: null });
    expect(exporting).toEqual({ question: "How do I export?", noAnswer: 0, notHelpful: 1, escalated: 0, lastAsked: expect.any(String), answer: "From the board's menu.", cause: null, follows: null, article: null });
    expect(rest).toEqual([]);
    expect(Date.parse(crypto!.lastAsked)).toBeGreaterThan(minutesAgo(11).getTime());
    expect(Date.parse(crypto!.lastAsked)).toBeLessThan(minutesAgo(9).getTime());
    expect(await gaps(other.id)).toEqual([expect.objectContaining({ question: "Is there a dark mode?", noAnswer: 1, notHelpful: 0, answer: null })]);
  });

  test("each gap says why its latest “I don't know” happened, as a label on Reporting's Unanswered questions", async () => {
    await prisma.docsQuestion.createMany({
      data: [
        asked("Can I pay with crypto?", { cause: "NO_RELEVANT_SECTION", createdAt: minutesAgo(30) }),
        asked("can I pay with crypto?", { cause: "OFF_LIMITS", createdAt: minutesAgo(20) }),
        // A later thumbs-down on an answer has no cause: the latest "I don't know" still counts.
        asked("Can I pay with crypto?", { status: "ANSWERED", answer: "By card.", helpful: false, createdAt: minutesAgo(10) }),
        asked("How do I export?", { cause: "NO_VALID_CITATION" }),
        asked("Is there SSO?", { cause: "SOURCE_UNPUBLISHED" }),
        asked("Is there an API?", { cause: "NO_RELEVANT_SECTION" }),
        // Asked before causes were recorded (the migration marks those UNKNOWN): no label.
        asked("Is there a dark mode?", { cause: "UNKNOWN" }),
      ],
    });
    expect(Object.fromEntries((await gaps()).map((gap) => [gap.question, gap.cause]))).toEqual({
      "Can I pay with crypto?": "off_limits",
      "How do I export?": "no_valid_citation",
      "Is there SSO?": "source_unpublished",
      "Is there an API?": "no_relevant_section",
      "Is there a dark mode?": "unknown",
    });

    actAs(owner);
    const html = renderToStaticMarkup(await ReportingUnansweredPage({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({}) } as never));
    const row = (question: string) => html.slice(html.indexOf(question), html.indexOf("Write an article", html.indexOf(question)));
    expect(row("Can I pay with crypto?")).toContain("Off-limits");
    expect(row("How do I export?")).toContain("AI found no answer");
    expect(row("Is there SSO?")).toContain("Article unpublished");
    expect(row("Is there an API?")).toContain("No matching article");
    expect(row("Is there a dark mode?")).not.toMatch(/Off-limits|AI found no answer|Article unpublished|No matching article/);
  });

  test("a follow-up says what it followed; an unhelpful answer from an article offers that article to improve", async () => {
    const article = await prisma.article.create({ data: { projectId: project.id, slug: "time-zones", title: "Time zones", body: "", publishedAt: new Date() } });
    const first = await prisma.docsQuestion.create({ data: asked("How do I sync with Google Calendar?", { status: "ANSWERED", answer: "From Settings." }) });
    await prisma.docsQuestion.createMany({
      data: [
        asked("And on my phone?", { followsId: first.id }),
        asked("Why is my event an hour off?", { status: "ANSWERED", answer: "Set the event's time zone.", helpful: false, articleIds: [article.id] }),
      ],
    });
    const byQuestion = Object.fromEntries((await gaps()).map((gap) => [gap.question, gap]));
    expect(byQuestion["And on my phone?"]).toMatchObject({ follows: "How do I sync with Google Calendar?", article: null });
    expect(byQuestion["Why is my event an hour off?"]).toMatchObject({ follows: null, article: { slug: "time-zones", title: "Time zones" } });

    actAs(owner);
    const html = renderToStaticMarkup(await ReportingUnansweredPage({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({}) } as never));
    expect(html).toContain("Asked after “How do I sync with Google Calendar?”");
    expect(html).toContain("Answer, from “Time zones”: Set the event&#x27;s time zone.");
    expect(html).toContain(`href="/app/${project.slug}/docs/time-zones"`);
    expect(html).toContain("Improve the article");
    // A deleted article isn't offered: Write an article instead.
    await prisma.article.update({ where: { id: article.id }, data: { deletedAt: new Date(), publishedAt: null } });
    expect((await gaps()).find((gap) => gap.question === "Why is my event an hour off?")?.article).toBeNull();
    // Nor a sample article, which "Remove sample content" takes away.
    const sample = await prisma.article.create({ data: { projectId: project.id, slug: "sample", title: "Sample", body: "", publishedAt: new Date(), sample: true } });
    await prisma.docsQuestion.create({ data: asked("Is this a sample?", { status: "ANSWERED", answer: "Yes.", helpful: false, articleIds: [sample.id] }) });
    expect((await gaps()).find((gap) => gap.question === "Is this a sample?")?.article).toBeNull();
    // A real article cited after it is the one offered.
    const real = await prisma.article.create({ data: { projectId: project.id, slug: "real", title: "Real", body: "", publishedAt: new Date() } });
    await prisma.docsQuestion.create({ data: asked("Which one?", { status: "ANSWERED", answer: "This.", helpful: false, articleIds: [sample.id, article.id, real.id] }) });
    expect((await gaps()).find((gap) => gap.question === "Which one?")?.article).toEqual({ slug: "real", title: "Real" });
  });

  test("a follow-up asked after different questions says what the shown answer's asking followed", async () => {
    const sync = await prisma.article.create({ data: { projectId: project.id, slug: "calendar-sync", title: "Calendar sync", body: "", publishedAt: new Date() } });
    const [syncing, exporting] = [
      await prisma.docsQuestion.create({ data: asked("How do I sync with Google Calendar?", { status: "ANSWERED", answer: "From Settings.", createdAt: minutesAgo(30) }) }),
      await prisma.docsQuestion.create({ data: asked("How do I export?", { status: "ANSWERED", answer: "From the menu.", createdAt: minutesAgo(10) }) }),
    ];
    await prisma.docsQuestion.createMany({
      data: [
        // One reader's, answered from Calendar sync and marked unhelpful…
        asked("And on my phone?", { followsId: syncing.id, status: "ANSWERED", answer: "Open the app.", helpful: false, articleIds: [sync.id], createdAt: minutesAgo(29) }),
        // …and later another's, after a different question, unanswered.
        asked("And on my phone?", { followsId: exporting.id, createdAt: minutesAgo(9) }),
      ],
    });
    expect((await gaps()).find((gap) => gap.question === "And on my phone?")).toMatchObject({
      follows: "How do I sync with Google Calendar?",
      answer: "Open the app.",
      article: { slug: "calendar-sync", title: "Calendar sync" },
    });
  });

  test("Reporting lists unanswered questions on their page and searches that found nothing on Searches, each with its count", async () => {
    await prisma.docsQuestion.create({ data: asked("Can I pay with crypto?") });
    await prisma.docsFailedSearchDay.createMany({
      data: [
        { projectId: project.id, day: daysAgo(0), query: "can i pay with crypto?", count: 3 },
        { projectId: project.id, day: daysAgo(1), query: "refunds", count: 2 },
      ],
    });
    actAs(owner);
    const params = { params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({}) } as never;
    const text = (html: string) => html.replace(/<[^>]+>/g, "|");
    const unanswered = text(renderToStaticMarkup(await ReportingUnansweredPage(params)));
    expect(unanswered).toContain("Can I pay with crypto?");
    expect(unanswered).toContain("1 unanswered");
    expect(unanswered).not.toContain("refunds");
    const searches = text(renderToStaticMarkup(await ReportingSearchesPage(params)));
    const list = searches.slice(searches.indexOf("Searches that found nothing|"));
    expect(list).toContain("|can i pay with crypto?|");
    expect(list).toContain("|3 searches|");
    expect(list).toContain("|refunds|");
    expect(list).toContain("|2 searches|");
  });

  test("dismissing hides a question (whatever its case and spacing) until it's asked again; only the team may, and only in its project", async () => {
    const other = await createProject(owner);
    await prisma.docsQuestion.createMany({
      data: [
        asked("Can I pay with crypto?", { createdAt: minutesAgo(5) }),
        asked("How do I export?", { createdAt: minutesAgo(5) }),
        asked("Can I pay with crypto?", { projectId: other.id, createdAt: minutesAgo(5) }),
      ],
    });

    // Not by someone outside the team.
    actAs(await signUp("Outsider"));
    expect(await dismissDocsGap(project.slug, "Can I pay with crypto?")).toEqual({ error: "No such project, or it isn't yours" });
    actAs(null);
    await expect((await callerNow()).docs.dismissGap({ project: project.slug, question: "Can I pay with crypto?" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await prisma.docsGapDismissal.count({ where: { projectId: { in: [project.id, other.id] } } })).toBe(0);

    actAs(await addMember(project.id, "MEMBER"));
    expect(await dismissDocsGap(project.slug, "  CAN I pay with   crypto?")).toEqual({});
    expect((await gaps()).map((gap) => gap.question)).toEqual(["How do I export?"]);
    // Another project's gaps stay.
    expect((await gaps(other.id)).map((gap) => gap.question)).toEqual(["Can I pay with crypto?"]);

    // Asked again after the dismissal: back, counting only the new question.
    await prisma.docsGapDismissal.updateMany({ where: { projectId: project.id }, data: { dismissedAt: minutesAgo(1) } });
    await prisma.docsQuestion.create({ data: asked("can i pay with crypto?") });
    expect((await gaps()).map((gap) => [gap.question, gap.noAnswer])).toEqual([
      ["can i pay with crypto?", 1],
      ["How do I export?", 1],
    ]);
    // Dismissing it again hides it again.
    expect(await dismissDocsGap(project.slug, "Can I pay with crypto?")).toEqual({});
    expect((await gaps()).map((gap) => gap.question)).toEqual(["How do I export?"]);
  });

  test("dismissing works whatever the database's time zone: the dismissal is kept in UTC, as Prisma keeps the questions", async () => {
    // New sessions behind UTC, where a bare now() would be hours before the question.
    const [{ name }] = await prisma.$queryRaw<[{ name: string }]>`SELECT current_database() AS name`;
    const zone = async (tz: string) => {
      await prisma.$executeRawUnsafe(`ALTER DATABASE "${name}" SET timezone = '${tz}'`);
      await prisma.$disconnect();
    };
    await zone("America/Los_Angeles");
    try {
      expect(await prisma.$queryRaw`SELECT current_setting('TimeZone') AS tz`).toEqual([{ tz: "America/Los_Angeles" }]);
      await prisma.docsQuestion.create({ data: asked("Can I pay with crypto?") });
      actAs(owner);
      expect(await dismissDocsGap(project.slug, "Can I pay with crypto?")).toEqual({});
      expect(await gaps()).toEqual([]);
      const { dismissedAt } = await prisma.docsGapDismissal.findFirstOrThrow({ where: { projectId: project.id } });
      expect(Math.abs(dismissedAt.getTime() - Date.now())).toBeLessThan(60_000);
    } finally {
      await zone("UTC");
    }
  });
});

test("Docs' old Insights page sends to Reporting", async () => {
  actAs(owner);
  const outcome = await DocsInsightsPage({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({}) } as never).then(
    () => "shown",
    (error: { digest?: string }) => error.digest,
  );
  expect(outcome).toMatch(new RegExp(`^NEXT_REDIRECT;\\w+;/app/${project.slug}/reporting;`));
});

test("only the project's team sees Reporting's pages", async () => {
  const page = () => ReportingUnansweredPage({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({}) } as never);
  const outcome = (promise: Promise<unknown>) =>
    promise.then(
      () => "shown",
      (error: { digest?: string }) => error.digest,
    );
  actAs(null);
  expect(await outcome(page())).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
  actAs(await signUp("Outsider"));
  expect(await outcome(page())).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
  actAs(await addMember(project.id, "MEMBER"));
  expect(await outcome(page())).toBe("shown");
});
