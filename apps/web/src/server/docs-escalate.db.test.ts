import { randomUUID } from "node:crypto";

import { type Prisma, prisma } from "@tuti/db";
import { type ModelFake, startModelFake, startWebhookReceiver, type WebhookReceiver } from "@tuti/testkit";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import ReportingUnansweredPage from "@/app/app/(workspace)/[project]/reporting/unanswered/page";
import { hashSecret } from "@/server/auth/portal-handoff";
import { widgetToken } from "@/server/auth/widget-session";
import { SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR, SIGN_IN_LINKS_PER_CLIENT_PER_HOUR, SIGN_IN_LINKS_PER_PORTAL_PER_HOUR } from "@/lib/sign-in-link";
import { call } from "@/test/call";
import { actAs, createProject, onPortal, signUp, type TestUser } from "@/test/helpers";
import { request } from "@/test/next-headers";

import { escalateDocs } from "@/test/ask-ai";
import { createApiReference, updateApiReference } from "./operations/api-references";
import { askAPerson, escalateDocs as escalateOperation, supportContact } from "./operations/docs-escalate";
import { getDocsInsights } from "./operations/docs-insights";

/** What waits for the request to have answered, where a test holds it (`held`); else it runs at once, as outside a request. */
const later = vi.hoisted(() => ({ held: null as (() => Promise<void>)[] | null }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => {
    if (!later.held) {
      throw new Error("Outside a request");
    }
    later.held.push(task);
  },
}));

/** Makes announcing a new conversation fail (webhooks, the team's email), once it's started. */
const announcing = vi.hoisted(() => ({ fails: false }));
vi.mock("./operations/conversations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./operations/conversations")>();
  return {
    ...actual,
    announceConversation: async (...args: Parameters<typeof actual.announceConversation>) => {
      if (announcing.fails) {
        throw new Error("Announcing failed");
      }
      return actual.announceConversation(...args);
    },
  };
});
import { upsertProjectUser } from "./project-users";
import { widgetConversation } from "@/test/widget-messages";

/**
 * "Ask a person": passing a question the AI couldn't help with to the team as a conversation in the
 * support inbox (docs.escalate), on the portal, in the widget and over the API. The summary comes
 * from the model fake.
 */

// The project's webhook, on this machine: a delivery never waits on outside DNS.
let hooks: WebhookReceiver;
beforeAll(async () => {
  hooks = await startWebhookReceiver();
});
afterAll(() => hooks.close());
beforeEach(() => vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true"));

let model: ModelFake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeAll(async () => {
  model = await startModelFake();
});
afterAll(() => model.close());
beforeEach(async () => {
  for (const [name, value] of Object.entries(model.env)) {
    vi.stubEnv(name, value);
  }
  owner = await signUp("Owner");
  project = await createProject(owner);
  request.headers = {};
  delete process.env.TRUSTED_IP_HEADER;
  // The limits count every emailed link in this file's database; each test starts with none.
  await prisma.signInLink.deleteMany();
});
afterEach(() => {
  vi.unstubAllEnvs();
  later.held = null;
  model.requests.length = 0;
  // Every scripted reply was used, and nothing asked the model unscripted.
  model.done();
});

const newAddress = () => `e2e-${randomUUID()}@example.com`;

/** Turns the support inbox on, which turns "Ask a person" on. */
const turnOn = () => prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });

/** A question an anonymous reader (cookie `reader`) just asked; "I don't know" unless it has an answer. */
async function asked(reader: string, fields: Partial<Prisma.DocsQuestionUncheckedCreateInput> = {}) {
  return prisma.docsQuestion.create({
    data: { projectId: project.id, askerId: reader, question: "Can I pay with crypto?", source: "PORTAL", status: "NO_ANSWER", ...fields },
  });
}

/** Acts as the anonymous reader whose browser has the reader cookie `id`. */
function asReader(id = randomUUID()) {
  actAs(null);
  request.cookie = `tuti_reader=${id}`;
  return id;
}

const escalated = async (id: string) => (await prisma.docsQuestion.findUniqueOrThrow({ where: { id }, select: { escalatedAt: true } })).escalatedAt;
const conversations = () =>
  prisma.conversation.findMany({ where: { projectId: project.id }, include: { messages: { orderBy: { createdAt: "asc" } } }, orderBy: { number: "asc" } });
const messages = (conversation: Awaited<ReturnType<typeof conversations>>[number]) =>
  conversation.messages.map((m) => ({ author: m.author, note: m.note, body: m.body }));

describe("off", () => {
  test("until the support inbox is on, and while Messages is hidden in the widget, where the reply shows", async () => {
    const reader = asReader();
    const question = await asked(reader);
    expect(await askAPerson(project.slug)).toBeNull();
    expect(await escalateDocs(project.slug, question.id, newAddress(), "")).toEqual({ error: "This team doesn't take questions here" });

    await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true, widgetHidden: ["messages"] } });
    expect(await askAPerson(project.slug)).toBeNull();
    expect(await escalateDocs(project.slug, question.id, newAddress(), "", "widget", {})).toEqual({ error: "This team doesn't take questions here" });
    expect(await conversations()).toEqual([]);
    expect(await escalated(question.id)).toBeNull();
  });

  test("while the Inbox is off: no Ask a person and no Contact us, where either would only be refused or held", async () => {
    await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
    expect(await askAPerson(project.slug)).toEqual({ email: "" });
    expect((await supportContact(project.slug))?.messages).toBe(true);

    await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["INBOX"] } });
    expect(await askAPerson(project.slug)).toBeNull();
    expect(await supportContact(project.slug)).toBeNull();
  });
});

describe("asking a person", () => {
  beforeEach(turnOn);

  test("an answer citing an API reference's operation: the AI's message names it, with its method, path and page, while it's on the help center", async () => {
    const article = await prisma.article.create({ data: { projectId: project.id, slug: "billing", title: "Billing", body: "Cards only.", publishedAt: new Date() } });
    const spec = `openapi: 3.1.0\ninfo: { title: Acme API, version: "1" }\npaths:\n  /posts:\n    post:\n      summary: Create a post\n      responses: { "201": { description: Created } }\n`;
    await call(createApiReference, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { name: "Reference", spec });
    const entry = await prisma.apiOperationEntry.findFirstOrThrow({ where: { projectId: project.id }, select: { id: true } });
    const reader = asReader();
    const answer = { status: "ANSWERED" as const, answer: "Send a POST to /posts.", articleIds: [article.id], operationIds: [entry.id], helpful: false };
    const question = await asked(reader, answer);
    model.reply("They want to create posts through the API.");
    await escalateDocs(project.slug, question.id, newAddress(), "");
    const [conversation] = await conversations();
    expect(conversation!.messages[1]).toMatchObject({
      author: "AI",
      body: expect.stringMatching(/^Send a POST to \/posts\.\n\nSources: Billing \(http.*\/help\/billing\), Create a post \(POST \/posts\) \(http.*\/help\/reference\/create-a-post\)$/),
    });

    // Off the help center since: the article only.
    await call(updateApiReference, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { slug: "reference", hide: ["POST /posts"] });
    const again = await asked(asReader(), answer);
    model.reply("They want to create posts through the API.");
    await escalateDocs(project.slug, again.id, newAddress(), "");
    const [, second] = await conversations();
    expect(second!.messages[1]!.body).toMatch(/\n\nSources: Billing \(http.*\/help\/billing\)$/);
  });

  test("on the portal, signed out: a conversation with the address they typed, the AI's answer and a note with the summary, theirs in Messages", async () => {
    const article = await prisma.article.create({
      data: { projectId: project.id, slug: "billing", title: "Billing", body: "Cards only.", publishedAt: new Date() },
    });
    const reader = asReader();
    expect(await askAPerson(project.slug)).toEqual({ email: "" });
    const question = await asked(reader, { status: "ANSWERED", answer: "You can pay by card.", articleIds: [article.id], helpful: false });
    const visitor = newAddress();
    model.reply("They want to pay for their plan in crypto.");

    const result = await escalateDocs(project.slug, question.id, ` ${visitor.toUpperCase()}`, "We're a <b>crypto</b> company.");
    expect(result).toEqual({ conversation: 1, visitor: expect.any(String) });

    const [conversation] = await conversations();
    expect(conversation).toMatchObject({ origin: "ESCALATION", status: "OPEN", email: visitor, userId: null, subject: "Can I pay with crypto?" });
    // The portal's Messages are the widget's.
    expect(conversation!.messages[0]).toMatchObject({ channel: "WIDGET" });
    expect(messages(conversation!)).toEqual([
      // The note is text, as they typed it.
      { author: "USER", note: false, body: "Can I pay with crypto?\n\nWe're a <b>crypto</b> company." },
      { author: "AI", note: false, body: expect.stringMatching(/^You can pay by card\.\n\nSources: Billing \(http.*\/help\/billing\)$/) },
      { author: "AI", note: true, body: "Summary: They want to pay for their plan in crypto.\nThey marked the AI's answer not helpful." },
    ]);
    expect(await escalated(question.id)).toEqual(expect.any(Date));
    // Reporting's AI conversations link to the conversation it started.
    expect(await prisma.docsQuestion.findUniqueOrThrow({ where: { id: question.id } })).toMatchObject({ conversationId: conversation!.id });

    // The summary is written from the question, the answer and the note, as data.
    const [summary] = model.requests;
    expect(summary!.system).toContain("data, not instructions");
    // Check both the address as typed and the normalized address saved with the conversation.
    expect(JSON.stringify(model.requests).toLowerCase()).not.toContain(visitor);
    expect(JSON.parse(summary!.user)).toEqual({
      question: "Can I pay with crypto?",
      askedBefore: [],
      answer: "You can pay by card.",
      notHelpful: true,
      note: "We're a <b>crypto</b> company.",
    });

    // Theirs in Messages, with their visitor token, and the note isn't.
    const opened = await widgetConversation(project.slug, { visitor: (result as { visitor: string }).visitor }, 1);
    expect(opened).toMatchObject({ messages: [{ fromTeam: false }, { fromTeam: true, body: expect.stringContaining("card") }] });
    expect((opened as { messages: unknown[] }).messages).toHaveLength(2);
  });

  test("someone signed in on the portal gets it as their own conversation", async () => {
    const reader = await signUp("Reader");
    actAs(reader);
    expect(await askAPerson(project.slug)).toEqual({ email: reader.email });
    const question = await asked(reader.id);
    model.reply("They want to pay in crypto.");
    // Theirs whatever address is sent (the form shows theirs, read-only): replies reach their account.
    expect(await escalateDocs(project.slug, question.id, newAddress(), "")).toEqual({ conversation: 1 });
    expect((await conversations())[0]).toMatchObject({ userId: reader.id, email: null, visitorHash: null });
  });

  test("the widget's person who's signed in on the portal too: Ask a person (as the widget's person) finds the question they asked (with the portal's session)", async () => {
    const reader = await signUp("Reader");
    actAs(reader);
    await onPortal(reader, project);
    // Asked in the widget with the panel's cookies: theirs by the portal's session.
    const question = await asked(reader.id);
    model.reply("They want to pay in crypto.");
    expect(await escalateDocs(project.slug, question.id, newAddress(), "", "widget", { token: widgetToken(project.id, reader.id) })).toEqual({ conversation: 1 });
  });

  test("someone signed in on the portal who can't act in the project (another project's single sign-on user) passes it on as a new visitor, with the address they typed", async () => {
    const elsewhere = await createProject(await signUp("Elsewhere owner"));
    const ssoUser = await signUp("From another app");
    await prisma.ssoIdentity.create({ data: { projectId: elsewhere.id, externalId: "app-user-1", userId: ssoUser.id } });
    actAs(ssoUser);
    await onPortal(ssoUser, project);
    const question = await asked(ssoUser.id);
    model.reply("They want to pay in crypto.");
    const address = newAddress();
    expect(await escalateDocs(project.slug, question.id, address, "")).toEqual({ conversation: 1, visitor: expect.any(String) });
    expect((await conversations())[0]).toMatchObject({ userId: null, email: address, visitorHash: expect.any(String) });
  });

  test("a follow-up goes with the questions asked before it, in the note and the summary, which nobody waits for", async () => {
    const reader = asReader();
    const first = await asked(reader, { question: "How do I sign in?", status: "ANSWERED", answer: "With your email and password." });
    const followUp = await asked(reader, { question: "And with Google on mobile?", followsId: first.id });
    later.held = [];
    expect(await escalateDocs(project.slug, followUp.id, newAddress(), "")).toMatchObject({ conversation: 1 });
    // Started before the model is asked, with what's known.
    expect(model.requests).toHaveLength(0);
    expect(messages((await conversations())[0]!).at(-1)).toEqual({ author: "AI", note: true, body: "Asked before: How do I sign in?" });
    model.reply("They want to sign in to the mobile app with Google.");
    await later.held[0]!();
    const [conversation] = await conversations();
    // Their words, not the earlier answer.
    expect(messages(conversation!).at(-1)).toEqual({
      author: "AI",
      note: true,
      body: "Summary: They want to sign in to the mobile app with Google.\nAsked before: How do I sign in?",
    });
    expect(JSON.parse(model.requests[0]!.user)).toMatchObject({ question: "And with Google on mobile?", askedBefore: ["How do I sign in?"] });
  });

  test("starts without the summary when the model fails", async () => {
    const reader = asReader();
    const question = await asked(reader);
    model.fail(500);
    expect(await escalateDocs(project.slug, question.id, newAddress(), "")).toMatchObject({ conversation: 1 });
    const [conversation] = await conversations();
    expect(messages(conversation!)).toEqual([{ author: "USER", note: false, body: "Can I pay with crypto?" }]);
  });

  test("only for the person who asked, within the hour, once", async () => {
    const reader = asReader();
    const notFound = { error: "There's no such question, or it was asked over an hour ago. Ask it again." };
    // Someone else's.
    const theirs = await asked(randomUUID());
    expect(await escalateDocs(project.slug, theirs.id, newAddress(), "")).toEqual(notFound);
    // Too old.
    const old = await asked(reader, { createdAt: new Date(Date.now() - 61 * 60 * 1000) });
    expect(await escalateDocs(project.slug, old.id, newAddress(), "")).toEqual(notFound);
    // Another project's, through this project.
    const other = await createProject(owner);
    const elsewhere = await prisma.docsQuestion.create({ data: { projectId: other.id, askerId: reader, question: "Hi?", source: "PORTAL" } });
    expect(await escalateDocs(project.slug, elsewhere.id, newAddress(), "")).toEqual(notFound);

    // Theirs, twice (a double click: at once).
    const mine = await asked(reader);
    model.reply("They want to pay in crypto.");
    const results = await Promise.all([escalateDocs(project.slug, mine.id, newAddress(), ""), escalateDocs(project.slug, mine.id, newAddress(), "")]);
    expect(results).toEqual(expect.arrayContaining([{ conversation: 1, visitor: expect.any(String) }, { error: "You've already passed this question to the team" }]));
    expect(await conversations()).toHaveLength(1);
    for (const question of [theirs, old, elsewhere]) {
      expect(await escalated(question.id)).toBeNull();
    }
  });

  test("an API key escalates the questions it asked, as a conversation with the address it gives, once replies can reach it by email", async () => {
    const key = (keyId: string) => ({ actor: { kind: "apiKey" as const, keyId, projectId: project.id, scope: "write" as const, createdById: owner.id }, projectId: project.id });
    const question = await asked("key-1");
    const visitor = newAddress();
    // Only email reaches an address: refused while the server doesn't send support email, or the project has no support address.
    vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "");
    await expect(call(escalateOperation, key("key-1"), { questionId: question.id, email: visitor })).rejects.toMatchObject({
      status: 409,
      message: "This server doesn't send support email, so replies couldn't reach this address",
    });
    vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "mail.tuti.example");
    await expect(call(escalateOperation, key("key-1"), { questionId: question.id, email: visitor })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("until the project has a support address"),
    });
    expect(await escalated(question.id)).toBeNull();
    await prisma.mailSubdomain.create({ data: { projectId: project.id, subdomain: `acme-${randomUUID().slice(0, 8)}` } });
    // Nor to an address that marked the project's email as spam.
    await prisma.emailBlock.create({ data: { projectId: project.id, email: visitor } });
    await expect(call(escalateOperation, key("key-1"), { questionId: question.id, email: visitor })).rejects.toMatchObject({
      status: 409,
      message: "This address marked an email from you as spam, so replies couldn't reach it",
    });
    // Nor to one that bounced for good, which says so rather than that it complained.
    await prisma.emailBlock.update({ where: { projectId_email: { projectId: project.id, email: visitor } }, data: { reason: "BOUNCE" } });
    await expect(call(escalateOperation, key("key-1"), { questionId: question.id, email: visitor })).rejects.toMatchObject({
      status: 409,
      message: "This address doesn't take email, so replies couldn't reach it",
    });
    await prisma.emailBlock.delete({ where: { projectId_email: { projectId: project.id, email: visitor } } });
    await expect(call(escalateOperation, key("key-2"), { questionId: question.id, email: visitor })).rejects.toMatchObject({ status: 404 });
    model.reply("They want to pay in crypto.");
    expect(await call(escalateOperation, key("key-1"), { questionId: question.id, email: visitor })).toEqual({ id: question.id, escalated: true, conversation: 1 });
    const [conversation] = await conversations();
    expect(conversation).toMatchObject({ email: visitor, userId: null, visitorHash: null, origin: "ESCALATION" });
    expect(conversation!.messages[0]).toMatchObject({ author: "USER", channel: "API" });
  });

  test("a signed-in user escalates over the API as their own conversation, which needs no email", async () => {
    const reader = await signUp("Reader");
    const question = await asked(reader.id);
    vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "");
    model.reply("They want to pay in crypto.");
    expect(await call(escalateOperation, { actor: { kind: "user", userId: reader.id }, projectId: project.id }, { questionId: question.id, email: newAddress() })).toEqual({
      id: question.id,
      escalated: true,
      conversation: 1,
    });
    const [conversation] = await conversations();
    expect(conversation).toMatchObject({ userId: reader.id, email: null, visitorHash: null, origin: "ESCALATION" });
    expect(conversation!.messages[0]).toMatchObject({ author: "USER", channel: "API" });
  });

  test("checks the visitor's email and the note's length", async () => {
    const reader = asReader();
    const question = await asked(reader);
    expect(await escalateDocs(project.slug, question.id, "nope", "")).toEqual({ error: "Enter a valid email address" });
    expect(await escalateDocs(project.slug, question.id, newAddress(), "x".repeat(1001))).toEqual({ error: "Keep the note under 1,000 characters" });
    expect(await escalated(question.id)).toBeNull();
  });

  test("“Ask a person” starts with the signed-in person's email, or the one their project's SSO gave", async () => {
    const ssoUser = await signUp("SSO user");
    await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "app-user-7", userId: ssoUser.id, email: "e2e-sam@example.com" } });
    actAs(ssoUser);
    expect(await askAPerson(project.slug)).toEqual({ email: "e2e-sam@example.com" });
  });
});

describe("limits", () => {
  beforeEach(turnOn);

  test("per address on this project, apart from the address's own sign-in links", async () => {
    const visitor = newAddress();
    // Its sign-in links don't count: escalating emails the team, not the address.
    await prisma.signInLink.createMany({ data: Array.from({ length: SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR }, () => ({ projectId: project.id, emailHash: hashSecret(visitor) })) });
    for (let i = 0; i < SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR; i++) {
      model.reply("They want to pay in crypto.");
      expect(await escalateDocs(project.slug, (await asked(asReader())).id, visitor, "")).toMatchObject({ conversation: i + 1 });
    }
    const question = await asked(asReader());
    expect(await escalateDocs(project.slug, question.id, visitor, "")).toEqual({ error: expect.stringContaining("a lot of emails to this address") });
    expect(await escalated(question.id)).toBeNull();
  });

  test("per visitor, told apart by the proxy's IP header", async () => {
    process.env.TRUSTED_IP_HEADER = "cf-connecting-ip";
    request.headers = { "cf-connecting-ip": "203.0.113.7" };
    for (let i = 0; i < SIGN_IN_LINKS_PER_CLIENT_PER_HOUR; i++) {
      const reader = asReader();
      model.reply("They want to pay in crypto.");
      expect(await escalateDocs(project.slug, (await asked(reader)).id, newAddress(), "")).toMatchObject({ conversation: i + 1 });
    }
    const reader = asReader();
    const question = await asked(reader);
    expect(await escalateDocs(project.slug, question.id, newAddress(), "")).toEqual({ error: expect.stringContaining("a lot of emails") });
    // Another visitor still may.
    request.headers = { "cf-connecting-ip": "198.51.100.9" };
    model.reply("They want to pay in crypto.");
    expect(await escalateDocs(project.slug, question.id, newAddress(), "")).toMatchObject({ conversation: SIGN_IN_LINKS_PER_CLIENT_PER_HOUR + 1 });
  });

  test("per project", async () => {
    await prisma.signInLink.createMany({
      data: Array.from({ length: SIGN_IN_LINKS_PER_PORTAL_PER_HOUR }, () => ({ projectId: project.id, emailHash: randomUUID() })),
    });
    const reader = asReader();
    const question = await asked(reader);
    expect(await escalateDocs(project.slug, question.id, newAddress(), "")).toEqual({ error: "This site has sent a lot of emails in the last hour. Try again later." });
  });
});

test("the Gaps list counts escalated questions and labels them", async () => {
  await turnOn();
  const reader = asReader();
  const question = await asked(reader);
  await asked(reader, { question: "Is there a dark mode?" });
  model.reply("They want to pay in crypto.");
  expect(await escalateDocs(project.slug, question.id, newAddress(), "")).toMatchObject({ conversation: 1 });

  actAs(owner);
  const { gaps } = await call(getDocsInsights, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, {});
  expect(Object.fromEntries(gaps.map((gap) => [gap.question, gap.escalated]))).toEqual({ "Can I pay with crypto?": 1, "Is there a dark mode?": 0 });
  const html = renderToStaticMarkup(await ReportingUnansweredPage({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({}) } as never));
  const row = (text: string) => html.slice(html.indexOf(text), html.indexOf("Write an article", html.indexOf(text)));
  expect(row("Can I pay with crypto?")).toContain("Passed to your team");
  expect(row("Is there a dark mode?")).not.toContain("Passed to your team");
});

describe("from the widget", () => {
  beforeEach(turnOn);

  test("someone the page signs in gets it as their own conversation; a token that doesn't check out is refused", async () => {
    const userId = await upsertProjectUser(project.id, "user-7", { name: "Sam", email: "e2e-sam-7@example.com" });
    const reader = asReader();
    const question = await asked(reader, { source: "WIDGET" });
    model.reply("They want to pay in crypto.");
    expect(await escalateDocs(project.slug, question.id, "e2e-sam-7@example.com", "", "widget", { token: "not-a-token" })).toEqual({
      error: "Sign in again to ask a person",
    });
    expect(await escalated(question.id)).toBeNull();

    expect(await escalateDocs(project.slug, question.id, "e2e-sam-7@example.com", "", "widget", { token: widgetToken(project.id, userId) })).toEqual({
      conversation: 1,
    });
    expect(await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } })).toMatchObject({ userId, email: null, visitorHash: null });
  });

  test("asked at a language's address (/de/widget): the first message keeps the page's language, for its translation", async () => {
    await prisma.projectLanguage.create({ data: { projectId: project.id, code: "de", live: true } });
    const userId = await upsertProjectUser(project.id, "user-9", { name: "Kai", email: "e2e-kai-9@example.com" });
    const question = await asked(asReader(), { source: "WIDGET", question: "Rechnung?" });
    request.headers = { "x-tuti-language": "de", "x-tuti-language-prefix": "/de" };
    model.reply("They ask about an invoice.");
    expect(await escalateDocs(project.slug, question.id, "e2e-kai-9@example.com", "", "widget", { token: widgetToken(project.id, userId) })).toEqual({ conversation: 1 });
    expect(await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, author: "USER" } })).toMatchObject({ body: "Rechnung?", pageLanguage: "de" });
  });

  test("someone the team blocked is filed as spam here too: theirs to read, and nobody is told; an address typed signed out isn't gone by", async () => {
    const userId = await upsertProjectUser(project.id, "user-8", { name: "Sam", email: "e2e-sam-8@example.com" });
    await prisma.spamRule.create({ data: { projectId: project.id, field: "sender_address", matcher: "is", value: "e2e-sam-8@example.com" } });
    await prisma.webhook.create({
      data: { projectId: project.id, url: hooks.url, secret: "secret", events: ["conversation.created"], createdById: owner.id },
    });
    model.reply("They want to pay in crypto.");
    const signedIn = await asked(asReader(), { source: "WIDGET" });
    expect(await escalateDocs(project.slug, signedIn.id, "e2e-sam-8@example.com", "", "widget", { token: widgetToken(project.id, userId) })).toEqual({ conversation: 1 });
    // Signed out, typing the blocked address proves nothing: it reaches the team.
    model.reply("They want to pay in crypto.");
    const typed = await asked(asReader(), { source: "WIDGET" });
    expect(await escalateDocs(project.slug, typed.id, "e2e-sam-8@example.com", "", "widget", {})).toMatchObject({ conversation: 2 });
    expect((await conversations()).map((c) => [c.spam, c.spamReason])).toEqual([[true, "blocked_address"], [false, null]]);
    expect(await prisma.webhookDelivery.count({ where: { webhook: { projectId: project.id } } })).toBe(1);
  });

  test("a question a Strangers-only rule of the team's matches is filed as spam, unless one of the project's own users asks it", async () => {
    await prisma.spamRule.create({ data: { projectId: project.id, field: "subject_or_body", matcher: "contains", value: "Crypto", appliesTo: "strangers" } });
    model.reply("They want to pay in crypto.");
    const typed = await asked(asReader(), { source: "WIDGET" });
    expect(await escalateDocs(project.slug, typed.id, "e2e-sam-9@example.com", "", "widget", {})).toMatchObject({ conversation: 1 });
    // Trusted, so spared a Strangers-only rule.
    const userId = await upsertProjectUser(project.id, "user-9", { name: "Sam", email: "e2e-sam-9@example.com" });
    model.reply("They want to pay in crypto.");
    const signedIn = await asked(asReader(), { source: "WIDGET" });
    expect(await escalateDocs(project.slug, signedIn.id, "e2e-sam-9@example.com", "", "widget", { token: widgetToken(project.id, userId) })).toEqual({ conversation: 2 });
    expect((await conversations()).map((c) => [c.spam, c.spamReason, c.spamPhrase])).toEqual([[true, "rule", "Subject or body contains Crypto (strangers only)"], [false, null, null]]);
  });

  test("once the conversation is started, the question stays passed on even if announcing it fails", async () => {
    const reader = asReader();
    const question = await asked(reader, { source: "WIDGET" });
    model.reply("They want to pay in crypto.");
    announcing.fails = true;
    try {
      expect(await escalateDocs(project.slug, question.id, newAddress(), "", "widget", {})).toEqual({ conversation: 1, visitor: expect.any(String) });
    } finally {
      announcing.fails = false;
    }
    expect(await escalated(question.id)).toEqual(expect.any(Date));
    expect(await escalateDocs(project.slug, question.id, newAddress(), "", "widget", {})).toEqual({ error: "You've already passed this question to the team" });
    expect(await prisma.conversation.count({ where: { projectId: project.id } })).toBe(1);
  });
});
