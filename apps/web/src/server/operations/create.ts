import { isEmptyDoc } from "@tuti/content";
import { Prisma, prisma } from "@tuti/db";
import { COMMENT_BATCH_MINUTES, emailedAs, enqueue } from "@tuti/jobs";
import { log } from "@tuti/shared";
import { z } from "zod";

import { GUEST_EMAIL } from "@/lib/guest-email";
import { type GuestActionKind, guestUser } from "@/server/guests";
import { namedProjectUser } from "@/server/project-users";

import { attachMedia, displayDoc, MediaGoneError, readContent } from "../content";
import { emitEvent } from "../events";
import { actingUserId, type Actor, authorize, type Context, defineOperation, OperationError, parsed } from "./define";
import { actorPostViewer, fromApiVisibility, seesBoard, VISIBILITIES, visibleComments } from "../post-visibility";
import { commentShape, findVisiblePost, postNumber, postShape, postSummarySelect, projectPortal, summary } from "./read";
import { actorOnTeam, onTeam, writesAsReader } from "../session";
import { rememberPageLanguage } from "@/server/portal-language";

/** A comment that isn't (or is no longer) on the post: replied to or liked. */
export const noSuchComment = () => new OperationError(404, "not_found", "There's no such comment on this post");

/**
 * A write that names a comment (a reply's parent, a like's comment) and failed its foreign key (P2003) because the comment
 * was deleted meanwhile (its author's account deleted, Autopilot's comment undone): "There's no such comment". Any other
 * failure is thrown as it is.
 */
export async function orNoSuchComment<T>(commentId: string | (() => string), write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2003" &&
      !(await prisma.comment.findUnique({ where: { id: typeof commentId === "string" ? commentId : commentId() }, select: { id: true } }))
    ) {
      throw noSuchComment();
    }
    throw error;
  }
}

/** The hold for approval (server/moderation.ts): imported when used, as the spam filter's models reach operations that import this file. */
const moderation = () => import("@/server/moderation");

/** Longest plain text a post or comment may have (rich content is capped by size too). */
export const MAX_TEXT_LENGTH = 5000;

const content = {
  /** Plain text; ignored when `content` is sent. */
  body: z.string().max(MAX_TEXT_LENGTH * 2).optional(),
  /** A document (@tuti/content), checked against the post or comment profile. */
  content: z.unknown().optional(),
};

/** Someone from the project's app, matched by their id there (as with SSO). */
export const author = z
  .object({
    id: z.string().min(1).max(255),
    name: z.string().trim().min(1).max(100).optional(),
    email: z.email().max(320).optional(),
  })
  .optional();

/** The name and email a guest typed (server/guests.ts), both optional. */
export const guestDetails = z
  .object({
    name: z.string().trim().min(1).max(100).optional().describe("Their name").meta({ examples: ["Sam"] }),
    email: GUEST_EMAIL.optional().describe("Their email, never verified, never emailed and never matched to an account").meta({ examples: ["sam@example.com"] }),
  })
  .optional()
  .describe("From a guest (someone not signed in, where the project takes guests): the name and email they gave, both optional. Ignored for anyone else");

/**
 * Who writes it: the signed-in person; for an API key, someone from the project's
 * app when `author` is given (created on first sight; see namedProjectUser), otherwise the key's creator. A guest (where
 * authorize let one in: `guest` says what they're doing, and what they typed) as their guest user (guests.ts: guestUser). Trusted server code's `writesAs` (Slack's "Send to Tuti") before all that.
 */
export async function authorId(
  context: { actor: Actor; projectId: string; writesAs?: string },
  input: z.infer<typeof author>,
  guest?: { kind: GuestActionKind; details?: z.infer<typeof guestDetails> },
) {
  if (context.writesAs) {
    return context.writesAs;
  }
  if (context.actor.kind === "visitor" && guest && !input) {
    return guestUser(context, guest.kind, guest.details);
  }
  // Only a key writes on someone's behalf: anyone else (a person, the widget's, a visitor) writes as themselves.
  if (context.actor.kind !== "apiKey") {
    if (input) {
      throw new OperationError(403, "forbidden", "Only API keys can write on someone's behalf");
    }
    return actingUserId(context.actor);
  }
  if (!input) {
    return actingUserId(context.actor);
  }
  return namedProjectUser(context.actor, context.projectId, input);
}

/** Saves content; an upload claimed by the cleanup meanwhile rolls the save back (see `attachMedia`). */
export async function saving<T>(save: () => Promise<T>): Promise<T> {
  try {
    return await save();
  } catch (error) {
    if (error instanceof MediaGoneError) {
      throw new OperationError(409, "media_gone", error.message);
    }
    throw error;
  }
}

export const MAX_POST_TITLE = 120;

/** `content`'s fields, described for a post's or comment's operation. */
const describedContent = {
  body: content.body.describe("Its text, as plain text; ignored when `content` is sent").meta({ examples: ["The dashboard is too bright at night."] }),
  content: content.content.describe("Its text as a rich document (Tuti's content format, as the editor writes it), instead of `body`"),
};

/** `author`, described for the operations that write as someone from your app. */
export const describedAuthor = author
  .describe(
    "Someone from your app to write as, matched by their `id` there (created on first sight, with their `name` and `email`); without it, the key's creator. API keys only",
  )
  .meta({ examples: [{ id: "user-42", name: "Sam", email: "sam@example.com" }] });

const createPostInput = z.object({
  board: z.string().min(1).describe("The slug of the board to post on (boards.list)").meta({ examples: ["feature-requests"] }),
  title: z.string().trim().min(3, "Title is too short").max(MAX_POST_TITLE).describe("Its title, 3 to 120 characters").meta({ examples: ["Dark mode"] }),
  ...describedContent,
  author: describedAuthor,
  visibility: z
    .enum(VISIBILITIES)
    .optional()
    .describe("Who sees it besides the team: public (everyone), private (its author and the team) or team (the team only). Its board's choice unless the team says; the team's only")
    .meta({ examples: ["public"] }),

  guest: guestDetails,
});

export const createPost = defineOperation({
  name: "posts.create",
  title: "Create a post",
  summary: "Create a post, as the key's creator or on behalf of someone from your app (`author`), who votes for it",
  method: "POST",
  path: "/posts",
  scope: "write",
  access: "anyone",
  guests: true,
  errors: [404, 409],
  input: createPostInput,
  output: z
    .object({ ...postShape, held: z.boolean().describe("Held for the team's approval: only its author and the team see it until it's approved").meta({ examples: [false] }) })
    .describe("The post created"),
  example: {
    board: "feature-requests",
    title: "Dark mode",
    body: "The dashboard is too bright at night.",
    author: { id: "user-42", name: "Sam", email: "sam@example.com" },
  },
  run: (context, input) => postAs(context, input),
});

/** posts.create's run; `alongside` writes in its transaction, with the post (createPostAlong). */
async function postAs(context: Context, input: z.infer<typeof createPostInput>, alongside?: (tx: Prisma.TransactionClient, postId: string) => Promise<void>) {
  const { projectId } = context;
  const [board, viewer] = await Promise.all([
    prisma.board.findFirst({ where: { projectId, slug: input.board }, select: { id: true, postVisibility: true, off: true } }),
    actorPostViewer(context.actor, projectId),
  ]);
  // A Team only board, or one turned off, is the team's: nobody else sees it or posts there (post-visibility.ts).
  if (!board || !seesBoard(viewer, board)) {
    throw new OperationError(404, "not_found", "Board not found");
  }
  if (input.visibility && !viewer.team) {
    throw new OperationError(403, "forbidden", "Only your team can choose who sees a post");
  }
  const text = await readContent("post", input, { projectId, maxLength: MAX_TEXT_LENGTH });
  if (text.error !== undefined) {
    throw new OperationError(400, "invalid_content", text.error);
  }
  const userId = await authorId(context, input.author, { kind: "post", details: input.guest });
  // Before anything is written: a lookup failing after the post is saved would fail a request that did save it.
  const { holdsNew, spamCheckDue, writingCheckAfter } = await moderation();
  const [portal, hold] = await Promise.all([projectPortal(projectId), holdsNew(context, userId, { kind: "post", subject: input.title, text: text.text })]);
  const held = hold !== "publish";

  const post = await saving(() =>
    prisma.$transaction(async (tx) => {
    // Locks the project row, so concurrent posts get distinct numbers.
    const { postCount: number } = await tx.project.update({
      where: { id: projectId },
      data: { postCount: { increment: 1 } },
      select: { postCount: true },
    });
    // Authors automatically upvote their own post.
    const created = await tx.post.create({
      data: {
        projectId,
        boardId: board.id,
        authorId: userId,
        number,
        title: input.title,
        body: text.text,
        content: text.doc,
        visibility: input.visibility ? fromApiVisibility(input.visibility) : board.postVisibility,
        voteCount: 1,
        votes: { create: { userId, projectId } },
        heldAt: held ? new Date() : null,
        spamCheckDueAt: hold === "ask" ? spamCheckDue() : null,
      },
      select: { ...postSummarySelect, id: true },
    });
    await attachMedia(tx, projectId, text.mediaIds);
    await alongside?.(tx, created.id);
    return created;
    }),
  );

  const created = summary(post, portal);
  // Its news is emailed to them: in this page's language where they have none (rememberPageLanguage).
  await rememberPageLanguage(context.actor, userId, projectId, context.pageLanguage);
  // Held for approval: published, with all this, when the team approves it (posts.approve).
  if (!held) {
    await postPublished(projectId, post.id, created);
  } else if (hold === "ask") {
    writingCheckAfter("post", post.id);
  }
  return { ...created, held };
}

/**
 * posts.create for trusted server code that writes something with the post, in its transaction, so the two commit
 * together or not at all (chat-votes.ts: the AI's card, marked done by the post it made). Checked as runOperation
 * checks it: the input, then the caller's access; held and checked for spam as any other post.
 */
export async function createPostAlong(context: Context, input: z.input<typeof createPostInput>, alongside: (tx: Prisma.TransactionClient, postId: string) => Promise<void>) {
  const data = parsed(createPost, input);
  return postAs(await authorize(createPost, context), data, alongside);
}

/** What a new post sets off once it's published (written, or approved): its embedding and duplicate check, and webhooks. */
export async function postPublished(projectId: string, postId: string, created: ReturnType<typeof summary>) {
  // Background work must never block or fail the request.
  try {
    await enqueue("postCreated", { projectId, postId });
  } catch (error) {
    log.error("Enqueueing the post-created job failed", { error, postId });
  }
  await emitEvent(projectId, "post.created", created);
}

export const createComment = defineOperation({
  name: "comments.create",
  title: "Comment on a post",
  summary:
    "Comment on a post or reply to a comment, as the key's creator (shown as the team) or on behalf of someone from your app; or, as the team, leave an internal note. The team's reply can be emailed to the post's voters too",
  method: "POST",
  path: "/posts/{number}/comments",
  scope: "write",
  access: "anyone",
  guests: true,
  errors: [409],
  input: z.object({
    number: postNumber.describe("The post's number").meta({ examples: [42] }),
    ...describedContent,
    author: describedAuthor,
    internal: z
      .boolean()
      .optional()
      .describe("`true`: an internal note. Only the team sees it, never on the portal, in emails or webhooks (over the API, only the team). The team's only")
      .meta({ examples: [false] }),
    emailVoters: z
      .boolean()
      .optional()
      .describe("`true`: the reply is emailed to the post's voters too (those who may still read it and haven't unsubscribed). The team's only; not with a note")
      .meta({ examples: [false] }),
    replyTo: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe(
        "The id of the post's comment it replies to (comments.list). Replies are one level deep: a reply to a reply goes under the comment it replies to. Not with a note",
      )
      .meta({ examples: ["cm3k9a1bc0002ab12cd34ef56"] }),
    guest: guestDetails,
  }),
  output: z
    .object({
      ...commentShape,
      replyTo: z
        .string()
        .nullable()
        .optional()
        .describe("The id of the comment it went under; null for one that replies to none. Not on a note")
        .meta({ examples: [null] }),
      internal: z.literal(true).optional().describe("Only on an internal note, and `true`: only the team sees it").meta({ examples: [true] }),
      held: z.boolean().optional().describe("Held for the team's approval: only its author and the team see it until it's approved. Not on a note").meta({ examples: [false] }),
    })
    .describe("The comment, or note, written"),
  example: { body: "Thanks! This is planned for next month." },
  run: async (context, input) => {
    const { projectId } = context;
    const post = await findVisiblePost(context.actor, projectId, input.number);
    if (post.duplicateOf) {
      throw new OperationError(409, "merged", "This post was merged into another one; comment there instead");
    }
    const text = await readContent("comment", input, { projectId, maxLength: MAX_TEXT_LENGTH });
    if (text.error !== undefined) {
      throw new OperationError(400, "invalid_content", text.error);
    }
    // An image alone will do.
    if (isEmptyDoc(text.doc)) {
      throw new OperationError(400, "invalid_content", "Write something first");
    }
    if (input.internal && input.emailVoters) {
      throw new OperationError(400, "invalid_input", "An internal note isn't emailed to anyone");
    }
    if (input.internal && input.replyTo) {
      throw new OperationError(400, "invalid_input", "An internal note can't reply to a comment");
    }
    // Refused before anything is written (a project user made for `author`); read again under the post's lock below.
    // Not to one held for approval, past its author and the team.
    const seenComments = visibleComments(await actorPostViewer(context.actor, projectId));
    if (input.replyTo && !(await prisma.comment.count({ where: { id: input.replyTo, postId: post.id, ...seenComments } }))) {
      throw noSuchComment();
    }
    // Notes, and replies emailed to voters, are the team's own: written by a team member, or the team's key as
    // itself (keys are the team's, as actorReader has them).
    const teamOnly = input.internal ? "Only your team can write internal notes" : input.emailVoters ? "Only your team can email a post's voters" : null;
    if (teamOnly && input.author) {
      throw new OperationError(403, "forbidden", teamOnly);
    }
    const userId = await authorId(context, input.author, teamOnly ? undefined : { kind: "comment", details: input.guest });
    if (teamOnly && !(await actorOnTeam(context.actor, projectId))) {
      throw new OperationError(403, "forbidden", teamOnly);
    }
    const { holdsNew, spamCheckDue, writingCheckAfter } = await moderation();
    const [portal, hold] = await Promise.all([
      projectPortal(projectId),
      // Never a note, nor a reply emailed to voters: the team's own.
      // No subject of its own: its post's title would hold every comment on a post the rules match.
      teamOnly ? ("publish" as const) : holdsNew(context, userId, { kind: "comment", subject: "", text: text.text }),
    ]);
    const held = hold !== "publish";
    if (input.internal) {
      // Whether its author is on the team now, as comments.list says it (a key's creator may have left): read
      // before saving, so a failure here can't follow a saved note (a retry would save it twice).
      const member = await onTeam(projectId, userId);
      // A note: its own table, so nothing that reads comments shows it; no count, no webhook.
      const note = await saving(() =>
        prisma.$transaction(async (tx) => {
          const created = await tx.postNote.create({
            data: { postId: post.id, authorId: userId, body: text.text, content: text.doc },
            select: { id: true, body: true, content: true, createdAt: true, author: { select: { name: true } } },
          });
          await attachMedia(tx, projectId, text.mediaIds);
          return created;
        }),
      );
      return { id: note.id, author: { name: note.author.name, team: member }, body: note.body, content: displayDoc(note), createdAt: note.createdAt.toISOString(), internal: true as const };
    }

    // Written by the widget's person or with a portal's session: a reader's, never shown as the team's, whoever wrote it.
    const asReader = await writesAsReader(context.actor, userId);
    let target = input.replyTo;
    const write = () =>
      prisma.$transaction(async (tx) => {
        // The post locked first, as every writer of its comments takes it (votes.set, comments.like, a merge, Autopilot's
        // Undo): a reply's foreign key holds its parent comment, so taking the post after it could deadlock with an Undo
        // deleting that comment. A merge meanwhile moved its comments: comment there instead.
        const [locked] = await tx.$queryRaw<{ duplicateOfId: string | null }[]>`
          SELECT "duplicateOfId" FROM post WHERE id = ${post.id} FOR NO KEY UPDATE`;
        if (locked?.duplicateOfId) {
          throw new OperationError(409, "merged", "This post was merged into another one; comment there instead");
        }
        // One level deep: a reply to a reply goes under the comment that one replies to.
        const parent = input.replyTo
          ? await tx.comment.findFirst({ where: { id: input.replyTo, postId: post.id, ...seenComments }, select: { id: true, parentId: true } })
          : null;
        if (input.replyTo && !parent) {
          throw noSuchComment();
        }
        const parentId = parent ? (parent.parentId ?? parent.id) : null;
        target = parentId ?? target;
        // Held for approval: nobody's told till it's approved (comments.approve).
        const told = !held && !post.sample && emailedAs(post) !== "TEAM";
        const created = await tx.comment.create({
          // Emailed to voters: due from now (reply-emailed sends it; the cron brings back one that didn't). Someone else's
          // comment is emailed to the post's author a few minutes on, with any others by then (comment-emails-due).
          // Not for sample content (Home's "Add sample content"): no webhook, and nobody's emailed.
          data: {
            projectId,
            postId: post.id,
            authorId: userId,
            body: text.text,
            content: text.doc,
            asReader,
            parentId,
            heldAt: held ? new Date() : null,
            spamCheckDueAt: hold === "ask" ? spamCheckDue() : null,
            ...(input.emailVoters && told && { votersEmailDueAt: new Date() }),
            ...(told && post.authorId && post.authorId !== userId && { authorEmailDueAt: new Date(Date.now() + COMMENT_BATCH_MINUTES * 60_000) }),
          },
          select: { id: true, body: true, content: true, createdAt: true, parentId: true, author: { select: { name: true } } },
        });
        // A held one isn't counted till it's approved.
        if (!held) {
          await tx.post.update({ where: { id: post.id }, data: { commentCount: { increment: 1 } } });
        }
        await attachMedia(tx, projectId, text.mediaIds);
        return created;
      });
    // Its parent deleted by a writer that doesn't lock the post (its author's account): "There's no such comment".
    // The comment its foreign key names: the top-level one, for a reply to a reply.
    const comment = await saving(() => (target ? orNoSuchComment(() => target!, write) : write()));
    const team = !asReader && (await onTeam(projectId, userId));
    // The webhook's comment too: `held` only in the answer (a webhook never tells of a held one).
    const created = {
      id: comment.id,
      author: { name: comment.author.name, team },
      body: comment.body,
      content: displayDoc(comment),
      createdAt: comment.createdAt.toISOString(),
      replyTo: comment.parentId,
    };
    const { url, number, title } = summary(post, portal);
    // The post's news is emailed to them now: in this page's language where they have none (rememberPageLanguage).
    await rememberPageLanguage(context.actor, userId, projectId, context.pageLanguage);
    // Sample content, a post held for approval, or this comment held: no webhook.
    if (post.sample || post.heldAt || held) {
      if (hold === "ask") {
        writingCheckAfter("comment", comment.id);
      }
      return { ...created, held };
    }
    await emitEvent(projectId, "comment.created", { post: { number, title, url }, comment: created });
    if (input.emailVoters) {
      try {
        await enqueue("replyEmailed", { commentId: comment.id });
      } catch (error) {
        // Still due: reply-emails-resubmit queues it again.
        log.warn("Couldn't queue a reply's emails to voters", { commentId: comment.id, error });
      }
    }
    return { ...created, held };
  },
});
