import { prisma } from "@tuti/db";
import { postAudience } from "@tuti/jobs";
import { mediaStorage } from "@tuti/shared/storage";
import { z } from "zod";

import { displayDoc } from "@/lib/display-doc";
import { visibleEntry } from "@/lib/reader-groups";
import { changelogKey, postPath } from "@/lib/post-urls";

import { portalAddress } from "../custom-domains";
import { mediaUrls } from "../media-urls";
import { guestKnown, guestsOn } from "../guests";
import { canActIn } from "../membership";
import { currentPostViewer, currentReader } from "../portal-access";
import { firstBoardPath } from "../portal-home";
import { boardNames } from "../portal-labels";
import { postsLike } from "../post-lists";
import { canSeePost } from "../post-visibility";
import { getSession } from "../session";
import { changelogOn } from "./changelog-seen";
import { defineOperation } from "./define";
import { date, person, POST_STATUSES, POST_VISIBILITIES } from "./portal-feedback";

/** The editor's JSON document (a post's, a comment's): its shape is the editor's (@tuti/content). */
const doc = z.record(z.string(), z.unknown()).nullable();
/** Signed links to the pictures and files in a document, by their keys; none where uploads aren't set up. */
const mediaUrlsOut = z.record(z.string(), z.string()).nullable();

/**
 * A post's page on the portal, for whoever may read the portal: the post (its board's name in the page's language), its
 * comments (each saying whether it's the team's, never anyone's id), its status history, a few voters' faces, similar
 * ideas, the changelog entry that shipped it, and where the reader stands (voted, subscribed, following, whether its
 * shipped email would reach them). A post they may not see, or one merged into a post they may not see, is none
 * (`post` null); one merged into another, where that one is (`merged`).
 */
export const getPortalPost = defineOperation({
  name: "feedback.portalPost",
  title: "Read a post's page",
  summary: "A post on the portal with its comments, voters and similar ideas, as the reader sees it, for its page.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({ number: z.number().int().min(1).max(2_147_483_647) }),
  output: z.object({
    post: z
      .object({
        id: z.string(),
        number: z.number(),
        title: z.string(),
        body: z.string(),
        content: doc,
        status: z.enum(POST_STATUSES),
        visibility: z.enum(POST_VISIBILITIES),
        sample: z.boolean(),
        voteCount: z.number(),
        eta: date.nullable(),
        createdAt: date,
        updatedAt: date,
        board: z.object({ slug: z.string(), off: z.boolean(), name: z.string().nullable(), lang: z.string().optional() }),
        author: person,
      })
      .nullable(),
    merged: z.string().nullable(),
    comments: z.array(
      z.object({
        id: z.string(),
        body: z.string(),
        content: doc,
        createdAt: date,
        asReader: z.boolean(),
        parentId: z.string().nullable(),
        author: person,
        team: z.boolean(),
        likes: z.number(),
        liked: z.boolean(),
        /** The one the team pinned (posts.pinComment): first in the list. */
        pinned: z.boolean(),
        /** Held for the team's approval: only its author and the team see it. */
        held: z.boolean(),
      }),
    ),
    events: z.array(z.object({ id: z.string(), from: z.enum(POST_STATUSES), to: z.enum(POST_STATUSES), createdAt: date })),
    voters: z.array(person),
    similar: z.array(z.object({ number: z.number(), title: z.string(), status: z.enum(POST_STATUSES), voteCount: z.number(), visibility: z.enum(POST_VISIBILITIES), boardSlug: z.string() })),
    // Its entry by its slug (changelogKey), never its number.
    shippedIn: z.object({ slug: z.string(), title: z.string() }).nullable(),
    you: person.nullable(),
    voter: z.boolean(),
    standing: z.object({ voted: z.boolean(), subscribed: z.boolean(), subscribable: z.boolean(), hears: z.boolean(), following: z.boolean() }).nullable(),
    teamBoard: z.object({ firstBoard: z.string().nullable() }).nullable(),
    address: z.string(),
    uploads: z.boolean(),
    /** Signed out where the project takes guests (server/guests.ts): they may vote and comment as one. */
    guests: z.boolean(),
    /** They've been a guest here already: their name and email aren't asked for again. */
    guest: z.boolean(),
    media: z.object({ post: mediaUrlsOut, comments: mediaUrlsOut }).nullable(),
    /** Whoever's reading is signed in: the portal's user, or the widget's person by the panel's reader cookie (the team too). */
    signedIn: z.boolean().optional(),
  }),
  run: async (context, { number }) => {
    const { projectId, pageLanguage } = context;
    const [session, viewer] = await Promise.all([getSession(), currentPostViewer(projectId)]);
    // Signed out, the guest they've been here (their votes and likes); nobody: none.
    const me = session?.user.id ?? viewer.userId ?? "";
    const [post, reader] = await Promise.all([
      prisma.post.findFirst({
        where: { number, projectId },
        include: {
          board: { select: { slug: true, name: true, description: true, translations: true, postVisibility: true, off: true } },
          author: { select: { id: true, name: true, image: true } },
          votes: { where: { userId: me }, select: { userId: true } },
          subscriptions: { where: { userId: me }, select: { userId: true } },
          // Told it shipped already (a completion before it was reopened): never emailed about it again.
          shippedEmails: { where: { userId: me, sentAt: { not: null } }, select: { userId: true } },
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
              // The post said again: without it, Prisma counts every project's likes first.
              _count: { select: { likes: { where: { comment: { post: { projectId, number } } } } } },
              likes: { where: { userId: me }, select: { userId: true } },
            },
          },
          // Its status history: from what to what, and when; not who changed it or how many were emailed.
          events: { orderBy: { createdAt: "asc" }, select: { id: true, from: true, to: true, createdAt: true } },
          project: { select: { slug: true, language: true, portalAccess: true, plan: true, team: { select: { userId: true } } } },
          duplicateOf: { select: { number: true, title: true, visibility: true, authorId: true, heldAt: true, board: { select: { slug: true, off: true } } } },
        },
      }),
      currentReader(projectId),
    ]);
    const none = { post: null, merged: null, comments: [], events: [], voters: [], similar: [], shippedIn: null, you: null, voter: false, standing: null, teamBoard: null, address: "", uploads: false, guests: false, guest: false, media: null };
    // A post they may not see (post-visibility.ts), with its comments and votes, is as good as missing; so is one merged into
    // a post they may not see. Merged into another: that's where its votes and comments are now.
    const signedIn = reader === null || reader.signedIn;
    if (!post || !canSeePost(viewer, post) || (post.duplicateOf && !canSeePost(viewer, post.duplicateOf))) {
      return { ...none, signedIn };
    }
    if (post.duplicateOf) {
      return { ...none, merged: postPath(post.duplicateOf), signedIn };
    }
    // Held comments (heldAt): their author's and the team's only.
    const comments = post.comments.filter((comment) => viewer.team || !comment.heldAt || comment.author.id === viewer.userId);
    // As voting checks it: someone signed in through another project's single sign-on can't vote here.
    const voter = session && (await canActIn(session.user.id, projectId)) ? session.user.id : null;
    // Not by their guest key: a first visit's page has none yet (proxy.ts sets the cookie as it answers), their first vote has.
    const guests = !session && context.actor.kind === "visitor" && (await guestsOn(projectId));
    // Subscribe, while it may still ship, for people its shipped email can reach (postShipped's postAudience) and hasn't
    // already (it never emails anyone twice about a post); never on a sample post (it emails nobody).
    const subscribable = !post.sample && post.status !== "COMPLETED" && post.status !== "CLOSED" && post.shippedEmails.length === 0;
    const team = new Set(post.project.team.map((member) => member.userId));
    const [voters, similar, hears, entry, address, firstBoard, media] = await Promise.all([
      // A few of its voters' faces, the latest first: no names or ids (a vote isn't signed), their initial only.
      prisma.vote.findMany({ where: { postId: post.id }, orderBy: { createdAt: "desc" }, take: 5, select: { user: { select: { name: true, image: true } } } }),
      postsLike(projectId, post, viewer, { open: true }),
      voter && subscribable ? postAudience(projectId, post.project, post, [voter]) : [],
      // The published changelog entry that shipped it, if any, of those the reader may read.
      prisma.changelogEntryPost.findFirst({
        where: { postId: post.id, entry: { publishedAt: { not: null }, ...visibleEntry(reader), project: changelogOn } },
        orderBy: { entry: { publishedAt: "desc" } },
        select: { entry: { select: { number: true, slug: true, title: true } } },
      }),
      portalAddress(post.project.slug),
      // A public post on a Team only board, read by someone not on the team: the board stays unnamed, and the way back is the portal's feedback.
      post.board.postVisibility === "TEAM" && !viewer.team ? firstBoardPath(post.project.slug) : null,
      Promise.all([mediaUrls(displayDoc(post)), mediaUrls(...comments.map(displayDoc))]),
    ]);
    // Its board as the page shows it: its name in the page's language, never its translations; a Team only board, read by
    // someone not on the team, unnamed (its slug is in the post's address already).
    const teamOnly = post.board.postVisibility === "TEAM" && !viewer.team;
    const named = (await boardNames({ language: pageLanguage ?? post.project.language, defaultLanguage: post.project.language }))(post.board);
    const board = { slug: post.board.slug, off: post.board.off, name: teamOnly ? null : named.name, lang: teamOnly ? undefined : named.lang };
    const { votes, subscriptions, events, author } = post;
    return {
      ...none,
      // Only what the page shows: never who wrote it (their id) or who on the team owns it.
      post: {
        id: post.id,
        number: post.number,
        title: post.title,
        body: post.body,
        content: post.content,
        status: post.status,
        visibility: post.visibility,
        sample: post.sample,
        voteCount: post.voteCount,
        eta: post.eta,
        createdAt: post.createdAt,
        updatedAt: post.updatedAt,
        board,
        author: { name: author.name, image: author.image },
      },
      // The pinned one first (its replies stay in their order: the page puts them under it).
      comments: comments
        .map(({ _count, likes, author: by, heldAt, ...comment }) => ({
          ...comment,
          author: { name: by.name, image: by.image },
          team: team.has(by.id),
          likes: _count.likes,
          liked: likes.length > 0,
          // A held comment is never shown pinned.
          pinned: comment.id === post.pinnedCommentId && !heldAt,
          held: !!heldAt,
        }))
        .sort((a, b) => Number(b.pinned) - Number(a.pinned)),
      events,
      voters: voters.map(({ user }) => ({ name: user.name.slice(0, 1), image: user.image })),
      // As the page lists them: no author's id, nor its own.
      similar: similar.map(({ number: shownNumber, title, status, voteCount, visibility, boardSlug }) => ({ number: shownNumber, title, status, voteCount, visibility, boardSlug })),
      shippedIn: entry ? { slug: changelogKey(entry.entry), title: entry.entry.title } : null,
      you: session ? { name: session.user.name, image: session.user.image ?? null } : null,
      voter: !!voter,
      standing: {
        voted: votes.length > 0,
        subscribed: subscriptions.length > 0,
        subscribable,
        hears: hears.length > 0,
        // Its shipped email goes to them anyway: they posted, voted or commented.
        following: votes.length > 0 || author.id === me || comments.some((comment) => comment.author.id === me),
      },
      teamBoard: post.board.postVisibility === "TEAM" && !viewer.team ? { firstBoard } : null,
      address: `${address}${postPath(post)}`,
      // Images only once signed in or as a guest: uploads are someone's.
      uploads: (!!session || guests) && !!mediaStorage(),
      guests,
      guest: guests && (await guestKnown(context)),
      media: { post: media[0], comments: media[1] },
      signedIn,
    };
  },
});
