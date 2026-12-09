import { prisma } from "@tuti/db";
import { z } from "zod";

import { changelogKey } from "@/lib/post-urls";
import { visibleEntry } from "@/lib/reader-groups";

import { existingGuest, guestsOn } from "../guests";
import { canActIn } from "../membership";
import { currentPostViewer, currentReader } from "../portal-access";
import { boardNames } from "../portal-labels";
import { PUBLISHED, shownBoards, visiblePosts } from "../post-visibility";
import { getSession } from "../session";
import { changelogOn } from "./changelog-seen";
import { defineOperation } from "./define";
import { date, person, portalBoard, POST_STATUSES, POST_VISIBILITIES } from "./portal-feedback";
import { ROADMAP, roadmapColumns } from "./read";

/**
 * The portal's roadmap, for whoever may read the portal: the posts they may see in its columns (all boards, or `board`'s),
 * each as its card shows it (never an id, its own or anyone's; its board by its slug alone, named only from the boards
 * they see), the boards they see (their names in the page's language) with how many ideas each has on the roadmap (by
 * their slugs), the changelog entry that shipped each completed one and the ideas they voted for (by their numbers), and
 * whether they may vote (or, signed out where the project takes guests, vote as one).
 */
export const getPortalRoadmap = defineOperation({
  name: "roadmap.portal",
  title: "Read the portal's roadmap",
  summary: "The posts on the portal's roadmap the reader may see, by status, with the boards they see and how many ideas each has.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({ board: z.string().max(200).optional() }),
  output: z.object({
    boards: z.array(portalBoard),
    board: portalBoard.nullable(),
    columns: z.array(
      z.array(
        z.object({
          number: z.number(),
          title: z.string(),
          body: z.string(),
          status: z.enum(POST_STATUSES),
          visibility: z.enum(POST_VISIBILITIES),
          voteCount: z.number(),
          commentCount: z.number(),
          eta: date.nullable(),
          board: z.object({ slug: z.string() }),
          author: person,
        }),
      ),
    ),
    counts: z.object({ all: z.number(), boards: z.record(z.string(), z.number()) }),
    voted: z.array(z.number()),
    // Its entry by its slug (changelogKey), never its number.
    shipped: z.record(z.string(), z.object({ slug: z.string(), title: z.string() })),
    voter: z.boolean(),
    signedIn: z.boolean(),
    /** Signed out where the project takes guests (server/guests.ts): they may vote as one. */
    guests: z.boolean(),
    /** They've been a guest here already: their name and email aren't asked for again. */
    guest: z.boolean(),
  }),
  run: async (context, input) => {
    const { projectId, pageLanguage, actor } = context;
    const [viewer, reader, session, project] = await Promise.all([
      currentPostViewer(projectId),
      currentReader(projectId),
      getSession(),
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { language: true } }),
    ]);
    // The boards they may see (post-visibility.ts), their names in the page's language where they're translated (L14).
    const named = await boardNames({ language: pageLanguage ?? project.language, defaultLanguage: project.language });
    const boards = (
      await prisma.board.findMany({
        where: { projectId, ...shownBoards(viewer) },
        orderBy: { createdAt: "asc" },
        select: { id: true, slug: true, name: true, description: true, translations: true, postButton: true },
      })
    )
      .map(named);
    const shown = boards.map(({ slug, name, lang, postButton }) => ({ slug, name, lang, postButton }));
    const board = shown.find((one) => one.slug === input.board) ?? null;
    // As voting checks it: someone signed in through another project's single sign-on can't vote here.
    const voter = session && (await canActIn(session.user.id, projectId)) ? session.user.id : null;
    // Signed out where guests may vote: the guest they've been here, if any (as Feedback's pages find them).
    const guests = !session && actor.kind === "visitor" && (await guestsOn(projectId));
    const guest = guests ? await existingGuest(context) : null;
    const votedAs = voter ?? guest;
    const columns = await roadmapColumns(projectId, viewer, { board: board?.slug });
    const ids = columns.flat().map((post) => post.id);
    const [votes, shipped, perBoard] = await Promise.all([
      votedAs ? prisma.vote.findMany({ where: { userId: votedAs, postId: { in: ids } }, select: { postId: true } }) : [],
      // The published changelog entry that shipped each completed one, the latest first (as on the post's page).
      prisma.changelogEntryPost.findMany({
        where: { postId: { in: columns[ROADMAP.length - 1]!.map((post) => post.id) }, entry: { publishedAt: { not: null }, ...visibleEntry(reader), project: changelogOn } },
        orderBy: { entry: { publishedAt: "desc" } },
        select: { postId: true, entry: { select: { number: true, slug: true, title: true } } },
      }),
      // Each board's ideas on the roadmap, for its pill, counted as the cards are picked: a public idea on a board that isn't
      // listed (Team only) is a card under All boards, so it counts there.
      // ponytail: the columns show 50 each; past that a pill counts more than its cards.
      prisma.post.groupBy({
        by: ["boardId"],
        where: { projectId, status: { in: ROADMAP.map((c) => c.status) }, duplicateOfId: null, ...PUBLISHED, ...visiblePosts(viewer) },
        _count: true,
      }),
    ]);
    // By the posts' numbers and the boards' slugs, as the page finds them: no ids.
    const numbers = new Map(columns.flat().map((post) => [post.id, post.number]));
    const entries: Record<string, { slug: string; title: string }> = {};
    for (const { postId, entry } of shipped) {
      entries[numbers.get(postId)!] ??= { slug: changelogKey(entry), title: entry.title };
    }
    const slugs = new Map(boards.map((one) => [one.id, one.slug]));
    return {
      boards: shown,
      board,
      // Each card as it shows it: never its author's id; its board by its slug (a Team only one isn't among the boards, so it goes unnamed).
      columns: columns.map((posts) =>
        posts.map((post) => ({
          number: post.number,
          title: post.title,
          body: post.body,
          status: post.status,
          visibility: post.visibility,
          voteCount: post.voteCount,
          commentCount: post.commentCount,
          eta: post.eta,
          board: { slug: post.board.slug },
          author: { name: post.author.name, image: post.author.image },
        })),
      ),
      // All boards' count, and each listed board's: never a Team only board's (not even its slug).
      counts: {
        all: perBoard.reduce((sum, row) => sum + row._count, 0),
        boards: Object.fromEntries(perBoard.filter((row) => slugs.has(row.boardId)).map((row) => [slugs.get(row.boardId)!, row._count])),
      },
      voted: votes.map((vote) => numbers.get(vote.postId)!),
      shipped: entries,
      voter: !!voter,
      signedIn: !!session,
      guests,
      guest: !!guest,
    };
  },
});
