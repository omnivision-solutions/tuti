import { prisma } from "@tuti/db";
import { handlers } from "@tuti/jobs";
import { startWebhookReceiver, type WebhookReceiver } from "@tuti/testkit";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { z } from "zod";

import { call } from "@/test/call";
import { addMember, actAs, createProject, signUp, untilWaitingOnLock } from "@/test/helpers";

import { homeOverview } from "../home";
import { inboxStats } from "../inbox-stats";
import { listMyProjects } from "../membership";
import { ONLINE_FOR_MS, presenceKey, touchPresence } from "../presence";
import { upsertProjectUser } from "../project-users";
import { removeMember } from "@/test/team";
import {
  addMessage,
  createConversation,
  getConversation,
  linkConversationPost,
  listConversations,
  markConversationRead,
  replyToConversation,
  startConversation,
  unlinkConversationPost,
  updateConversation,
} from "./conversations";
import { searchApp } from "./command-menu";
import { getConversationPerson } from "./conversation-person";
import { createPost } from "./create";
import { type Actor, OperationError } from "./define";
import { getInboxList } from "./inbox";
import { getInboxConversation } from "./inbox-conversation";
import { mergePost } from "./manage";
import { setVote } from "./more";

async function setup() {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const key: Actor = { kind: "apiKey", keyId: "key", projectId: project.id, scope: "write", createdById: owner.id };
  return { owner, project, key, context: { actor: key, projectId: project.id } };
}

// The project's webhook, on this machine: a delivery never waits on outside DNS.
let hooks: WebhookReceiver;
beforeAll(async () => {
  hooks = await startWebhookReceiver();
});
afterAll(() => hooks.close());
beforeEach(() => vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true"));

const sam = { id: "user-42", name: "Sam", email: "e2e-sam@example.com" };

test("conversations started at the same time get distinct numbers, counted per project", async () => {
  const { context } = await setup();
  const other = await setup();
  await Promise.all(
    Array.from({ length: 10 }, (_, i) => call(createConversation, context, { email: `e2e-${i}@example.com`, body: `Help ${i}` })),
  );
  await call(createConversation, other.context, { email: "e2e-other@example.com", body: "Help" });

  const numbers = async (projectId: string) =>
    (await prisma.conversation.findMany({ where: { projectId }, orderBy: { number: "asc" } })).map((c) => c.number);
  expect(await numbers(context.projectId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(await numbers(other.context.projectId)).toEqual([1]);
});

test("a conversation still being started holds up no other in the project, which gets the next number", async () => {
  const { context } = await setup();
  const { projectId } = context;
  // Its attachments, say, being written with it: its transaction stays open until the second has started.
  let writing!: () => void;
  let finish!: () => void;
  const written = new Promise<void>((resolve) => (writing = resolve));
  const finished = new Promise<void>((resolve) => (finish = resolve));
  const first = startConversation(projectId, {
    userId: null,
    email: "e2e-first@example.com",
    body: "First",
    origin: "EMAIL",
    channel: "EMAIL",
    alongside: () => {
      writing();
      return finished;
    },
  });
  await written;
  const second = call(createConversation, context, { email: "e2e-second@example.com", body: "Second" }).finally(finish);
  expect((await second).number).toBe(2);
  expect((await first).conversation.number).toBe(1);
});

test("a conversation started while every database connection is busy for some seconds waits for one, rather than fail", async () => {
  const { context } = await setup();
  const { projectId } = context;
  const connections = 10; // pg's own, which packages/db leaves as it is
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const busy = { maxWait: 60_000, timeout: 60_000 };
  // One holds the project's row, so the start's first statement (its number) waits with a connection of its own.
  let holds!: () => void;
  let freeRow!: () => void;
  const rowHeld = new Promise<void>((resolve) => (holds = resolve));
  const rowFreed = new Promise<void>((resolve) => (freeRow = resolve));
  const row = prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM project WHERE id = ${projectId} FOR UPDATE`;
    holds();
    await rowFreed;
  }, busy);
  await rowHeld;
  const started = startConversation(projectId, { userId: null, email: "e2e-kim@example.com", body: "Help", origin: "API", channel: "API" });
  await untilWaitingOnLock();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    // The rest of the connections taken, and two more waiting for the two that come free next.
    let running = 0;
    const others = Array.from({ length: connections }, () => prisma.$transaction(() => (running++, released), busy));
    const until = async (done: () => boolean) => {
      while (!done()) await new Promise((resolve) => setImmediate(resolve));
    };
    await until(() => running === connections - 2);
    const timers = vi.getTimerCount();
    freeRow();
    await row;
    await until(() => running === connections);
    // The start has its number and asks for a connection: its wait is the timer more.
    await until(() => vi.getTimerCount() > timers);
    await vi.advanceTimersByTimeAsync(5_000);
    release();
    await Promise.all(others);
    expect((await started).conversation.number).toBe(1);
  } finally {
    release();
    vi.useRealTimers();
  }
});

test("a new conversation is open and waiting on the team, with the user's first message", async () => {
  const { context } = await setup();
  const created = await call(createConversation, context, { user: sam, body: "The export button does nothing.\nOn reports." });

  expect(created).toMatchObject({
    number: 1,
    subject: "The export button does nothing.",
    status: "open",
    origin: "api",
    user: { id: "user-42", name: "Sam", email: "e2e-sam@example.com", verified: true },
    assignee: null,
    messages: [{ author: "user", channel: "api", body: "The export button does nothing.\nOn reports." }],
  });
  expect(created.waitingSince).toEqual(created.lastMessageAt);
});

test("an email-only person is kept as their address, not verified", async () => {
  const { context } = await setup();
  const created = await call(createConversation, context, { email: "E2E-Asker@Example.com", subject: "Billing", body: "Hi" });
  expect(created.user).toEqual({ id: null, name: null, email: "e2e-asker@example.com", verified: false });
  expect(created.subject).toBe("Billing");
});

test("replies move the status: the team's leaves it waiting, the user's opens it again and keeps how long they've waited", async () => {
  const { context } = await setup();
  const { waitingSince } = await call(createConversation, context, { user: sam, body: "Help" });

  const reply = await call(replyToConversation, context, { number: 1, body: "On it" });
  expect(reply).toMatchObject({ author: "team", name: "Olive Owner", channel: "api" });
  expect(await call(getConversation, context, { number: 1 })).toMatchObject({ status: "waiting", waitingSince: null });

  // Waiting is the team having spoken last: by hand, only while their reply is the latest.
  await call(updateConversation, context, { number: 1, status: "open" });
  expect(await call(updateConversation, context, { number: 1, status: "waiting" })).toMatchObject({ status: "waiting", waitingSince: null });
  await call(updateConversation, context, { number: 1, status: "closed" });
  const first = await call(replyToConversation, context, { number: 1, body: "Still broken", author: { id: sam.id } });
  expect(first).toMatchObject({ author: "user", name: "Sam" });
  const reopened = await call(getConversation, context, { number: 1 });
  expect(reopened.status).toBe("open");
  expect(reopened.waitingSince!.getTime()).toBeGreaterThan(waitingSince!.getTime());

  // A second message from the user keeps the first one's waiting time.
  await call(replyToConversation, context, { number: 1, body: "Any news?", author: { id: sam.id } });
  expect((await call(getConversation, context, { number: 1 })).waitingSince).toEqual(reopened.waitingSince);
});

test("only the conversation's user can be written as, and only by API keys", async () => {
  const { context, owner, project } = await setup();
  await call(createConversation, context, { user: sam, body: "Help" });
  await call(createConversation, context, { email: "e2e-asker@example.com", body: "Help" });
  await call(createConversation, context, { user: { id: "someone-else" }, body: "Hi" });

  await expect(call(replyToConversation, context, { number: 1, body: "x", author: { id: "someone-else" } })).rejects.toMatchObject({ status: 403 });
  await expect(call(replyToConversation, context, { number: 2, body: "x", author: { id: sam.id } })).rejects.toMatchObject({ status: 403 });
  const signedIn = { actor: { kind: "user", userId: owner.id } as const, projectId: project.id };
  await expect(call(replyToConversation, signedIn, { number: 1, body: "x", author: { id: sam.id } })).rejects.toMatchObject({ status: 403 });
  // The team in the app replies from the app.
  expect(await call(replyToConversation, signedIn, { number: 1, body: "Hello" })).toMatchObject({ author: "team", channel: "app" });
});

test("assigning takes a team member's email; others are refused, and leaving the team unassigns", async () => {
  const { context, owner, project } = await setup();
  const member = await addMember(project.id, "MEMBER");
  const outsider = await signUp("Outsider");
  await call(createConversation, context, { user: sam, body: "Help" });

  await expect(call(updateConversation, context, { number: 1, assignee: outsider.email })).rejects.toMatchObject({ status: 404 });
  expect(await call(updateConversation, context, { number: 1, assignee: member.email.toUpperCase() })).toMatchObject({
    assignee: { name: "member user", email: member.email },
  });
  expect((await call(listConversations, context, { assignee: member.email })).conversations).toHaveLength(1);
  expect((await call(listConversations, context, { assignee: "none" })).conversations).toHaveLength(0);

  actAs(owner);
  await removeMember(project.slug, member.memberId);
  expect((await call(getConversation, context, { number: 1 })).assignee).toBeNull();

  await call(updateConversation, context, { number: 1, assignee: owner.email });
  expect((await call(updateConversation, context, { number: 1, assignee: null })).assignee).toBeNull();
});

test("lists filter by status and user, newest message first, and leave spam out unless asked for", async () => {
  const { context } = await setup();
  await call(createConversation, context, { user: sam, body: "First" });
  await call(createConversation, context, { email: "e2e-asker@example.com", body: "Second" });
  await call(createConversation, context, { email: "e2e-spammer@example.com", body: "Buy now" });
  await call(updateConversation, context, { number: 3, spam: true });
  await call(replyToConversation, context, { number: 2, body: "Answered" });
  await call(replyToConversation, context, { number: 1, body: "Me again", author: { id: sam.id } });

  const numbers = async (input: z.input<typeof listConversations.input>) =>
    (await call(listConversations, context, input)).conversations.map((c) => c.number);
  expect(await numbers({})).toEqual([1, 2]);
  expect(await numbers({ status: "waiting" })).toEqual([2]);
  expect(await numbers({ user: sam.id })).toEqual([1]);
  expect(await numbers({ spam: "true" })).toEqual([3]);
});

test("a list's rows say what the Inbox's do: the company, the latest message's first line and who wrote it, and unread for whoever asks; the total counts every page", async () => {
  const { context, owner, project } = await setup();
  const tess = await addMember(project.id, "MEMBER");
  await call(createConversation, context, { user: sam, subject: "Export", body: "The export button does nothing.\nOn reports." });
  await upsertProjectUser(project.id, sam.id, { properties: { company: "Acme" } });
  // Its subject is the start of its only message: the row has no line to add to it.
  await call(createConversation, context, { email: "e2e-asker@example.com", body: "Where are invoices?" });

  const asUser = (userId: string) => ({ actor: { kind: "user", userId } as Actor, projectId: project.id });
  const rows = async (who: { actor: Actor; projectId: string } = context) => (await call(listConversations, who, {})).conversations;
  expect(await rows()).toMatchObject([
    { number: 2, company: null, unread: true, latestMessage: { author: "user", name: null, fromYou: false, fromAddress: null, line: null } },
    { number: 1, company: "Acme", unread: true, latestMessage: { author: "user", name: null, line: "The export button does nothing." } },
  ]);
  // Someone else on an emailed thread wrote the latest message: the row says from which address, as the Inbox's does.
  await prisma.conversationMessage.updateMany({ where: { conversation: { projectId: project.id, number: 2 } }, data: { fromAddress: "e2e-colleague@example.com" } });
  expect((await rows()).find((c) => c.number === 2)).toMatchObject({ latestMessage: { author: "user", fromAddress: "e2e-colleague@example.com" } });

  // The team's reply is the latest message; a note after it isn't. Read by one teammate, it's still unread for another.
  await call(replyToConversation, asUser(owner.id), { number: 1, body: "On it.\nMore soon." });
  await call(replyToConversation, asUser(owner.id), { number: 1, body: "Ask Ravi", note: true });
  await call(markConversationRead, asUser(owner.id), { number: 1, seen: new Date().toISOString() });
  const row = async (who: NonNullable<Parameters<typeof rows>[0]>) => (await rows(who)).find((c) => c.number === 1);
  expect(await row(asUser(owner.id))).toMatchObject({ unread: false, latestMessage: { author: "team", name: "Olive Owner", fromYou: true, line: "On it." } });
  expect(await row(asUser(tess.id))).toMatchObject({ unread: true, latestMessage: { name: "Olive Owner", fromYou: false } });
  // An API key's is its creator's.
  expect(await row(context)).toMatchObject({ unread: false, latestMessage: { fromYou: true } });
  // In the conversation too: the reply and the note are the owner's, the user's message nobody's on the team.
  const theirs = async (who: NonNullable<Parameters<typeof rows>[0]>) => (await call(getConversation, who, { number: 1 })).messages.map((m) => m.fromYou);
  expect(await theirs(asUser(owner.id))).toEqual([false, true, true]);
  expect(await theirs(asUser(tess.id))).toEqual([false, false, false]);

  expect(await call(listConversations, context, { limit: 1 })).toMatchObject({ nextCursor: "1", total: 2 });
  expect(await call(listConversations, context, { status: "waiting" })).toMatchObject({ nextCursor: null, total: 1 });
});

// A team reads conversations in its own language wherever it reads them: the Inbox's lists (the web's inbox.list, the
// app's conversations.list), a conversation's header (inbox.conversation, conversations.get), the person panel's other
// conversations, ⌘K and Home. What Tuti translated shows translated, the subject too where it was made from the first
// message. A real Subject stays.
test("the team reads a translated message's line, and a subject made from one, in its own language", async () => {
  const { context, owner, project } = await setup();
  await call(createConversation, context, { user: sam, body: "hola buenas noches" });
  await call(replyToConversation, context, { number: 1, body: "me gustar saber si se puede", author: { id: sam.id } });
  await call(createConversation, context, { email: "e2e-asker@example.com", subject: "Factura", body: "¿dónde está?" });
  const translate = (number: number, body: string, teamText: string) =>
    prisma.conversationMessage.updateMany({ where: { conversation: { projectId: project.id, number }, body }, data: { teamText } });
  await translate(1, "hola buenas noches", "good evening");
  await translate(1, "me gustar saber si se puede", "I'd like to know if it's possible");
  await translate(2, "¿dónde está?", "where is it?");

  const expected = [
    { number: 2, subject: "Factura", line: "where is it?" },
    { number: 1, subject: "good evening", line: "I'd like to know if it's possible" },
  ];
  const { conversations } = await call(listConversations, context, {});
  expect(conversations.map((c) => ({ number: c.number, subject: c.subject, line: c.latestMessage?.line }))).toEqual(expected);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const inbox = await call(getInboxList, team, {});
  expect(inbox.conversations.map((c) => ({ number: c.number, subject: c.subject, line: c.line }))).toEqual(expected);
  // Its header, on the web and in the app.
  for (const { number, subject } of expected) {
    expect((await call(getInboxConversation, team, { number })).conversation?.subject).toBe(subject);
    expect((await call(getConversation, context, { number })).subject).toBe(subject);
  }
  // ⌘K finds it by the words the team reads, and says them; by the customer's too.
  for (const q of ["evening", "buenas"]) {
    expect((await call(searchApp, team, { q })).results.map((r) => [r.kind, r.title])).toEqual([["conversation", "good evening"]]);
  }
  // Not by a later message's: ⌘K searches subjects. Even one that repeats the first line, translated otherwise.
  expect((await call(searchApp, team, { q: "possible" })).results).toEqual([]);
  const again = await call(replyToConversation, context, { number: 1, body: "hola buenas noches", author: { id: sam.id } });
  await prisma.conversationMessage.update({ where: { id: again.id }, data: { teamText: "good night" } });
  expect((await call(searchApp, team, { q: "night" })).results).toEqual([]);
  await prisma.conversationMessage.delete({ where: { id: again.id } });
  // Translations from 3 characters (teamText's trigram index): 2 find only stored subjects.
  expect((await call(searchApp, team, { q: "ev" })).results).toEqual([]);
  expect((await homeOverview(project.id, project.slug)).replies?.rows.map((row) => row.title)).toEqual(["good evening", "Factura"]);
  // Beside another of Sam's conversations, the panel lists this one so too.
  await call(createConversation, context, { user: sam, body: "otra pregunta" });
  const other = { number: 1, subject: "good evening", line: "I'd like to know if it's possible" };
  expect((await call(getConversationPerson, context, { number: 3 })).conversations).toMatchObject([other]);
  expect((await call(getInboxConversation, team, { number: 3 })).conversation?.panel.conversations).toMatchObject([other]);
  // Newer emails whose own Subject stays don't crowd it out of ⌘K's few, though their translation has the words.
  for (let n = 0; n < 5; n++) {
    await call(createConversation, context, { email: `e2e-greeter-${n}@example.com`, subject: "Saludo", body: "buenas noches" });
  }
  await prisma.conversationMessage.updateMany({ where: { conversation: { projectId: project.id, subject: "Saludo" } }, data: { teamText: "good evening" } });
  expect((await call(searchApp, team, { q: "evening" })).results.map((r) => r.title)).toEqual(["good evening"]);
});

test("a conversation says what the Inbox shows with it: the company, unread, whether they're online, and how each reply went", async () => {
  const { context, owner, project } = await setup();
  await call(createConversation, context, { user: sam, body: "Help" });
  const userId = await upsertProjectUser(project.id, sam.id, { properties: { company: "Acme" } });
  const reply = await call(replyToConversation, context, { number: 1, body: "On it" });
  expect(await call(getConversation, context, { number: 1 })).toMatchObject({
    company: "Acme",
    unread: true,
    onlineUntil: null,
    messages: [{ author: "user" }, { id: reply.id, fromAddress: null, seenAt: null, emailStatus: null, emailError: null }],
  });

  // They open the widget's Messages and see the reply; emailing it bounced; someone else on the thread writes from their own address.
  const seenAt = new Date();
  // An hour ahead, so no slow run can outlast it: the real clock is what "online" is measured against.
  const here = new Date(Date.now() + 3_600_000);
  await touchPresence(project.id, presenceKey({ userId, visitorHash: null }), here);
  await prisma.conversationMessage.update({ where: { id: reply.id }, data: { seenAt, emailStatus: "BOUNCED", emailError: "Mailbox full" } });
  await prisma.conversationMessage.updateMany({ where: { conversation: { projectId: project.id }, author: "USER" }, data: { fromAddress: "e2e-colleague@example.com" } });
  await call(markConversationRead, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { number: 1, seen: new Date().toISOString() });
  const shown = await call(getConversation, context, { number: 1 });
  expect(shown).toMatchObject({
    unread: false,
    messages: [{ fromAddress: "e2e-colleague@example.com" }, { seenAt, emailStatus: "bounced", emailError: "Mailbox full" }],
  });
  expect(new Date(shown.onlineUntil!)).toEqual(new Date(here.getTime() + ONLINE_FOR_MS));
});

test("a search finds conversations by number, subject, person and what their messages and notes say, newest first, within the other filters", async () => {
  const { context, project } = await setup();
  // #1: Sam, from the app, at Acme.
  await call(createConversation, context, { user: sam, body: "The export button does nothing." });
  await prisma.ssoIdentity.update({ where: { projectId_externalId: { projectId: project.id, externalId: sam.id } }, data: { properties: { company: "Acme Corp" } } });
  // #2: an address; the team answers, then leaves a note.
  await call(createConversation, context, { email: "e2e-asker@example.com", body: "Second" });
  const long = `${"Thanks for writing in. ".repeat(4)}REFUNDS take five days\nto arrive, ${"and then some more. ".repeat(10)}`;
  await call(replyToConversation, context, { number: 2, body: long });
  await call(replyToConversation, context, { number: 2, body: "They are on the legacy plan, 100% sure", note: true });
  // #3: spam. #4: closed, the text in its subject only. #5: someone else's, with a wildcard's text.
  await call(createConversation, context, { email: "e2e-spammer@example.com", body: "Cheap refund here" });
  await call(updateConversation, context, { number: 3, spam: true });
  await call(createConversation, context, { email: "e2e-other@example.com", subject: "Refund please", body: "Hello" });
  await call(updateConversation, context, { number: 4, status: "closed" });
  await call(createConversation, context, { email: "e2e-fifth@example.com", body: "Nothing_here at 100 percent" });
  // An address one of the app's users has, verified: at that user's company.
  await call(createConversation, context, { email: sam.email, body: "From my mail" });
  await prisma.conversation.update({ where: { projectId_number: { projectId: project.id, number: 6 } }, data: { emailVerified: true, name: "Samantha Lee" } });

  const found = async (input: z.input<typeof listConversations.input>) => (await call(listConversations, context, input)).conversations;
  const numbers = async (input: z.input<typeof listConversations.input>) => (await found(input)).map((c) => c.number);

  // In a message (the team's) and in a subject, whatever the case; not the spam one. The newest message first.
  const refunds = await found({ q: "refund" });
  expect(refunds.map((c) => c.number)).toEqual([4, 2]);
  expect(refunds[0]!.match).toBeNull();
  expect(refunds[1]!.match).toMatchObject({ author: "team", note: false });
  // One line, around the text, cut at both ends, between words.
  expect(refunds[1]!.match!.snippet).toMatch(/^…in\. Thanks for writing in\. REFUNDS take five days to arrive, and then some more\. .* (and|then|some|more\.)…$/);
  expect(refunds[1]!.match!.snippet.length).toBeLessThanOrEqual(162);
  // A short message whole; of two with the text, the newer.
  expect((await found({ q: "legacy plan" })).map((c) => [c.number, c.match?.note, c.match?.snippet])).toEqual([[2, true, "They are on the legacy plan, 100% sure"]]);
  const later = await prisma.conversationMessage.create({
    data: { projectId: project.id, conversationId: (await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id, number: 2 } })).id, author: "TEAM", channel: "APP", body: "Moved off the Legacy Plan", note: true, createdAt: new Date(Date.now() + 60_000) },
  });
  expect((await found({ q: "legacy plan" }))[0]!.match).toMatchObject({ messageId: later.id, snippet: "Moved off the Legacy Plan" });
  await prisma.conversationMessage.delete({ where: { id: later.id } });
  expect(await numbers({ q: "refund", status: "closed" })).toEqual([4]);
  expect(await numbers({ q: "refund", spam: "true" })).toEqual([3]);
  expect(await call(listConversations, context, { q: "e", limit: 2 })).toMatchObject({ conversations: [{ number: 6 }, { number: 5 }], nextCursor: "2" });

  // Its number, with # or without; the person's name, email and company.
  expect(await numbers({ q: "#4" })).toEqual([4]);
  expect(await numbers({ q: "4" })).toEqual([4]);
  expect(await numbers({ q: "E2E-ASKER" })).toEqual([2]);
  expect(await numbers({ q: "samantha" })).toEqual([6]);
  expect(await numbers({ q: "acme" })).toEqual([6, 1]);
  // A name an unverified address came with isn't shown, so it isn't found.
  await prisma.conversation.update({ where: { projectId_number: { projectId: project.id, number: 6 } }, data: { emailVerified: false } });
  expect(await numbers({ q: "samantha" })).toEqual([]);
  expect(await numbers({ q: "acme" })).toEqual([1]);

  // Wildcards are text; nothing found is an empty page; no text is no search.
  expect(await numbers({ q: "100%" })).toEqual([2]);
  expect(await numbers({ q: "nothing_" })).toEqual([5]);
  expect(await call(listConversations, context, { q: "zebra" })).toEqual({ conversations: [], nextCursor: null, total: 0 });
  expect(await numbers({ q: "  " })).toEqual([6, 5, 4, 2, 1]);
  expect((await found({}))[0]!.match).toBeNull();

  // Another project's messages are never found.
  const other = await setup();
  await call(createConversation, other.context, { email: "e2e-elsewhere@example.com", body: "A refund, elsewhere" });
  expect(await numbers({ q: "refund" })).toEqual([4, 2]);
  await expect(call(listConversations, context, { q: "x".repeat(201) })).rejects.toThrow(OperationError);
});

test("a search finds who a conversation is with as the Inbox shows them: an account by its name, address and company (a teammate's too), never by a placeholder address", async () => {
  const { context, project, owner } = await setup();
  const projectId = project.id;
  const numbers = async (q: string) => (await call(listConversations, context, { q })).conversations.map((c) => c.number);
  const conversation = (number: number, userId: string) => prisma.conversation.create({ data: { projectId, number, subject: `Subject ${number}`, origin: "WIDGET", userId } });

  // #1: someone from the app: their name, and the address the app gave (their account's own is a placeholder).
  await call(createConversation, context, { user: { id: "user-7", name: "Zoe Quill", email: "e2e-zoe@example.com" }, body: "Hello" });
  const zoe = await prisma.user.findFirstOrThrow({ where: { ssoIdentity: { projectId, externalId: "user-7" } }, select: { email: true } });
  expect(await numbers("zoe quill")).toEqual([1]);
  expect(await numbers("E2E-ZOE@")).toEqual([1]);
  expect(await numbers(zoe.email)).toEqual([]);

  // #2: a portal account, with the verified address someone from the app at Globex has: its name, address and their company.
  await upsertProjectUser(projectId, "cy", { name: "Cy", email: "e2e-cy@example.com", properties: { company: "Globex" } });
  const pat = await signUp("Pat Portal", "e2e-cy@example.com");
  await conversation(2, pat.id);
  expect(await numbers("pat portal")).toEqual([2]);
  expect(await numbers("e2e-cy")).toEqual([2]);
  expect(await numbers("globex")).toEqual([2]);
  // Unverified, the address isn't known to be theirs: no company.
  await prisma.user.update({ where: { id: pat.id }, data: { emailVerified: false } });
  expect(await numbers("globex")).toEqual([]);
  // A deleted account's address isn't shown.
  await prisma.user.update({ where: { id: pat.id }, data: { deletedAt: new Date() } });
  expect(await numbers("e2e-cy")).toEqual([]);

  // #3: a teammate's own, whose address someone from the app at Hooli has: that user's company, as the Inbox shows it.
  await upsertProjectUser(projectId, "twin", { name: "Twin", email: owner.email, properties: { company: "Hooli" } });
  await conversation(3, owner.id);
  expect(await numbers("hooli")).toEqual([3]);
  expect(await numbers(owner.email)).toEqual([3]);

  // Once the project's text companies are records: by the companies the Inbox shows, not a text written alone since.
  const initech = await prisma.company.create({ data: { projectId, name: "Initech" } });
  const cy = await prisma.ssoIdentity.findFirstOrThrow({ where: { projectId, externalId: "cy" }, select: { userId: true } });
  await prisma.companyMember.create({ data: { companyId: initech.id, userId: cy.userId, source: "API" } });
  const zoeId = (await prisma.ssoIdentity.findFirstOrThrow({ where: { projectId, externalId: "user-7" }, select: { userId: true } })).userId;
  await prisma.companyMember.create({ data: { companyId: initech.id, userId: zoeId, source: "API" } });
  await prisma.user.update({ where: { id: pat.id }, data: { emailVerified: true, deletedAt: null } });
  // Zoe's text written alone (as a release before CO1 did): no record of it.
  await prisma.ssoIdentity.updateMany({ where: { projectId, externalId: "user-7" }, data: { properties: { company: "Umbrella" } } });
  expect(await numbers("umbrella")).toEqual([1]);
  await prisma.project.update({ where: { id: projectId }, data: { textCompaniesMovedAt: new Date() } });
  // #1 by their own, #2 by the address's; the text alone no longer.
  expect(await numbers("initech")).toEqual([2, 1]);
  expect(await numbers("umbrella")).toEqual([]);
});

test("message text is searched through the index of a project's messages by their text's trigrams", async () => {
  const index = "conversation_message_project_body_trgm_idx";
  expect(await prisma.$queryRaw`SELECT indisvalid AS valid, pg_get_indexdef(indexrelid) AS built FROM pg_index WHERE indexrelid = ${index}::regclass`).toEqual([
    { valid: true, built: `CREATE INDEX ${index} ON public.conversation_message USING gin ("projectId", body gin_trgm_ops)` },
  ]);
  // Text alone, without reading the table: only this index can answer it. (With so few messages, Postgres reads a
  // project's through the index on `projectId` whatever the text.)
  const [, plan] = await prisma.$transaction([
    prisma.$executeRaw`SET LOCAL enable_seqscan = off`,
    prisma.$queryRaw`EXPLAIN SELECT 1 FROM conversation_message WHERE body ILIKE '%refund%'`,
  ]);
  expect(JSON.stringify(plan)).toContain(`Bitmap Index Scan on ${index}`);
});

test("webhooks hear of new conversations and of the user's messages, not the team's replies", async () => {
  const { context, owner } = await setup();
  await prisma.webhook.create({
    data: {
      projectId: context.projectId,
      url: hooks.url,
      secret: "secret",
      events: ["conversation.created", "conversation.message_created"],
      createdById: owner.id,
    },
  });
  await call(createConversation, context, { user: sam, body: "Help" });
  await call(replyToConversation, context, { number: 1, body: "On it" });
  await call(replyToConversation, context, { number: 1, body: "Thanks", author: { id: sam.id } });

  const deliveries = await prisma.webhookDelivery.findMany({
    where: { webhook: { projectId: context.projectId } },
    orderBy: { createdAt: "asc" },
    select: { event: true, payload: true },
  });
  expect(deliveries.map((d) => d.event)).toEqual(["conversation.created", "conversation.message_created"]);
  expect(deliveries[1]!.payload).toMatchObject({ data: { conversation: 1, message: { author: "user", body: "Thanks" } } });
});

test("the team links a conversation to the posts it's about; merging a post takes its link along", async () => {
  const { context } = await setup();
  await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  await call(createConversation, context, { user: sam, body: "And to Excel?" });
  const author = { id: "user-7", name: "Ann" };
  const csv = await call(createPost, context, { board: "feature-requests", title: "CSV export", author });
  const excel = await call(createPost, context, { board: "feature-requests", title: "Excel export", author });

  expect(await call(linkConversationPost, context, { number: 1, post: excel.number })).toEqual({
    posts: [{ number: excel.number, title: "Excel export", status: "open" }],
  });
  // Twice is once.
  await call(linkConversationPost, context, { number: 1, post: excel.number });
  await call(linkConversationPost, context, { number: 1, post: csv.number });
  expect((await call(getConversation, context, { number: 1 })).posts.map((p) => p.number)).toEqual([excel.number, csv.number]);

  // #2 only about the one that's merged.
  await call(linkConversationPost, context, { number: 2, post: excel.number });

  // Merged into the other: one link each, to the post that's left.
  await call(mergePost, context, { number: excel.number, into: csv.number });
  expect((await call(getConversation, context, { number: 1 })).posts).toEqual([{ number: csv.number, title: "CSV export", status: "open" }]);
  expect((await call(getConversation, context, { number: 2 })).posts).toEqual([{ number: csv.number, title: "CSV export", status: "open" }]);
  await expect(call(linkConversationPost, context, { number: 1, post: excel.number })).rejects.toThrow(
    new OperationError(409, "merged", `#${excel.number} was merged into #${csv.number}: link that one`),
  );

  expect(await call(unlinkConversationPost, context, { number: 1, post: csv.number })).toEqual({ posts: [] });
});

test("two merges of one post at once: one goes through, the other is refused, and its links follow the one that did", async () => {
  const { context } = await setup();
  await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  const author = { id: "user-7", name: "Ann" };
  const [a, b, c] = [
    await call(createPost, context, { board: "feature-requests", title: "Export", author }),
    await call(createPost, context, { board: "feature-requests", title: "CSV export", author }),
    await call(createPost, context, { board: "feature-requests", title: "Excel export", author }),
  ];
  await call(linkConversationPost, context, { number: 1, post: a.number });
  const results = await Promise.allSettled([
    call(mergePost, context, { number: a.number, into: b.number }),
    call(mergePost, context, { number: a.number, into: c.number }),
  ]);
  const done = results.flatMap((result) => (result.status === "fulfilled" ? [result.value.into] : []));
  expect(done).toHaveLength(1);
  expect((await call(getConversation, context, { number: 1 })).posts.map((p) => p.number)).toEqual(done);
});

test("a vote taken back during a merge waits for it, then finds the post merged: no deadlock", async () => {
  const { context } = await setup();
  const author = { id: "user-7", name: "Ann" };
  const a = await call(createPost, context, { board: "feature-requests", title: "Export", author });
  const b = await call(createPost, context, { board: "feature-requests", title: "CSV export", author });
  const voter = { id: "user-8", name: "Bea" };
  await call(setVote, context, { number: a.number, voted: true, author: voter });
  const id = async (number: number) => (await prisma.post.findFirstOrThrow({ where: { projectId: context.projectId, number } })).id;
  const [from, to] = [await id(a.number), await id(b.number)];

  // A merge, step by step as mergePosts takes it: the post's row first, then its votes.
  let unvoted: Promise<unknown> = Promise.resolve();
  await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM post WHERE id = ${from} FOR NO KEY UPDATE`;
      unvoted = call(setVote, context, { number: a.number, voted: false, author: voter }).catch((error: unknown) => error);
      // Until it waits for a lock (this merge's), so the votes are moved while it does.
      await expect
        .poll(async () => (await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)[0]!.n)
        .toBeGreaterThan(0);
      await tx.vote.deleteMany({ where: { postId: from } });
      await tx.post.update({ where: { id: from }, data: { duplicateOfId: to, voteCount: 0 } });
    },
    { timeout: 10_000 },
  );
  expect(await unvoted).toEqual(new OperationError(409, "merged", "This post was merged into another one; vote there instead"));
});

test("snoozed till a time: out of the list (but snoozed=true) till the user writes, or the time passes and the wake job opens it", async () => {
  const { context } = await setup();
  await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  await call(replyToConversation, context, { number: 1, body: "Looking into it" });
  const later = new Date(Date.now() + 3 * 3_600_000);
  expect((await call(updateConversation, context, { number: 1, snoozedUntil: later.toISOString() })).snoozedUntil).toEqual(later);
  const listed = async (snoozed?: boolean) =>
    (await call(listConversations, context, { ...(snoozed !== undefined && { snoozed: String(snoozed) }) })).conversations.map((c) => c.number);
  // Left out when asked, the only ones when asked for, and among the rest otherwise.
  expect([await listed(false), await listed(true), await listed()]).toEqual([[], [1], [1]]);
  // Not to a time gone by, nor past a year.
  await expect(call(updateConversation, context, { number: 1, snoozedUntil: new Date(Date.now() - 60_000).toISOString() })).rejects.toMatchObject({ status: 400 });
  await expect(call(updateConversation, context, { number: 1, snoozedUntil: new Date(Date.now() + 400 * 86_400_000).toISOString() })).rejects.toMatchObject({ status: 400 });

  // Sam writes: it's awake and open.
  await call(replyToConversation, context, { number: 1, body: "Any news?", author: { id: "user-42" } });
  expect(await call(getConversation, context, { number: 1 })).toMatchObject({ status: "open", snoozedUntil: null });
  expect(await listed(false)).toEqual([1]);

  // Snoozed again while waiting on Sam; its time passes: the wake job opens it.
  await call(replyToConversation, context, { number: 1, body: "Tomorrow" });
  await call(updateConversation, context, { number: 1, snoozedUntil: later.toISOString() });
  await prisma.conversation.updateMany({ where: { projectId: context.projectId }, data: { snoozedUntil: new Date(Date.now() - 1000) } });
  expect(await handlers.wakeConversations({}, { info: () => {}, warn: () => {} })).toEqual({ woken: 1 });
  expect(await call(getConversation, context, { number: 1 })).toMatchObject({ status: "open", snoozedUntil: null });
  // A teammate replies to it while it's snoozed, and sets it Open again by hand: still snoozed (the team's own message).
  await call(replyToConversation, context, { number: 1, body: "Monday then" });
  await call(updateConversation, context, { number: 1, snoozedUntil: later.toISOString() });
  await call(replyToConversation, context, { number: 1, body: "Noted" });
  await call(updateConversation, context, { number: 1, status: "open" });
  expect(await handlers.wakeConversations({}, { info: () => {}, warn: () => {} })).toEqual({ woken: 0 });
  // Sam writes, through a release from before (it opens it but leaves the snooze): the wake job opens it all the same.
  const { id } = await prisma.conversation.findFirstOrThrow({ where: { projectId: context.projectId } });
  // In the same millisecond as the snooze, even.
  const { snoozedAt } = await prisma.conversation.findUniqueOrThrow({ where: { id } });
  await prisma.conversationMessage.create({ data: { conversationId: id, projectId: context.projectId, author: "USER", channel: "API", body: "Still there?", createdAt: snoozedAt! } });
  await prisma.conversation.updateMany({ where: { projectId: context.projectId }, data: { status: "OPEN", waitingSince: new Date(), lastMessageAt: new Date(Date.now() + 1000) } });
  expect(await listed(false)).toEqual([]);
  expect(await handlers.wakeConversations({}, { info: () => {}, warn: () => {} })).toEqual({ woken: 1 });
  expect(await call(getConversation, context, { number: 1 })).toMatchObject({ status: "open", snoozedUntil: null });
  // Its time passed, and the team replies before the job ran: answered, so the job leaves it waiting on Sam.
  await call(updateConversation, context, { number: 1, snoozedUntil: later.toISOString() });
  await prisma.conversation.updateMany({ where: { projectId: context.projectId }, data: { snoozedUntil: new Date(Date.now() - 1000) } });
  await call(replyToConversation, context, { number: 1, body: "Here's the fix" });
  expect(await handlers.wakeConversations({}, { info: () => {}, warn: () => {} })).toEqual({ woken: 0 });
  expect(await call(getConversation, context, { number: 1 })).toMatchObject({ status: "waiting", snoozedUntil: null });
  // Its time passed, and Wake now before the job ran: open, not left waiting with nothing to open it.
  await call(replyToConversation, context, { number: 1, body: "Soon" });
  await prisma.conversation.updateMany({ where: { projectId: context.projectId }, data: { snoozedUntil: new Date(Date.now() - 1000) } });
  expect(await call(updateConversation, context, { number: 1, snoozedUntil: null })).toMatchObject({ status: "open", snoozedUntil: null });
  // Null wakes it by hand: open again, as when its time passes, though it waited on Sam.
  await call(replyToConversation, context, { number: 1, body: "Still on it" });
  await call(updateConversation, context, { number: 1, snoozedUntil: later.toISOString() });
  expect(await call(updateConversation, context, { number: 1, snoozedUntil: null })).toMatchObject({ status: "open", snoozedUntil: null });
  // Closed while snoozed: done with, so its snooze ends and the wake job leaves it closed.
  await call(updateConversation, context, { number: 1, snoozedUntil: later.toISOString() });
  expect(await call(updateConversation, context, { number: 1, status: "closed" })).toMatchObject({ status: "closed", snoozedUntil: null });
  await prisma.conversation.updateMany({ where: { projectId: context.projectId }, data: { snoozedUntil: new Date(Date.now() - 1000) } });
  expect(await handlers.wakeConversations({}, { info: () => {}, warn: () => {} })).toEqual({ woken: 0 });
  expect((await call(getConversation, context, { number: 1 })).status).toBe("closed");
  // A snooze left on it while closed (by a release from before): the API doesn't call it snoozed, and lists it with the rest.
  await prisma.conversation.updateMany({ where: { projectId: context.projectId }, data: { snoozedUntil: later } });
  expect((await call(getConversation, context, { number: 1 })).snoozedUntil).toBeNull();
  expect([await listed(false), await listed(true)]).toEqual([[1], []]);
  // With a status asked for too: that status still holds, though another (open) is snoozed.
  await call(createConversation, context, { user: sam, body: "And PDFs?" });
  await call(updateConversation, context, { number: 2, snoozedUntil: later.toISOString() });
  expect((await call(listConversations, context, { status: "closed", snoozed: "true" })).conversations).toEqual([]);
  expect((await call(listConversations, context, { status: "open", snoozed: "true" })).conversations.map((c) => c.number)).toEqual([2]);
  await prisma.conversation.deleteMany({ where: { projectId: context.projectId, number: 2 } });
  expect((await call(listConversations, context, { status: "open", snoozed: "false" })).conversations).toEqual([]);
  // Opened again: that snooze doesn't come back with it.
  expect(await call(updateConversation, context, { number: 1, status: "open" })).toMatchObject({ status: "open", snoozedUntil: null });
  expect(await listed(false)).toEqual([1]);
  await call(updateConversation, context, { number: 1, status: "closed" });
  // Nor does the wake job leave one there, past or to come.
  await prisma.conversation.updateMany({ where: { projectId: context.projectId }, data: { snoozedUntil: later } });
  await handlers.wakeConversations({}, { info: () => {}, warn: () => {} });
  expect((await prisma.conversation.findFirstOrThrow({ where: { projectId: context.projectId } })).snoozedUntil).toBeNull();
  // Closed, it isn't snoozed; opened in the same change, it is.
  await expect(call(updateConversation, context, { number: 1, snoozedUntil: later.toISOString() })).rejects.toThrow(
    new OperationError(409, "closed", "A closed conversation isn't snoozed"),
  );
  expect(await call(updateConversation, context, { number: 1, status: "open", snoozedUntil: later.toISOString() })).toMatchObject({ status: "open", snoozedUntil: later });
  // Spam isn't snoozed either, nor marked spam and snoozed at once. Marked spam as its snooze is cleared: not opened.
  await call(replyToConversation, context, { number: 1, body: "Over to you" });
  expect(await call(updateConversation, context, { number: 1, snoozedUntil: null, spam: true })).toMatchObject({ status: "waiting", spam: true });
  await expect(call(updateConversation, context, { number: 1, snoozedUntil: later.toISOString() })).rejects.toThrow(new OperationError(409, "spam", "Spam isn't snoozed"));
  await call(updateConversation, context, { number: 1, spam: false });
  await expect(call(updateConversation, context, { number: 1, spam: true, snoozedUntil: later.toISOString() })).rejects.toMatchObject({ status: 409 });
  // Spam with a snooze left on it (by a release from before): not called snoozed, nor listed as such.
  await prisma.conversation.updateMany({ where: { projectId: context.projectId, number: 1 }, data: { spam: true, snoozedUntil: later } });
  expect((await call(getConversation, context, { number: 1 })).snoozedUntil).toBeNull();
  const spamListed = async (snoozed: string) => (await call(listConversations, context, { spam: "true", snoozed })).conversations.map((c) => c.number);
  expect([await spamListed("true"), await spamListed("false")]).toEqual([[], [1]]);
  await prisma.conversation.updateMany({ where: { projectId: context.projectId, number: 1 }, data: { spam: false, snoozedUntil: null } });
  // One left over from before (spam, its snooze gone by): the wake job lets go of it, and doesn't open it.
  await call(replyToConversation, context, { number: 1, body: "Waiting on you" });
  await prisma.conversation.updateMany({ where: { projectId: context.projectId }, data: { spam: true, snoozedUntil: new Date(Date.now() - 1000) } });
  expect(await handlers.wakeConversations({}, { info: () => {}, warn: () => {} })).toEqual({ woken: 0 });
  expect(await prisma.conversation.findFirstOrThrow({ where: { projectId: context.projectId } })).toMatchObject({ status: "WAITING", snoozedUntil: null });
});

test("a snoozed conversation isn't counted as open (the sidebar, the tab's title, Home) till its time passes", async () => {
  const { context, owner, project } = await setup();
  await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  const counts = async () => [
    (await listMyProjects(owner.id)).find((p) => p.slug === project.slug)!.openConversations,
    (await homeOverview(project.id, project.slug)).replies?.total ?? 0,
  ];
  expect(await counts()).toEqual([1, 1]);
  await call(updateConversation, context, { number: 1, snoozedUntil: new Date(Date.now() + 3_600_000).toISOString() });
  expect(await counts()).toEqual([0, 0]);
  // Its time passed (before the wake job runs): counted again.
  await prisma.conversation.updateMany({ where: { projectId: project.id }, data: { snoozedUntil: new Date(Date.now() - 1000) } });
  expect(await counts()).toEqual([1, 1]);
});

test("waking a snoozed conversation while a message is being added to it: neither waits on the other into a deadlock", async () => {
  const { context } = await setup();
  await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  await call(updateConversation, context, { number: 1, snoozedUntil: new Date(Date.now() + 3_600_000).toISOString() });
  const { id } = await prisma.conversation.findFirstOrThrow({ where: { projectId: context.projectId } });
  // A message's insert holds its conversation's key share lock, as addMessage's does before it updates the conversation.
  let woken: Promise<unknown> = Promise.resolve();
  await prisma.$transaction(
    async (tx) => {
      await tx.conversationMessage.create({ data: { conversationId: id, projectId: context.projectId, author: "USER", channel: "API", body: "Still there?" } });
      let settled = false;
      woken = call(updateConversation, context, { number: 1, snoozedUntil: null })
        .catch((error: unknown) => error)
        .finally(() => (settled = true));
      // Until the wake is done, or waits for a lock (this one's): then this transaction updates the conversation, as addMessage does.
      await expect
        .poll(async () => settled || (await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)[0]!.n > 0, { timeout: 5000 })
        .toBe(true);
      await tx.conversation.update({ where: { id }, data: { lastMessageAt: new Date() } });
    },
    { timeout: 10_000 },
  );
  expect(await woken).toMatchObject({ number: 1, snoozedUntil: null });
});

test("Send and close: the team's reply closes it (not waiting on the user), ending a snooze; only the team's reply closes", async () => {
  const { context } = await setup();
  await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  await call(updateConversation, context, { number: 1, snoozedUntil: new Date(Date.now() + 3_600_000).toISOString() });
  expect(await call(replyToConversation, context, { number: 1, body: "Yes: Reports, then Export.", close: true })).toMatchObject({ author: "team" });
  expect(await call(getConversation, context, { number: 1 })).toMatchObject({ status: "closed", waitingSince: null, snoozedUntil: null });
  await expect(call(replyToConversation, context, { number: 1, body: "Note", note: true, close: true })).rejects.toThrow(
    new OperationError(400, "invalid_input", "Only the team's reply closes a conversation"),
  );
  // Sam writes again: open, as always.
  await call(replyToConversation, context, { number: 1, body: "Thanks!", author: { id: "user-42" } });
  expect((await call(getConversation, context, { number: 1 })).status).toBe("open");
});

test("a follow-up the team didn't see (written after the latest message on their page) keeps it open, though it came before Send", async () => {
  const { context } = await setup();
  const started = await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  // The team's page shows Sam's question; while they type, Sam writes again.
  const seen = started.messages.at(-1)!.createdAt;
  await new Promise((resolve) => setTimeout(resolve, 5));
  await call(replyToConversation, context, { number: 1, body: "Also, can I export to PDF?", author: { id: "user-42" } });
  expect(await call(replyToConversation, context, { number: 1, body: "Yes: Reports, then Export.", close: true, seen: seen.toISOString() })).toMatchObject({ closed: false });
  expect((await call(getConversation, context, { number: 1 })).status).toBe("open");
  // Having seen it, Send and close closes.
  const latest = (await call(getConversation, context, { number: 1 })).messages.at(-1)!.createdAt;
  expect(await call(replyToConversation, context, { number: 1, body: "PDF too, yes.", close: true, seen: latest.toISOString() })).toMatchObject({ closed: true });
  expect((await call(getConversation, context, { number: 1 })).status).toBe("closed");
});

test("the user's message being added as the team's Send and close runs: the team's waits for it, then keeps it open", async () => {
  const { context } = await setup();
  const started = await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  const seen = started.messages.at(-1)!.createdAt.toISOString();
  const { id } = await prisma.conversation.findFirstOrThrow({ where: { projectId: context.projectId } });
  let closed: Promise<unknown> = Promise.resolve();
  // Sam's message, as addMessage writes one: the message, then the conversation open, held till it commits.
  await prisma.$transaction(
    async (tx) => {
      const at = new Date();
      await tx.conversationMessage.create({ data: { conversationId: id, projectId: context.projectId, author: "USER", channel: "API", body: "One more thing", createdAt: at } });
      await tx.$executeRaw`UPDATE "conversation" SET "status" = 'OPEN', "waitingSince" = ${at}, "lastMessageAt" = ${at} WHERE "id" = ${id}`;
      closed = call(replyToConversation, context, { number: 1, body: "Here you go", close: true, seen });
      // Awaited below (a failure fails the test); not left unhandled meanwhile.
      closed.catch(() => {});
      // Till the team's reply waits for this one's lock: its row lock on the conversation, nothing else.
      await expect
        .poll(
          async () =>
            (
              await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%FOR NO KEY UPDATE%'`
            )[0]!.n,
          { timeout: 5000 },
        )
        .toBe(1);
    },
    { timeout: 10_000 },
  );
  // Sent (not failed), and not closed.
  expect(await closed).toMatchObject({ author: "team", body: "Here you go", closed: false });
  expect((await call(getConversation, context, { number: 1 })).status).toBe("open");
});

test("the same through the API, which doesn't say what it saw: the latest message as the reply was asked for stands for it", async () => {
  const { context } = await setup();
  await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  const { id } = await prisma.conversation.findFirstOrThrow({ where: { projectId: context.projectId } });
  let closed: Promise<unknown> = Promise.resolve();
  // Sam's message, as addMessage writes one: the message, then the conversation open, held till it commits.
  await prisma.$transaction(
    async (tx) => {
      const at = new Date();
      await tx.conversationMessage.create({ data: { conversationId: id, projectId: context.projectId, author: "USER", channel: "API", body: "One more thing", createdAt: at } });
      await tx.$executeRaw`UPDATE "conversation" SET "status" = 'OPEN', "waitingSince" = ${at}, "lastMessageAt" = ${at} WHERE "id" = ${id}`;
      closed = call(replyToConversation, context, { number: 1, body: "Here you go", close: true });
      // Awaited below (a failure fails the test); not left unhandled meanwhile.
      closed.catch(() => {});
      // Till the team's reply waits for this one's lock: its row lock on the conversation, nothing else.
      await expect
        .poll(
          async () =>
            (
              await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%FOR NO KEY UPDATE%'`
            )[0]!.n,
          { timeout: 5000 },
        )
        .toBe(1);
    },
    { timeout: 10_000 },
  );
  // Sent (not failed), and not closed.
  expect(await closed).toMatchObject({ author: "team", body: "Here you go", closed: false });
  expect((await call(getConversation, context, { number: 1 })).status).toBe("open");
});

test("plain Send too: a follow-up the team didn't see keeps it open and waiting on the team, with the time it's waited since", async () => {
  const { context } = await setup();
  const started = await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  const seen = started.messages.at(-1)!.createdAt;
  await new Promise((resolve) => setTimeout(resolve, 5));
  await call(replyToConversation, context, { number: 1, body: "Also, PDF?", author: { id: "user-42" } });
  expect(await call(replyToConversation, context, { number: 1, body: "Yes: Reports, then Export.", seen: seen.toISOString() })).toMatchObject({ keptOpen: true });
  // Open, waiting since Sam's first message (not waiting on Sam).
  expect(await call(getConversation, context, { number: 1 })).toMatchObject({ status: "open", waitingSince: started.waitingSince });
  // Having seen the follow-up: waiting on Sam.
  const latest = (await call(getConversation, context, { number: 1 })).messages.at(-1)!.createdAt;
  await call(replyToConversation, context, { number: 1, body: "PDF too.", seen: latest.toISOString() });
  expect(await call(getConversation, context, { number: 1 })).toMatchObject({ status: "waiting", waitingSince: null });
});

test("a follow-up another teammate has answered since isn't unanswered: Send and close with an older view closes", async () => {
  const { context } = await setup();
  const started = await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  // A started writing seeing Sam's question; Sam wrote again, and B answered it.
  const seenByA = started.messages.at(-1)!.createdAt;
  await new Promise((resolve) => setTimeout(resolve, 5));
  await call(replyToConversation, context, { number: 1, body: "Also, PDF?", author: { id: "user-42" } });
  await call(replyToConversation, context, { number: 1, body: "PDF too, yes." });
  expect(await call(replyToConversation, context, { number: 1, body: "Reports, then Export.", close: true, seen: seenByA.toISOString() })).toMatchObject({
    closed: true,
    keptOpen: false,
  });
  expect((await call(getConversation, context, { number: 1 })).status).toBe("closed");
});

test("two teammates replying without having seen a follow-up: neither closes it (one kept it open, the other doesn't close it)", async () => {
  const { context } = await setup();
  const started = await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  const seen = started.messages.at(-1)!.createdAt.toISOString();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await call(replyToConversation, context, { number: 1, body: "Also, PDF?", author: { id: "user-42" } });
  expect(await call(replyToConversation, context, { number: 1, body: "B: Reports, then Export.", seen })).toMatchObject({ keptOpen: true });
  expect(await call(replyToConversation, context, { number: 1, body: "A: Reports, then Export.", close: true, seen })).toMatchObject({ keptOpen: true, closed: false });
  expect((await call(getConversation, context, { number: 1 })).status).toBe("open");
});

test("a conversation a teammate closed isn't kept open by a reply that didn't see the latest: nor said to be", async () => {
  const { context } = await setup();
  const started = await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  const seen = started.messages.at(-1)!.createdAt.toISOString();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await call(replyToConversation, context, { number: 1, body: "Also, PDF?", author: { id: "user-42" } });
  await call(updateConversation, context, { number: 1, status: "closed" });
  expect(await call(replyToConversation, context, { number: 1, body: "Reports, then Export.", seen })).toMatchObject({ keptOpen: false });
});

test("a teammate who saw the follow-up closes it, after another's reply that hadn't seen it kept it open", async () => {
  const { context } = await setup();
  const started = await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  const before = started.messages.at(-1)!.createdAt.toISOString();
  await new Promise((resolve) => setTimeout(resolve, 5));
  const followUp = await call(replyToConversation, context, { number: 1, body: "Also, PDF?", author: { id: "user-42" } });
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(await call(replyToConversation, context, { number: 1, body: "B: Reports, then Export.", seen: before })).toMatchObject({ keptOpen: true });
  expect(await call(replyToConversation, context, { number: 1, body: "C: PDF too.", close: true, seen: followUp.createdAt.toISOString() })).toMatchObject({
    keptOpen: false,
    closed: true,
  });
  expect((await call(getConversation, context, { number: 1 })).status).toBe("closed");
});

test("a message waiting while another is written to its conversation takes its time once it's its turn: never older than what's been seen", async () => {
  const { context } = await setup();
  await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  const { id } = await prisma.conversation.findFirstOrThrow({ where: { projectId: context.projectId } });
  let written: Promise<{ createdAt: Date }> | undefined;
  let released = new Date();
  await prisma.$transaction(
    async (tx) => {
      // Another message being written: it holds the conversation, as addMessage does.
      await tx.$queryRaw`SELECT id FROM conversation WHERE id = ${id} FOR NO KEY UPDATE`;
      written = call(replyToConversation, context, { number: 1, body: "Also, PDF?", author: { id: "user-42" } });
      // Its failure is reported by the await below, not as unhandled meanwhile.
      written.catch(() => {});
      await expect
        .poll(async () => (await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)[0]!.n)
        .toBeGreaterThan(0);
      await new Promise((resolve) => setTimeout(resolve, 20));
      released = new Date();
    },
    { timeout: 10_000 },
  );
  expect((await written!).createdAt.getTime()).toBeGreaterThanOrEqual(released.getTime());
});

test("a message comes after its conversation's latest, though that one's time is ahead of this server's clock", async () => {
  const { context } = await setup();
  await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  const ahead = new Date(Date.now() + 60_000);
  await prisma.conversationMessage.updateMany({ where: { projectId: context.projectId }, data: { createdAt: ahead } });
  const reply = await call(replyToConversation, context, { number: 1, body: "Reports, then Export." });
  expect(reply.createdAt.getTime()).toBe(ahead.getTime() + 1);
});

test("a reply kept open, its follow-up answered in it: set waiting on the user by hand, but not over a message of theirs after it", async () => {
  const { context } = await setup();
  const started = await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  const seen = started.messages.at(-1)!.createdAt.toISOString();
  await call(replyToConversation, context, { number: 1, body: "Also, PDF?", author: { id: "user-42" } });
  expect(await call(replyToConversation, context, { number: 1, body: "Reports, then Export; and yes, PDF too.", seen })).toMatchObject({ keptOpen: true });
  expect(await call(updateConversation, context, { number: 1, status: "waiting" })).toMatchObject({ status: "waiting", waitingSince: null });
  await call(replyToConversation, context, { number: 1, body: "Thanks! And Excel?", author: { id: "user-42" } });
  await expect(call(updateConversation, context, { number: 1, status: "waiting" })).rejects.toMatchObject({ status: 409, code: "unanswered" });
  // A note after it isn't an answer.
  await call(replyToConversation, context, { number: 1, body: "Ask the billing team", note: true });
  await expect(call(updateConversation, context, { number: 1, status: "waiting" })).rejects.toMatchObject({ status: 409 });
  expect(await call(getConversation, context, { number: 1 })).toMatchObject({ status: "open" });
});

test("a reply sent again with its requestId (a retry after a lost answer) gets the one already sent, and writes nothing", async () => {
  const { owner, context } = await setup();
  await call(createConversation, context, { user: sam, body: "Help" });
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: context.projectId };

  const first = await call(replyToConversation, team, { number: 1, body: "On it", requestId: "retry-1", close: true });
  expect(first).toMatchObject({ body: "On it", closed: true });
  // Its user writes again meanwhile: a repeat moves nothing.
  await call(replyToConversation, context, { number: 1, body: "Thanks!", author: { id: sam.id } });
  const before = await prisma.conversation.findFirstOrThrow({ where: { projectId: context.projectId, number: 1 } });

  const again = await call(replyToConversation, team, { number: 1, body: "On it", requestId: "retry-1", close: true });
  expect(again).toEqual({ ...first, keptOpen: undefined, closed: undefined });
  expect(again).not.toHaveProperty("closed");
  expect(await prisma.conversationMessage.count({ where: { conversationId: before.id, author: "TEAM" } })).toBe(1);
  expect(await prisma.conversation.findFirstOrThrow({ where: { id: before.id } })).toEqual(before);

  // Over the API too: the key's creator is the same writer.
  expect(await call(replyToConversation, context, { number: 1, body: "On it", requestId: "retry-1", close: true })).toMatchObject({ id: first.id });

  // The same id with another message is refused, and nothing is written.
  for (const changed of [{ body: "On it!" }, { body: "On it", note: true }]) {
    const refused = await call(replyToConversation, team, { number: 1, requestId: "retry-1", ...changed }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(OperationError);
    expect(refused).toMatchObject({ status: 409, message: "This requestId was already used for another reply" });
  }
  expect(await prisma.conversationMessage.count({ where: { conversationId: before.id } })).toBe(3);
});

test("requestIds are per conversation and writer, and a reply without one is written every time", async () => {
  const { owner, project, context } = await setup();
  await call(createConversation, context, { user: sam, body: "Help" });
  await call(createConversation, context, { user: sam, body: "More help" });
  const member = await addMember(project.id, "MEMBER");
  const as = (userId: string) => ({ actor: { kind: "user" as const, userId }, projectId: project.id });

  const sent = [
    await call(replyToConversation, as(owner.id), { number: 1, body: "On it", requestId: "same" }),
    await call(replyToConversation, as(owner.id), { number: 2, body: "On it", requestId: "same" }),
    await call(replyToConversation, as(member.id), { number: 1, body: "On it", requestId: "same" }),
    // Its user, written by the key: another writer.
    await call(replyToConversation, context, { number: 1, body: "On it", requestId: "same", author: { id: sam.id } }),
    await call(replyToConversation, as(owner.id), { number: 1, body: "No id" }),
    await call(replyToConversation, as(owner.id), { number: 1, body: "No id" }),
  ];
  expect(new Set(sent.map((message) => message.id)).size).toBe(6);
  expect(await prisma.conversationMessage.count({ where: { projectId: project.id } })).toBe(8);
});

test("a conversation gives each message's requestId to its own writer only", async () => {
  const { owner, project, context } = await setup();
  await call(createConversation, context, { user: sam, body: "Help" });
  const member = await addMember(project.id, "MEMBER");
  const as = (userId: string) => ({ actor: { kind: "user" as const, userId }, projectId: project.id });
  await call(replyToConversation, as(owner.id), { number: 1, body: "Mine", requestId: "mine" });
  await call(replyToConversation, as(member.id), { number: 1, body: "Theirs", requestId: "theirs" });
  await call(replyToConversation, context, { number: 1, body: "Thanks", requestId: "user", author: { id: sam.id } });
  await call(replyToConversation, as(owner.id), { number: 1, body: "No id" });

  const ids = async (who: Parameters<typeof call>[1]) => (await call(getConversation, who, { number: 1 })).messages.map((m) => [m.body, m.requestId]);
  expect(await ids(as(owner.id))).toEqual([["Help", null], ["Mine", "mine"], ["Theirs", null], ["Thanks", null], ["No id", null]]);
  // An API key's are its creator's.
  expect(await ids(context)).toEqual(await ids(as(owner.id)));
  expect(await ids(as(member.id))).toEqual([["Help", null], ["Mine", null], ["Theirs", "theirs"], ["Thanks", null], ["No id", null]]);
});

test("the same requestId sent at once leaves one message, and each gets it", async () => {
  const { owner, context } = await setup();
  await call(createConversation, context, { user: sam, body: "Help" });
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: context.projectId };

  const answers = await Promise.all(Array.from({ length: 5 }, () => call(replyToConversation, team, { number: 1, body: "On it", requestId: "at-once" })));
  expect(new Set(answers.map((message) => message.id)).size).toBe(1);
  expect(await prisma.conversationMessage.count({ where: { projectId: context.projectId, author: "TEAM" } })).toBe(1);
});

test("a requestId is a client's id: up to 100 letters, digits and . _ : -", async () => {
  const { context } = await setup();
  await call(createConversation, context, { user: sam, body: "Help" });
  for (const requestId of ["", "a b", "x".repeat(101), "ü"]) {
    await expect(call(replyToConversation, context, { number: 1, body: "On it", requestId })).rejects.toMatchObject({ status: 400 });
  }
  await expect(call(replyToConversation, context, { number: 1, body: "On it", requestId: "3f1c9b2e-7a4d:x_y." + "x".repeat(82) })).resolves.toMatchObject({ body: "On it" });
});

/** Who has it and whether it's priority, as the database has them. */
const owned = async (projectId: string) => prisma.conversation.findFirstOrThrow({ where: { projectId, number: 1 }, select: { handledBy: true, priority: true, status: true } });

test("conversations.update hands one to the AI and takes it back, and marks it priority: the conversation, lists and webhooks say so, and nothing else about it moves", async () => {
  const { context, owner } = await setup();
  await prisma.webhook.create({ data: { projectId: context.projectId, url: hooks.url, secret: "secret", events: ["conversation.created"], createdById: owner.id } });
  // The team's and not priority, as every conversation from before: webhooks are told so.
  expect(await call(createConversation, context, { user: sam, body: "Help" })).toMatchObject({ handledBy: "team", priority: false });
  const [created] = await prisma.webhookDelivery.findMany({ where: { webhook: { projectId: context.projectId } }, select: { payload: true } });
  expect(created!.payload).toMatchObject({ data: { number: 1, handledBy: "team", priority: false } });
  await call(updateConversation, context, { number: 1, assignee: owner.email });
  const before = await call(getConversation, context, { number: 1 });

  const numbers = async (view: "open" | "mine" | "ai") => (await call(listConversations, context, { view })).conversations.map((c) => c.number);
  const handed = await call(updateConversation, context, { number: 1, handledBy: "ai", priority: true });
  expect(handed).toMatchObject({ handledBy: "ai", priority: true, status: "open", assignee: { email: owner.email }, waitingSince: before.waitingSince });
  expect(await call(getConversation, context, { number: 1 })).toMatchObject({ handledBy: "ai", priority: true });
  // In With AI and none of the team's views; a list without a view has it, saying who has it.
  expect([await numbers("ai"), await numbers("open"), await numbers("mine")]).toEqual([[1], [], []]);
  expect((await call(listConversations, context, {})).conversations).toMatchObject([{ number: 1, handledBy: "ai", priority: true }]);

  // Each on its own: taking it over leaves the mark, unmarking leaves who has it.
  expect(await call(updateConversation, context, { number: 1, handledBy: "team" })).toMatchObject({ handledBy: "team", priority: true });
  expect([await numbers("ai"), await numbers("open"), await numbers("mine")]).toEqual([[], [1], [1]]);
  expect(await call(updateConversation, context, { number: 1, priority: false })).toMatchObject({ handledBy: "team", priority: false });
  await expect(call(updateConversation, context, { number: 1 })).rejects.toThrow("handledBy, priority");
});

test("a conversation the AI has isn't counted as waiting on the team: the sidebar, the tab's title, Home and the Inbox's numbers", async () => {
  const { context, owner, project } = await setup();
  await call(createConversation, context, { user: sam, body: "Can I export my reports?" });
  const counts = async () => [
    (await listMyProjects(owner.id)).find((p) => p.slug === project.slug)!.openConversations,
    (await homeOverview(project.id, project.slug)).replies?.total ?? 0,
    (await inboxStats(project.id)).waiting,
  ];
  expect(await counts()).toEqual([1, 1, 1]);
  await call(updateConversation, context, { number: 1, handledBy: "ai" });
  expect(await counts()).toEqual([0, 0, 0]);
  expect((await inboxStats(project.id)).oldest).toBeNull();
  await call(updateConversation, context, { number: 1, handledBy: "team" });
  expect(await counts()).toEqual([1, 1, 1]);
});

test("a teammate's reply takes it over from the AI; a note, the user's message, closing and reopening leave it with whoever had it", async () => {
  const { context } = await setup();
  await call(createConversation, context, { user: sam, body: "Help" });
  await call(updateConversation, context, { number: 1, handledBy: "ai" });
  const has = async () => (await owned(context.projectId)).handledBy;
  // Kept with the AI as its user writes, rather than handed over: nothing answers for the AI yet (W11).
  await prisma.workflow.create({ data: { projectId: context.projectId, name: "Keep", trigger: "about_to_hand_over", position: 0, actions: [{ kind: "dont_hand_over" }] } });

  // The team's note to itself is no reply, and the user writing is the AI's to answer.
  await call(replyToConversation, context, { number: 1, body: "Leave this one to the AI", note: true });
  await call(replyToConversation, context, { number: 1, body: "Anyone?", author: { id: sam.id } });
  expect(await has()).toBe("AI");
  // Closed, opened by hand, closed again and opened by the user's message: still the AI's.
  await call(updateConversation, context, { number: 1, status: "closed" });
  expect(await has()).toBe("AI");
  await call(updateConversation, context, { number: 1, status: "open" });
  await call(updateConversation, context, { number: 1, status: "closed" });
  await call(replyToConversation, context, { number: 1, body: "One more thing", author: { id: sam.id } });
  expect(await owned(context.projectId)).toMatchObject({ handledBy: "AI", status: "OPEN" });

  // A teammate replies: the team's, with the reply.
  await call(replyToConversation, context, { number: 1, body: "I'm on it" });
  expect(await owned(context.projectId)).toMatchObject({ handledBy: "TEAM", status: "WAITING" });
  // One the team took stays the team's when it closes and the user opens it again.
  await call(updateConversation, context, { number: 1, status: "closed" });
  await call(replyToConversation, context, { number: 1, body: "It's back", author: { id: sam.id } });
  expect(await owned(context.projectId)).toMatchObject({ handledBy: "TEAM", status: "OPEN" });

  // Handed back, then Send and close: the closing reply takes it over too.
  await call(updateConversation, context, { number: 1, handledBy: "ai" });
  await call(replyToConversation, context, { number: 1, body: "Fixed for good", close: true });
  expect(await owned(context.projectId)).toMatchObject({ handledBy: "TEAM", status: "CLOSED" });
});

test("two teammates replying at once to one the AI has: both replies are written, and it's the team's", async () => {
  const { context, project } = await setup();
  const tess = await addMember(project.id, "MEMBER");
  await call(createConversation, context, { user: sam, body: "Help" });
  await call(updateConversation, context, { number: 1, handledBy: "ai" });

  const replies = await Promise.all([
    call(replyToConversation, context, { number: 1, body: "Olive here" }),
    call(replyToConversation, { actor: { kind: "user", userId: tess.id }, projectId: project.id }, { number: 1, body: "Tess here" }),
  ]);
  expect(replies.map((reply) => reply.author)).toEqual(["team", "team"]);
  expect(await owned(project.id)).toMatchObject({ handledBy: "TEAM", status: "WAITING" });
  const { messages } = await call(getConversation, context, { number: 1 });
  expect(messages.filter((message) => message.author === "team").map((message) => message.body).sort()).toEqual(["Olive here", "Tess here"]);
});

test("a reply that isn't written takes nothing over: the takeover is the reply's own transaction", async () => {
  const { context, owner, project } = await setup();
  await call(createConversation, context, { user: sam, body: "Help" });
  await call(updateConversation, context, { number: 1, handledBy: "ai" });
  const { id } = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });

  // What's written with the reply (its attachments) fails: no reply, so nothing is taken over.
  await expect(
    addMessage(id, project.id, { author: "TEAM", authorId: owner.id, channel: "APP", body: "Half a reply" }, async () => {
      throw new Error("the upload is gone");
    }),
  ).rejects.toThrow("the upload is gone");
  expect(await owned(project.id)).toMatchObject({ handledBy: "AI", status: "OPEN" });
  expect(await prisma.conversationMessage.count({ where: { conversationId: id, author: "TEAM" } })).toBe(0);
});
