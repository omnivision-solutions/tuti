import { billingFile } from "@tuti/testkit";
import { prisma } from "@tuti/db";
import { BOUNCED_ADDRESS, handlers } from "@tuti/jobs";
import { startPostShibaFake } from "@tuti/testkit/postshiba";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";

import { POST as providerPOST } from "@/app/api/email/events/[provider]/route";
import { POST } from "@/app/api/email/events/route";
import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";
import { postEmail, rawEmail } from "@/test/inbound";
import { mailbox } from "@/test/mailbox";

import { mailSubdomain, supportAddress } from "./inbound";
import { type InboxChange, notifyInboxNow, subscribeInbox } from "./live";
import { replyToConversation } from "./operations/conversations";

/** The email provider's events at /api/email/events (docs/plan.md EP2): Amazon SES's, through SNS. */

const DOMAIN = "tuti.email";
const log = { info: () => {}, warn: () => {} };
const ses = await startSesFake();
const postShiba = await startPostShibaFake();
afterAll(() => Promise.all([ses.close(), postShiba.close()]));
beforeEach(() => {
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
  for (const [name, value] of Object.entries(ses.env)) {
    vi.stubEnv(name, value);
  }
});
afterEach(() => vi.unstubAllEnvs());

const post = async (body: unknown) => (await POST(new Request("http://localhost/api/email/events", { method: "POST", body: JSON.stringify(body) }))).status;
const event = (eventType: string, sesId: string, extra: object = {}, sentAt = new Date(), tags?: Record<string, string[]>) =>
  JSON.stringify({ eventType, mail: { messageId: sesId, timestamp: sentAt.toISOString(), ...(tags && { tags }) }, ...extra });
const tagged = (projectId: string, reply = false) => ({ project: [projectId], ...(reply && { email: ["reply"] }) });
const hard = (to: string) => ({ bounce: { bounceType: "Permanent", bouncedRecipients: [{ emailAddress: to, diagnosticCode: "smtp; 550 5.1.1 user unknown" }] } });
const complaint = (to: string) => ({ complaint: { complainedRecipients: [{ emailAddress: to }] } });
const bounce = { bounce: { bounceType: "Permanent", bouncedRecipients: [{ emailAddress: "x", diagnosticCode: "smtp; 550 5.1.1 user unknown" }] } };

/** A conversation by email with one reply emailed, which SES gave `sesId`. */
async function emailed(sesId: string) {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const address = supportAddress(await mailSubdomain(project.id), DOMAIN);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const kim = `e2e-kim-${project.slug}@example.com`;
  await postEmail(rawEmail({ from: kim, to: address, subject: "Invoice missing" }), { recipient: address });
  await call(replyToConversation, team, { number: 1, body: "It's under Billing." });
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, author: "TEAM" } });
  // As the sending job leaves it when SES answers with its id.
  await prisma.conversationMessage.update({ where: { id: message.id }, data: { emailStatus: "SENT", deliveredMessageId: `<${sesId}@email.amazonses.com>` } });
  const status = async () => prisma.conversationMessage.findUniqueOrThrow({ where: { id: message.id }, select: { emailStatus: true, emailError: true } });
  return { project, team, kim, status };
}

const id = (n: number) => `010001929d1c7b0f-1b2c3d4e-5f60-7182-93a4-b5c6d7e8f9${String(n).padStart(2, "0")}-000000`;

test("a signed bounce marks the email bounced, with why; unsigned or from another topic, it's refused", async () => {
  const { status } = await emailed(id(1));
  expect(await post(ses.sns("Notification", event("Bounce", id(1), bounce), { signed: false }))).toBe(401);
  expect(await post(ses.sns("Notification", event("Bounce", id(1), bounce), { topicArn: "arn:aws:sns:us-east-1:000000000000:someone-elses" }))).toBe(403);
  expect(await status()).toEqual({ emailStatus: "SENT", emailError: null });

  expect(await post(ses.sns("Notification", event("Bounce", id(1), bounce)))).toBe(200);
  expect(await status()).toEqual({ emailStatus: "BOUNCED", emailError: "The address doesn't take email (smtp; 550 5.1.1 user unknown)" });
});

test("a bounce is heard live with the conversation's address and number: the widget of whoever's signed in with it counts the reply unseen again", async () => {
  const { project, kim } = await emailed(id(18));
  const changes: InboxChange[] = [];
  const stop = subscribeInbox((change) => change.projectId === project.id && !!changes.push(change), () => {});
  try {
    await vi.waitFor(async () => {
      await notifyInboxNow({ projectId: project.id, conversationId: "connected", userId: null, visitorHash: null });
      expect(changes.length).toBeGreaterThan(0);
    });
    expect(await post(ses.sns("Notification", event("Bounce", id(18), bounce)))).toBe(200);
    await vi.waitFor(() => expect(changes.filter((change) => change.conversationId !== "connected")).toMatchObject([{ email: kim, number: 1 }]));
  } finally {
    stop();
  }
});

test("delivered, then forward only: the same event twice, or a delivery after a bounce, leaves it bounced", async () => {
  const { status } = await emailed(id(2));
  expect(await post(ses.sns("Notification", event("Delivery", id(2))))).toBe(200);
  expect((await status()).emailStatus).toBe("DELIVERED");

  const bounced = ses.sns("Notification", event("Bounce", id(2), bounce));
  expect(await post(bounced)).toBe(200);
  expect(await post(bounced)).toBe(200);
  expect(await post(ses.sns("Notification", event("Delivery", id(2))))).toBe(200);
  expect((await status()).emailStatus).toBe("BOUNCED");
  expect(await prisma.emailEvent.count({ where: { id: bounced.MessageId } })).toBe(1);
});

test("a complaint marks the email complained and stops emails to that address from the project", async () => {
  const { project, team, kim, status } = await emailed(id(3));
  const complaint = { complaint: { complainedRecipients: [{ emailAddress: kim.toUpperCase() }] } };
  expect(await post(ses.sns("Notification", event("Complaint", id(3), complaint)))).toBe(200);
  expect((await status()).emailStatus).toBe("COMPLAINED");
  expect(await prisma.emailBlock.findMany({ where: { projectId: project.id }, select: { email: true } })).toEqual([{ email: kim }]);

  // The next reply isn't emailed: it says why.
  await call(replyToConversation, team, { number: 1, body: "Anything else?" });
  await prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '2 minutes' WHERE "projectId" = ${project.id}`;
  await handlers.sendConversationReplies({}, log);
  expect(mailbox.emails.filter((email) => email.to.includes(kim))).toEqual([]);
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, body: "Anything else?" } })).toMatchObject({
    emailStatus: "FAILED",
    emailError: expect.stringContaining("marked an email from you as spam"),
  });
});

test("the subscription is confirmed for this server's topic only; without SES, there's nothing here", async () => {
  expect(await post(ses.sns("SubscriptionConfirmation", "Confirm", { topicArn: "arn:aws:sns:us-east-1:000000000000:someone-elses" }))).toBe(403);
  expect(ses.confirmations).toBe(0);
  expect(await post(ses.sns("SubscriptionConfirmation", "Confirm"))).toBe(200);
  expect(ses.confirmations).toBe(1);

  vi.stubEnv("PROJECT_EMAIL_PROVIDERS", "");
  expect(await post(ses.sns("Notification", event("Delivery", id(4))))).toBe(404);
});

test("each listed provider's events have an address of their own beside the first; one not listed has none", async () => {
  const at = async (provider: string, body: unknown, headers?: Headers) =>
    (
      await providerPOST(new Request(`http://localhost/api/email/events/${provider}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers }), {
        params: Promise.resolve({ provider }),
      })
    ).status;
  const { status } = await emailed(id(70));
  expect(await at("ses", ses.sns("Notification", event("Bounce", id(70), hard("x"))))).toBe(200);
  expect(await status()).toMatchObject({ emailStatus: "BOUNCED" });
  expect(await at("postshiba", ses.sns("SubscriptionConfirmation", "Confirm"))).toBe(404);
  expect(await at("smtp", ses.sns("SubscriptionConfirmation", "Confirm"))).toBe(404);

  // Both listed, SES sending: PostShiba's events, at its own address, are read as its own; at SES's, refused.
  for (const [name, value] of Object.entries(postShiba.env)) {
    if (name.startsWith("POSTSHIBA_")) {
      vi.stubEnv(name, value);
    }
  }
  vi.stubEnv("PROJECT_EMAIL_PROVIDERS", "ses,postshiba");
  vi.stubEnv("PROJECT_EMAIL_SENDER", "ses");
  const later = await emailed(id(71));
  const bounced = postShiba.webhook([{ event: "bounce", type: "bounce", email: "e2e-x@example.com", sg_event_id: "ps-71", "smtp-id": `<${id(71)}@email.amazonses.com>`, timestamp: Math.floor(Date.now() / 1000) }]);
  expect(await at("ses", bounced.body, bounced.headers)).not.toBe(200);
  expect(await later.status()).toMatchObject({ emailStatus: "SENT" });
  expect(await at("postshiba", bounced.body, bounced.headers)).toBe(200);
  expect(await later.status()).toMatchObject({ emailStatus: "BOUNCED" });
});

test("with Amazon SES in another region, an event finds its email by that region's Message-ID", async () => {
  vi.stubEnv("SES_REGION", "eu-west-1");
  const { project, status } = await emailed(id(20));
  await prisma.conversationMessage.updateMany({ where: { projectId: project.id, author: "TEAM" }, data: { deliveredMessageId: `<${id(20)}@eu-west-1.amazonses.com>` } });
  expect(await post(ses.sns("Notification", event("Delivery", id(20))))).toBe(200);
  expect(await status()).toMatchObject({ emailStatus: "DELIVERED" });
});

test("an email with several replies: all of them are marked, not the previous email's", async () => {
  const { project, team, status } = await emailed(id(5));
  // The previous email (its last message carries our Message-ID), then two replies in one email.
  await prisma.conversationMessage.updateMany({ where: { projectId: project.id, author: "TEAM" }, data: { sentMessageId: `<earlier-${project.slug}@tuti.email>`, deliveredMessageId: null } });
  await call(replyToConversation, team, { number: 1, body: "One more thing" });
  await call(replyToConversation, team, { number: 1, body: "And another" });
  await prisma.conversationMessage.updateMany({ where: { projectId: project.id, body: { in: ["One more thing", "And another"] } }, data: { emailStatus: "SENT" } });
  await prisma.conversationMessage.updateMany({ where: { projectId: project.id, body: "And another" }, data: { deliveredMessageId: `<${id(6)}@email.amazonses.com>` } });

  expect(await post(ses.sns("Notification", event("Bounce", id(6), bounce)))).toBe(200);
  const statuses = await prisma.conversationMessage.findMany({ where: { projectId: project.id, author: "TEAM" }, orderBy: { createdAt: "asc" }, select: { emailStatus: true } });
  expect(statuses.map((m) => m.emailStatus)).toEqual(["SENT", "BOUNCED", "BOUNCED"]);
  expect((await status()).emailStatus).toBe("SENT");
});

test("an event that comes before the send saved SES's id is tried again by SNS; an old one for no email is dropped", async () => {
  const { project, status } = await emailed(id(7));
  await prisma.conversationMessage.updateMany({ where: { projectId: project.id, author: "TEAM" }, data: { deliveredMessageId: null } });
  const early = ses.sns("Notification", event("Delivery", id(7)));
  expect(await post(early)).toBe(503);
  // The send saves it: SNS's next try counts.
  await prisma.conversationMessage.updateMany({ where: { projectId: project.id, author: "TEAM" }, data: { deliveredMessageId: `<${id(7)}@email.amazonses.com>` } });
  expect(await post(early)).toBe(200);
  expect((await status()).emailStatus).toBe("DELIVERED");

  expect(await post(ses.sns("Notification", event("Delivery", id(8), {}, new Date(Date.now() - 60 * 60_000))))).toBe(200);
});

test("on a server selling plans, each project's email is counted by day: sent, bounced for good, complaints; each event once", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const tags = { project: [project.id], "ses:configuration-set": ["tuti-test"] };
  // One time for every email here, so the test's days hold across midnight.
  const at = new Date();
  const days = () => prisma.projectEmailDay.findMany({ where: { projectId: project.id }, select: { sent: true, bounced: true, complained: true } });

  const sent = ses.sns("Notification", event("Send", id(10), {}, at, tags));
  expect(await post(sent)).toBe(200);
  expect(await post(sent)).toBe(200);
  expect(await post(ses.sns("Notification", event("Send", id(11), {}, at, tags)))).toBe(200);
  expect(await post(ses.sns("Notification", event("Bounce", id(10), bounce, at, tags)))).toBe(200);
  // A soft bounce isn't the sender's doing.
  expect(await post(ses.sns("Notification", event("Bounce", id(11), { bounce: { bounceType: "Transient" } }, at, tags)))).toBe(200);
  expect(await post(ses.sns("Notification", event("Complaint", id(11), {}, at, tags)))).toBe(200);
  expect(await days()).toEqual([{ sent: 2, bounced: 1, complained: 1 }]);

  // A bounce that comes after midnight counts on the day its email was sent.
  const yesterday = new Date(at.getTime() - 24 * 60 * 60_000);
  expect(await post(ses.sns("Notification", event("Bounce", id(17), bounce, yesterday, tags)))).toBe(200);
  expect(await prisma.projectEmailDay.findFirst({ where: { projectId: project.id, day: new Date(yesterday.toISOString().slice(0, 10)) } })).toMatchObject({ bounced: 1 });
  await prisma.projectEmailDay.deleteMany({ where: { projectId: project.id, bounced: 1, sent: 0 } });

  // A project that's gone, or untagged mail (Tuti's own): nothing to count.
  expect(await post(ses.sns("Notification", event("Send", id(12), {}, at, { project: ["gone"] })))).toBe(200);
  expect(await post(ses.sns("Notification", event("Send", id(13))))).toBe(200);
  expect(await prisma.projectEmailDay.count({ where: { projectId: { not: project.id } } })).toBe(0);

  // Self-hosted (no plans sold): not counted.
  vi.stubEnv("BILLING_CONFIG", "");
  expect(await post(ses.sns("Notification", event("Send", id(14), {}, at, tags)))).toBe(200);
  expect(await days()).toEqual([{ sent: 2, bounced: 1, complained: 1 }]);
});

test("an event for a project's other email (a sign-in link, not a reply) isn't tried again: there's no message to wait for", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  expect(await post(ses.sns("Notification", event("Delivery", id(15), {}, new Date(), { project: [project.id] })))).toBe(200);
  // A reply's is, until the send has saved SES's id.
  expect(await post(ses.sns("Notification", event("Delivery", id(16), {}, new Date(), { project: [project.id], email: ["reply"] })))).toBe(503);
});

/** The next reply in the conversation, past its wait, sent: whether it was emailed, and its error. */
async function replyAgain(project: { id: string }, team: Parameters<typeof call>[1], kim: string) {
  await call(replyToConversation, team, { number: 1, body: "Anything else?" });
  await prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '2 minutes' WHERE "projectId" = ${project.id}`;
  await handlers.sendConversationReplies({}, log);
  const { emailError } = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, body: "Anything else?" } });
  return { emailed: mailbox.emails.some((email) => email.to.includes(kim) && email.text.includes("Anything else?")), emailError };
}

test("a complaint about any of a project's emails, or a bounce for good, blocks the address for that project alone; a bounce's row stays a bounce's, and a reply says which", async () => {
  const { project, team, kim, status } = await emailed(id(21));
  const other = await createProject(await signUp("Other Owner"));
  const blocks = (projectId = project.id) => prisma.emailBlock.findMany({ where: { projectId }, orderBy: { email: "asc" }, select: { email: true, reason: true } });
  const lee = `e2e-lee-${project.slug}@example.com`;
  // Lee complains about a sign-in link (not a reply): blocked all the same. Kim's soft bounce blocks nothing.
  expect(await post(ses.sns("Notification", event("Complaint", id(22), complaint(lee.toUpperCase()), new Date(), tagged(project.id))))).toBe(200);
  expect(await post(ses.sns("Notification", event("Bounce", id(23), { bounce: { bounceType: "Transient", bouncedRecipients: [{ emailAddress: kim }] } }, new Date(), tagged(project.id))))).toBe(200);
  expect(await blocks()).toEqual([{ email: lee, reason: "COMPLAINT" }]);
  // Then Lee's address bounces for good: a bounce's, which a complaint after doesn't turn back.
  expect(await post(ses.sns("Notification", event("Bounce", id(24), hard(lee), new Date(), tagged(project.id))))).toBe(200);
  expect(await post(ses.sns("Notification", event("Complaint", id(25), complaint(lee), new Date(), tagged(project.id))))).toBe(200);
  // Kim's reply bounces for good, the provider naming the address twice (in two cases): one row.
  const twice = { bounce: { bounceType: "Permanent", bouncedRecipients: [{ emailAddress: kim }, { emailAddress: kim.toUpperCase() }] } };
  expect(await post(ses.sns("Notification", event("Bounce", id(21), twice, new Date(), tagged(project.id, true))))).toBe(200);
  expect(await status()).toMatchObject({ emailStatus: "BOUNCED" });
  expect(await blocks()).toEqual([
    { email: kim, reason: "BOUNCE" },
    { email: lee, reason: "BOUNCE" },
  ]);
  expect(await blocks(other.id)).toEqual([]);

  // The next reply isn't emailed, and says the address doesn't take email, not that they marked it as spam.
  expect(await replyAgain(project, team, kim)).toEqual({ emailed: false, emailError: BOUNCED_ADDRESS });
});

test("a send the provider dropped, the address being on its own list, is no new bounce: not counted, no block; the reply is shown as not delivered, saying why", async () => {
  const { project, team, kim, status } = await emailed(id(26));
  vi.stubEnv("BILLING_CONFIG", billingFile());
  const dropped = { bounce: { bounceType: "Permanent", bounceSubType: "OnAccountSuppressionList", bouncedRecipients: [{ emailAddress: kim }] } };
  expect(await post(ses.sns("Notification", event("Bounce", id(26), dropped, new Date(), tagged(project.id, true))))).toBe(200);
  expect(await status()).toEqual({
    emailStatus: "BOUNCED",
    emailError: "Not sent: the email provider won't send to this address, as it's on its suppression list (the server's operator can lift that)",
  });
  expect(await prisma.projectEmailDay.count({ where: { projectId: project.id } })).toBe(0);
  expect(await prisma.emailBlock.count({ where: { projectId: project.id } })).toBe(0);
  // SES can say the same with a complaint: it's no complaint either.
  const reported = { complaint: { complaintSubType: "OnAccountSuppressionList", complainedRecipients: [{ emailAddress: kim }] } };
  expect(await post(ses.sns("Notification", event("Complaint", id(26), reported, new Date(), tagged(project.id, true))))).toBe(200);
  expect(await status()).toMatchObject({ emailStatus: "BOUNCED" });
  expect(await prisma.projectEmailDay.count({ where: { projectId: project.id } })).toBe(0);
  expect(await prisma.emailBlock.count({ where: { projectId: project.id } })).toBe(0);
  // Tuti's own list doesn't hold it: the next reply goes to the provider (whose list the operator can lift).
  vi.stubEnv("BILLING_CONFIG", "");
  expect(await replyAgain(project, team, kim)).toMatchObject({ emailed: true });
});

test("an event finds its email by the Message-ID Tuti set, where the provider's own id wasn't saved", async () => {
  const { project, status } = await emailed(id(27));
  const ours = `<ours-${project.slug}@${DOMAIN}>`;
  await prisma.conversationMessage.updateMany({ where: { projectId: project.id, author: "TEAM" }, data: { deliveredMessageId: null, sentMessageId: ours } });
  const delivered = JSON.stringify({ eventType: "Delivery", mail: { messageId: id(27), timestamp: new Date().toISOString(), commonHeaders: { messageId: ours } } });
  expect(await post(ses.sns("Notification", delivered))).toBe(200);
  expect(await status()).toMatchObject({ emailStatus: "DELIVERED" });
});
