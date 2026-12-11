import { Prisma, type PostStatus, prisma } from "@tuti/db";
import { nextOpen, storedOfficeHours } from "@tuti/shared";

import { changelogKey, postPath } from "@/lib/post-urls";
import type { Reader } from "@/lib/read-access";
import { visibleEntry } from "@/lib/reader-groups";

import type { Fresh } from "@/lib/whats-new";

import { READER_ORDER } from "./changelog-queries";
import { announcedAt, announcedSince, changelogOn, changelogSeenAt, freshSince } from "./operations/changelog-seen";
import { productsOff } from "./operations/products";
import { docsContents, popularArticles } from "./docs-queries";
import { canReadPortal } from "@/server/auth/portal-readers";
import { postViewer, visiblePostsSql } from "./post-visibility";
import { ROADMAP } from "./operations/read";
import { sessionIn } from "./session";

/**
 * What the widget's Home shows besides links: when the team usually replies, a few of its faces,
 * the news of someone's ideas, and what's new to them. Not a "use server" module: never callable from browsers.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** Home's suggested articles: the three most read lately that whoever's here may open (the docs home's Popular articles). */
export async function suggestedArticles(projectSlug: string) {
  return popularArticles(projectSlug, await docsContents(projectSlug), 3);
}

/** Over how many days first replies count, how many it takes to say anything, and how long a project's answer is kept. */
const REPLY_DAYS = 30;
const MIN_REPLIES = 5;
const REPLY_CACHE_MS = 5 * 60 * 1000;

/**
 * `work`, kept for five minutes per project: every widget's Home and Messages ask, and the answers change slowly. The
 * promise, so requests at the same moment share one working out; a failed one isn't kept.
 */
// ponytail: kept in each server process's memory (one entry per project); share it (a stored value a job refreshes) if the processes multiply.
function perProject<T>(work: (projectId: string, now: Date) => Promise<T>) {
  const cache = new Map<string, { until: number; value: Promise<T> }>();
  return (projectId: string, now = new Date()): Promise<T> => {
    const cached = cache.get(projectId);
    if (cached && now.getTime() < cached.until) {
      return cached.value;
    }
    const entry = { until: now.getTime() + REPLY_CACHE_MS, value: work(projectId, now) };
    cache.set(projectId, entry);
    entry.value.catch(() => cache.get(projectId) === entry && cache.delete(projectId));
    return entry.value;
  };
}

/**
 * How long the team usually takes to answer, in milliseconds: the median, over conversations started
 * in the last 30 days (spam and sample content left out), of the time from the user's first message to the team's first
 * reply after it (notes aren't replies; nor is the AI). Null with fewer than five answered. Worked out once every five
 * minutes per project.
 */
// ponytail: unanswered conversations don't count, so a team that leaves many unanswered looks quicker than it is; count them as open-ended if that matters.
export const usualReplyMs = perProject(medianFirstReplyMs);

/**
 * Outside the team's office hours (docs/plan.md, "Office hours and away status"), when it's back as an ISO instant, for
 * the widget to say in its reader's own zone and language in place of the usual reply time; null while it's in.
 */
export async function backAt(projectId: string, now = new Date()): Promise<string | null> {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { officeHours: true } });
  // nextOpen is `now` while open (one pass over the hours).
  const back = nextOpen(storedOfficeHours(project.officeHours), now);
  return back.getTime() === now.getTime() ? null : back.toISOString();
}

// Conversations by project_id (with spam, its index's start); each one's messages by conversation and time, its index.
async function medianFirstReplyMs(projectId: string, now: Date): Promise<number | null> {
  const since = new Date(now.getTime() - REPLY_DAYS * DAY_MS);
  const [row] = await prisma.$queryRaw<{ median: number | null; replies: bigint }[]>`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM replied - asked)) AS median, COUNT(*) AS replies
    FROM (
      SELECT asked.at AS asked,
        (SELECT MIN(m."createdAt") FROM conversation_message m
          WHERE m."conversationId" = c.id AND m.author = 'TEAM' AND NOT m.note AND m."createdAt" > asked.at) AS replied
      FROM conversation c
      CROSS JOIN LATERAL (SELECT MIN(m."createdAt") AS at FROM conversation_message m WHERE m."conversationId" = c.id AND m.author = 'USER') asked
      WHERE c."projectId" = ${projectId} AND NOT c.spam AND NOT c.sample AND c."createdAt" >= ${since} AND asked.at IS NOT NULL
    ) firsts
    WHERE replied IS NOT NULL`;
  return row && row.median !== null && Number(row.replies) >= MIN_REPLIES ? row.median * 1000 : null;
}

/** How many replies each of the team sent in the last 30 days (not notes, nor in spam or sample conversations), by their id. */
const repliesSent = perProject(async (projectId, now) => {
  const replies = await prisma.conversationMessage.groupBy({
    by: ["authorId"],
    // Through the project's conversations: messages are indexed by conversation and time, not by project.
    where: { conversation: { projectId, spam: false, sample: false }, author: "TEAM", note: false, createdAt: { gte: new Date(now.getTime() - REPLY_DAYS * DAY_MS) } },
    _count: { _all: true },
  });
  return new Map(replies.map((row) => [row.authorId, row._count._all]));
});

/**
 * Up to three of the team, as faces for "Send us a message" and atop Messages: who answers, so whoever sent the most
 * replies in the last 30 days (not notes, sample or spam conversations), then those with a photo, the owners, and whoever
 * joined first. Shown with photos first, so an initial doesn't sit between them.
 */
export async function teamFaces(projectId: string, now = new Date()) {
  const [members, sent] = await Promise.all([
    // ponytail: the whole team, sorted here; a team of hundreds would want this in SQL.
    prisma.teamMember.findMany({
      where: { projectId },
      orderBy: { createdAt: "asc" },
      select: { role: true, user: { select: { id: true, name: true, image: true } } },
    }),
    repliesSent(projectId, now),
  ]);
  // Replies outweigh the rest (a photo and being an owner add at most 3); Array.sort is stable, so the earliest to join wins a tie.
  const score = ({ role, user }: (typeof members)[number]) => (sent.get(user.id) ?? 0) * 4 + (user.image ? 2 : 0) + (role === "OWNER" ? 1 : 0);
  const faces = members.sort((a, b) => score(b) - score(a)).slice(0, 3).map(({ user }) => user);
  return faces.sort((a, b) => Number(!!b.image) - Number(!!a.image));
}

/** How many of someone's ideas' news Home shows, and from how many days back. */
const NEWS = 3;
const NEWS_DAYS = 30;
/** The statuses worth news: the public roadmap's (Planned, In progress, Completed). */
const NEWS_STATUSES: PostStatus[] = ROADMAP.map(({ status }) => status);

export type IdeaNews = { title: string; number: number; status: PostStatus; voteCount: number; href: string; at: string };

/**
 * The news of someone's ideas: posts they posted or voted on that moved to a roadmap status in the
 * last 30 days and are still there ("Dark mode is now Planned"), newest first, one per post, three at
 * most; none if they may not read the portal. Never sample posts (server/sample-content.ts): a team trying things isn't news.
 */
export async function ideaNews(projectId: string, userId: string, now = new Date(), asReader = false): Promise<IdeaNews[]> {
  if (!(await canReadPortal({ id: projectId }, userId))) {
    return [];
  }
  const since = new Date(now.getTime() - NEWS_DAYS * DAY_MS);
  // Only those they may still see (post-visibility.ts); `asReader`: by the widget's token, never the team's.
  const viewer = await postViewer(projectId, userId, asReader);
  // Their ideas in a roadmap status, each with its newest move to where it is now (post_event by post and
  // time, its index; two in one millisecond by id): news if that's recent; the newest three.
  const rows = await prisma.$queryRaw<{ title: string; number: number; status: PostStatus; voteCount: number; board: string; at: Date }[]>`
    SELECT p.title, p.number, p.status, p."voteCount", b.slug AS board, e."createdAt" AS at
    FROM post p
    JOIN board b ON b.id = p."boardId"
    CROSS JOIN LATERAL (SELECT "createdAt" FROM post_event WHERE "postId" = p.id AND "to" = p.status ORDER BY "createdAt" DESC, id DESC LIMIT 1) e
    WHERE p."projectId" = ${projectId} AND p."duplicateOfId" IS NULL AND NOT p.sample AND p.status::text IN (${Prisma.join(NEWS_STATUSES)})
      AND (p."authorId" = ${userId} OR EXISTS (SELECT 1 FROM vote v WHERE v."postId" = p.id AND v."userId" = ${userId}))
      AND e."createdAt" >= ${since} AND ${visiblePostsSql(viewer)}
    ORDER BY e."createdAt" DESC, p.id
    LIMIT ${NEWS}`;
  return rows.map((row) => ({ title: row.title, number: row.number, status: row.status, voteCount: row.voteCount, href: postPath({ ...row, board: { slug: row.board } }), at: row.at.toISOString() }));
}

/**
 * Whoever's signed in on the portal itself, for Home (its session cookie reaches the panel on the portal's own
 * site, or on a page same-site with the portal's domain): their first name if they gave one, and the news of
 * their ideas. Null for nobody, or someone who may not read the portal. Read per request: never cache it.
 */
export async function portalReaderHome(projectId: string): Promise<{ name: string | null; news: IdeaNews[] } | null> {
  const session = await sessionIn(projectId);
  if (!session || !(await canReadPortal({ id: projectId }, session.user.id))) {
    return null;
  }
  const { id, name, email } = session.user;
  const [sso, news] = await Promise.all([
    prisma.ssoIdentity.findUnique({ where: { userId: id }, select: { email: true } }),
    // None while Feedback is off (Project.productsOff): its ideas' pages refuse then.
    productsOff(projectId).then((off) => (off.includes("FEEDBACK") ? [] : ideaNews(projectId, id))),
  ]);
  // Only a name they gave: a sign-in link, or an SSO token without one, names them after their address, or "Anonymous".
  const given = name.trim();
  const madeUp = given === "Anonymous" || [email, sso?.email].some((address) => address?.split("@")[0].toLowerCase() === given.toLowerCase());
  return { name: given && !madeUp ? given.split(/\s+/)[0] : null, news };
}

/**
 * What may be new to someone in What's new: the entries announced in the last 30 days that `reader` may read (as the launcher's dot;
 * none while the changelog is off),
 * and, for `userId`, up to when they've seen them on any device (the panel learns what this browser has
 * seen from the widget's script). See lib/whats-new.ts.
 */
export async function whatsNewSeen(projectId: string, userId: string | null, reader: Reader, now = new Date()): Promise<{ fresh: Fresh[]; seen: string | null }> {
  const [fresh, seen] = await Promise.all([
    prisma.changelogEntry.findMany({
      where: { projectId, project: changelogOn, ...visibleEntry(reader), ...announcedSince(freshSince(now)) },
      orderBy: READER_ORDER,
      select: { number: true, slug: true, publishedAt: true, announcedAt: true },
    }),
    userId ? changelogSeenAt(projectId, userId) : null,
  ]);
  return { fresh: fresh.map((entry) => ({ slug: changelogKey(entry), at: announcedAt(entry).toISOString() })), seen: seen?.toISOString() ?? null };
}
