import { type PostStatus, type PostVisibility, Prisma, prisma } from "@tuti/db";
import { historySince, seenAs, visibleConversations } from "@tuti/jobs";
import { z } from "zod";

import { CONVERSATIONS_SHOWN } from "@/components/post-sidebar";
import { postPath } from "@/lib/post-urls";

import { displayDoc } from "../content";
import { portalAddress } from "../custom-domains";
import { mediaUrls } from "../media-urls";
import { howShipped, likeFirst, MAX_LISTED, postAskers, postNeighbours, postsLike, postVoters, votersToEmail, voterTotals } from "../post-lists";
import { TEAM_VIEWER } from "../post-visibility";
import { emailedOnMove } from "./code-changes";
import { conversationPerson } from "./conversations";
import { defineOperation, OperationError } from "./define";
import { postTags } from "./read";
import { companyMembers } from "./users";

/** A post's page for the team (`posts.team`) and Feedback's pane beside the list (`posts.pane`): what each reads; and who a move emails (`posts.moveEmails`). */

const STATUSES = ["OPEN", "UNDER_REVIEW", "PLANNED", "IN_PROGRESS", "COMPLETED", "CLOSED"] as const satisfies readonly PostStatus[];
const VISIBILITIES = ["PUBLIC", "PRIVATE", "TEAM"] as const satisfies readonly PostVisibility[];
const status = z.enum(STATUSES);
const visibility = z.enum(VISIBILITIES);
/** A date, as JSON has it (the page in process gets the Date). */
const date = z.string();
/** A rich-text document (Doc), and the media URLs for documents (MediaUrls): as they are, for RichText. */
const doc = z.unknown();
const media = z.unknown();
const person = z.object({ id: z.string(), name: z.string(), image: z.string().nullable() });
const number = z.number().int().min(1).max(2_147_483_647);
const board = z.object({ slug: z.string(), name: z.string() });
const teammate = z.object({ userId: z.string(), name: z.string(), email: z.string() });
const tag = z.object({ id: z.string(), name: z.string() });
const voters = z.array(z.object({ userId: z.string(), name: z.string(), image: z.string().nullable(), company: z.string().nullable(), value: z.number().nullable() }));
/** A post as merging names it: who sees it (seenAs) and its author, for what merging would show to whom. */
const postRef = z.object({ id: z.string(), number: z.number(), title: z.string(), voteCount: z.number(), sample: z.boolean(), visibility, authorId: z.string() });

/** The project's boards and team, and the post's voters, totals and moves: what both views show beside the post. */
async function around(projectId: string, post: { id: string; status: PostStatus }, askingProperty: string | null) {
  const [boards, team, totals, postVoterRows, emails] = await Promise.all([
    prisma.board.findMany({ where: { projectId }, orderBy: { createdAt: "asc" }, select: { slug: true, name: true } }),
    prisma.teamMember.findMany({ where: { projectId }, orderBy: { createdAt: "asc" }, select: { userId: true, user: { select: { name: true, email: true } } } }),
    voterTotals(projectId, askingProperty, [post.id]),
    postVoters(projectId, askingProperty, post.id),
    emailedOnMove(projectId, [post]),
  ]);
  return {
    boards,
    team: team.map(({ userId, user }) => ({ userId, name: user.name, email: user.email })),
    total: totals.get(post.id) ?? null,
    voters: postVoterRows,
    emails: emails.get(post.id) ?? {},
  };
}

const project = (projectId: string) =>
  prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, askingProperty: true, propertyFormats: true, textCompaniesMovedAt: true } });

/** How many of a post's voters' companies its page lists; past them, "N more". */
export const COMPANIES_SHOWN = 5;

/**
 * A post's voters by company: the companies its voters are at (companyMembers, as companies.list has them, of its
 * voters only), each with how many of its voters are there (as Who's asking counts them: postAskers) and their total of
 * `property`; the first COMPANIES_SHOWN, the most voters first, and how many there are.
 */
async function voterCompanies(projectId: string, property: string | null, moved: boolean, postId: string) {
  const total = property
    ? Prisma.sql`sum(CASE WHEN jsonb_typeof(a.attributes -> ${property}::text) = 'number' THEN (a.attributes ->> ${property}::text)::numeric END)::text`
    : Prisma.sql`NULL::text`;
  // The total as text, as voterTotals has it.
  const rows = await prisma.$queryRaw<{ name: string; voters: number; total: string | null; count: number }[]>`
    WITH a AS (${postAskers(projectId, [postId])})
    SELECT m.name, count(*)::int AS voters, ${total} AS total, (count(*) OVER ())::int AS count
    FROM a JOIN (${companyMembers(projectId, moved, Prisma.sql`SELECT identity FROM a`)}) m ON m.identity = a.identity
    GROUP BY m.name ORDER BY voters DESC, m.name LIMIT ${COMPANIES_SHOWN}`;
  return { count: rows[0]?.count ?? 0, top: rows.map(({ name, voters, total }) => ({ name, voters, total: total === null ? null : Number(total) })) };
}

/**
 * How many people moving each of these posts to each status emails now, with the status it has: read as a status menu of
 * Feedback's list or the roadmap opens, or a card is dragged, not with their pages (counting every listed post's voters
 * was most of the time they took). A number that isn't a post of the project's is left out.
 */
export const getMoveEmails = defineOperation({
  name: "posts.moveEmails",
  title: "Count who a move emails",
  summary: "How many people moving each post to each status would email, for the question asked before such a move.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  // As many as Feedback's list has rows to pick. ponytail: a query's input is in its address, about 8 KB for all of them,
  // picked one by one; split the read if a proxy that takes less ever refuses it.
  input: z.object({ numbers: z.array(number).min(1).max(MAX_LISTED) }),
  output: z.object({ posts: z.array(z.object({ number: z.number(), status, emails: z.partialRecord(status, z.number()) })) }),
  run: async ({ projectId }, input) => {
    const posts = await prisma.post.findMany({ where: { projectId, number: { in: input.numbers } }, select: { id: true, number: true, status: true } });
    const emails = await emailedOnMove(projectId, posts);
    return { posts: posts.map((post) => ({ number: post.number, status: post.status, emails: emails.get(post.id)! })) };
  },
});

/**
 * Feedback's pane: the post a row opened, beside the list, to triage it there (its text, its properties, its voters and a
 * reply). No post by that number: none (the pane says so), not an error.
 */
export const getPostPane = defineOperation({
  name: "posts.pane",
  title: "Read a post beside the list",
  summary: "A post as Feedback's pane shows it: its text, its properties, its voters and whom a reply emails; null when there's no such post.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({ number }),
  output: z.object({
    askingProperty: z.string().nullable(),
    propertyFormats: z.unknown(),
    post: z
      .object({
        id: z.string(),
        number: z.number(),
        title: z.string(),
        status,
        sample: z.boolean(),
        voteCount: z.number(),
        createdAt: date,
        eta: date.nullable(),
        merged: z.boolean(),
        board,
        author: z.object({ name: z.string() }),
        ownerId: z.string().nullable(),
        /** Its tags, by name. */
        tags: z.array(tag),
        doc,
        media,
      })
      .nullable(),
    boards: z.array(board),
    team: z.array(teammate),
    total: z.number().nullable(),
    voters,
    emails: z.partialRecord(status, z.number()),
    toEmail: z.union([z.number(), z.literal("paused")]),
  }),
  run: async ({ projectId }, input) => {
    const [{ askingProperty, propertyFormats }, post] = await Promise.all([
      project(projectId),
      prisma.post.findUnique({
        where: { projectId_number: { projectId, number: input.number } },
        include: { board: { select: { slug: true, name: true } }, author: { select: { name: true } }, owner: { select: { id: true } } },
      }),
    ]);
    if (!post) {
      const [boards, team] = await Promise.all([
        prisma.board.findMany({ where: { projectId }, orderBy: { createdAt: "asc" }, select: { slug: true, name: true } }),
        prisma.teamMember.findMany({ where: { projectId }, orderBy: { createdAt: "asc" }, select: { userId: true, user: { select: { name: true, email: true } } } }),
      ]);
      return { askingProperty, propertyFormats, post: null, boards, team: team.map(({ userId, user }) => ({ userId, name: user.name, email: user.email })), total: null, voters: [], emails: {}, toEmail: 0 as const };
    }
    const shown = displayDoc(post);
    const [beside, toEmail, postMedia, tags] = await Promise.all([around(projectId, post, askingProperty), votersToEmail(projectId, post.id), mediaUrls(shown), postTags(post.id)]);
    return {
      askingProperty,
      propertyFormats,
      post: {
        id: post.id,
        number: post.number,
        title: post.title,
        status: post.status,
        sample: post.sample,
        voteCount: post.voteCount,
        createdAt: post.createdAt,
        eta: post.eta,
        merged: post.duplicateOfId !== null,
        board: post.board,
        author: post.author,
        ownerId: post.owner?.id ?? null,
        tags,
        doc: shown,
        media: postMedia,
      },
      ...beside,
      toEmail,
    };
  },
});

/**
 * A post's page for the team: its text, properties, activity, comments and internal notes, voters, linked conversations,
 * links, what shipped it, posts like it and those it may be merged into, the duplicates suggested for it, and the posts
 * before and after it.
 */
export const getTeamPost = defineOperation({
  name: "posts.team",
  title: "Read a post's page",
  summary: "A post as the team's page shows it, with its properties, activity, comments, notes, voters and the posts around it.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({ number }),
  output: z.object({
    askingProperty: z.string().nullable(),
    propertyFormats: z.unknown(),
    /** The post on the portal. */
    portal: z.string(),
    post: z.object({
      id: z.string(),
      number: z.number(),
      title: z.string(),
      status,
      sample: z.boolean(),
      /** As set; `seen`: who sees it now (Team only on a board turned off). */
      visibility,
      seen: visibility,
      voteCount: z.number(),
      authorId: z.string(),
      createdAt: date,
      eta: date.nullable(),
      board: z.object({ slug: z.string(), off: z.boolean() }),
      author: z.object({ name: z.string() }),
      ownerId: z.string().nullable(),
      /** Its tags, by name. */
      tags: z.array(tag),
      duplicateOf: z.object({ number: z.number(), title: z.string() }).nullable(),
      duplicates: z.array(z.object({ number: z.number(), title: z.string() })),
      links: z.array(
        z.object({
          id: z.string(),
          kind: z.enum(["PULL_REQUEST", "ISSUE", "RELEASE"]),
          repo: z.string(),
          number: z.number().nullable(),
          tag: z.string().nullable(),
          url: z.string(),
          title: z.string().nullable(),
          codeChangeId: z.string().nullable(),
        }),
      ),
      conversationCount: z.number(),
      conversations: z.array(z.object({ number: z.number(), subject: z.string(), status: z.enum(["OPEN", "WAITING", "CLOSED"]), person: z.string() })),
      events: z.array(z.object({ id: z.string(), from: status, to: status, emailed: z.number(), createdAt: date, by: z.string().nullable() })),
      comments: z.array(
        z.object({
          id: z.string(),
          body: z.string(),
          content: doc,
          createdAt: date,
          asReader: z.boolean(),
          parentId: z.string().nullable(),
          author: person,
          likes: z.number(),
          liked: z.boolean(),
          /** The one the team pinned (posts.pinComment). */
          pinned: z.boolean(),
          /** Held for approval (comments.approve, comments.reject). */
          held: z.boolean(),
        }),
      ),
      notes: z.array(z.object({ id: z.string(), body: z.string(), content: doc, createdAt: date, author: person })),
      doc,
    }),
    /** For the post's text, and for its comments and notes. */
    media: z.object({ post: media, comments: media }),
    boards: z.array(board),
    team: z.array(teammate),
    /** The project's tags, by name, for its picker. */
    tags: z.array(tag),
    total: z.number().nullable(),
    voters,
    emails: z.partialRecord(status, z.number()),
    toEmail: z.union([z.number(), z.literal("paused")]),
    shipped: z.object({
      change: z.object({ id: z.string(), repo: z.string(), number: z.number() }).nullable(),
      entries: z.array(z.object({ number: z.number(), title: z.string(), publishedAt: date.nullable() })),
    }),
    like: z.array(z.object({ id: z.string(), number: z.number(), title: z.string(), voteCount: z.number(), status, sample: z.boolean(), boardSlug: z.string(), visibility, authorId: z.string() })),
    neighbours: z.object({ newer: z.number().nullable(), older: z.number().nullable() }),
    /** What it may be merged into (not once it's merged), and the duplicates suggested for it. */
    candidates: z.array(postRef),
    suggestions: z.array(z.object({ id: z.string(), similarity: z.number(), duplicate: postRef, original: postRef })),
    /** The companies its voters are at: how many, and the first few, the most voters first, with their total of `askingProperty` (null without one). */
    companies: z.object({ count: z.number(), top: z.array(z.object({ name: z.string(), voters: z.number(), total: z.number().nullable() })) }),
  }),
  run: async ({ actor, projectId }, input) => {
    const [{ slug, askingProperty, propertyFormats, textCompaniesMovedAt }, history] = await Promise.all([project(projectId), historySince(projectId)]);
    const linked = { spam: false, AND: [visibleConversations(history)] };
    const userId = actor.kind === "user" ? actor.userId : null;
    const post = await prisma.post.findUnique({
      where: { projectId_number: { projectId, number: input.number } },
      include: {
        board: { select: { slug: true, off: true } },
        author: { select: { name: true } },
        owner: { select: { id: true } },
        duplicateOf: { select: { number: true, title: true } },
        duplicates: { orderBy: { createdAt: "asc" }, select: { number: true, title: true } },
        links: { orderBy: { createdAt: "asc" }, select: { id: true, kind: true, repo: true, number: true, tag: true, url: true, title: true, codeChangeId: true } },
        // The latest linked, and how many there are (not those past the plan's history). The post said again in each count:
        // without it, Prisma counts every project's rows first.
        _count: { select: { conversations: { where: { conversation: linked, post: { projectId, number: input.number } } } } },
        conversations: {
          where: { conversation: linked },
          orderBy: { createdAt: "desc" },
          take: CONVERSATIONS_SHOWN,
          select: {
            conversation: {
              select: {
                number: true,
                subject: true,
                status: true,
                email: true,
                name: true,
                emailVerified: true,
                user: { select: { name: true, email: true, deletedAt: true, ssoIdentity: { select: { externalId: true, email: true } } } },
              },
            },
          },
        },
        events: { orderBy: { createdAt: "asc" }, select: { id: true, from: true, to: true, emailed: true, createdAt: true, actor: { select: { name: true } } } },
        comments: {
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            id: true,
            body: true,
            content: true,
            createdAt: true,
            asReader: true,
            parentId: true,
            heldAt: true,
            author: { select: { id: true, name: true, image: true } },
            _count: { select: { likes: { where: { comment: { post: { projectId, number: input.number } } } } } },
            likes: { where: { userId: userId ?? "" }, select: { userId: true } },
          },
        },
        notes: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, body: true, content: true, createdAt: true, author: { select: { id: true, name: true, image: true } } } },
      },
    });
    if (!post) {
      throw new OperationError(404, "not_found", `There's no post #${input.number}`);
    }
    const merged = post.duplicateOf !== null;
    const postRefSelect = { id: true, number: true, title: true, voteCount: true, sample: true, visibility: true, authorId: true, board: { select: { off: true } } } as const;
    // Who sees each, as merging warns of it: a post on a board turned off is the team's only (seenAs).
    const seen = ({ board: _, ...row }: { id: string; number: number; title: string; voteCount: number; sample: boolean; visibility: PostVisibility; authorId: string; board: { off: boolean } }) => ({
      ...row,
      visibility: seenAs({ visibility: row.visibility, board: _ }),
    });
    const shown = displayDoc(post);
    const [beside, shipped, like, neighbours, toEmail, portal, postMedia, commentMedia, candidates, suggestions, tags, projectTags, companies] = await Promise.all([
      around(projectId, post, askingProperty),
      howShipped(post.id),
      merged ? [] : postsLike(projectId, post, TEAM_VIEWER),
      postNeighbours(projectId, post.number),
      // Only for the reply form, which a merged post doesn't have.
      merged ? 0 : votersToEmail(projectId, post.id),
      portalAddress(slug),
      mediaUrls(shown),
      mediaUrls(...post.comments.map(displayDoc), ...post.notes.map(displayDoc)),
      merged
        ? []
        : prisma.post.findMany({
            // Sample posts merge with sample ones only, the team's with theirs (mergePosts refuses the rest).
            where: { projectId, duplicateOfId: null, id: { not: post.id }, sample: post.sample },
            orderBy: [{ voteCount: "desc" }, { createdAt: "desc" }],
            take: 500,
            select: postRefSelect,
          }),
      merged
        ? []
        : prisma.duplicateSuggestion.findMany({
            where: {
              projectId,
              status: "PENDING",
              OR: [
                { postId: post.id, original: { duplicateOfId: null } },
                { originalId: post.id, post: { duplicateOfId: null } },
              ],
            },
            orderBy: { similarity: "desc" },
            select: { id: true, similarity: true, post: { select: postRefSelect }, original: { select: postRefSelect } },
          }),
      postTags(post.id),
      prisma.postTag.findMany({ where: { projectId }, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true } }),
      voterCompanies(projectId, askingProperty, textCompaniesMovedAt !== null, post.id),
    ]);
    return {
      askingProperty,
      propertyFormats,
      portal: `${portal}${postPath(post)}`,
      post: {
        id: post.id,
        number: post.number,
        title: post.title,
        status: post.status,
        sample: post.sample,
        visibility: post.visibility,
        seen: seenAs(post),
        voteCount: post.voteCount,
        authorId: post.authorId,
        createdAt: post.createdAt,
        eta: post.eta,
        board: post.board,
        author: post.author,
        ownerId: post.owner?.id ?? null,
        tags,
        duplicateOf: post.duplicateOf,
        duplicates: post.duplicates,
        links: post.links,
        conversationCount: post._count.conversations,
        conversations: post.conversations.map(({ conversation }) => {
          const who = conversationPerson(conversation);
          return { number: conversation.number, subject: conversation.subject, status: conversation.status, person: who.name ?? who.email ?? "Unknown" };
        }),
        events: post.events.map(({ actor: by, ...event }) => ({ ...event, by: by?.name ?? null })),
        // A held comment is never shown pinned: readers don't see it. `held`: awaiting approval (Approve and Reject on it).
        comments: post.comments.map(({ _count, likes, heldAt, ...comment }) => ({ ...comment, held: heldAt !== null, likes: _count.likes, liked: likes.length > 0, pinned: comment.id === post.pinnedCommentId && !heldAt })),
        notes: post.notes,
        doc: shown,
      },
      media: { post: postMedia, comments: commentMedia },
      ...beside,
      tags: projectTags,
      toEmail,
      shipped,
      like,
      neighbours,
      // Those like it first: the one it duplicates is likely among them.
      candidates: likeFirst(
        like.map(({ id, number, title, voteCount, sample, visibility, authorId }) => ({ id, number, title, voteCount, sample, visibility, authorId })),
        candidates.map(seen),
      ),
      suggestions: suggestions.map(({ post: duplicate, original, ...suggestion }) => ({ ...suggestion, duplicate: seen(duplicate), original: seen(original) })),
      companies,
    };
  },
});
