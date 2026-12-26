import { prisma } from "@tuti/db";
import { billingFile, creditsOn } from "@tuti/testkit";
import { afterEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { callerAs, createProject, signUp } from "@/test/helpers";

import { mailSubdomain } from "../inbound";
import { getInboxList } from "./inbox";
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

// The reply box takes a reply whose answer was lost out of its box again by it.
test("inbox.conversation gives the viewer the ids their own replies were sent with, and nobody else's", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const tara = await signUp("Tara Teammate");
  await prisma.teamMember.create({ data: { projectId: project.id, userId: tara.id } });
  await prisma.conversation.create({ data: { projectId: project.id, number: 1, subject: "Exporting reports", email: "e2e-sam@example.com", origin: "API" } });
  for (const [user, requestId] of [[owner, "from-olive"], [tara, "from-tara"]] as const) {
    await (await callerAs(user)).conversations.reply({ project: project.slug, number: 1, body: `Hi, ${requestId}`, requestId });
  }
  const { conversation } = await (await callerAs(owner)).inbox.conversation({ project: project.slug, number: 1 });
  expect(conversation!.messages.map((m) => [m.body, m.requestId])).toEqual([
    ["Hi, from-olive", "from-olive"],
    ["Hi, from-tara", null],
  ]);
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

// Each message's icon (`via`): the user's by how it came, the team's and the AI's by how it reached them (seen in the
// widget wins over emailed) or, imported, the channel it was saved with; none for a note, one the team wrote as the user,
// or a reply that hasn't reached them yet.
test("inbox.conversation says how each message came or reached them", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const { id } = await prisma.conversation.create({
    data: { projectId: project.id, number: 1, subject: "Cancel", email: "e2e-sam@example.com", visitorHash: "matrix-visitor", origin: "WIDGET" },
  });
  const { id: importId } = await prisma.dataImport.create({ data: { projectId: project.id, source: "INTERCOM", startedById: owner.id } });
  const message = (data: { author: "USER" | "TEAM" | "AI"; channel: "WIDGET" | "EMAIL" | "API" | "APP"; body: string; note?: boolean; seenAt?: Date; emailStatus?: "SENT" | "BOUNCED"; importId?: string; createdAt?: Date }) =>
    prisma.conversationMessage.create({ data: { projectId: project.id, conversationId: id, authorId: data.author === "TEAM" ? owner.id : null, ...data } });
  await message({ author: "USER", channel: "WIDGET", body: "cancel my account." });
  await message({ author: "TEAM", channel: "APP", body: "Emailed.", emailStatus: "SENT" });
  await message({ author: "USER", channel: "EMAIL", body: "Done, thanks." });
  await message({ author: "TEAM", channel: "APP", body: "Seen after it was emailed.", emailStatus: "SENT", seenAt: new Date(Date.now() + 60_000) });
  await message({ author: "AI", channel: "WIDGET", body: "Bounced.", emailStatus: "BOUNCED" });
  await message({ author: "TEAM", channel: "APP", body: "Not yet.", note: false });
  await message({ author: "TEAM", channel: "APP", body: "A note.", note: true });
  await message({ author: "USER", channel: "API", body: "Written as them." });
  await message({ author: "TEAM", channel: "EMAIL", body: "Imported, by email.", importId });
  // Copied in already seen, as "Ask a person" over the API does: by its channel, not the widget.
  const asked = new Date();
  await message({ author: "AI", channel: "API", body: "Answered where they asked.", seenAt: asked, createdAt: new Date(asked.getTime() + 1) });
  const { conversation } = await (await callerAs(owner)).inbox.conversation({ project: project.slug, number: 1 });
  expect(conversation!.messages.map((m) => [m.body, m.via])).toEqual([
    ["cancel my account.", "widget"],
    ["Emailed.", "email"],
    ["Done, thanks.", "email"],
    ["Seen after it was emailed.", "widget"],
    ["Bounced.", "email"],
    ["Not yet.", null],
    ["A note.", null],
    ["Written as them.", null],
    ["Imported, by email.", "email"],
    ["Answered where they asked.", null],
  ]);
});

// A post the AI linked through its card (chat-votes.ts) says the person voted for it or posted it, followed through a merge
// as the link was (their post merged into another: their vote moved there); one the team linked, a card not done, a vote
// taken back since, or one from before the card says nothing; a post wins over a vote.
test("inbox.conversation says which linked posts the person voted for or posted through the AI's card", async () => {
  const owner = await signUp("Olive Owner");
  const sam = await signUp("Sam Asker");
  const project = await createProject(owner);
  const titles = ["Dark mode", "Night theme", "Slack alerts", "CSV export", "Webhooks", "Teams", "Organisations", "Zapier"];
  const posts = await Promise.all(
    titles.map((title, k) => prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: k + 1, title, body: "" } })),
  );
  const { id } = await prisma.conversation.create({ data: { projectId: project.id, number: 1, subject: "Ideas", userId: sam.id, origin: "WIDGET" } });
  // Every card offered at `offered`; each vote dated against it.
  const offered = new Date("2026-01-02T00:00:00Z");
  const vote = (k: number, createdAt: Date) => prisma.vote.create({ data: { postId: posts[k]!.id, userId: sam.id, projectId: project.id, createdAt } });
  // Zapier: their vote from the day before, before the card, which left it as it was.
  await vote(7, new Date("2026-01-01T00:00:00Z"));
  const told = { board: "Feature requests", told: true };
  const card = (aiCard: object) => prisma.conversationMessage.create({ data: { projectId: project.id, conversationId: id, author: "AI", channel: "WIDGET", body: "Add your vote?", aiCard, createdAt: offered } });
  const voteCard = (k: number, done = true) => card({ kind: "vote", postId: posts[k]!.id, title: titles[k], ...told, ...(done && { done: { postId: posts[k]!.id } }) });
  const postCard = (k: number) => card({ kind: "post", title: titles[k], boardId: project.boards[0]!.id, tagIds: [], ...told, done: { postId: posts[k]!.id } });
  await voteCard(0);
  await postCard(2);
  // Their vote on their own post through a later card: it stays Posted.
  await voteCard(2);
  await voteCard(3, false);
  await voteCard(4);
  await postCard(5);
  await voteCard(7);
  // Their votes through the cards (and on their own posts), one as the card was offered; the one on Webhooks taken back.
  await vote(0, offered);
  for (const k of [2, 5]) await vote(k, new Date("2026-01-02T00:01:00Z"));
  await prisma.conversationPost.createMany({ data: [0, 2, 3, 4, 5, 7].map((k) => ({ conversationId: id, postId: posts[k]!.id })) });
  // The team merges the voted post, and their post, into others: the links, and the votes, move with them.
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  await call(mergePost, team, { number: 1, into: 2 });
  await call(mergePost, team, { number: 6, into: 7 });

  const { conversation } = await (await callerAs(owner)).inbox.conversation({ project: project.slug, number: 1 });
  expect(Object.fromEntries(conversation!.posts.map((post) => [post.title, post.byAi]))).toEqual({
    "Night theme": "vote",
    "Slack alerts": "post",
    "CSV export": undefined,
    Webhooks: undefined,
    Organisations: "vote",
    Zapier: undefined,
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

// The reply box says a reply is emailed to someone who wrote by email, except while the project's email is paused: the reply
// waits, and the box says why.
test("inbox.conversation doesn't say replies are emailed while the project's email is paused", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email");
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  await mailSubdomain(project.id);
  await prisma.conversation.create({ data: { projectId: project.id, number: 1, subject: "Exporting reports", email: "e2e-sam@example.com", origin: "EMAIL" } });
  const caller = await callerAs(owner);
  const reply = async () => {
    const { emailed, wait } = (await caller.inbox.conversation({ project: project.slug, number: 1 })).conversation!.reply;
    return { emailed, waits: wait?.status ?? null };
  };
  expect(await reply()).toEqual({ emailed: true, waits: null });
  await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date() } });
  expect(await reply()).toEqual({ emailed: false, waits: "Not emailed yet" });
});

// The list's "Messages is off" note (messages-off.tsx) goes by Messages as the widget has it (messagesOn): the support inbox
// on with Messages' tab hidden is off.
test("inbox.list's messages is on only where the support inbox is on and Messages' tab is shown", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const messages = async (widgetHidden: string[]) => {
    await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true, widgetHidden } });
    return (await call(getInboxList, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, {})).messages;
  };
  expect(await messages(["messages"])).toBe(false);
  expect(await messages([])).toBe(true);
});

// The counts beside its messages and Activity are of this conversation: all of them, past the page shown, and never
// another's, in this project or one whose conversation has the same number.
test("inbox.conversation counts all its own messages and events, and none is 0", async () => {
  const owner = await signUp("Olive Owner");
  const [project, other] = [await createProject(owner), await createProject(owner)];
  const conversation = async (projectId: string, number: number, messages: number, events: number) => {
    const { id } = await prisma.conversation.create({ data: { projectId, number, subject: `Conversation ${number}`, email: "e2e-sam@example.com", origin: "API" } });
    await prisma.conversationMessage.createMany({ data: Array.from({ length: messages }, (_, n) => ({ projectId, conversationId: id, author: "USER" as const, channel: "API" as const, body: `Message ${n}` })) });
    await prisma.conversationEvent.createMany({ data: Array.from({ length: events }, () => ({ conversationId: id, kind: "closed", actor: "tuti" })) });
  };
  await conversation(project.id, 1, 120, 2);
  await conversation(project.id, 2, 1, 0);
  await conversation(other.id, 1, 3, 4);
  const caller = await callerAs(owner);
  const counts = async (slug: string, number: number) => {
    const { conversation: read } = await caller.inbox.conversation({ project: slug, number });
    return [read!.messageCount, read!.activityCount];
  };
  expect(await counts(project.slug, 1)).toEqual([120, 2]);
  expect(await counts(project.slug, 2)).toEqual([1, 0]);
  expect(await counts(other.slug, 1)).toEqual([3, 4]);
});
