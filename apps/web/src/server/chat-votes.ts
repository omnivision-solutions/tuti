import { type PostVisibility, Prisma, prisma } from "@tuti/db";
import { translateAiReply } from "@tuti/jobs";
import {
  type Ai,
  complete,
  decide,
  decisionModel,
  DUPLICATE_CANDIDATE_MIN_SIMILARITY,
  duplicatesModel,
  duplicateText,
  embed,
  judgeDuplicates,
  toVectorLiteral,
} from "@tuti/shared";

import { MESSAGES } from "@tuti/shared/messages";
import { createTranslator } from "next-intl";

import { messagesLanguage } from "./inbox-path";
import { notifyInbox } from "./live";
import { boardNames } from "./portal-labels";
import { createPostAlong, MAX_POST_TITLE } from "./operations/create";
import { type Context, OperationError, runOperation } from "./operations/define";
import { setVote } from "./operations/more";
import { canSeePost, PORTAL_BOARDS, SIGNED_OUT_VIEWER, visiblePostsSql } from "./post-visibility";
import { boardPath, postPath } from "@/lib/post-urls";

/**
 * The AI turns chat requests into votes (docs/plan.md, "Level with UserJot", AV1): in its turn in the widget's Messages,
 * where the decision model reads the person's message as a feature request (ai-turn.ts: readMessage's `feature`), the AI
 * offers a card instead of an answer from the docs: a vote for the post that asks for it (embeddings, then the decision
 * model, as duplicates are found), or, with none, a new post on the portal's first board. Nothing is written until the
 * conversation's own person confirms it (confirmCard), through the portal's own posts.create and votes.set.
 */

/** What the AI offers, on its message (`conversation_message.aiCard`). */
export type AiCard =
  | { kind: "vote"; postId: string; title: string; board: string }
  // No body: what they wrote in the chat stays private (it may name their account), the title alone goes on the board.
  | { kind: "post"; title: string; boardId: string; board: string; tagIds: string[] };
type StoredCard = AiCard & { claimedAt?: string; done?: { postId: string | null }; told?: true };

/** At least this sure the message asks for a feature, the AI offers a card. */
export const FEATURE_AT = 0.5;
/** At least this sure a tag fits, the new post gets it: none when unsure. */
export const TAG_AT = 0.7;
/** The posts nearest the request by meaning the decision model is asked about. */
const CANDIDATES = 8;
/** The project's tags the decision model is asked about, at most. */
const TAGS_ASKED = 30;

/** The question readMessage adds to its decision where a card may be offered. */
export const FEATURE = {
  type: "noul" as const,
  instructions:
    "Does the latest message ask for a feature: something new the product should do, or a change to how it works, rather than how to use what's there or a problem with it?",
  criteria: {
    true: 'They ask for something new or changed: a feature, an integration, an option ("can you add…", "it would be great if…", "please support…")',
    false: "They ask how to do something, report a bug or a problem, or ask about their account, without asking for anything new",
  },
};

/**
 * The card for a feature request (`request`, the person's words) and the AI's message carrying it, or null where there's
 * nothing to offer (no match and no board on the portal). Throws where a model fails: the turn answers as it would have.
 */
export async function chatCard(projectId: string, request: string, ai: Ai, languages: (string | null)[]): Promise<{ body: string; card: AiCard; language: string } | null> {
  const { say, boardName, language } = await sayer(projectId, languages);
  const match = await matchingPost(projectId, request, ai);
  if (match) {
    const board = boardName(match);
    return {
      body: say("chatVoteOffer", { title: match.title, board }),
      card: { kind: "vote", postId: match.id, title: match.title, board },
      language,
    };
  }
  const first = await prisma.board.findFirst({
    where: { projectId, ...PORTAL_BOARDS },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, description: true, translations: true },
  });
  if (!first) {
    return null;
  }
  const board = { id: first.id, name: boardName(first) };
  const title = await postTitle(request, ai);
  const tagIds = await pickTags(projectId, request, ai);
  return {
    body: say("chatPostOffer", { title, board: board.name }),
    card: { kind: "post", title, boardId: board.id, board: board.name, tagIds },
    language,
  };
}

/**
 * The AI's lines in the widget's messages (`widget.chat…`), in the first of `languages` (the conversation's, the page's) it
 * has, else the project's, as its away message is (inbox-path.ts); and a board's name in that language where the team
 * has it translated, as the portal names it (boardNames). `language`: the one they're in, kept on the AI's message.
 */
async function sayer(projectId: string, languages: (string | null)[]) {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { language: true } });
  const language = messagesLanguage([...languages, project.language]);
  const t = createTranslator({ locale: language, messages: MESSAGES[language], namespace: "widget" });
  const named = await boardNames({ language, defaultLanguage: project.language });
  return {
    say: (key: "chatVoteOffer" | "chatPostOffer" | "chatVoted" | "chatPosted" | "chatPostHeld" | "chatVotedQuietly" | "chatPostedQuietly", values?: { title: string; board: string }) =>
      t(key, values),
    boardName: (board: { name: string; description: string | null; translations: unknown }) => named(board).name,
    language,
  };
}

/** The public, published, unmerged post asking for what `request` asks, by meaning, as the decision model judges duplicates; null for none. */
async function matchingPost(projectId: string, request: string, ai: Ai) {
  const [vector] = await embed([request], AbortSignal.timeout(15_000));
  // Only what anyone reading the portal sees: a public post, published, unmerged, on a board that's on and not Team only.
  const candidates = await prisma.$queryRaw<{ id: string; title: string; body: string; name: string; description: string | null; translations: unknown }[]>`
    SELECT p.id, p.title, p.body, b.name, b.description, b.translations
    FROM post_embedding e
    JOIN post p ON p.id = e."postId"
    JOIN board b ON b.id = p."boardId"
    WHERE e."projectId" = ${projectId}
      AND p."duplicateOfId" IS NULL AND ${visiblePostsSql(SIGNED_OUT_VIEWER)} AND b."postVisibility" <> 'TEAM'
      AND 1 - (e.embedding <=> ${toVectorLiteral(vector!)}::vector) >= ${DUPLICATE_CANDIDATE_MIN_SIMILARITY}
    ORDER BY e.embedding <=> ${toVectorLiteral(vector!)}::vector
    LIMIT ${CANDIDATES}`;
  if (candidates.length === 0) {
    return null;
  }
  const verdicts = await judgeDuplicates(duplicatesModel("posted") ?? decisionModel(), request, candidates.map(duplicateText), 30_000, ai.meter);
  const best = candidates
    .map((post, k) => ({ post, verdict: verdicts[k]! }))
    .filter(({ verdict }) => verdict.verdict === "duplicate")
    .sort((a, b) => b.verdict.duplicate - a.verdict.duplicate)[0];
  return best?.post ?? null;
}

const TITLE_SYSTEM =
  "You title posts on a product's feedback board. Given what someone wrote in a support chat, write the title of a post asking for what they ask for: short, specific, in the language they wrote in, at most 80 characters. Reply with the title alone.";

/** The new post's title, written by the answers' model from the request. */
async function postTitle(request: string, ai: Ai): Promise<string> {
  const reply = await complete({ system: TITLE_SYSTEM, user: request, maxTokens: 60, timeoutMs: 15_000, ...ai });
  const title = reply.trim().split("\n")[0]!.replace(/^["“'«]+|["”'»]+$/g, "").trim().slice(0, MAX_POST_TITLE);
  if (title.length < 3) {
    throw new Error("The AI's title for a post was too short");
  }
  return title;
}

/** The project's own tags the decision model is sure fit the request (TAG_AT); none where it has none. */
async function pickTags(projectId: string, request: string, ai: Ai): Promise<string[]> {
  const tags = await prisma.postTag.findMany({ where: { projectId }, orderBy: { name: "asc" }, take: TAGS_ASKED, select: { id: true, name: true } });
  if (tags.length === 0) {
    return [];
  }
  const answers = await decide(
    { request, ...Object.fromEntries(tags.map((tag, k) => [`tag_${k}`, tag.name])) },
    Object.fromEntries(
      tags.map((_, k) => [
        `tag_${k}`,
        {
          type: "noul" as const,
          instructions: `A product team tags the posts on its feedback board. A new post asks for \`request\`. Does the team's tag \`tag_${k}\` fit it?`,
          criteria: { true: "The tag describes what the post asks for or the area it's about", false: "It doesn't, or it's unclear" },
        },
      ]),
    ),
    { meter: ai.meter, timeoutMs: 15_000 },
  );
  return tags.filter((_, k) => (answers[`tag_${k}`] as { noul: number }).noul >= TAG_AT).map((tag) => tag.id);
}

/**
 * What the widget shows of a card: its kind, the post's title, the board, and whether it's done: finished (`told`), not
 * just voted or posted, so one whose finish failed still offers its button, and the next press finishes it. `gone`: done
 * with nothing voted for (its post gone before the press). `path`: where on the portal they'd do it themselves, for the
 * card's sign-in: the post (by the card's title, so nothing it's called since shows), or its board with the title to post;
 * none once anyone reading the portal can't see it (as matchingPost offers only those), so it never names a Team only board.
 */
export type ShownCard = { kind: "vote" | "post"; title: string; board: string; done: boolean; gone: boolean; path: string | null };

/** The cards among a conversation's messages (`aiCard`), as the widget shows them (ShownCard), by message id. */
export async function shownCards(projectId: string, messages: { id: string; aiCard: unknown }[]): Promise<Map<string, ShownCard>> {
  const cards = messages.flatMap((m) => (m.aiCard ? [{ id: m.id, card: m.aiCard as StoredCard }] : []));
  if (cards.length === 0) {
    return new Map();
  }
  const [posts, boards] = await Promise.all([
    prisma.post.findMany({
      where: { projectId, id: { in: cards.flatMap(({ card }) => (card.kind === "vote" ? [card.postId] : [])) }, visibility: "PUBLIC", heldAt: null, board: PORTAL_BOARDS },
      select: { id: true, number: true, board: { select: { slug: true } } },
    }),
    prisma.board.findMany({
      where: { projectId, id: { in: cards.flatMap(({ card }) => (card.kind === "post" ? [card.boardId] : [])) }, ...PORTAL_BOARDS },
      select: { id: true, slug: true },
    }),
  ]);
  const path = (card: StoredCard) => {
    if (card.kind === "vote") {
      const post = posts.find((p) => p.id === card.postId);
      return post ? postPath({ title: card.title, number: post.number, board: post.board }) : null;
    }
    const board = boards.find((b) => b.id === card.boardId);
    return board ? `${boardPath(board)}?${new URLSearchParams({ title: card.title })}` : null;
  };
  return new Map(
    cards.map(({ id, card }) => [
      id,
      { kind: card.kind, title: card.title, board: card.board, done: !!card.told, gone: !!card.told && card.done?.postId === null, path: path(card) },
    ]),
  );
}

/** How long a confirm holds a card: one that crashed before its vote or post may be pressed again after it. */
const CLAIM_MS = 2 * 60_000;

/**
 * The conversation's person confirms the AI's card on `messageId` (their own conversation: widget-inbox.ts checks):
 * their vote, or their post with the card's tags, through votes.set and posts.create as the caller (`context`), so the
 * portal's limits, spam check and hold apply and only someone who may vote or post there can. Then it's finished (finish):
 * the conversation linked to the post and the AI saying so. The card is claimed first, so presses at once do it once, and
 * a new post marks it done in the post's own transaction, so a card makes one post however it's pressed; a press on a
 * card done finishes what's left (a finish that failed) and answers as done. Returns the post's number, where they may see it (finish).
 */
export async function confirmCard(context: Context, conversationId: string, messageId: string): Promise<{ postNumber: number | null }> {
  const [claimed] = await prisma.$queryRaw<{ aiCard: StoredCard }[]>`
    UPDATE conversation_message SET "aiCard" = "aiCard" || jsonb_build_object('claimedAt', now())
    WHERE id = ${messageId} AND "conversationId" = ${conversationId} AND author = 'AI' AND "aiCard" IS NOT NULL
      AND "aiCard"->'done' IS NULL
      AND ("aiCard"->'claimedAt' IS NULL OR ("aiCard"->>'claimedAt')::timestamptz < now() - make_interval(secs => ${CLAIM_MS / 1000}))
    RETURNING "aiCard"`;
  if (!claimed) {
    const message = await prisma.conversationMessage.findFirst({ where: { id: messageId, conversationId, author: "AI" }, select: { aiCard: true } });
    const card = message?.aiCard as StoredCard | null | undefined;
    if (!card) {
      throw new OperationError(404, "not_found", "There's nothing to confirm here");
    }
    if (card.done) {
      return finish(context, conversationId, messageId);
    }
    throw new OperationError(409, "busy", "This is being done. Try again in a moment.");
  }
  const card = claimed.aiCard;
  try {
    if (card.kind === "vote") {
      const voted = await vote(context, card);
      if (!voted) {
        // Merged since into a post they can't see, or gone: nothing to vote for, ever. Done, with nothing to say.
        await prisma.$executeRaw`
          UPDATE conversation_message SET "aiCard" = ("aiCard" - 'claimedAt') || '{"done": {"postId": null}, "told": true}'::jsonb WHERE id = ${messageId}`;
        throw new OperationError(404, "not_found", "That post isn't available any more");
      }
      // Voting again changes nothing, so it's done once voted (finish writes the rest), for the post it went to.
      await prisma.$executeRaw`
        UPDATE conversation_message SET "aiCard" = "aiCard" || jsonb_build_object('done', jsonb_build_object('postId', ${voted.id}::text))
        WHERE id = ${messageId} AND "aiCard"->'done' IS NULL`;
    } else {
      await newPost(context, card, messageId);
    }
  } catch (error) {
    // Done all the same (the post made, by this press or another, before a later step failed): finished below. Else
    // refused before anything was written (signed out, a limit, gone): the card stays to press again.
    const now = (await prisma.conversationMessage.findUnique({ where: { id: messageId }, select: { aiCard: true } }))?.aiCard as StoredCard | null | undefined;
    if (now?.done && !now.done.postId) {
      throw error;
    }
    if (!now?.done) {
      await prisma.$executeRaw`UPDATE conversation_message SET "aiCard" = "aiCard" - 'claimedAt' WHERE id = ${messageId}`;
      throw error;
    }
  }
  return finish(context, conversationId, messageId);
}

/**
 * Finishes a card done: the conversation linked to its post, a new post's tags, and the AI's line saying so (`told`), once.
 * Every step may run again (a finish that failed is finished by the next press); none runs twice. The post is the one
 * its vote or post went to, or the one that was merged into since; the line names it, and its board, only where the
 * person may still see it (canSeePost, never a Team only board): else, or with no post left, a line naming nothing.
 * Returns the post's number where they may see it.
 */
async function finish(context: Context, conversationId: string, messageId: string): Promise<{ postNumber: number | null }> {
  const { projectId } = context;
  const [conversation] = await prisma.$queryRaw<{ language: string | null }[]>`SELECT "language" FROM "conversation" WHERE "id" = ${conversationId}`;
  const { say, boardName, language } = await sayer(projectId, [conversation?.language ?? null, context.pageLanguage ?? null]);
  // The AI's line saying it's done, once it's in: translated for the team (translateAiReply).
  let line: string | null = null;
  const shown = await prisma.$transaction(async (tx) => {
    line = null;
    // The conversation, then the card: one finish at a time.
    const [locked] = await tx.$queryRaw<{ number: number; userId: string | null; visitorHash: string | null; email: string | null }[]>`
      SELECT "number", "userId", "visitorHash", "email" FROM "conversation" WHERE "id" = ${conversationId} FOR NO KEY UPDATE`;
    const [message] = await tx.$queryRaw<{ aiCard: StoredCard }[]>`SELECT "aiCard" FROM conversation_message WHERE id = ${messageId} FOR UPDATE`;
    const card = message!.aiCard;
    // The post, held till this commits (a merge waits for it, as for conversations.linkPost); merged meanwhile, the post
    // it went into, as a merge moves the links and tags it had. Deleted meanwhile (or merged on past MERGES), none.
    type Row = { id: string; number: number; title: string; authorId: string; visibility: PostVisibility; heldAt: Date | null; duplicateOfId: string | null; boardId: string };
    let post: Row | null = null;
    let next = card.done?.postId ?? null;
    for (let hops = 0; next && hops < MERGES; hops++) {
      const [row] = await tx.$queryRaw<Row[]>`
        SELECT id, number, title, "authorId", visibility, "heldAt", "duplicateOfId", "boardId" FROM post WHERE id = ${next} FOR SHARE`;
      next = row?.duplicateOfId ?? null;
      post = row && !next ? row : null;
    }
    const board = post ? await tx.board.findUnique({ where: { id: post.boardId }, select: { name: true, description: true, translations: true, off: true, postVisibility: true } }) : null;
    // Their own new post they see as its author; a post they voted for, or one merged into since, as anyone reading the portal.
    const own = card.kind === "post" && post?.id === card.done?.postId;
    const seen = !!post && !!board && board.postVisibility !== "TEAM" && canSeePost({ team: false, userId: own ? post.authorId : null }, { ...post, board });
    const shown = { postNumber: seen ? post!.number : null };
    if (card.told || !locked) {
      return shown;
    }
    await tx.$executeRaw`UPDATE conversation_message SET "aiCard" = ("aiCard" - 'claimedAt') || '{"told": true}'::jsonb WHERE id = ${messageId}`;
    if (post) {
      if (card.kind === "post" && card.tagIds.length > 0) {
        // The team's tags the AI picked (the person can't tag): those still there, held till this commits (as posts.setTags holds them).
        const tags = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM post_tag WHERE "projectId" = ${projectId} AND id IN (${Prisma.join(card.tagIds)}) ORDER BY id FOR SHARE`;
        await tx.postTagging.createMany({ data: tags.map((tag) => ({ postId: post.id, tagId: tag.id })), skipDuplicates: true });
      }
      // Linked whether or not they see it: the team does.
      await tx.conversationPost.createMany({ data: { conversationId, postId: post.id }, skipDuplicates: true });
    }
    const [{ last }] = await tx.$queryRaw<[{ last: Date | null }]>`
      SELECT MAX("createdAt") AS last FROM "conversation_message" WHERE "conversationId" = ${conversationId}`;
    const at = new Date(Math.max(Date.now(), last ? last.getTime() + 1 : 0));
    const body = !seen
      ? say(card.kind === "vote" ? "chatVotedQuietly" : "chatPostedQuietly")
      : say(card.kind === "vote" ? "chatVoted" : post!.heldAt ? "chatPostHeld" : "chatPosted", { title: post!.title, board: boardName(board!) });
    ({ id: line } = await tx.conversationMessage.create({ data: { projectId, conversationId, author: "AI", authorId: null, channel: "WIDGET", body, language, followsCard: true, createdAt: at }, select: { id: true } }));
    await tx.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: at, activeAt: at } });
    await notifyInbox(tx, { projectId, conversationId, ...locked });
    return shown;
  });
  if (line) {
    await translateAiReply(line, projectId);
  }
  return shown;
}

/** Merges a finish follows from a card's post, at most. */
const MERGES = 10;

/**
 * Their vote, as votes.set, for the card's post, or the one it was merged into since, while anyone reading the portal sees
 * it (as matchingPost offers only those); null where none is left to vote for.
 */
async function vote(context: Context, card: Extract<AiCard, { kind: "vote" }>): Promise<{ id: string } | null> {
  let next: string | null = card.postId;
  for (let hops = 0; next && hops < MERGES; hops++) {
    const [row]: { id: string; number: number; duplicateOfId: string | null }[] = await prisma.$queryRaw`
      SELECT p.id, p.number, p."duplicateOfId" FROM post p JOIN board b ON b.id = p."boardId"
      WHERE p.id = ${next} AND p."projectId" = ${context.projectId} AND b."postVisibility" <> 'TEAM'
        AND (p."duplicateOfId" IS NOT NULL OR ${visiblePostsSql(SIGNED_OUT_VIEWER)})`;
    if (row && !row.duplicateOfId) {
      await runOperation(setVote, context, { number: row.number, voted: true });
      return row;
    }
    next = row?.duplicateOfId ?? null;
  }
  return null;
}

/**
 * Their post on the card's board with its title, as posts.create, marking the card done in the post's own transaction:
 * where another press marked it first (one slower than CLAIM_MS), this one's post is rolled back.
 */
async function newPost(context: Context, card: Extract<AiCard, { kind: "post" }>, messageId: string): Promise<void> {
  const board = await prisma.board.findFirst({ where: { id: card.boardId, projectId: context.projectId }, select: { slug: true } });
  if (!board) {
    throw new OperationError(404, "not_found", "That board is gone");
  }
  await createPostAlong(context, { board: board.slug, title: card.title }, async (tx, postId) => {
    const [message] = await tx.$queryRaw<{ done: unknown }[]>`SELECT "aiCard"->'done' AS done FROM conversation_message WHERE id = ${messageId} FOR UPDATE`;
    if (message?.done) {
      throw new OperationError(409, "busy", "This is done already");
    }
    await tx.$executeRaw`
      UPDATE conversation_message SET "aiCard" = "aiCard" || jsonb_build_object('done', jsonb_build_object('postId', ${postId}::text)) WHERE id = ${messageId}`;
  });
}
