import { prisma } from "@tuti/db";
import { embedPosts, handlers } from "@tuti/jobs";
import { ANSWER_MIN_SIMILARITY, articleChunkText } from "@tuti/shared";
import { type ModelFake, startModelFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

// What the path leaves to `after`: the turn is run by hand (without its wait), as Next.js would once the request has answered.
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after: () => {} }));

import { widgetToken } from "@/server/auth/widget-session";
import { call } from "@/test/call";
import { actAs, callerAs, createProject, signUp } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";
import { widgetConfirmCard, widgetConversation, widgetSendMessage, widgetStartConversation } from "@/test/widget-messages";

import { runAiTurn, userWaits } from "./ai-turn";
import { mailSubdomain } from "./inbound";
import { createPostAlong } from "./operations/create";
import { answerQuestion, ASKS_PER_ASKER_PER_HOUR, ASKS_PER_PROJECT_PER_HOUR } from "./operations/docs-ask";
import { createArticle, publishArticle } from "./operations/docs";
import { AUTOMATED_REPLIES_PER_HOUR } from "@/lib/workflows";

import type { Context } from "./operations/define";
import { mergePost } from "./operations/manage";
import { upsertProjectUser } from "./project-users";

/**
 * The AI turns chat requests into votes (docs/plan.md, AV1): a feature request in the widget's Messages gets the AI's card,
 * a vote for the post that asks for it or a new post, and only the conversation's own person's confirm votes or posts,
 * once, linking the conversation.
 */

const REQUEST = "Can you add dark mode? The dashboard is too bright at night.";
const BUSY = { error: "This is being done. Try again in a moment." };

let model: ModelFake;
beforeAll(async () => {
  model = await startModelFake();
});
afterAll(() => Promise.all([model.embeddings.close(), model.close()]));
beforeEach(() => {
  // The decision model says the sections found answer it (docs-ask.db.test.ts owns when it says they don't).
  model.otherwiseDecide({ answerable: 0.9 }, "");
  for (const [name, value] of Object.entries(model.env)) {
    vi.stubEnv(name, value);
  }
  model.embeddings.setVector(REQUEST, along(1));
});
afterEach(() => {
  vi.unstubAllEnvs();
  model.done();
  model.requests.length = 0;
  model.decisions.length = 0;
});

/** A unit vector with exactly `similarity` to `along(1)` (cosine). */
const along = (similarity: number) => [similarity, Math.sqrt(1 - similarity ** 2)];

async function setup() {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  // Votes from chat on, as by default.
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  // A published article near the request, so the AI answers here (a message that isn't a feature request gets its answer).
  const text = "Settings → Appearance has the light theme.";
  model.embeddings.setVector(articleChunkText("Appearance", { heading: "", text }), along(ANSWER_MIN_SIMILARITY + 0.1));
  await call(publishArticle, team, { slug: (await call(createArticle, team, { title: "Appearance", body: text })).slug });
  const userId = await upsertProjectUser(project.id, "user-42", { name: "Sam", email: "e2e-sam@example.com" });
  actAs(null);
  const auth = { token: widgetToken(project.id, userId) };
  const conversation = () => prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: 1 } } });
  return {
    project,
    owner,
    userId,
    auth,
    conversation,
    /** A conversation started with REQUEST by `who`, and the AI's turn on it. */
    ask: async (who: { token?: string; visitor?: string } = auth, email?: string) => {
      const started = await widgetStartConversation(project.slug, who, REQUEST, email);
      expect(started).toMatchObject({ number: 1 });
      return { turn: await runAiTurn((await conversation()).id), visitor: (started as { visitor?: string }).visitor };
    },
    /** The thread as the widget shows it, as `who`. */
    thread: async (who: { token?: string; visitor?: string } = auth) => {
      const opened = await widgetConversation(project.slug, who, 1);
      if ("error" in opened) {
        throw new Error(opened.error);
      }
      return opened.messages.map((m) => ({ id: m.id, ai: m.ai, body: m.body, card: m.card }));
    },
    confirm: (message: string, who: { token?: string; visitor?: string } = auth) => widgetConfirmCard(project.slug, who, 1, message),
    linked: async () => (await prisma.conversationPost.findMany({ where: { conversationId: (await conversation()).id }, select: { post: { select: { number: true } } } })).map((l) => l.post.number),
  };
}

const answer = JSON.stringify({ answer: "There's only the light theme for now.", sources: ["s1"] });

/** `run` while the database refuses linking the conversation `id` to a post (as a lost connection would), then not. */
async function linksRefused(id: string, run: () => Promise<unknown>) {
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION refuse_link() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`);
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS refuse_link ON conversation_post`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER refuse_link BEFORE INSERT ON conversation_post FOR EACH ROW WHEN (NEW."conversationId" = '${id}') EXECUTE FUNCTION refuse_link()`);
  try {
    await run();
  } finally {
    // Gone whatever happened, so no later test in the file meets it.
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS refuse_link ON conversation_post`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS refuse_link()`);
  }
}

/** The decision on the request: no person, needs a reply, and a feature request this sure. */
const reads = (feature: number) => model.decide({ person: 0.05, reply: 0.9, feature }, REQUEST);

test("a request matching a post gets a vote card; confirming votes once, links the conversation and the AI says so", async () => {
  const { project, owner, userId, ask, thread, confirm, linked, conversation } = await setup();
  const board = project.boards[0]!;
  const post = await prisma.post.create({
    data: { projectId: project.id, boardId: board.id, authorId: owner.id, number: 1, title: "Dark mode", body: "", voteCount: 1, votes: { create: { userId: owner.id, projectId: project.id } } },
  });
  model.embeddings.setVector("Dark mode", along(0.9));
  await embedPosts([{ ...post, body: "" }]);

  reads(0.9);
  model.decide({ duplicate_0: { duplicate: 0.9, related: 0.05, different: 0.05 } }, REQUEST);
  expect((await ask()).turn).toBe("answered");
  // Never emailed unseen once they've left, as the AI's answers are: only the widget can confirm it. The team's reply
  // after it is emailed, alone.
  const { id: conversationId } = await conversation();
  const card = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId, author: "AI" }, select: { id: true } });
  await prisma.conversationMessage.create({ data: { projectId: project.id, conversationId, author: "TEAM", authorId: owner.id, channel: "APP", body: "We're on it." } });
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email");
  // The project's support address, which replies come from.
  await mailSubdomain(project.id);
  await prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '2 minutes' WHERE "projectId" = ${project.id}`;
  await handlers.sendConversationReplies({}, { info: () => {}, warn: () => {} });
  const emailed = mailbox.emails.filter((email) => email.to.includes("e2e-sam@example.com"));
  expect(emailed).toHaveLength(1);
  expect(emailed[0]!.text).toContain("We're on it.");
  expect(emailed[0]!.text).not.toContain("Add your vote?");
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: card.id }, select: { emailStatus: true } })).toEqual({ emailStatus: null });
  const [, offer] = await thread();
  expect(offer).toMatchObject({
    ai: true,
    body: "Someone's asked for this already: “Dark mode” on Feature requests. Add your vote?",
    // Its sign-in leads to the post on the portal.
    card: { kind: "vote", title: "Dark mode", board: "Feature requests", done: false, gone: false, path: "/feedback/feature-requests/dark-mode-1" },
  });
  // Nothing written until they confirm.
  expect(await prisma.vote.count({ where: { postId: post.id } })).toBe(1);

  expect(await confirm(offer!.id)).toEqual({ postNumber: 1 });
  expect(await prisma.vote.findMany({ where: { postId: post.id }, select: { userId: true }, orderBy: { createdAt: "asc" } })).toEqual([{ userId: owner.id }, { userId }]);
  expect(await prisma.post.findUniqueOrThrow({ where: { id: post.id }, select: { voteCount: true } })).toEqual({ voteCount: 2 });
  expect(await linked()).toEqual([1]);
  // Pressed again: done already, nothing more.
  expect(await confirm(offer!.id)).toEqual({ postNumber: 1 });
  expect((await thread()).map((m) => [m.ai, m.body, m.card?.done ?? null])).toEqual([
    [false, REQUEST, null],
    [true, offer!.body, true],
    [false, "We're on it.", null],
    [true, "Done: your vote is on “Dark mode”.", null],
  ]);
  expect(await prisma.post.findUniqueOrThrow({ where: { id: post.id }, select: { voteCount: true } })).toEqual({ voteCount: 2 });
});

test("with no match, a new-post card with the tags the decision model picks; two confirms at once post it once; another person's confirm is refused", async () => {
  const { project, owner, userId, ask, thread, confirm, linked } = await setup();
  const [, design] = await Promise.all(["Billing", "Design"].map((name) => prisma.postTag.create({ data: { projectId: project.id, name } })));
  // A post that's about something else: asked about, called different.
  const other = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "Invoices as PDF", body: "" } });
  await prisma.project.update({ where: { id: project.id }, data: { postCount: 1 } });
  model.embeddings.setVector("Invoices as PDF", along(0.5));
  // The new post, once made, is checked for duplicates (postCreated): far from the other one, so nothing's asked.
  model.embeddings.setVector("Dark mode", [0, 0, 1]);
  await embedPosts([{ ...other, body: "" }]);

  reads(0.9);
  model.decide({ duplicate_0: { duplicate: 0.05, related: 0.05, different: 0.9 } }, REQUEST);
  model.reply("“Dark mode”", undefined, REQUEST);
  // Tags in name order: Billing, then Design.
  model.decide({ tag_0: 0.1, tag_1: 0.9 }, REQUEST);
  expect((await ask()).turn).toBe("answered");
  const [, offer] = await thread();
  expect(offer).toMatchObject({
    body: "Nobody's asked for this yet. Add it to Feature requests as “Dark mode”?",
    // Its sign-in leads to the board, with the title to post.
    card: { kind: "post", title: "Dark mode", board: "Feature requests", done: false, gone: false, path: "/feedback/feature-requests?title=Dark+mode" },
  });
  expect(await prisma.post.count({ where: { projectId: project.id } })).toBe(1);

  // Someone else in the widget: not their conversation.
  const stranger = { token: widgetToken(project.id, await upsertProjectUser(project.id, "user-43", { name: "Kim", email: "e2e-kim@example.com" })) };
  expect(await confirm(offer!.id, stranger)).toEqual({ error: "Conversation not found" });

  // Two presses at once, while the project's posts are locked: the first claims it and waits, the other is told it's
  // being done; once the lock goes, one post.
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let held!: () => void;
  const locked = new Promise<void>((resolve) => (held = resolve));
  const holder = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM project WHERE id = ${project.id} FOR NO KEY UPDATE`;
      held();
      await released;
    },
    { timeout: 60_000 },
  );
  await locked;
  const presses = [confirm(offer!.id), confirm(offer!.id)];
  expect(await Promise.race(presses)).toEqual(BUSY);
  release();
  await holder;
  expect((await Promise.all(presses)).filter((result) => !("error" in result))).toEqual([{ postNumber: 2 }]);

  const posted = await prisma.post.findUniqueOrThrow({
    where: { projectId_number: { projectId: project.id, number: 2 } },
    select: { title: true, body: true, authorId: true, voteCount: true, heldAt: true, taggings: { select: { tagId: true } } },
  });
  // Their chat stays private: the title alone goes on the board.
  expect(posted).toEqual({ title: "Dark mode", body: "", authorId: userId, voteCount: 1, heldAt: null, taggings: [{ tagId: design!.id }] });
  expect(await prisma.post.count({ where: { projectId: project.id } })).toBe(2);
  expect(await linked()).toEqual([2]);
  expect((await thread()).map((m) => m.body)).toEqual([REQUEST, offer!.body, "Done: “Dark mode” is on Feature requests."]);
});

test("a message that isn't a feature request gets the docs' answer, no card; with the setting off, or Feedback off, the turn doesn't ask", async () => {
  const { project, ask, thread } = await setup();
  reads(0.1);
  model.reply(answer, undefined, REQUEST);
  expect((await ask()).turn).toBe("answered");
  expect((await thread()).map((m) => [m.body, m.card])).toEqual([
    [REQUEST, null],
    ["There's only the light theme for now.", null],
  ]);

  // Off (Settings → Tuti AI → Answers, AV3): the decision is the turn's as before, without the feature question.
  await prisma.conversation.deleteMany({ where: { projectId: project.id } });
  await prisma.project.update({ where: { id: project.id }, data: { chatVotes: false, conversationCount: 0 } });
  model.decisions.length = 0;
  model.decide({ person: 0.05, reply: 0.9 }, REQUEST);
  model.reply(answer, undefined, REQUEST);
  expect((await ask()).turn).toBe("answered");
  expect(Object.keys(model.decisions[0]!.questions)).toEqual(["person", "reply"]);

  // Nor while Feedback is off, the setting on (Project.productsOff): its posts and votes refuse then.
  await prisma.conversation.deleteMany({ where: { projectId: project.id } });
  await prisma.project.update({ where: { id: project.id }, data: { chatVotes: true, productsOff: ["FEEDBACK"], conversationCount: 0 } });
  model.decisions.length = 0;
  model.decide({ person: 0.05, reply: 0.9 }, REQUEST);
  model.reply(answer, undefined, REQUEST);
  expect((await ask()).turn).toBe("answered");
  expect(Object.keys(model.decisions[0]!.questions)).toEqual(["person", "reply"]);
});

test("a confirm whose finish fails after the post is made is finished by the next press, after its claim runs out: one post, the card done, the conversation linked", async () => {
  const { project, ask, thread, confirm, linked, conversation } = await setup();
  reads(0.9);
  model.reply("Dark mode", undefined, REQUEST);
  await ask();
  const [, offer] = await thread();
  // The finish fails once the post is made: the database refuses the conversation's link (as a lost connection would).
  await linksRefused((await conversation()).id, async () => expect(await confirm(offer!.id)).toHaveProperty("error"));
  expect(await prisma.post.count({ where: { projectId: project.id } })).toBe(1);
  // Not finished: the card still offers its button.
  expect((await thread())[1]!.card).toMatchObject({ done: false });

  // Pressed again once a claim it may have left has run out.
  await prisma.$executeRaw`UPDATE conversation_message SET "aiCard" = jsonb_set("aiCard", '{claimedAt}', to_jsonb(now() - interval '1 hour')) WHERE id = ${offer!.id}`;
  expect(await confirm(offer!.id)).toEqual({ postNumber: 1 });
  expect(await confirm(offer!.id)).toEqual({ postNumber: 1 });
  expect(await prisma.post.count({ where: { projectId: project.id } })).toBe(1);
  expect(await linked()).toEqual([1]);
  expect((await thread()).map((m) => [m.body, m.card?.done ?? null])).toEqual([
    [REQUEST, null],
    [offer!.body, true],
    ["Done: “Dark mode” is on Feature requests.", null],
  ]);
});

test("a card's post merged between the vote and its finish: the conversation linked to the post it went into, which the AI names", async () => {
  const { project, owner, userId, ask, thread, confirm, linked, conversation } = await setup();
  const board = project.boards[0]!;
  const [duplicate, original] = await Promise.all(
    [
      [1, "Dark mode"],
      [2, "Night theme"],
    ].map(([number, title]) => prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: owner.id, number: number as number, title: title as string, body: "" } })),
  );
  await prisma.project.update({ where: { id: project.id }, data: { postCount: 2 } });
  model.embeddings.setVector("Dark mode", along(0.9));
  await embedPosts([duplicate!]);
  reads(0.9);
  model.decide({ duplicate_0: { duplicate: 0.9, related: 0.05, different: 0.05 } }, REQUEST);
  await ask();
  const [, offer] = await thread();
  expect(offer!.card).toMatchObject({ kind: "vote", title: "Dark mode" });

  // Voted, then the finish fails; meanwhile the team merges the post into another.
  await linksRefused((await conversation()).id, async () => expect(await confirm(offer!.id)).toHaveProperty("error"));
  await call(mergePost, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { number: 1, into: 2 });

  expect(await confirm(offer!.id)).toEqual({ postNumber: 2 });
  expect(await linked()).toEqual([2]);
  expect(await prisma.vote.count({ where: { postId: original!.id, userId } })).toBe(1);
  expect((await thread()).at(-1)!.body).toBe("Done: your vote is on “Night theme”.");
});

/** A vote card for "Dark mode" (#1, on the first board), offered and not pressed; the team as `team`. */
async function voteCard() {
  const setUp = await setup();
  const { project, owner, ask, thread } = setUp;
  const post = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "Dark mode", body: "" } });
  await prisma.project.update({ where: { id: project.id }, data: { postCount: 1 } });
  model.embeddings.setVector("Dark mode", along(0.9));
  await embedPosts([post]);
  reads(0.9);
  model.decide({ duplicate_0: { duplicate: 0.9, related: 0.05, different: 0.05 } }, REQUEST);
  await ask();
  const [, offer] = await thread();
  expect(offer!.card).toMatchObject({ kind: "vote", title: "Dark mode", done: false });
  return { setUp, offer: offer!, team: { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id } };
}

/** Post #2 by the team on the first board, `title`, as `visibility`. */
const second = (setUp: Awaited<ReturnType<typeof setup>>, title: string, visibility: "PUBLIC" | "PRIVATE" = "PUBLIC") =>
  prisma.$transaction([
    prisma.post.create({ data: { projectId: setUp.project.id, boardId: setUp.project.boards[0]!.id, authorId: setUp.owner.id, number: 2, title, body: "", visibility } }),
    prisma.project.update({ where: { id: setUp.project.id }, data: { postCount: 2 } }),
  ]);

test("a vote card's sign-in names no post or board anyone reading the portal can't see: moved to a Team only board, none", async () => {
  const { setUp, offer } = await voteCard();
  expect(offer.card).toMatchObject({ path: "/feedback/feature-requests/dark-mode-1" });
  const team = await prisma.board.create({ data: { projectId: setUp.project.id, name: "Secret launches", slug: "secret-launches", postVisibility: "TEAM" } });
  await prisma.post.updateMany({ where: { projectId: setUp.project.id, number: 1 }, data: { boardId: team.id } });
  expect((await setUp.thread())[1]!.card).toMatchObject({ path: null });
});

test("a vote card whose post was merged before it's pressed votes for the post it went into", async () => {
  const { setUp, offer, team } = await voteCard();
  const [night] = await second(setUp, "Night theme");
  await call(mergePost, team, { number: 1, into: 2 });
  expect(await setUp.confirm(offer.id)).toEqual({ postNumber: 2 });
  expect(await prisma.vote.count({ where: { postId: night.id, userId: setUp.userId } })).toBe(1);
  expect(await setUp.linked()).toEqual([2]);
  expect((await setUp.thread()).at(-1)!.body).toBe("Done: your vote is on “Night theme”.");
});

test("a vote card whose post was merged before it's pressed into one they can't see says it's gone, votes for nothing, and is done", async () => {
  const { setUp, offer, team } = await voteCard();
  const [secret] = await second(setUp, "Secret roadmap", "PRIVATE");
  await call(mergePost, team, { number: 1, into: 2 });
  expect(await setUp.confirm(offer.id)).toEqual({ error: "That post isn't available any more" });
  expect(await prisma.vote.count({ where: { postId: secret.id, userId: setUp.userId } })).toBe(0);
  expect(await setUp.linked()).toEqual([]);
  const shown = await setUp.thread();
  // Done, but with nothing voted for: the widget says it's gone, not "Voted".
  expect(shown[1]!.card).toMatchObject({ done: true, gone: true });
  expect(JSON.stringify(shown)).not.toContain("Secret roadmap");
});

test("handed to the team, a person who writes and then presses a card still waits on the team: Hand back to the AI is refused", async () => {
  const { setUp, offer } = await voteCard();
  const { project, owner, auth, confirm, conversation } = setUp;
  const caller = await callerAs(owner);
  await caller.conversations.update({ project: project.slug, number: 1, handledBy: "team" });
  expect(await widgetSendMessage(project.slug, auth, 1, "Can someone call me about this?")).toEqual({});
  expect(await confirm(offer.id)).toEqual({ postNumber: 1 });
  expect(await userWaits((await conversation()).id)).toBe(true);
  await expect(caller.conversations.update({ project: project.slug, number: 1, handledBy: "ai", ifNobodyWaits: true })).rejects.toThrow("Reply first: they're waiting on your team.");
  expect(await conversation()).toMatchObject({ handledBy: "TEAM" });
});

test("the AI's Done line doesn't count against the automated replies' cap: a conversation one short of it still gets its next answer", async () => {
  const { setUp, offer } = await voteCard();
  const { project, auth, confirm, conversation } = setUp;
  const { id: conversationId } = await conversation();
  // Its card and three more of the AI's replies this hour: one short of the cap.
  for (let k = 0; k < AUTOMATED_REPLIES_PER_HOUR - 2; k++) {
    await prisma.conversationMessage.create({ data: { projectId: project.id, conversationId, author: "AI", channel: "WIDGET", body: `Earlier answer ${k}` } });
  }
  expect(await confirm(offer.id)).toEqual({ postNumber: 1 });
  const question = "How do I switch to the light theme?";
  model.embeddings.setVector(`${REQUEST}\n${question}`, along(1));
  expect(await widgetSendMessage(project.slug, auth, 1, question)).toEqual({});
  model.decide({ person: 0.05, reply: 0.9, feature: 0.1 }, question);
  model.reply(answer, undefined, question);
  expect(await runAiTurn(conversationId)).toBe("answered");
});

/**
 * A vote card for "Dark mode" (#1) confirmed while the database refuses the conversation's link, so it's voted but not
 * finished; then `meanwhile` (as the team), and the next press, whose answer is returned with the thread.
 */
async function votedThenFinished(meanwhile: (s: Awaited<ReturnType<typeof setup>> & { team: Context }) => Promise<unknown>) {
  const { setUp, offer } = await voteCard();
  const { project, owner, thread, confirm, conversation } = setUp;
  await linksRefused((await conversation()).id, async () => expect(await confirm(offer!.id)).toHaveProperty("error"));
  await meanwhile({ ...setUp, team: { actor: { kind: "user", userId: owner.id }, projectId: project.id } });
  const pressed = await confirm(offer!.id);
  return { ...setUp, pressed, offer: offer!, shown: await thread() };
}

test("merged since into a post they can't see, the card finishes without naming it: linked for the team", async () => {
  const { pressed, shown, linked } = await votedThenFinished(async ({ project, owner, team }) => {
    await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 2, title: "Secret roadmap", body: "", visibility: "PRIVATE" } });
    await prisma.project.update({ where: { id: project.id }, data: { postCount: 2 } });
    await call(mergePost, team, { number: 1, into: 2 });
  });
  expect(pressed).toEqual({ postNumber: null });
  expect(await linked()).toEqual([2]);
  expect(shown.at(-1)).toMatchObject({ body: "Done: your vote is in." });
  expect(shown[1]!.card).toMatchObject({ done: true });
  expect(JSON.stringify(shown)).not.toContain("Secret roadmap");
});

test("its post deleted since, the card still finishes, once, naming nothing", async () => {
  const { pressed, shown, linked, confirm, offer, thread } = await votedThenFinished(({ project }) => prisma.post.deleteMany({ where: { projectId: project.id } }));
  expect(pressed).toEqual({ postNumber: null });
  expect(await linked()).toEqual([]);
  expect(shown.at(-1)).toMatchObject({ body: "Done: your vote is in." });
  // Voted before it went: "Voted", and no post to sign in to.
  expect(shown[1]!.card).toMatchObject({ done: true, gone: false, path: null });
  expect(await confirm(offer.id)).toEqual({ postNumber: null });
  expect(await thread()).toHaveLength(shown.length);
});

test("a new post merged since into one on another board: the AI names that post and its board, translated", async () => {
  const { project, owner, ask, thread, confirm, conversation, linked } = await setup();
  reads(0.9);
  model.reply("Dark mode", undefined, REQUEST);
  await ask();
  const [, offer] = await thread();
  expect(offer!.card).toMatchObject({ kind: "post", board: "Feature requests" });
  // The offer keeps the widget language it's written in (its translation for the team goes from it).
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: offer!.id }, select: { language: true } })).toEqual({ language: "en" });
  await linksRefused((await conversation()).id, async () => expect(await confirm(offer!.id)).toHaveProperty("error"));
  // Their post is #1; the team merges it into #2, on another board (named in German there, the conversation's language).
  const ideas = await prisma.board.create({ data: { projectId: project.id, slug: "ideas", name: "Ideas", translations: { de: { name: "Ideen", auto: false, source: null } } } });
  await prisma.post.create({ data: { projectId: project.id, boardId: ideas.id, authorId: owner.id, number: 2, title: "Night theme", body: "" } });
  await prisma.project.update({ where: { id: project.id }, data: { postCount: 2 } });
  await prisma.conversation.update({ where: { id: (await conversation()).id }, data: { language: "de" } });
  await call(mergePost, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { number: 1, into: 2 });

  // Translated for the team once it's in, where the project translates conversations.
  await prisma.project.update({ where: { id: project.id }, data: { translateConversations: true } });
  model.reply(JSON.stringify({ segments: { "1": "Done: “Night theme” is now in Ideas." } }), undefined, "Erledigt");

  expect(await confirm(offer!.id)).toEqual({ postNumber: 2 });
  expect(await linked()).toEqual([2]);
  expect((await thread()).at(-1)!.body).toBe("Erledigt: „Night theme“ ist jetzt in Ideen.");
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, followsCard: true }, select: { teamText: true, language: true } })).toEqual({
    teamText: "Done: “Night theme” is now in Ideas.",
    language: "de",
  });
});

test("the vote card never offers a post the person can't see: private, held, merged, on a board turned off or Team only", async () => {
  const { project, owner, ask, thread } = await setup();
  const [off, team] = await Promise.all([
    prisma.board.create({ data: { projectId: project.id, slug: "old", name: "Old", off: true } }),
    prisma.board.create({ data: { projectId: project.id, slug: "internal", name: "Internal", postVisibility: "TEAM" } }),
  ]);
  const titles = ["Private dark mode", "Held dark mode", "Merged dark mode", "Dark mode, turned off", "Dark mode, Team only"];
  const posts = [];
  for (const [k, title] of titles.entries()) {
    model.embeddings.setVector(title, along(0.9));
    posts.push(await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: k + 1, title, body: "" } }));
  }
  await prisma.project.update({ where: { id: project.id }, data: { postCount: titles.length } });
  // Embedded while public, then made what each can't be seen as (a held or merged one is embedded before it's held or merged).
  await embedPosts(posts);
  const [secret, held, merged, offBoard, teamBoard] = posts;
  await prisma.post.update({ where: { id: secret!.id }, data: { visibility: "PRIVATE" } });
  await prisma.post.update({ where: { id: held!.id }, data: { heldAt: new Date() } });
  await prisma.post.update({ where: { id: merged!.id }, data: { duplicateOfId: secret!.id } });
  await prisma.post.update({ where: { id: offBoard!.id }, data: { boardId: off.id } });
  // Public itself, but on a board that's the team's alone.
  await prisma.post.update({ where: { id: teamBoard!.id }, data: { boardId: team.id } });

  reads(0.9);
  // Asked about any of them, the decision model would call it a match.
  model.otherwiseDecide({ "*": { duplicate: 0.9, related: 0.05, different: 0.05 } }, REQUEST);
  model.reply("Dark mode", undefined, REQUEST);
  expect((await ask()).turn).toBe("answered");
  const shown = await thread();
  expect(shown[1]!.card).toMatchObject({ kind: "post", title: "Dark mode" });
  const said = JSON.stringify(shown);
  expect(titles.filter((title) => said.includes(title))).toEqual([]);
});

test("posts.create with a step in its transaction checks its input as runOperation does: 400 invalid_input, nothing posted", async () => {
  const { project, userId } = await setup();
  const context = { actor: { kind: "user" as const, userId, viaWidget: true as const }, projectId: project.id };
  await expect(createPostAlong(context, { board: "feature-requests", title: "ab" }, async () => {})).rejects.toMatchObject({
    status: 400,
    code: "invalid_input",
    field: "title",
    message: "Title is too short",
  });
  expect(await prisma.post.count({ where: { projectId: project.id } })).toBe(0);
});

test("a message sent before confirming still gets its turn: the AI's Done line, written after it, is neither its reply nor its question", async () => {
  const { project, auth, ask, thread, confirm, conversation } = await setup();
  const question = "How do I switch to the light theme?";
  // A follow-up is searched with the question before it.
  model.embeddings.setVector(`${REQUEST}\n${question}`, along(1));
  reads(0.9);
  model.reply("Dark mode", undefined, REQUEST);
  await ask();
  const [, offer] = await thread();
  // They ask something else, then press the card before the AI's turn for it runs.
  expect(await widgetSendMessage(project.slug, auth, 1, question)).toEqual({});
  expect(await confirm(offer!.id)).toEqual({ postNumber: 1 });

  model.decide({ person: 0.05, reply: 0.9, feature: 0.1 }, question);
  model.reply(answer, undefined, question);
  expect(await runAiTurn((await conversation()).id)).toBe("answered");
  expect((await thread()).map((m) => m.body)).toEqual([REQUEST, offer!.body, question, "Done: “Dark mode” is on Feature requests.", "There's only the light theme for now."]);
  // Asked their message alone: the Done line isn't taken for a reply to it.
  expect(model.decisions.at(-1)!.state).toMatchObject({ message: question });
});

/** The reasons the conversations of `projectId` were handed over for. */
const handovers = async (projectId: string) =>
  (await prisma.conversationEvent.findMany({ where: { conversation: { projectId }, kind: "handed_over" }, select: { details: true } })).map((row) => (row.details as { reason: string }).reason);

test("a feature request on a topic the team put off-limits gets no card: it's handed over, as any off-limits question", async () => {
  const { project, ask, thread } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { assistantOffLimits: ["dark mode"] } });
  reads(0.9);
  // The team's note, summarizing it.
  model.reply("They want a dark mode.", undefined, REQUEST);
  expect((await ask()).turn).toBe("handed_over");
  expect(await handovers(project.id)).toEqual(["off_limits"]);
  expect((await thread()).every((m) => m.card === null)).toBe(true);
});

test("a feature request in another language whose translation names an off-limits topic gets no card either", async () => {
  const { project, auth, conversation, thread } = await setup();
  // Only the translation names the team's topic, written in its own language.
  const GERMAN = "Ich hätte gern einen Dunkelmodus.";
  model.embeddings.setVector(GERMAN, along(1));
  await prisma.project.update({ where: { id: project.id }, data: { assistantOffLimits: ["dark mode"] } });
  expect(await widgetStartConversation(project.slug, auth, GERMAN)).toMatchObject({ number: 1 });
  // Translation on once the message is in, and its job run by hand before the turn.
  await prisma.project.update({ where: { id: project.id }, data: { translateConversations: true } });
  const { id } = await conversation();
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: id, author: "USER" } });
  model.decide({ needs_translation: 0.99, own_words: 0.99 });
  // Said to be Swedish, which the widget has no text in.
  model.reply(JSON.stringify({ language: "sv", segments: { "1": "I'd like a dark mode." } }));
  await handlers.translateMessage({ messageId: message.id, projectId: project.id }, { info: () => {}, warn: () => {} });
  model.decide({ person: 0.05, reply: 0.9, feature: 0.9 }, GERMAN);
  model.reply("They want a dark mode.", undefined, GERMAN);
  expect(await runAiTurn(id)).toBe("handed_over");
  expect(await handovers(project.id)).toEqual(["off_limits"]);
  expect((await thread()).every((m) => m.card === null)).toBe(true);
  // The AI's line saying it's passed it on, in the project's language (the widget's, not Swedish): in the team's, so its
  // translation asks nothing (none is scripted).
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: id, author: "AI", note: false }, select: { teamText: true, language: true } })).toEqual({
    teamText: null,
    language: "en",
  });
});

test("past the hourly limits on questions, a feature request gets no card", async () => {
  const { project, userId, ask, thread } = await setup();
  await prisma.docsQuestion.createMany({
    data: Array.from({ length: ASKS_PER_ASKER_PER_HOUR }, (_, k) => ({ projectId: project.id, askerId: userId, question: `Question ${k}`, source: "INBOX" as const })),
  });
  reads(0.9);
  model.reply("They want a dark mode.", undefined, REQUEST);
  expect((await ask()).turn).toBe("handed_over");
  expect((await thread()).every((m) => m.card === null)).toBe(true);
});

/** `count` of the AI's cards in a conversation, offered half an hour ago (within the hourly limits, before what's asked since). */
const cardsIn = (projectId: string, conversationId: string, count: number) =>
  prisma.conversationMessage.createMany({
    data: Array.from({ length: count }, () => ({
      projectId,
      conversationId,
      author: "AI" as const,
      channel: "WIDGET" as const,
      body: "Add your vote?",
      aiCard: { kind: "vote", postId: "p", title: "Dark mode", board: "Feature requests" },
      createdAt: new Date(Date.now() - 30 * 60_000),
    })),
  });

/** A question to the docs as the asker, refused (429) with this message past the hourly limits. */
const refusedAs = (projectId: string, askerId: string, message: string) =>
  expect(answerQuestion(projectId, askerId, "Anything new?", "INBOX", null)).rejects.toMatchObject({ status: 429, message });

test("the AI's cards count as questions against the asker's hourly limit: a signed-in person's next turn gets no card, and their next question is refused", async () => {
  const { project, userId, auth, thread, conversation } = await setup();
  // An earlier conversation of theirs with the asker's whole hour of cards (the turn's own would be past the reply cap).
  const earlier = await prisma.conversation.create({ data: { projectId: project.id, number: 9, subject: "Earlier", userId, origin: "WIDGET" } });
  await cardsIn(project.id, earlier.id, ASKS_PER_ASKER_PER_HOUR);
  expect(await widgetStartConversation(project.slug, auth, REQUEST)).toMatchObject({ number: 1 });
  reads(0.9);
  model.reply("They want a dark mode.", undefined, REQUEST);
  expect(await runAiTurn((await conversation()).id)).toBe("handed_over");
  expect((await thread()).every((m) => m.card === null)).toBe(true);
  await refusedAs(project.id, userId, "You've asked a lot of questions in the last hour. Try again later.");
});

test("a guest's cards count against their own limit, by their conversation: their next question is refused", async () => {
  const { project } = await setup();
  const started = await widgetStartConversation(project.slug, {}, REQUEST, "e2e-guest@example.com");
  expect(started).toMatchObject({ number: 1 });
  const { id } = await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: 1 } } });
  await cardsIn(project.id, id, ASKS_PER_ASKER_PER_HOUR);
  await refusedAs(project.id, id, "You've asked a lot of questions in the last hour. Try again later.");
});

test("the project's cards count against its hourly limit: anyone's next question is refused", async () => {
  const { project, owner } = await setup();
  const other = await prisma.conversation.create({ data: { projectId: project.id, number: 9, subject: "Busy", email: "e2e-busy@example.com", origin: "WIDGET" } });
  await cardsIn(project.id, other.id, ASKS_PER_PROJECT_PER_HOUR);
  await refusedAs(project.id, owner.id, "These docs have had a lot of questions in the last hour. Try again later.");
});

test("where a model fails on the card, the turn answers from the docs as it would have", async () => {
  const { ask, thread } = await setup();
  reads(0.9);
  // The request's embedding, for the match.
  model.embeddings.failNext(500);
  model.reply(answer, undefined, REQUEST);
  expect((await ask()).turn).toBe("answered");
  expect((await thread()).map((m) => [m.body, m.card])).toEqual([
    [REQUEST, null],
    ["There's only the light theme for now.", null],
  ]);
});

test("a guest's confirm, where guests can't post, is asked to sign in, and the card stays to press; once guests are on, their post is held; the AI's lines are in the project's language", async () => {
  const { project, ask, thread, confirm } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { language: "de" } });
  // The board's name in German, as the team wrote it: as the portal names it.
  await prisma.board.update({ where: { id: project.boards[0]!.id }, data: { translations: { de: { name: "Funktionswünsche", auto: false, source: null } } } });
  reads(0.9);
  model.reply("Dunkelmodus", undefined, REQUEST);
  const { visitor } = await ask({}, "e2e-guest@example.com");
  const guest = { visitor };
  const [, offer] = await thread(guest);
  expect(offer).toMatchObject({ body: "Das hat noch niemand gewünscht. Als „Dunkelmodus“ zu Funktionswünsche hinzufügen?", card: { kind: "post", done: false } });
  expect(await confirm(offer!.id, guest)).toEqual({ error: "Sign in to do this" });
  expect(await prisma.post.count({ where: { projectId: project.id } })).toBe(0);
  // Not claimed: the press after signing in isn't told it's busy.
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: offer!.id }, select: { aiCard: true } })).not.toHaveProperty("aiCard.claimedAt");

  // Guests on (holding their posts, as by default): their post from chat is held, as a guest's post on the portal is.
  await prisma.project.update({ where: { id: project.id }, data: { guestsOn: true } });
  expect(await confirm(offer!.id, guest)).toEqual({ postNumber: 1 });
  const posted = await prisma.post.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: 1 } }, select: { heldAt: true, author: { select: { guestKey: true } } } });
  expect(posted.heldAt).not.toBeNull();
  expect(posted.author.guestKey).not.toBeNull();
  expect((await thread(guest)).at(-1)!.body).toBe("Erledigt: „Dunkelmodus“ erscheint in Funktionswünsche, sobald das Team es freigibt.");
});

// The Inbox says the vote was theirs through the AI (inbox.conversation's byAi): for a guest too, whose vote is their
// guest user's, found by the conversation's visitor.
test("a guest's vote from a card reads as theirs, through the AI, in the Inbox", async () => {
  const { project, owner, ask, thread, confirm } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { guestsOn: true } });
  const post = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "Dark mode", body: "" } });
  model.embeddings.setVector("Dark mode", along(0.9));
  await embedPosts([post]);
  reads(0.9);
  model.decide({ duplicate_0: { duplicate: 0.9, related: 0.05, different: 0.05 } }, REQUEST);
  const { visitor } = await ask({}, "e2e-guest@example.com");
  const [, offer] = await thread({ visitor });
  expect(offer).toMatchObject({ card: { kind: "vote" } });
  expect(await confirm(offer!.id, { visitor })).toEqual({ postNumber: 1 });
  const { conversation } = await (await callerAs(owner)).inbox.conversation({ project: project.slug, number: 1 });
  expect(conversation!.posts.map((p) => [p.title, p.byAi])).toEqual([["Dark mode", "vote"]]);
});
