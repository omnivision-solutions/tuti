import { type PostStatus, type Prisma, prisma } from "@tuti/db";
import { COMMENT_BATCH_MINUTES, EMAILED_AS_SQL, postGeneration, postStatusChanged, queueSlackStatus } from "@tuti/jobs";
import { z } from "zod";

import { fromApiVisibility, VISIBILITIES } from "../post-visibility";
import { lockSampleContent } from "../sample-content";
import { displayDoc } from "../content";
import { emitEvent } from "../events";
import { onTeam } from "../session";
import { noSuchComment, orNoSuchComment, postPublished } from "./create";
import { actingUserId, defineOperation, OperationError } from "./define";
import { findPost, fromApiStatus, postNumber, postShape, postSummarySelect, projectPortal, STATUSES, summary } from "./read";

/** Team actions on posts: status, board and merging duplicates. */

export const updatePost = defineOperation({
  name: "posts.update",
  title: "Update a post",
  summary:
    "Change a post's status, board, who sees it, who looks after it or when it's expected; send at least one. A new status goes on the post's activity and to webhooks, and may email its voters",
  method: "PATCH",
  path: "/posts/{number}",
  scope: "write",
  access: "team",
  errors: [409],
  input: z
    .object({
      number: postNumber.describe("The post's number").meta({ examples: [42] }),
      status: z.enum(STATUSES).optional().describe("Its new status").meta({ examples: ["planned"] }),
      from: z
        .enum(STATUSES)
        .optional()
        .describe("The status it has now: `from` changes the status only while the post still has this one. Changed since, nothing is written (409 `changed`)")
        .meta({ examples: ["under_review"] }),
      board: z.string().optional().describe("The slug of the board to move it to: another board").meta({ examples: ["feature-requests"] }),
      owner: z.email().nullable().optional().describe("Who on the team looks after it: a team member's email; null for nobody").meta({ examples: ["olive@example.com"] }),
      eta: z
        .string()
        // A month this century, as 2026-12 (a year typed halfway, like 0002, isn't one).
        .regex(/^20\d{2}-(0[1-9]|1[0-2])$/, "Say the month as 2026-12")
        .nullable()
        .optional()
        .describe("When it's expected: a month like 2026-12; null for not said")
        .meta({ examples: ["2026-12"] }),
      visibility: z
        .enum(VISIBILITIES)
        .optional()
        .describe("Who sees it besides the team: public (everyone), private (its author and the team) or team (the team only); its votes and comments go with it")
        .meta({ examples: ["public"] }),
    })
    .refine(
      (input) => [input.status, input.board, input.owner, input.eta, input.visibility].some((value) => value !== undefined),
      "Send a status, a board, an owner, an ETA or a visibility",
    )
    // The same rule, for the OpenAPI spec (a refine doesn't show up in JSON Schema).
    .meta({ anyOf: [{ required: ["status"] }, { required: ["board"] }, { required: ["owner"] }, { required: ["eta"] }, { required: ["visibility"] }] }),
  output: z.object(postShape).describe("The post as it is now"),
  example: { status: "planned" },
  run: async (context, input) => {
    const { actor, projectId } = context;
    const post = await findPost(projectId, input.number);
    let boardId: string | undefined;
    if (input.board !== undefined) {
      const board = await prisma.board.findFirst({ where: { projectId, slug: input.board }, select: { id: true } });
      if (!board) {
        throw new OperationError(404, "not_found", "Board not found");
      }
      boardId = board.id;
    }
    // The ETA: a month's first day. The owner: found on the team in the update's transaction (below).
    const eta = input.eta === undefined ? undefined : input.eta === null ? null : new Date(`${input.eta}-01T00:00:00Z`);
    // Before the change is written (see posts.create).
    const portal = await projectPortal(projectId);
    const status = input.status && fromApiStatus(input.status);
    // The change and its event (the post's activity) together: by whoever made it (an API key: its creator).
    // The status it has now, read with its row locked: changes at the same moment (a teammate, publishing its entry) go one after the other.
    // A change nobody on the team approved (Autopilot's progress update going out by itself: `quietly`) emails nobody.
    const quiet = "quietly" in context;
    const { updated, previous, generation, eventId } = await prisma.$transaction(async (tx) => {
      // The owner is on the team (by their email), its membership row held until this commits: taken off the
      // team meanwhile, their removal waits for this, and then clears them as owner. Held before the post's row,
      // in the order their removal takes them, so the two never wait on each other.
      let ownerId: string | null | undefined;
      if (input.owner !== undefined) {
        ownerId = null;
        if (input.owner !== null) {
          const [member] = await tx.$queryRaw<{ userId: string }[]>`
            SELECT m."userId" FROM team_member m JOIN "user" u ON u.id = m."userId"
            WHERE m."projectId" = ${projectId} AND lower(u.email) = lower(${input.owner}) FOR SHARE OF m`;
          if (!member) {
            throw new OperationError(400, "invalid_input", "The owner must be on your team");
          }
          ownerId = member.userId;
        }
      }
      const [current] = await tx.$queryRaw<{ status: PostStatus }[]>`SELECT status FROM post WHERE id = ${post.id} FOR UPDATE`;
      const previous = current?.status ?? post.status;
      // Read under the lock above, so a status set meanwhile is kept, never written over.
      if (input.from && previous !== fromApiStatus(input.from)) {
        throw new OperationError(409, "changed", "The post's status changed since: look at it again");
      }
      const saved = await tx.post.update({
        where: { id: post.id },
        data: {
          ...(status && { status }),
          // A quiet move leaves nothing due with the status it writes: an earlier move's run can't send about it meanwhile.
          ...(status && status !== previous && quiet && { shippedEmailsDueAt: null }),
          ...(boardId && { boardId }),
          ...(ownerId !== undefined && { ownerId }),
          ...(eta !== undefined && { eta }),
          ...(input.visibility && { visibility: fromApiVisibility(input.visibility) }),
        },
        select: postSummarySelect,
      });
      // The move's generation (postGeneration, read under the post's lock with its event): its handler's writes are only
      // while it's still the post's latest.
      let generation: number | null = null;
      let eventId: string | null = null;
      if (status && status !== previous) {
        eventId = (await tx.postEvent.create({ data: { postId: post.id, actorId: actingUserId(actor), from: previous, to: status }, select: { id: true } })).id;
        generation = await postGeneration(post.id, tx);
      }
      return { updated: saved, previous, generation, eventId };
    });
    const result = summary(updated, portal);
    if (updated.status !== previous) {
      await postStatusChanged(projectId, post.id, result, previous, { email: !quiet, generation });
    }
    // Not a quiet move (Autopilot's progress update going out by itself): nobody on the team approved it. Nor sample
    // content (the job leaves it out too).
    if (eventId && generation !== null && !quiet && !post.sample) {
      await queueSlackStatus(post.id, eventId, updated.status, generation);
    }
    return result;
  },
});

export const pinComment = defineOperation({
  name: "posts.pinComment",
  title: "Pin a comment",
  summary: "Pin one of a post's comments, so readers see it first; pinning another replaces it, and null unpins it. Only a comment on the post, not a reply",
  method: "POST",
  path: "/posts/{number}/pinned-comment",
  scope: "write",
  access: "team",
  errors: [404, 409],
  input: z.object({
    number: postNumber.describe("The post's number").meta({ examples: [42] }),
    comment: z.string().min(1).max(64).nullable().describe("The comment's id (comments.list); null to unpin").meta({ examples: ["cm3k9a1bc0002ab12cd34ef56"] }),
    from: z
      .string()
      .min(1)
      .max(64)
      .nullable()
      .optional()
      .describe("The comment pinned now (null: none): `from` changes the pin only while it's still this one. Changed since, nothing is written (409 `changed`)")
      .meta({ examples: [null] }),
  }),
  output: z
    .object({ comment: z.string().nullable().describe("The pinned comment's id; null for none").meta({ examples: ["cm3k9a1bc0002ab12cd34ef56"] }) })
    .describe("The post's pinned comment"),
  example: { comment: "cm3k9a1bc0002ab12cd34ef56" },
  run: async ({ projectId }, input) => {
    const post = await findPost(projectId, input.number);
    // Its comment deleted meanwhile by a writer that doesn't lock the post (its author's account): "There's no such comment".
    return orNoSuchComment(input.comment ?? "", () => prisma.$transaction(async (tx) => {
      // Locked as a merge locks it: a pin during a merge waits for it, then finds the post merged (its comments moved).
      // A pinned comment held for approval is shown as no pin, so it's none here too: `from: null` replaces it.
      const [locked] = await tx.$queryRaw<{ duplicateOfId: string | null; pinnedCommentId: string | null }[]>`
        SELECT p."duplicateOfId", CASE WHEN c."heldAt" IS NULL THEN p."pinnedCommentId" END AS "pinnedCommentId"
        FROM post p LEFT JOIN comment c ON c.id = p."pinnedCommentId" WHERE p.id = ${post.id} FOR NO KEY UPDATE OF p`;
      if (locked?.duplicateOfId) {
        throw new OperationError(409, "merged", "This post was merged into another one; pin a comment there instead");
      }
      // Read under the lock: a teammate's pin since (a page not yet refreshed) is kept, never undone unseen.
      if (input.from !== undefined && locked?.pinnedCommentId !== input.from) {
        throw new OperationError(409, "changed", "The pinned comment changed since: look at it again");
      }
      // A comment readers see under the post: its own (never a note: those are their own table), and not a reply.
      const pinning = input.comment === null ? null : await tx.comment.findFirst({ where: { id: input.comment, postId: post.id, parentId: null }, select: { heldAt: true } });
      if (input.comment !== null && !pinning) {
        throw noSuchComment();
      }
      // Readers don't see one held for approval: it's never pinned.
      if (pinning?.heldAt) {
        throw new OperationError(409, "held", "This comment is waiting for approval; approve it before pinning it");
      }
      // A pin the previous release's merge left on the merged post (its comments moved here): that post no longer has it.
      if (input.comment !== null) {
        await tx.post.updateMany({ where: { pinnedCommentId: input.comment, id: { not: post.id } }, data: { pinnedCommentId: null } });
      }
      await tx.post.update({ where: { id: post.id }, data: { pinnedCommentId: input.comment } });
      return { comment: input.comment };
    }));
  },
});

export const mergePost = defineOperation({
  name: "posts.merge",
  title: "Merge a duplicate post",
  summary:
    "Merge a duplicate into another post: votes, followers and comments move over, and the duplicate leaves every list (its page redirects to the other). There's no undo",
  method: "POST",
  path: "/posts/{number}/merge",
  scope: "write",
  access: "team",
  errors: [409],
  input: z.object({
    number: postNumber.describe("The duplicate's number").meta({ examples: [57] }),
    into: z.number().int().positive().describe("The number of the post to merge it into; one merged itself takes it to the post that one ended up in").meta({ examples: [12] }),
  }),
  output: z
    .object({
      merged: z.number().int().describe("The duplicate's number").meta({ examples: [57] }),
      into: z.number().int().describe("The number of the post it ended up in").meta({ examples: [12] }),
    })
    .describe("The merge"),
  example: { into: 12 },
  run: async ({ projectId }, input) => {
    const [post, target] = await Promise.all([findPost(projectId, input.number), findPost(projectId, input.into)]);
    const into = await mergePosts(post.id, target.id);
    return { merged: post.number, into };
  },
});

/**
 * Merges a duplicate into another post. Votes and subscriptions move over (people who voted on
 * both count once), comments move over, earlier duplicates are re-pointed, and
 * the duplicate leaves all lists (its URL redirects to the original). No undo.
 * Returns the number of the post it ended up in.
 */
export async function mergePosts(fromId: string, toId: string): Promise<number> {
  const post = await prisma.post.findUniqueOrThrow({ where: { id: fromId }, select: { id: true, projectId: true, duplicateOfId: true, sample: true } });
  if (post.duplicateOfId) {
    throw new OperationError(409, "already_merged", "This post was already merged");
  }
  // Merging into a post that was itself merged goes to its final original.
  let target = await prisma.post.findUniqueOrThrow({
    where: { id: toId },
    select: { id: true, number: true, duplicateOfId: true, sample: true },
  });
  for (let hops = 0; target.duplicateOfId && hops < 10; hops++) {
    target = await prisma.post.findUniqueOrThrow({
      where: { id: target.duplicateOfId },
      select: { id: true, number: true, duplicateOfId: true, sample: true },
    });
  }
  if (target.id === post.id) {
    throw new OperationError(409, "merge_into_itself", "Can't merge a post into itself");
  }
  // Sample content (server/sample-content.ts) never mixes with the team's: a sample post would take a real post's votes
  // with it when it's removed, and a real post would count (and email) the sample people.
  if (target.sample && !post.sample) {
    throw new OperationError(409, "merge_into_sample", "Sample posts are removed with the sample content: merge into one of your own");
  }
  if (post.sample && !target.sample) {
    throw new OperationError(409, "merge_sample", "Sample posts can only be merged into other sample posts");
  }

  const from = post.id;
  const to = target.id;
  await prisma.$transaction(async (tx) => {
    // Merging a sample post: the project's lock before the posts', in the order removing sample content takes them, so
    // the two can't deadlock.
    if (post.sample) {
      await lockSampleContent(tx, post.projectId);
    }
    // Both posts locked first, in a fixed order, and checked again under the lock: a merge of either, or a link
    // to either (conversations.linkPost), waits for this one, and nothing merged meanwhile is merged twice or into.
    const locked = await tx.$queryRaw<{ id: string; duplicateOfId: string | null; held: boolean }[]>`
      SELECT id, "duplicateOfId", "heldAt" IS NOT NULL AS held FROM post WHERE id IN (${from}, ${to}) ORDER BY id FOR NO KEY UPDATE`;
    if (locked.find((row) => row.id === from)?.duplicateOfId) {
      throw new OperationError(409, "already_merged", "This post was already merged");
    }
    if (locked.find((row) => row.id === to)?.duplicateOfId) {
      throw new OperationError(409, "target_merged", "The post to merge into was just merged into another: try again");
    }
    // Rejecting it would delete what moved onto it: approve it first.
    if (locked.find((row) => row.id === to)?.held) {
      throw new OperationError(409, "merge_into_held", "That post is waiting for approval: approve it before merging into it");
    }
    await tx.$executeRaw`
      INSERT INTO vote ("postId", "userId", "projectId", "createdAt")
      SELECT ${to}, "userId", "projectId", "createdAt" FROM vote WHERE "postId" = ${from}
      ON CONFLICT ("postId", "userId") DO NOTHING`;
    await tx.vote.deleteMany({ where: { postId: from } });
    await tx.$executeRaw`
      INSERT INTO post_subscription ("postId", "userId", "createdAt")
      SELECT ${to}, "userId", "createdAt" FROM post_subscription WHERE "postId" = ${from}
      ON CONFLICT ("postId", "userId") DO NOTHING`;
    await tx.postSubscription.deleteMany({ where: { postId: from } });
    // A reply still to be emailed to its post's voters (Email voters) isn't, once moved: the target's voters never saw it asked.
    // Nor a comment to its post's author: it wasn't on the target's.
    await tx.comment.updateMany({ where: { postId: from }, data: { postId: to, votersEmailDueAt: null, authorEmailDueAt: null } });
    await tx.postNote.updateMany({ where: { postId: from }, data: { postId: to } });
    // Conversations about it are about the post it's merged into.
    await tx.$executeRaw`
      INSERT INTO conversation_post ("conversationId", "postId", "createdAt")
      SELECT "conversationId", ${to}, "createdAt" FROM conversation_post WHERE "postId" = ${from}
      ON CONFLICT ("conversationId", "postId") DO NOTHING`;
    await tx.conversationPost.deleteMany({ where: { postId: from } });
    // Its tags, onto the post it's merged into (Feedback's list filters by them, and leaves merged posts out). Held first,
    // by id (as posts.setTags holds them): one deleted meanwhile is gone before the copy reads it, never copied as it goes.
    await tx.$queryRaw`SELECT id FROM post_tag WHERE id IN (SELECT "tagId" FROM post_tagging WHERE "postId" = ${from}) ORDER BY id FOR SHARE`;
    await tx.$executeRaw`
      INSERT INTO post_tagging ("postId", "tagId")
      SELECT ${to}, "tagId" FROM post_tagging WHERE "postId" = ${from}
      ON CONFLICT ("postId", "tagId") DO NOTHING`;
    await tx.postTagging.deleteMany({ where: { postId: from } });
    await tx.post.updateMany({ where: { duplicateOfId: from }, data: { duplicateOfId: to } });
    await tx.post.update({ where: { id: from }, data: { duplicateOfId: to, voteCount: 0, commentCount: 0, pinnedCommentId: null } });
    // The merged post is out of every list, so its duplicate suggestions are settled.
    await tx.duplicateSuggestion.deleteMany({ where: { OR: [{ postId: from }, { originalId: from }] } });
    await tx.$executeRaw`
      UPDATE post SET
        "voteCount" = (SELECT count(*) FROM vote WHERE "postId" = ${to}),
        "commentCount" = (SELECT count(*) FROM comment WHERE "postId" = ${to} AND "heldAt" IS NULL)
      WHERE id = ${to}`;
    // Past Prisma's 5 seconds: a merge may wait for a vote on either post, and move thousands of votes.
  }, { timeout: 30_000 });
  return target.number;
}

/** A post or comment that isn't held for approval (any more): approved, or published from the start. */
const notHeld = (what: string) => new OperationError(409, "not_held", `This ${what} isn't waiting for approval`);

export const approvePost = defineOperation({
  name: "posts.approve",
  title: "Approve a post",
  summary: "Publish a post held for approval, as if it were posted now: webhooks, duplicate checks and counts. Approving one already published changes nothing",
  method: "POST",
  path: "/posts/{number}/approve",
  scope: "write",
  access: "team",
  errors: [404],
  input: z.object({ number: postNumber.describe("The post's number").meta({ examples: [42] }) }),
  output: z.object(postShape).describe("The post, published"),
  example: { number: 42 },
  run: async ({ projectId }, { number }) => {
    await publishHeldPost(projectId, (await findPost(projectId, number)).id);
    return summary(await findPost(projectId, number), await projectPortal(projectId));
  },
});

/**
 * Publishes a held post as if it were posted now (approved, or let through by the spam filter's model), once: only the
 * update that clears its hold does, two at once one. `claim`: what else that update needs (still due for the model's
 * check). Returns whether this one did.
 */
export async function publishHeldPost(projectId: string, id: string, claim: Prisma.PostWhereInput = {}): Promise<boolean> {
  const { count } = await prisma.post.updateMany({ where: { id, heldAt: { not: null }, ...claim }, data: { heldAt: null, spamCheckDueAt: null, createdAt: new Date() } });
  if (count === 0) {
    return false;
  }
  const { number } = await prisma.post.findUniqueOrThrow({ where: { id }, select: { number: true } });
  const [post, portal] = await Promise.all([findPost(projectId, number), projectPortal(projectId)]);
  // A merged one is its original's now: nothing new to tell.
  if (!post.duplicateOf) {
    await postPublished(projectId, id, summary(post, portal));
  }
  return true;
}

export const rejectPost = defineOperation({
  name: "posts.reject",
  title: "Reject a post",
  summary: "Delete a post held for approval, with its votes and comments. Only one still held: a published post stays (409 `not_held`)",
  method: "POST",
  path: "/posts/{number}/reject",
  scope: "write",
  access: "team",
  errors: [404, 409],
  input: z.object({ number: postNumber.describe("The post's number").meta({ examples: [42] }) }),
  output: z.object({ deleted: z.number().describe("The number of the post deleted").meta({ examples: [42] }) }).describe("The post rejected"),
  example: { number: 42 },
  run: async ({ projectId }, { number }) => {
    const { id } = await findPost(projectId, number);
    // Its uploads go with release-media, as any no longer used.
    const { count } = await prisma.post.deleteMany({ where: { id, heldAt: { not: null } } });
    if (count === 0) {
      throw notHeld("post");
    }
    return { deleted: number };
  },
});

const commentInput = z.object({
  number: postNumber.describe("The post's number").meta({ examples: [42] }),
  id: z.string().min(1).max(64).describe("The comment's id (comments.list)").meta({ examples: ["cm3k9a1bc0002ab12cd34ef56"] }),
});

export const approveComment = defineOperation({
  name: "comments.approve",
  title: "Approve a comment",
  summary: "Publish a comment held for approval, as if it were written now: emailed, sent to webhooks and counted. Approving one already published changes nothing",
  method: "POST",
  path: "/posts/{number}/comments/{id}/approve",
  scope: "write",
  access: "team",
  errors: [404],
  input: commentInput,
  output: z.object({ approved: z.string().describe("The id of the comment approved").meta({ examples: ["cm3k9a1bc0002ab12cd34ef56"] }) }).describe("The comment approved"),
  example: { number: 42, id: "cm3k9a1bc0002ab12cd34ef56" },
  run: async ({ projectId }, input) => {
    await publishHeldComment(projectId, await findPost(projectId, input.number), input.id);
    return { approved: input.id };
  },
});

/**
 * Publishes a held comment as if it were written now (approved, or let through by the spam filter's model), once, as
 * publishHeldPost does: counted, emailed to its post's author, and sent to webhooks while its post is published.
 */
export async function publishHeldComment(
  projectId: string,
  post: Awaited<ReturnType<typeof findPost>>,
  commentId: string,
  claim: Prisma.CommentWhereInput = {},
): Promise<boolean> {
  const approved = await prisma.$transaction(async (tx) => {
    // The post locked first, as every writer of its comments takes it (comments.create), and read under the lock: the
    // post approved since it was found is published now, and its comment is told of.
    const [locked] = await tx.$queryRaw<{ sample: boolean; held: boolean; authorId: string | null; seen: string }[]>`
      SELECT sample, "heldAt" IS NOT NULL AS held, "authorId", ${EMAILED_AS_SQL} AS seen FROM post WHERE id = ${post.id} FOR NO KEY UPDATE`;
    const comment = await tx.comment.findFirst({ where: { id: commentId, postId: post.id }, select: { heldAt: true, authorId: true } });
    if (!comment) {
      throw noSuchComment();
    }
    // Only the approval that clears it publishes it: two at once, one does.
    const now = new Date();
    const told = !!locked && !locked.sample && locked.seen !== "TEAM";
    const { count } = await tx.comment.updateMany({
      where: { id: commentId, heldAt: { not: null }, ...claim },
      data: {
        heldAt: null,
        spamCheckDueAt: null,
        createdAt: now,
        // Emailed to the post's author with any others by then, as a new comment is (comments.create).
        ...(told && locked.authorId && locked.authorId !== comment.authorId && { authorEmailDueAt: new Date(now.getTime() + COMMENT_BATCH_MINUTES * 60_000) }),
      },
    });
    if (count > 0) {
      await tx.post.update({ where: { id: post.id }, data: { commentCount: { increment: 1 } } });
    }
    return { published: count > 0, told: count > 0 && !!locked && !locked.sample && !locked.held };
  });
  if (approved.told) {
    const [comment, portal] = await Promise.all([
      prisma.comment.findUniqueOrThrow({ where: { id: commentId }, select: { id: true, body: true, content: true, createdAt: true, parentId: true, asReader: true, authorId: true, author: { select: { name: true } } } }),
      projectPortal(projectId),
    ]);
    const team = !comment.asReader && (await onTeam(projectId, comment.authorId));
    const { url, title } = summary(post, portal);
    await emitEvent(projectId, "comment.created", {
      post: { number: post.number, title, url },
      comment: { id: comment.id, author: { name: comment.author.name, team }, body: comment.body, content: displayDoc(comment), createdAt: comment.createdAt.toISOString(), replyTo: comment.parentId },
    });
  }
  return approved.published;
}

export const rejectComment = defineOperation({
  name: "comments.reject",
  title: "Reject a comment",
  summary: "Delete a comment held for approval; replies to it stay. Only one still held: a published comment stays (409 `not_held`)",
  method: "POST",
  path: "/posts/{number}/comments/{id}/reject",
  scope: "write",
  access: "team",
  errors: [404, 409],
  input: commentInput,
  output: z.object({ deleted: z.string().describe("The id of the comment deleted").meta({ examples: ["cm3k9a1bc0002ab12cd34ef56"] }) }).describe("The comment rejected"),
  example: { number: 42, id: "cm3k9a1bc0002ab12cd34ef56" },
  run: async ({ projectId }, input) => {
    const post = await findPost(projectId, input.number);
    // Never counted while held: deleting it leaves the post's count as it is. Its uploads go with release-media.
    const { count } = await prisma.comment.deleteMany({ where: { id: input.id, postId: post.id, heldAt: { not: null } } });
    if (count === 0) {
      throw (await prisma.comment.count({ where: { id: input.id, postId: post.id } })) ? notHeld("comment") : noSuchComment();
    }
    return { deleted: input.id };
  },
});
