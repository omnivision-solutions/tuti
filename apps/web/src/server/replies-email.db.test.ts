import { Prisma, prisma } from "@tuti/db";
import { handlers, projectSender, replyRecipient } from "@tuti/jobs";
import { log as serverLog } from "@tuti/shared";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";
import { postEmail, rawEmail } from "@/test/inbound";
import { mailbox } from "@/test/mailbox";

import { mailSubdomain, supportAddress } from "./inbound";
import { type InboxChange, listening, notifyInboxNow, subscribeInbox } from "./live";
import { createConversation, replyToConversation, updateConversation } from "./operations/conversations";
import { deleteUser } from "./operations/users";
import { widgetConversation, widgetStartConversation } from "@/test/widget-messages";

/** Replies by email (packages/jobs send-conversation-replies): the team's replies the user hasn't seen a minute on. */

// Whether the sender can send projects' old addresses: SES and SMTP_* can; one that verifies exact hosts only (PostShiba, EP8) can't.
const sender = vi.hoisted(() => ({ sendsFromSubdomains: true }));
vi.mock("@tuti/shared", async (original) => ({ ...(await original<object>()), senderSendsFromSubdomains: () => sender.sendsFromSubdomains }));

const DOMAIN = "tuti.email";
const log = { info: () => {}, warn: () => {} };
const run = () => handlers.sendConversationReplies({}, log);

const ses = await startSesFake();
afterAll(() => ses.close());
beforeEach(() => {
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  sender.sendsFromSubdomains = true;
});

async function setup() {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const subdomain = await mailSubdomain(project.id);
  const address = supportAddress(subdomain, DOMAIN);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const kim = `e2e-kim-${project.slug}@example.com`;
  await postEmail(rawEmail({ from: `Kim Lee <${kim}>`, to: address, subject: "Invoice missing", messageId: `<first-${project.slug}@example.com>` }), {
    recipient: address,
  });
  return { project, subdomain, address, team, kim };
}

/** Moves the conversation's messages back in time, so the minute has passed. */
const aMinuteOn = (projectId: string) =>
  prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '2 minutes' WHERE "projectId" = ${projectId}`;
const emailsTo = (address: string) => mailbox.emails.filter((email) => email.to.includes(address));

test("a reply they haven't seen a minute on is emailed from the project's address, Reply-To the conversation's, threaded", async () => {
  const { project, subdomain, team, kim } = await setup();
  // In the project's accent colour.
  await prisma.project.update({ where: { id: project.id }, data: { brandColor: "#7c3aed" } });
  await call(replyToConversation, team, { number: 1, body: "It's under Billing → Invoices." });
  // Not yet a minute.
  await run();
  expect(emailsTo(kim)).toEqual([]);

  await aMinuteOn(project.id);
  await run();
  const [email] = emailsTo(kim);
  expect(email!.html).toContain("border-radius:9px;background-color:#7c3aed");
  expect(email).toMatchObject({
    from: `"Olive Owner at ${project.name}" <support@${subdomain}.${DOMAIN}>`,
    subject: "Re: Invoice missing",
  });
  const { replyToken } = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
  expect(email!.replyTo).toContain(`support+${replyToken}@${subdomain}.${DOMAIN}`);
  expect(email!.text).toContain("It's under Billing → Invoices.");
  expect(email!.headers["in-reply-to"]).toBe(`<first-${project.slug}@example.com>`);
  expect(email!.headers["x-tuti-loop"]).toBe(subdomain);
  // No SES on this server: not through it.
  expect(ses.sentAs(email!.headers["message-id"])).toBeUndefined();
  const sent = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, author: "TEAM" } });
  expect(sent).toMatchObject({ emailStatus: "SENT", emailClaimedAt: null, sentMessageId: email!.headers["message-id"] });

  // Sent once.
  await run();
  expect(emailsTo(kim)).toHaveLength(1);
});

test("with projects' addresses on the host, a reply comes from <name>@, Reply-To <name>+<token>@, its Message-ID there, and their answer joins", async () => {
  vi.stubEnv("PROJECT_EMAIL_ON_HOST", "true");
  const { project, subdomain, team, kim } = await setup();
  await call(replyToConversation, team, { number: 1, body: "It's under Billing → Invoices." });
  await aMinuteOn(project.id);
  await run();
  const [email] = emailsTo(kim);
  const { replyToken } = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
  expect(email!.from).toBe(`"Olive Owner at ${project.name}" <${subdomain}@${DOMAIN}>`);
  expect(email!.replyTo).toContain(`${subdomain}+${replyToken}@${DOMAIN}`);
  expect(email!.headers["message-id"]).toMatch(new RegExp(`^<[0-9a-f-]{36}@${DOMAIN.replace(".", "\\.")}>$`));
  const reply = `${subdomain}+${replyToken}@${DOMAIN}`;
  await postEmail(rawEmail({ from: kim, to: reply, subject: "Re: Invoice missing", body: "Yes, thanks!" }), { recipient: reply });
  const [conversation, ...more] = await prisma.conversation.findMany({ where: { projectId: project.id }, include: { messages: true } });
  expect(more).toEqual([]);
  expect(conversation!.messages.map((m) => m.body)).toContain("Yes, thanks!");
});

test("with a sender that can't send the old form, a project still on it has its replies and other email refused and logged, never sent", async () => {
  vi.stubEnv("PROJECT_EMAIL_ON_HOST", "true");
  for (const [name, value] of Object.entries(ses.env)) {
    vi.stubEnv(name, value);
  }
  const error = vi.spyOn(serverLog, "error").mockImplementation(() => {});
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  // A name given before names were cut to 31 characters: the old form only.
  const name = `x${project.id}`.padEnd(32, "x").slice(0, 32);
  await prisma.mailSubdomain.create({ data: { subdomain: name, projectId: project.id } });
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const kim = `e2e-kim-${project.slug}@example.com`;
  const address = supportAddress(name, DOMAIN);
  await postEmail(rawEmail({ from: kim, to: address, subject: "Invoice missing" }), { recipient: address });
  await call(replyToConversation, team, { number: 1, body: "It's under Billing → Invoices." });
  await aMinuteOn(project.id);
  sender.sendsFromSubdomains = false;
  // The widget and the Inbox don't promise an email that won't go (they ask without logging).
  const { id } = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
  expect(await replyRecipient(id)).toEqual({ error: expect.stringContaining("can't be sent from on this server") });
  expect(error).not.toHaveBeenCalled();
  await run();
  expect(emailsTo(kim)).toEqual([]);
  const reply = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, author: "TEAM" } });
  expect(reply).toMatchObject({ emailStatus: "FAILED", emailClaimedAt: null });
  expect(reply.emailError).toContain("can't be sent from on this server");
  expect(error).toHaveBeenCalledWith(expect.stringContaining("refused"), { projectId: project.id, name });
  // Sign-in links, password resets and "shipped" read the same sender: refused too.
  await expect(projectSender(project.id, "FEEDBACK")).rejects.toThrow("can't be sent from on this server");

  // From the team's own domain once it's verified, nothing goes from the old address: sent.
  const own = `${project.slug}.example.com`;
  await prisma.emailDomain.create({ data: { projectId: project.id, domain: own, address: `help@${own}`, dkimTokens: [], verifiedAt: new Date() } });
  ses.identities.set(own, { tags: { "tuti-project": project.id }, tokens: [], configurationSet: "tuti-test", verified: true });
  expect(await projectSender(project.id, "FEEDBACK")).toMatchObject({ from: `"${project.name}" <updates@${own}>` });
  await call(replyToConversation, team, { number: 1, body: "Found it?" });
  await aMinuteOn(project.id);
  await run();
  expect(emailsTo(kim).map((email) => email.from)).toEqual([`"Olive Owner at ${project.name}" <help@${own}>`]);
});

test("a reply sent again with its requestId is emailed once, before its email and after", async () => {
  const { project, team, kim } = await setup();
  const reply = () => call(replyToConversation, team, { number: 1, body: "It's under Billing → Invoices.", requestId: "emailed-once" });
  await reply();
  await reply();
  await aMinuteOn(project.id);
  await run();
  const [email] = emailsTo(kim);
  expect(email!.text.split("It's under Billing → Invoices.")).toHaveLength(2);

  await reply();
  await aMinuteOn(project.id);
  await run();
  expect(emailsTo(kim)).toHaveLength(1);
});

test("one project's backlog doesn't hold up another's replies: each project gets a turn in every run", async () => {
  // A has more waiting replies than one run sends (100), all older than B's one.
  const a = await setup();
  await call(replyToConversation, a.team, { number: 1, body: "Looking into it." });
  const { id: _id, replyToken: _token, number: _number, ...conversation } = await prisma.conversation.findFirstOrThrow({ where: { projectId: a.project.id } });
  await prisma.conversation.createMany({ data: Array.from({ length: 100 }, (_, i) => ({ ...conversation, number: i + 2 })) });
  const backlog = await prisma.conversation.findMany({ where: { projectId: a.project.id, number: { gt: 1 } }, select: { id: true } });
  await prisma.conversationMessage.createMany({
    data: backlog.map(({ id }) => ({ projectId: a.project.id, conversationId: id, author: "TEAM" as const, channel: "APP" as const, body: "Looking into it." })),
  });
  await prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '10 minutes' WHERE "projectId" = ${a.project.id}`;

  const b = await setup();
  await call(replyToConversation, b.team, { number: 1, body: "Fixed now." });
  await aMinuteOn(b.project.id);

  await run();
  expect(emailsTo(b.kim)).toHaveLength(1);
  expect(emailsTo(a.kim)).toHaveLength(99);
  // A's two newest wait for the next run.
  expect(await prisma.conversationMessage.count({ where: { projectId: a.project.id, author: "TEAM", emailStatus: null } })).toBe(2);
  await run();
  expect(emailsTo(a.kim)).toHaveLength(101);
}, 60_000);

test("the minute's search for replies to email can be answered by the index of unsent ones, not by reading every message", async () => {
  const sent = vi.spyOn(prisma, "$queryRaw");
  await run();
  const search = sent.mock.calls.find(([sql]) => (sql as TemplateStringsArray).join("").includes('"conversation_message"')) as [TemplateStringsArray, ...unknown[]];
  // With so few messages Postgres reads the table whatever its indexes: told not to.
  const [, plan] = await prisma.$transaction([
    prisma.$executeRaw`SET LOCAL enable_seqscan = off`,
    prisma.$queryRaw`EXPLAIN ${Prisma.sql(...search)}`,
  ]);
  expect(JSON.stringify(plan)).toContain("conversation_message_unsent_idx");
});

test("their reply naming our Message-ID joins the conversation, even to the plain address", async () => {
  const { project, address, team, kim } = await setup();
  await call(replyToConversation, team, { number: 1, body: "Found it?" });
  await aMinuteOn(project.id);
  await run();
  const sentId = emailsTo(kim)[0]!.headers["message-id"]!;
  await postEmail(rawEmail({ from: kim, to: address, subject: "Re: Invoice missing", body: "Yes, thanks!", headers: { "In-Reply-To": sentId } }), {
    recipient: address,
  });
  const conversations = await prisma.conversation.findMany({ where: { projectId: project.id }, include: { messages: true } });
  expect(conversations).toHaveLength(1);
  expect(conversations[0]!.messages.map((m) => m.body)).toContain("Yes, thanks!");
});

test("sent through Amazon SES, under its own Message-ID: replies naming that one join too, and later emails reference it", async () => {
  const { project, address, team, kim } = await setup();
  await call(replyToConversation, team, { number: 1, body: "Found it?" });
  await aMinuteOn(project.id);
  const ses = "0100019a2b3c4d5e-1a2b3c4d-5e6f-4a1b-9c8d-0123456789ab-000000";
  mailbox.answerNext(kim, `Ok ${ses}`);
  await run();
  const delivered = `<${ses}@email.amazonses.com>`;
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, author: "TEAM" } })).toMatchObject({
    deliveredMessageId: delivered,
  });

  await postEmail(rawEmail({ from: kim, to: address, subject: "Re: Invoice missing", body: "Yes, thanks!", headers: { "In-Reply-To": delivered } }), {
    recipient: address,
  });
  const conversations = await prisma.conversation.findMany({ where: { projectId: project.id }, include: { messages: true } });
  expect(conversations).toHaveLength(1);
  expect(conversations[0]!.messages.map((m) => m.body)).toContain("Yes, thanks!");

  await call(replyToConversation, team, { number: 1, body: "Great" });
  await aMinuteOn(project.id);
  await run();
  expect(emailsTo(kim)[1]!.headers.references).toContain(delivered);
});

test("the team's pages hear when a reply is emailed, or fails for good", async () => {
  const { project, team, kim } = await setup();
  await call(replyToConversation, team, { number: 1, body: "Hello?" });
  await aMinuteOn(project.id);
  const stops: (() => void)[] = [];
  const heardOf = (wants: (change: InboxChange) => boolean) => {
    const heard: number[] = [];
    stops.push(subscribeInbox((change) => change.projectId === project.id && wants(change), () => heard.push(1)));
    return heard;
  };
  const marker = (conversationId: string) => notifyInboxNow({ projectId: project.id, conversationId, userId: null, visitorHash: null });
  // Once the listener is listening, so they hear only real changes; NOTIFYs arrive in order, so once the last one's heard, so is the job's.
  await listening();
  const last = heardOf(({ conversationId }) => conversationId === "last");
  // With its address: the widget of whoever's signed in with it hears too (widget-person.ts, hears). And its number, for the app.
  const heard = heardOf(({ conversationId, email, number }) => conversationId !== "last" && email === kim && number === 1);
  try {
    await run();
    await marker("last");
    await vi.waitFor(() => expect(last).toHaveLength(1));
    expect(heard).toHaveLength(1);
  } finally {
    stops.forEach((stop) => stop());
  }
});

test("seen in the widget, a note, spam, or two runs at once: no email, or just one", async () => {
  const { project, team, kim } = await setup();
  await call(replyToConversation, team, { number: 1, body: "One" });
  await call(replyToConversation, team, { number: 1, body: "Two" });
  await prisma.conversationMessage.updateMany({ where: { projectId: project.id, body: "One" }, data: { seenAt: new Date() } });
  await prisma.conversationMessage.updateMany({ where: { projectId: project.id, body: "Two" }, data: { note: true } });
  await aMinuteOn(project.id);
  await run();
  expect(emailsTo(kim)).toEqual([]);

  await call(replyToConversation, team, { number: 1, body: "Three" });
  await call(replyToConversation, team, { number: 1, body: "Four" });
  await aMinuteOn(project.id);
  await Promise.all([run(), run(), run()]);
  // Both unseen replies, in one email.
  expect(emailsTo(kim)).toHaveLength(1);
  expect(emailsTo(kim)[0]!.text).toMatch(/Three[\s\S]*Four/);

  await call(updateConversation, team, { number: 1, spam: true });
  await call(replyToConversation, team, { number: 1, body: "Five" });
  await aMinuteOn(project.id);
  await run();
  expect(emailsTo(kim)).toHaveLength(1);
});

test("a send that fails is tried again by the next runs, three times, then shown as failed", async () => {
  const { project, team, kim } = await setup();
  await call(replyToConversation, team, { number: 1, body: "Hello?" });
  await aMinuteOn(project.id);
  const message = () => prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, author: "TEAM" } });
  mailbox.refuseNext(kim);
  await run();
  expect(await message()).toMatchObject({ emailStatus: null, emailAttempts: 1, emailClaimedAt: null, emailError: expect.stringContaining("refused") });
  await run();
  expect(await message()).toMatchObject({ emailStatus: "SENT", emailAttempts: 1 });

  await call(replyToConversation, team, { number: 1, body: "Still there?" });
  await aMinuteOn(project.id);
  for (let i = 0; i < 3; i++) {
    mailbox.refuseNext(kim);
    await run();
  }
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, body: "Still there?" } })).toMatchObject({
    emailStatus: "FAILED",
    emailAttempts: 3,
  });
  await run();
  expect(emailsTo(kim)).toHaveLength(1);
});

test("with Amazon SES in another region than the server's own mail, a reply is known by that region's Message-ID", async () => {
  for (const [name, value] of Object.entries({ ...ses.env, SES_REGION: "eu-west-1" })) {
    vi.stubEnv(name, value);
  }
  const { project, team, kim } = await setup();
  await call(replyToConversation, team, { number: 1, body: "Found it?" });
  await aMinuteOn(project.id);
  await run();
  // SES's id from its answer (SendEmail's MessageId), in SES's region, not what SMTP_HOST would say (the test's own mail server: us-east-1's form).
  const { messageId } = ses.sentAs(emailsTo(kim)[0]!.headers["message-id"])!;
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, author: "TEAM" } })).toMatchObject({
    deliveredMessageId: `<${messageId}@eu-west-1.amazonses.com>`,
  });
});

test("with Amazon SES, sent under the tenant projects on the default address share, set up once before the project's first email", async () => {
  for (const [name, value] of Object.entries(ses.env)) {
    vi.stubEnv(name, value);
  }
  const { project, team, kim } = await setup();
  await call(replyToConversation, team, { number: 1, body: "Hello?" });
  await aMinuteOn(project.id);
  // SES failed halfway through the setup: nothing sent, and the next run finishes it.
  ses.failing.add("/v2/email/tenants/resources");
  await run();
  expect(emailsTo(kim)).toEqual([]);
  ses.failing.clear();
  // One association failing while the other is still on its way: the run waits for it rather than leaving
  // it calling SES after the run (the failing call's retries are over in under half a second).
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  ses.respond = async (path, body) => {
    if (path === "/v2/email/tenants/resources") {
      if (String(body.ResourceArn).includes(":configuration-set/")) {
        await held;
      } else {
        return 500;
      }
    }
  };
  const running = run();
  try {
    const early = await Promise.race([running.then(() => "done"), new Promise((resolve) => setTimeout(() => resolve("waiting"), 1000))]);
    expect(early).toBe("waiting");
  } finally {
    // Answered whatever happened above, so a failure doesn't leave the call open until its deadline.
    release();
    await running;
    ses.respond = undefined;
  }
  expect(emailsTo(kim)).toEqual([]);
  await run();

  const tenant = "tuti-test_shared";
  const [email] = emailsTo(kim);
  // Through SES's API, never the server's own SMTP: its events name the project and that it's a reply (apps/web/src/server/email-events.ts).
  expect(ses.sentAs(email!.headers["message-id"])).toMatchObject({ tenant, configurationSet: "tuti-test", tags: { project: project.id, email: "reply" } });
  // The tenant every project on the default address shares (other tests' projects too), suppressing hard bounces alone, and what
  // its mail uses associated with it (SES refuses the mail otherwise).
  expect(ses.tenants.get(tenant)!.suppression).toEqual({ SuppressedReasons: ["BOUNCE"], SuppressionScope: "TENANT" });
  expect([...ses.tenants.get(tenant)!.resources]).toEqual(
    expect.arrayContaining([`arn:aws:ses:us-east-1:000000000000:identity/${DOMAIN}`, "arn:aws:ses:us-east-1:000000000000:configuration-set/tuti-test"]),
  );

  // Set up once: the next email is only sent, SES isn't asked to set anything up again.
  const calls = ses.calls.length;
  await call(replyToConversation, team, { number: 1, body: "Still there?" });
  await aMinuteOn(project.id);
  await run();
  expect(emailsTo(kim)).toHaveLength(2);
  expect(ses.sentAs(emailsTo(kim)[1]!.headers["message-id"])?.tenant).toBe(tenant);
  expect(ses.calls.slice(calls)).toEqual(["POST /v2/email/outbound-emails"]);

  // Another support domain: its identity is associated too, before the next email.
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "help.example.com");
  await call(replyToConversation, team, { number: 1, body: "Anything else?" });
  await aMinuteOn(project.id);
  await run();
  expect(ses.tenants.get(tenant)!.resources).toContain("arn:aws:ses:us-east-1:000000000000:identity/help.example.com");
  expect(emailsTo(kim)).toHaveLength(3);

  // Another SES account (or region), same configuration set: the tenant is made there too.
  ses.tenants.clear();
  vi.stubEnv("SES_EVENTS_TOPIC_ARN", "arn:aws:sns:us-east-1:111111111111:tuti-test-events");
  await call(replyToConversation, team, { number: 1, body: "Last one." });
  await aMinuteOn(project.id);
  await run();
  expect(ses.tenants.get(tenant)!.resources).toContain("arn:aws:ses:us-east-1:111111111111:configuration-set/tuti-test");
  expect(emailsTo(kim)).toHaveLength(4);
});

test("the widget says a reply will be emailed exactly when this job emails it (both read replyRecipient)", async () => {
  const cases: [string, (project: { id: string }, email: string) => Promise<unknown>][] = [
    ["emailed", async () => {}],
    ["the project has no support address", (project) => prisma.mailSubdomain.deleteMany({ where: { projectId: project.id } })],
    ["they marked its email as spam", (project, email) => prisma.emailBlock.create({ data: { projectId: project.id, email } })],
    ["the conversation is spam", (project) => prisma.conversation.updateMany({ where: { projectId: project.id }, data: { spam: true } })],
    ["the server sends no email", async () => vi.stubEnv("SMTP_HOST", "")],
  ];
  const smtp = process.env.SMTP_HOST!;
  const results = [];
  for (const [name, change] of cases) {
    vi.stubEnv("SMTP_HOST", smtp);
    const owner = await signUp("Olive Owner");
    const project = await createProject(owner);
    await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
    await mailSubdomain(project.id);
    const email = `e2e-visitor-${project.slug}@example.com`;
    const started = await widgetStartConversation(project.slug, {}, "Is there a nonprofit discount?", email);
    const visitor = { visitor: "visitor" in started ? started.visitor : null };
    await call(replyToConversation, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { number: 1, body: "Yes: half off." });
    await change(project, email);
    // Read as a hidden panel does: shown, the reply would be seen, and then rightly not emailed.
    const promised = await widgetConversation(project.slug, visitor, 1, false);
    await aMinuteOn(project.id);
    await run();
    results.push([name, "emailedTo" in promised && promised.emailedTo === email, emailsTo(email).length > 0]);
  }
  expect(results).toEqual(cases.map(([name], i) => [name, i === 0, i === 0]));
});

test("someone the project's app deleted (users.delete) is emailed no replies: their address is gone", async () => {
  const { project, team } = await setup();
  const sam = `e2e-sam-${project.slug}@example.com`;
  await call(createConversation, team, { user: { id: "user-42", name: "Sam", email: sam }, body: "The export does nothing" });
  await call(deleteUser, team, { user: "user-42" });
  await call(replyToConversation, team, { number: 2, body: "Fixed now." });
  await aMinuteOn(project.id);
  await run();
  // Not to their old address, nor to the account's placeholder.
  const { id } = await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: 2 } } });
  expect(await replyRecipient(id)).toEqual({ error: "They have no email address" });
  expect(mailbox.emails.filter((email) => email.to.includes(sam) || email.to.includes(".invalid"))).toEqual([]);
});
