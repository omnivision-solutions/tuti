import { prisma } from "@tuti/db";
import { aiPausedRead, editsInChanges, reviewPath } from "@tuti/jobs";
import { codeChangesEnabled, codeChangesOff, planIncludes } from "@tuti/shared";
import { z } from "zod";

import { displayDoc } from "../content";
import { collectionOptions } from "../docs-queries";
import { mediaUrls } from "../media-urls";
import { autopilotRecord, autopilotTargets, codeChangeDetail, codeChangeList, editedRange, type TargetReview, targetReview, waitingTargets, waitingUpdates } from "./code-changes";
import { actingUserId, type Context, defineOperation } from "./define";

/**
 * Autopilot's pages (the app's): its list beside every page, its notices, a pull request's activity, and a post's or
 * article's review. The team's; internal. The public API's are codeChanges.list, .get, .targets and .target.
 */

/** The project's plan and Autopilot switch, and the caller's role. */
async function shownTo({ actor, projectId }: Context) {
  const [project, member] = await Promise.all([
    prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { plan: true, analyseCodeChanges: true } }),
    prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId: actingUserId(actor) } }, select: { role: true } }),
  ]);
  // On a plan without Autopilot, those here are kept but can't be analysed (codeChanges.analyse refuses).
  return { role: member?.role ?? ("MEMBER" as const), included: planIncludes(project.plan, "codeChanges"), analyseCodeChanges: project.analyseCodeChanges };
}

const role = z.enum(["OWNER", "ADMIN", "MEMBER"]);

export const getAutopilotList = defineOperation({
  name: "autopilot.list",
  title: "Read Code changes' list",
  summary: "Code changes' list beside each of its pages: posts and articles to review and reviewed, and every merged pull request.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z.object({
    toReview: z.unknown(),
    reviewed: z.unknown(),
    /** Every pull request: those with something for the team (in full), then the latest of the rest. */
    changes: z.array(z.unknown()),
    /** Each with updates waiting: what waits, by its id. */
    waiting: z.record(z.string(), z.unknown()),
    included: z.boolean(),
  }),
  run: async (context) => {
    const { projectId } = context;
    // To review in full (it's the team's queue); the rest, the latest.
    const [toReview, reviewed, queue, latest, { included }] = await Promise.all([
      waitingTargets(projectId),
      autopilotTargets(projectId, { decided: true }),
      codeChangeList(projectId, { toReview: true }),
      codeChangeList(projectId),
      shownTo(context),
    ]);
    const queued = new Set(queue.map((change) => change.id));
    const waiting = await waitingUpdates(projectId, queue.filter((change) => change.waiting > 0).map((change) => change.id));
    const changes = [...queue, ...latest.filter((change) => !queued.has(change.id))].sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
    return { toReview, reviewed, changes, waiting: Object.fromEntries(waiting), included };
  },
});

export const getAutopilotNotices = defineOperation({
  name: "autopilot.notices",
  title: "Read Code changes' notices",
  summary: "What Code changes' page says with nothing open: whether it has anything yet, and why not.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z.object({
    any: z.boolean(),
    /** GitHub connected: whether Tuti AI is on; null when it isn't connected. */
    on: z.boolean().nullable(),
    included: z.boolean(),
    role,
  }),
  run: async (context) => {
    const [first, connection, shown] = await Promise.all([
      prisma.codeChange.findFirst({ where: { projectId: context.projectId }, select: { id: true } }),
      prisma.githubInstallation.findUnique({ where: { projectId: context.projectId }, select: { id: true } }),
      shownTo(context),
    ]);
    return { any: !!first, on: connection ? shown.analyseCodeChanges : null, included: shown.included, role: shown.role };
  },
});

/** Internal: How it's doing, under the Code changes screen's Reviewed tab (owners and admins). */
export const getAutopilotRecord = defineOperation({
  name: "autopilot.record",
  title: "Read how Code changes is doing",
  summary: "How many of its last updates (up to 50 it can count) went out as written, and whether any went out.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z.object({ kept: z.number(), of: z.number(), wentOut: z.boolean() }),
  run: ({ projectId }) => autopilotRecord(projectId),
});

export const getAutopilotReviewPath = defineOperation({
  name: "autopilot.reviewPath",
  title: "Find an update's review",
  summary: "Where one of a pull request's updates is reviewed now (a post's or article's page), for links in emails sent before.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({ change: z.string(), update: z.string() }),
  output: z.object({ path: z.string().nullable() }),
  run: async ({ projectId }, { change, update }) => {
    const action = await prisma.codeChangeAction.findFirst({
      where: { id: update, codeChangeId: change, codeChange: { projectId } },
      select: { id: true, kind: true, postId: true, articleId: true },
    });
    return { path: (action && reviewPath(action)) || null };
  },
});

export const getAutopilotActivity = defineOperation({
  name: "autopilot.activity",
  title: "Read a pull request's activity",
  summary: "A merged pull request's activity in Code changes: what it changed, why, and the posts and articles it touched.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({ id: z.string() }),
  output: z.object({
    change: z.unknown(),
    role,
    included: z.boolean(),
    /** A retry waiting (Autopilot on and in the plan; else the sweep drops it), and whether it waits for credits. */
    retryAt: z.string().nullable(),
    retryWaits: z.boolean(),
  }),
  run: async (context, { id }) => {
    const [change, shown] = await Promise.all([codeChangeDetail(context.projectId, id), shownTo(context)]);
    const retryAt = change && codeChangesEnabled() && shown.analyseCodeChanges && shown.included ? change.retryAt : null;
    // Out of credits, it waits for some (the sweep skips it till then), whenever it's due.
    const retryWaits = retryAt !== null && (await aiPausedRead(context.projectId));
    return { change, role: shown.role, included: shown.included, retryAt, retryWaits };
  },
});

const WAITS = ["pending", "stale", "scheduled"];
const EMPTY = { type: "doc" as const, content: [] };

/**
 * An article's review as one view of the whole article: its published version against its unpublished changes (a new
 * article's draft: all of it added; a draft: its text before the edits waiting in it), the article as it is now, their
 * images' addresses, and its newest version (the view starts again with each).
 */
async function articleView(articleId: string | null, review: TargetReview) {
  const article = articleId
    ? await prisma.article.findUnique({ where: { id: articleId }, select: { title: true, body: true, content: true, publishedAt: true, changes: { select: { body: true, content: true } } } })
    : null;
  const draft = review.actions.find((action) => action.kind === "new_article" && action.status !== "applied");
  const payload = draft && !article ? ((await prisma.codeChangeAction.findUnique({ where: { id: draft.id }, select: { payload: true } }))?.payload as { content?: unknown; body?: string } | null) : null;
  // A draft with edits waiting in its text: its text before them, so the Changes are theirs (not all of it added).
  const draftBefore = article && !article.publishedAt ? (await editsInChanges(articleId!))[0]?.base : undefined;
  let before = article?.publishedAt ? displayDoc(article) : (draftBefore ?? EMPTY);
  let after = article ? displayDoc(article.changes ?? article) : displayDoc({ content: payload?.content ?? null, body: payload?.body ?? "" });
  // The Article view: the article as it is now, whatever the Changes compare.
  const current = after;
  // Published, with nothing waiting: what its latest edits changed (their versions: the one the first was written on,
  // and the last one's), not the published text against itself. Kept while they can be undone.
  const range = article && !review.actions.some((action) => WAITS.includes(action.status)) ? await editedRange(articleId!, review.actions) : null;
  if (range) {
    [before, after] = [displayDoc(range.from), displayDoc(range.to)];
  }
  const [media, newest] = await Promise.all([
    mediaUrls(before, after, current),
    prisma.articleRevision.findFirst({ where: { articleId: articleId ?? "" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } }),
  ]);
  return { before, after, current, mediaUrls: media, version: newest?.id ?? "new" };
}

export const getAutopilotTarget = defineOperation({
  name: "autopilot.target",
  title: "Read a post's or article's review",
  summary: "A post's or an article's review in Code changes: the pull requests with updates on it, and what happens to it.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({ type: z.enum(["feedback", "articles"]), id: z.string() }),
  output: z.object({
    /** Null: nothing from Tuti AI on it any more. */
    review: z.unknown(),
    role,
    /** Who's looking: their own updates' undo. */
    viewer: z.string(),
    included: z.boolean(),
    /** Why a pull request can't be analysed again (as codeChanges.analyse refuses); null when it can. */
    analysisOff: z.string().nullable(),
    /** A new article's draft waiting for the team: the collections it can go in. */
    collections: z.array(z.object({ slug: z.string(), name: z.string() })),
    /** A post's board's name. */
    board: z.string().nullable(),
    /** An article's (or a new article's draft's) changes and text. */
    article: z.unknown(),
  }),
  run: async (context, { type, id }) => {
    const { actor, projectId } = context;
    const [review, shown] = await Promise.all([targetReview(projectId, type, id), shownTo(context)]);
    const base = { role: shown.role, viewer: actingUserId(actor), included: shown.included };
    if (!review) {
      return { ...base, review: null, analysisOff: null, collections: [], board: null, article: null };
    }
    const analysisOff = codeChangesOff() ?? (!shown.analyseCodeChanges ? "Code changes is off in Settings → Code changes" : !shown.included ? "the plan doesn't include Code changes" : null);
    // A new article's draft waiting for the team: Approve takes a collection picked instead of its place.
    const draft = !review.post && !review.article && review.actions.find((action) => action.kind === "new_article" && WAITS.includes(action.status))?.status === "pending";
    const [collections, board, article] = await Promise.all([
      draft ? collectionOptions(projectId) : [],
      review.post ? prisma.post.findUnique({ where: { id }, select: { board: { select: { name: true } } } }).then((post) => post?.board.name ?? null) : null,
      review.post ? null : articleView(review.articleId ?? null, review),
    ]);
    return { ...base, review, analysisOff, collections: collections.map(({ slug, name }) => ({ slug, name })), board, article };
  },
});
