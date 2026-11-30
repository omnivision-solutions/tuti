import { prisma } from "@tuti/db";
import { z } from "zod";

import { visibleEntry } from "@/lib/reader-groups";

import { canActIn } from "../membership";
import { currentPostViewer, currentReader } from "../portal-access";
import { boardNames } from "../portal-labels";
import { shownBoards, visiblePosts } from "../post-visibility";
import { getSession } from "../session";
import { defineOperation } from "./define";
import { ROADMAP, roadmapColumns } from "./read";

/** A page's own parts, by name, as it shows them: an internal read, in no spec and no MCP tool, so each is the page's type. */
const parts = (keys: string[]) => z.object(Object.fromEntries(keys.map((key) => [key, z.unknown()])));

/**
 * The portal's roadmap, for whoever may read the portal: the posts they may see in its columns (all boards, or `board`'s),
 * each as its card shows it (never anyone's id; its board by its slug alone, named only from the boards they see), the
 * boards they see (their names in the page's language) with how many ideas each has on the roadmap, the changelog entry
 * that shipped each completed one, and whether they may vote and for which they did.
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
  output: parts(["boards", "board", "columns", "counts", "voted", "shipped", "voter", "signedIn"]),
  run: async ({ projectId, pageLanguage }, input) => {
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
      .map(named)
      .map(({ id, slug, name, lang, postButton }) => ({ id, slug, name, lang, postButton }));
    const board = boards.find((one) => one.slug === input.board) ?? null;
    // As voting checks it: someone signed in through another project's single sign-on can't vote here.
    const voter = session && (await canActIn(session.user.id, projectId)) ? session.user.id : null;
    const columns = await roadmapColumns(projectId, viewer, { board: board?.slug });
    const ids = columns.flat().map((post) => post.id);
    const [votes, shipped, perBoard] = await Promise.all([
      voter ? prisma.vote.findMany({ where: { userId: voter, postId: { in: ids } }, select: { postId: true } }) : [],
      // The published changelog entry that shipped each completed one, the latest first (as on the post's page).
      prisma.changelogEntryPost.findMany({
        where: { postId: { in: columns[ROADMAP.length - 1]!.map((post) => post.id) }, entry: { publishedAt: { not: null }, ...visibleEntry(reader) } },
        orderBy: { entry: { publishedAt: "desc" } },
        select: { postId: true, entry: { select: { number: true, title: true } } },
      }),
      // Each board's ideas on the roadmap, for its pill, counted as the cards are picked: a public idea on a board that isn't
      // listed (Team only) is a card under All boards, so it counts there.
      // ponytail: the columns show 50 each; past that a pill counts more than its cards.
      prisma.post.groupBy({
        by: ["boardId"],
        where: { projectId, status: { in: ROADMAP.map((c) => c.status) }, duplicateOfId: null, ...visiblePosts(viewer) },
        _count: true,
      }),
    ]);
    const entries: Record<string, { number: number; title: string }> = {};
    for (const { postId, entry } of shipped) {
      entries[postId] ??= entry;
    }
    const listed = new Set(boards.map((one) => one.id));
    return {
      boards,
      board,
      // Each card as it shows it: never its author's id; its board by its slug (a Team only one isn't among the boards, so it goes unnamed).
      columns: columns.map((posts) =>
        posts.map((post) => ({
          id: post.id,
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
      // All boards' count, and each listed board's: never a Team only board's (not even its id).
      counts: {
        all: perBoard.reduce((sum, row) => sum + row._count, 0),
        boards: Object.fromEntries(perBoard.filter((row) => listed.has(row.boardId)).map((row) => [row.boardId, row._count])),
      },
      voted: votes.map((vote) => vote.postId),
      shipped: entries,
      voter: !!voter,
      signedIn: !!session,
    };
  },
});
