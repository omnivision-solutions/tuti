import { prisma } from "@tuti/db";
import { creditsOn } from "@tuti/testkit";
import { afterEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { callerAs, createProject, signUp } from "@/test/helpers";

import { mergePost } from "./manage";

afterEach(() => vi.unstubAllEnvs());

// A GET writes nothing (docs/plan.md, "One way in"): reading whether the AI is out of credits doesn't give a project its
// free credits (its first AI action gives them), and reads as the project's frame does (project.shell, aiPausedRead).
test("inbox.conversation, with credits on, doesn't give a project its free credits, and doesn't read as out of them", async () => {
  vi.stubEnv("TUTI_CONFIG", creditsOn({ free: 100 }));
  // AI on the server (nothing asks it here).
  vi.stubEnv("OPENAI_API_KEY", "sk-or-test-fake");
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  await prisma.conversation.create({ data: { projectId: project.id, number: 1, subject: "Exporting reports", email: "e2e-sam@example.com", origin: "API" } });
  const granted = async () => ({
    grants: await prisma.creditGrant.count({ where: { projectId: project.id } }),
    at: (await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { freeCreditsGrantedAt: true } })).freeCreditsGrantedAt,
  });
  expect(await granted()).toEqual({ grants: 0, at: null });

  const { conversation } = await (await callerAs(owner)).inbox.conversation({ project: project.slug, number: 1 });
  expect(await granted()).toEqual({ grants: 0, at: null });
  // Not given them yet, it isn't out of them: the AI's buttons are on, as the frame shows no paused banner.
  expect(conversation?.aiPaused).toBe(false);
});

// The AI's card on a feature request (chat-votes.ts) is never emailed: no email status under it, while the AI's answer
// beside it says why it isn't emailed (a signed-out visitor's address, never verified).
test("inbox.conversation gives the AI's card on a feature request no email status", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const { id } = await prisma.conversation.create({
    data: { projectId: project.id, number: 1, subject: "Dark mode", email: "e2e-sam@example.com", visitorHash: "matrix-visitor", origin: "WIDGET" },
  });
  const asked = await prisma.conversationMessage.create({ data: { projectId: project.id, conversationId: id, author: "USER", channel: "WIDGET", body: "Can you add dark mode?" } });
  const reply = (body: string, aiCard?: object) =>
    prisma.conversationMessage.create({ data: { projectId: project.id, conversationId: id, author: "AI", channel: "WIDGET", body, requestId: asked.id, aiCard } });
  await reply("Our docs say no.");
  await reply("Add your vote?", { kind: "vote", postId: "p", title: "Dark mode", board: "Feature requests" });
  const { conversation } = await (await callerAs(owner)).inbox.conversation({ project: project.slug, number: 1 });
  expect(conversation!.messages.map((m) => [m.body, m.status])).toEqual([
    ["Can you add dark mode?", null],
    ["Our docs say no.", "Not emailed: their address isn't verified"],
    ["Add your vote?", null],
  ]);
});

// A post the AI linked through its card (chat-votes.ts) says the person voted for it or posted it, followed through a merge
// as the link was; one the team linked, a card not done, or a vote taken back since says nothing; a post wins over a vote.
test("inbox.conversation says which linked posts the person voted for or posted through the AI's card", async () => {
  const owner = await signUp("Olive Owner");
  const sam = await signUp("Sam Asker");
  const project = await createProject(owner);
  const posts = await Promise.all(
    ["Dark mode", "Night theme", "Slack alerts", "CSV export", "Webhooks"].map((title, k) =>
      prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: k + 1, title, body: "" } }),
    ),
  );
  const { id } = await prisma.conversation.create({ data: { projectId: project.id, number: 1, subject: "Ideas", userId: sam.id, origin: "WIDGET" } });
  const board = { board: "Feature requests", told: true };
  const card = (aiCard: object) => prisma.conversationMessage.create({ data: { projectId: project.id, conversationId: id, author: "AI", channel: "WIDGET", body: "Add your vote?", aiCard } });
  const voteCard = (k: number, done = true) => card({ kind: "vote", postId: posts[k]!.id, title: posts[k]!.title, ...board, ...(done && { done: { postId: posts[k]!.id } }) });
  await voteCard(0);
  await card({ kind: "post", title: "Slack alerts", boardId: project.boards[0]!.id, tagIds: [], ...board, done: { postId: posts[2]!.id } });
  // Their vote on their own post through a later card: it stays Posted.
  await voteCard(2);
  await voteCard(3, false);
  await voteCard(4);
  // Their votes: on Dark mode and Slack alerts; the one on Webhooks taken back.
  await prisma.vote.createMany({ data: [0, 2].map((k) => ({ postId: posts[k]!.id, userId: sam.id, projectId: project.id })) });
  await prisma.conversationPost.createMany({ data: [0, 2, 3, 4].map((k) => ({ conversationId: id, postId: posts[k]!.id })) });
  // The team merges the voted post into another: the link, and the vote, move with it.
  await call(mergePost, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { number: 1, into: 2 });

  const { conversation } = await (await callerAs(owner)).inbox.conversation({ project: project.slug, number: 1 });
  expect(Object.fromEntries(conversation!.posts.map((post) => [post.title, post.byAi]))).toEqual({
    "Night theme": "vote",
    "Slack alerts": "post",
    "CSV export": undefined,
    Webhooks: undefined,
  });
});

// The panel beside it links their other conversations into the Inbox's list when they're in it: the view it shows, or a
// search's results (`q`), for the teammate looking.
test("inbox.conversation's panel says which of their other conversations are in the list beside it: the view, or a search's results", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const email = "e2e-sam@example.com";
  for (const [number, subject, status] of [
    [1, "Exporting reports", "OPEN"],
    [2, "Refund please", "CLOSED"],
    [3, "Inviting a teammate", "OPEN"],
  ] as const) {
    await prisma.conversation.create({ data: { projectId: project.id, number, subject, status, email, origin: "API" } });
  }
  const caller = await callerAs(owner);
  const inView = async (input: { view?: "open" | "closed"; q?: string }) =>
    Object.fromEntries((await caller.inbox.conversation({ project: project.slug, number: 1, ...input })).conversation!.panel.conversations.map((c) => [c.number, c.inView]));

  expect(await inView({})).toEqual({ 2: false, 3: true });
  expect(await inView({ view: "closed" })).toEqual({ 2: true, 3: false });
  // A search's results, whatever the view: closed ones too.
  expect(await inView({ q: "refund" })).toEqual({ 2: true, 3: false });
});
