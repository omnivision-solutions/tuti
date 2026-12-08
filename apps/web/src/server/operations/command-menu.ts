import { type ConversationStatus, Prisma, prisma } from "@tuti/db";
import { historySince, visibleConversations, visibleConversationsSql } from "@tuti/jobs";
import { z } from "zod";

import { MAX_QUERY } from "@/lib/command-menu-event";

import { teamSubjects } from "./conversations";
import { type Context, defineOperation, runOperation } from "./define";
import { listUsers } from "./users";

const KINDS = ["post", "conversation", "article", "collection", "user"] as const;
const result = z.object({ kind: z.enum(KINDS), title: z.string(), meta: z.string(), href: z.string() });
export type AppSearchResult = z.infer<typeof result>;

/**
 * subjectFrom in SQL, for a column: its first line, trimmed, cut to 80 characters. ponytail: counts characters, not
 * UTF-16 units, and trims ASCII whitespace only; a long line with an emoji, or one edged with other spaces, misses here
 * (it's found by its stored subject still).
 */
const subjectFromSql = (column: Prisma.Sql) => Prisma.sql`(SELECT CASE WHEN length(l) > 80 THEN left(l, 79) || '…' ELSE l END FROM btrim(split_part(${column}, E'\n', 1), E' \t\r') AS l)`;

/** How many of each kind ⌘K lists. */
const EACH = 5;

/**
 * ⌘K's search in the app: posts, conversations, articles, docs collections and users whose name has `q`, for the project's
 * team (what each of them may see on those pages). Settings pages and actions are matched in the menu itself.
 */
export const searchApp = defineOperation({
  name: "commandMenu.search",
  title: "Search the project",
  summary: "The project's posts, conversations, articles, docs collections and users whose name has what's typed in the app's command menu.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  // The box takes MAX_QUERY characters.
  input: z.object({ q: z.string().max(MAX_QUERY) }),
  output: z.object({ results: z.array(result) }),
  run: async (context, { q }) => findInApp(context, q),
});

async function findInApp(context: Context, q: string): Promise<{ results: AppSearchResult[] }> {
  const query = q.trim();
  // Too short to search: nothing.
  if (query.length < 2) {
    return { results: [] };
  }
  const { projectId } = context;
  const { slug, productsOff } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, productsOff: true } });
  // An off product's content isn't found (operations/products.ts): its pages would only refuse.
  const feedback = !productsOff.includes("FEEDBACK");
  const inbox = !productsOff.includes("INBOX");
  const helpCenter = !productsOff.includes("HELP_CENTER");
  const base = `/app/${slug}`;
  // `contains` is a LIKE: its wildcards (and the escape) typed as themselves.
  const has = { contains: query.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const };
  const like = `%${has.contains}%`;
  // "#12" or "12": a number as posts and conversations have them (a 32-bit integer).
  const asNumber = /^#?\d{1,10}$/.test(query) ? Number(query.replace("#", "")) : null;
  const number = asNumber !== null && asNumber <= 2_147_483_647 ? asNumber : null;
  const postSelect = { number: true, title: true, voteCount: true };
  const conversationSelect = { id: true, number: true, subject: true, status: true };
  // Not those past the plan's history.
  const since = await historySince(projectId);
  const shown = visibleConversations(since);
  // The post and conversation with the number typed come first, then those with it in their title.
  const [numberedPost, numberedConversation, titled, subjects, translated, articles, collections, { users }] = await Promise.all([
    number === null || !feedback ? null : prisma.post.findFirst({ where: { projectId, number, duplicateOfId: null }, select: postSelect }),
    number === null || !inbox ? null : prisma.conversation.findFirst({ where: { projectId, number, spam: false, AND: [shown] }, select: conversationSelect }),
    !feedback ? [] : prisma.post.findMany({
      where: { projectId, duplicateOfId: null, title: has, ...(number !== null && { NOT: { number } }) },
      orderBy: [{ voteCount: "desc" }, { createdAt: "desc" }],
      take: EACH,
      select: postSelect,
    }),
    !inbox ? [] : prisma.conversation.findMany({
      where: { projectId, spam: false, subject: has, AND: [shown], ...(number !== null && { NOT: { number } }) },
      orderBy: { lastMessageAt: "desc" },
      take: EACH,
      select: conversationSelect,
    }),
    // And by the subject the team reads (teamSubjects): one made from the first message (subjectFrom) where its
    // translation's has it and the stored one doesn't (found above). From 3 characters, as teamText's trigram index
    // needs: shorter, it would read every translated message on each keystroke.
    !inbox || query.length < 3 ? [] : prisma.$queryRaw<{ id: string; number: number; subject: string; status: ConversationStatus }[]>`
      SELECT c.id, c.number, c.subject, c.status FROM conversation_message m JOIN conversation c ON c.id = m."conversationId"
      WHERE m."projectId" = ${projectId} AND m."teamText" ILIKE ${like} AND ${subjectFromSql(Prisma.raw(`m."teamText"`))} ILIKE ${like}
        AND NOT m.note AND NOT c.spam AND ${visibleConversationsSql(since)} AND c.number <> ${number ?? 0}
        AND c.subject NOT ILIKE ${like} AND c.subject = ${subjectFromSql(Prisma.raw("m.body"))}
        AND m.id = (SELECT f.id FROM conversation_message f WHERE f."conversationId" = c.id AND NOT f.note ORDER BY f."createdAt", f.id LIMIT 1)
      ORDER BY c."lastMessageAt" DESC LIMIT ${EACH}`,
    !helpCenter ? [] : prisma.article.findMany({
      where: { projectId, deletedAt: null, title: has },
      orderBy: { updatedAt: "desc" },
      take: EACH,
      select: { slug: true, title: true, publishedAt: true },
    }),
    !helpCenter ? [] : prisma.collection.findMany({
      where: { projectId, name: has },
      orderBy: [{ name: "asc" }, { slug: "asc" }],
      take: EACH,
      select: { slug: true, name: true, parent: { select: { name: true } }, tab: { select: { name: true } } },
    }),
    runOperation(listUsers, context, { q: query, limit: EACH }),
  ]);
  const posts = [numberedPost, ...titled].filter((post) => post !== null).slice(0, EACH);
  const found = [numberedConversation, ...subjects, ...translated].filter((c) => c !== null).slice(0, EACH);
  const teamSubject = await teamSubjects(found);
  const conversations = found.map((c) => ({ ...c, title: teamSubject.get(c.id) ?? c.subject }));
  return {
    results: [
      ...posts.map((post) => ({
        kind: "post" as const,
        title: post.title,
        meta: `#${post.number} · ${post.voteCount} ${post.voteCount === 1 ? "vote" : "votes"}`,
        href: `${base}/p/${post.number}`,
      })),
      ...conversations.map((c) => ({ kind: "conversation" as const, title: c.title, meta: `#${c.number} · ${c.status.toLowerCase()}`, href: `${base}/inbox/${c.number}` })),
      ...articles.map((a) => ({ kind: "article" as const, title: a.title, meta: a.publishedAt ? "Published" : "Draft", href: `${base}/help-center/${a.slug}` })),
      // Where it is, so two of the same name (in different places) tell apart.
      ...collections.map((c) => ({
        kind: "collection" as const,
        title: c.name,
        meta: c.parent ? `Collection in ${c.parent.name}` : c.tab ? `Collection in ${c.tab.name}` : "Collection",
        href: `${base}/help-center/collections/${c.slug}`,
      })),
      ...users.map((user) => ({
        kind: "user" as const,
        title: user.name ?? user.email ?? user.id,
        meta: user.email ?? user.id,
        // Their id in the team's app: Users lists whoever has it first.
        href: `${base}/users?${new URLSearchParams({ q: user.id })}`,
      })),
    ],
  };
}
