import { billingFile, configFile } from "@tuti/testkit";
import { prisma } from "@tuti/db";
import { claimProjectEmail, handlers, resumeToken } from "@tuti/jobs";
import { startSesFake } from "@tuti/testkit/ses";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";

import ResumeEmailPage from "@/app/app/(account-pages)/admin/email/resume/page";
import { POST as resumeRoute } from "@/app/app/(account-pages)/admin/email/resume/confirm/route";
import { POST } from "@/app/api/email/events/route";
import { call } from "@/test/call";
import { actAs, createProject, signUp } from "@/test/helpers";
import { postEmail, rawEmail } from "@/test/inbound";
import { mailbox } from "@/test/mailbox";

import { mailSubdomain, supportAddress } from "./inbound";
import { replyToConversation } from "./operations/conversations";
import { emailedOnCompletion } from "./operations/code-changes";
import { createComment, createPost } from "./operations/create";
import { updatePost } from "./operations/manage";
import { setVote } from "./operations/more";
import { resumeEmailSending } from "./email-pause";
import { votersToEmail } from "./post-lists";
import { emailSignInLink } from "@/test/sign-in-links";

/** The operator's resume page for `token`, as markup. */
const resumePage = async (token: string) =>
  renderToStaticMarkup((await ResumeEmailPage({ params: Promise.resolve({}), searchParams: Promise.resolve({ token }) } as PageProps<"/app/admin/email/resume">)) as React.ReactElement).replaceAll("&#x27;", "'");

/**
 * Watching projects' email on a server selling plans (packages/jobs/src/email-limits.ts): in a
 * project's first week its replies and "shipped" emails stop at 200 a day, taken as they're sent,
 * the rest waiting for tomorrow; and a project whose bounces or complaints go over is paused until
 * the operator resumes it.
 */

const DOMAIN = "tuti.email";
const log = { info: () => {}, warn: () => {} };

const OPERATOR = "e2e-operator@example.com";
const ses = await startSesFake();
afterAll(() => ses.close());
beforeEach(() => {
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
  vi.stubEnv("BILLING_CONFIG", billingFile());
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { owner: OPERATOR } }));
  // Caps and rates are by the calendar day: the clock stands still, so no test starts on one day and ends on the next.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const today = () => new Date(new Date().toISOString().slice(0, 10));
const emailsTo = (address: string) => mailbox.emails.filter((email) => email.to.includes(address));

async function setup() {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: true } });
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  // 199 taken today: room for one more.
  await prisma.projectEmailDay.create({ data: { projectId: project.id, day: today(), claimed: 199 } });
  const aWeekOld = () => prisma.project.update({ where: { id: project.id }, data: { createdAt: new Date(Date.now() - 8 * 24 * 60 * 60_000) } });
  return { owner, project, team, aWeekOld };
}

/** Two conversations by email, each with a reply a minute old. */
async function twoReplies(project: { id: string; slug: string }, team: { actor: { kind: "user"; userId: string }; projectId: string }) {
  const address = supportAddress(await mailSubdomain(project.id), DOMAIN);
  const people = [`e2e-kim-${project.slug}@example.com`, `e2e-lee-${project.slug}@example.com`];
  for (const [n, from] of people.entries()) {
    await postEmail(rawEmail({ from, to: address, subject: "Invoice missing" }), { recipient: address });
    await call(replyToConversation, team, { number: n + 1, body: "It's under Billing." });
  }
  await prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '2 minutes' WHERE "projectId" = ${project.id}`;
  return () => people.filter((person) => emailsTo(person).length > 0).length;
}

test("in a new project's first week, replies past its daily cap wait; once it's a week old they go", async () => {
  const { project, team, aWeekOld } = await setup();
  const emailed = await twoReplies(project, team);
  await handlers.sendConversationReplies({}, log);
  expect(emailed()).toBe(1);
  expect(await prisma.conversationMessage.count({ where: { projectId: project.id, author: "TEAM", emailStatus: null } })).toBe(1);

  await aWeekOld();
  await handlers.sendConversationReplies({}, log);
  expect(emailed()).toBe(2);
});

test("on a server that doesn't sell plans, there's no cap", async () => {
  vi.stubEnv("BILLING_CONFIG", "");
  const { project, team } = await setup();
  const emailed = await twoReplies(project, team);
  await handlers.sendConversationReplies({}, log);
  expect(emailed()).toBe(2);
});

test("shipped emails past the cap stay due, and go once they may", async () => {
  const { project, team, aWeekOld } = await setup();
  const voters = [await signUp("Val Voter"), await signUp("Vic Voter")];
  await prisma.user.updateMany({ where: { id: { in: voters.map((v) => v.id) } }, data: { emailVerified: true } });
  const post = await call(createPost, { actor: { kind: "user", userId: voters[0]!.id }, projectId: project.id }, { board: "feature-requests", title: "Dark mode" });
  await call(setVote, { actor: { kind: "user", userId: voters[1]!.id }, projectId: project.id }, { number: post.number, voted: true });
  await call(updatePost, team, { number: post.number, status: "completed" });
  const shipped = () => voters.filter((voter) => emailsTo(voter.email).some((email) => email.subject.startsWith("Done:"))).length;
  expect(shipped()).toBe(1);
  const { id: postId, shippedEmailsDueAt } = await prisma.post.findFirstOrThrow({ where: { projectId: project.id }, select: { id: true, shippedEmailsDueAt: true } });
  // Due from now: the cron, which looks back a day, keeps bringing it back till the cap lets the rest go.
  expect(shippedEmailsDueAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);

  await aWeekOld();
  await handlers.postShipped({ postId }, log);
  expect(shipped()).toBe(2);
  expect((await prisma.post.findUniqueOrThrow({ where: { id: postId } })).shippedEmailsDueAt).toBeNull();
});

test("sends at once can't pass the cap together", async () => {
  const { project } = await setup();
  await prisma.projectEmailDay.updateMany({ where: { projectId: project.id }, data: { claimed: 198 } });
  const claims = await Promise.all(Array.from({ length: 5 }, () => claimProjectEmail(project.id)));
  expect(claims.filter(Boolean)).toHaveLength(2);
});

test("a capped project's replies aren't picked, so they can't hold up other projects'", async () => {
  const { project } = await setup();
  await prisma.projectEmailDay.updateMany({ where: { projectId: project.id }, data: { claimed: 200 } });
  // A whole run's worth of its replies, older than anyone else's.
  for (let number = 1; number <= 100; number++) {
    await prisma.conversation.create({
      data: {
        projectId: project.id,
        number,
        subject: "Hi",
        origin: "EMAIL",
        email: `e2e-${number}-${project.slug}@example.com`,
        messages: { create: { projectId: project.id, author: "TEAM", channel: "APP", body: "Hello", createdAt: new Date(Date.now() - 10 * 60_000) } },
      },
    });
  }
  const other = await setup();
  const emailed = await twoReplies(other.project, other.team);
  await handlers.sendConversationReplies({}, log);
  expect(emailed()).toBe(1);
  // Not due for the tests after (the database is the file's).
  await prisma.conversation.deleteMany({ where: { projectId: project.id } });
});

let events = 0;
/** SES's event for one of the project's emails, as SNS posts it. */
function snsEvent(projectId: string, eventType: "Send" | "Bounce" | "Complaint", sentAt = new Date()) {
  for (const [name, value] of Object.entries(ses.env)) {
    vi.stubEnv(name, value);
  }
  const message = JSON.stringify({
    eventType,
    mail: { messageId: `0100-event-${++events}`, timestamp: sentAt.toISOString(), tags: { project: [projectId] } },
    ...(eventType === "Bounce" && { bounce: { bounceType: "Permanent" } }),
    ...(eventType === "Complaint" && { complaint: {} }),
  });
  return ses.sns("Notification", message);
}
const postEvent = async (event: Record<string, string>) =>
  (await POST(new Request("http://localhost/api/email/events", { method: "POST", body: JSON.stringify(event) }))).status;
async function sesEvent(projectId: string, eventType: "Send" | "Bounce" | "Complaint", sentAt = new Date()) {
  expect(await postEvent(snsEvent(projectId, eventType, sentAt))).toBe(200);
}
const pausedAt = async (projectId: string) => (await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { emailPausedAt: true } })).emailPausedAt;
const linkIn = (text: string) => new URL(text.split(/\s+/).find((word) => word.includes("/app/admin/email/resume?"))!.replace(/[[\]]/g, "")).searchParams.get("token")!;

test("too many bounces pause the project's email: replies and shipped wait, sign-in links go, the operator and team are told; the operator's link resumes it", async () => {
  const { owner, project, team, aWeekOld } = await setup();
  // Past its first week, so its cap isn't what holds replies here.
  await aWeekOld();
  await prisma.projectEmailDay.updateMany({ where: { projectId: project.id }, data: { sent: 100, bounced: 1 } });
  await sesEvent(project.id, "Bounce");
  const paused = await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { emailPausedAt: true, emailPausedReason: true } });
  expect(paused).toEqual({ emailPausedAt: expect.any(Date), emailPausedReason: "2.0% of emails bounced in the last 2 weeks (2 of 100)" });

  const [toOperator] = emailsTo(OPERATOR);
  expect(toOperator).toMatchObject({ subject: `${project.name}'s email is paused` });
  expect(toOperator!.text).toContain("2.0% of emails bounced in the last 2 weeks (2 of 100)");
  const [toTeam] = emailsTo(owner.email).filter((email) => email.subject.endsWith("is paused"));
  expect(toTeam).toMatchObject({ subject: `Email sending for ${project.name} is paused` });
  expect(toTeam!.text).toContain("Email sending is paused because of a high bounce rate. We need to review it before sending can be enabled again.");
  expect(toTeam!.replyTo).toContain(OPERATOR);
  // Its button opens Inbox › Email, where the pause is.
  expect(toTeam!.text).toContain(`/app/${project.slug}/settings/email`);
  // Once: another bounce while it's paused tells nobody again.
  await sesEvent(project.id, "Bounce");
  expect(emailsTo(OPERATOR)).toHaveLength(1);

  const emailed = await twoReplies(project, team);
  await handlers.sendConversationReplies({}, log);
  expect(emailed()).toBe(0);
  actAs(null);
  const reader = `e2e-signin-${project.slug}@example.com`;
  const form = new FormData();
  form.set("email", reader);
  await emailSignInLink(project.slug, "/", form);
  expect(emailsTo(reader)).toHaveLength(1);

  // The operator's link resumes it, and the replies go.
  const token = linkIn(toOperator!.text);
  // The resume page's button posts to its route: a broken link resumes nothing; the operator's resumes it, back on the page.
  const resume = (link: string) => resumeRoute(new Request(`https://app.tuti.example/app/admin/email/resume/confirm?token=${encodeURIComponent(link)}`, { method: "POST" }));
  expect((await resume("not-a-token")).status).toBe(404);
  const resumed = await resume(token);
  expect([resumed.status, resumed.headers.get("location")]).toEqual([303, `/app/admin/email/resume?token=${encodeURIComponent(token)}`]);
  expect(await pausedAt(project.id)).toBeNull();
  expect(await resumePage(token)).toContain(`${project.name}'s email is on again`);
  await handlers.sendConversationReplies({}, log);
  expect(emailed()).toBe(2);

  // Its rates count afresh: late bounces and complaints for the emails before don't pause it again.
  const beforeResume = new Date(Date.now() - 60_000);
  for (let n = 0; n < 5; n++) {
    await sesEvent(project.id, "Complaint", beforeResume);
  }
  await sesEvent(project.id, "Bounce", beforeResume);
  expect(await pausedAt(project.id)).toBeNull();
  // Nor do their late sends, which would water down the rate since.
  await sesEvent(project.id, "Send", beforeResume);
  expect(await prisma.projectEmailDay.findFirstOrThrow({ where: { projectId: project.id } })).toMatchObject({ sent: 0, bounced: 0, complained: 0 });
  // But the day it's resumed counts, from then: 2 of 100 sent since bounce again.
  await prisma.projectEmailDay.updateMany({ where: { projectId: project.id }, data: { sent: 100, bounced: 1 } });
  await sesEvent(project.id, "Bounce");
  expect(await pausedAt(project.id)).not.toBeNull();
  await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: null } });
  // And the link was for that pause: it can't undo a later one.
  await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date(Date.now() + 1000), emailPausedReason: "5 people marked emails as spam in the last 2 weeks" } });
  expect(await resumeEmailSending(token)).toEqual({ error: "This pause is over" });
  expect(await pausedAt(project.id)).not.toBeNull();
  // Its page, opened again then (history, a bookmark), says that pause is over, not that email is on.
  const page = await resumePage(token);
  expect(page).toContain("This pause is over");
  expect(page).not.toContain("email is on again");
});

test("resumed, the posts' and replies' emails the pause held aren't sent: a pause holds its email for good", async () => {
  const { project, team, aWeekOld } = await setup();
  await aWeekOld();
  const voters = [await signUp("Val Voter"), await signUp("Vic Voter")];
  await prisma.user.updateMany({ where: { id: { in: voters.map((v) => v.id) } }, data: { emailVerified: true } });
  const post = await call(createPost, { actor: { kind: "user", userId: voters[0]!.id }, projectId: project.id }, { board: "feature-requests", title: "Dark mode" });
  await call(setVote, { actor: { kind: "user", userId: voters[1]!.id }, projectId: project.id }, { number: post.number, voted: true });
  const pausedAt = new Date(Date.now() - 60 * 60_000);
  await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: pausedAt, emailPausedReason: "2.0% of emails bounced" } });
  await call(updatePost, team, { number: post.number, status: "completed" });
  await call(createComment, team, { number: post.number, body: "It's out.", emailVoters: true });
  // While it's paused, nothing promises them: the reply form says email is paused, completing counts nobody.
  const { id: postId } = await prisma.post.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: post.number } } });
  expect(await votersToEmail(project.id, postId)).toBe("paused");
  expect(await emailedOnCompletion(project.id, [postId])).toEqual(new Map());

  expect(await resumeEmailSending(resumeToken(project.id, pausedAt))).toEqual({});
  // Past the 10 minutes the crons wait, they find nothing.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 15 * 60_000 });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  await handlers.resubmitShippedEmails({}, log);
  await handlers.resubmitReplyEmails({}, log);
  // Nor does a run after the resume (Hatchet retrying one that failed before it).
  await handlers.postShipped({ postId }, log);
  expect(emailsTo(voters[1]!.email).filter((email) => email.subject.endsWith("Dark mode"))).toEqual([]);
});

test("sends that come after the bounces still pause it, once there are 100", async () => {
  const { project } = await setup();
  await prisma.projectEmailDay.updateMany({ where: { projectId: project.id }, data: { sent: 98, bounced: 2 } });
  await sesEvent(project.id, "Send");
  expect(await pausedAt(project.id)).toBeNull();
  await sesEvent(project.id, "Send");
  expect(await pausedAt(project.id)).not.toBeNull();
});

test("if telling the operator fails, SNS's next try tells them; a check that didn't run runs then too", async () => {
  const { project } = await setup();
  await prisma.projectEmailDay.updateMany({ where: { projectId: project.id }, data: { sent: 100, bounced: 1 } });
  const told = () => emailsTo(OPERATOR).filter((email) => email.subject === `${project.name}'s email is paused`);
  mailbox.refuseNext(OPERATOR);
  const bounce = snsEvent(project.id, "Bounce");
  await expect(postEvent(bounce)).rejects.toThrow();
  expect(await pausedAt(project.id)).not.toBeNull();
  expect(told()).toEqual([]);
  // SNS tries the same message again: it's counted once, and the operator is told.
  expect(await postEvent(bounce)).toBe(200);
  expect(told()).toHaveLength(1);
  expect((await prisma.projectEmailDay.findFirstOrThrow({ where: { projectId: project.id } })).bounced).toBe(2);
});

test("a project paused mid-run stops there; without an operator to resume it, nothing is paused", async () => {
  const { project } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date() } });
  expect(await claimProjectEmail(project.id)).toBeNull();

  const other = await setup();
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { owner: "" } }));
  await prisma.projectEmailDay.updateMany({ where: { projectId: other.project.id }, data: { sent: 100, bounced: 1 } });
  await sesEvent(other.project.id, "Bounce");
  expect(await pausedAt(other.project.id)).toBeNull();
});

test("not paused under the limits: bounces before 100 sent, or a few complaints in a lot of email; 5 complaints pause it", async () => {
  const { project } = await setup();
  await prisma.projectEmailDay.updateMany({ where: { projectId: project.id }, data: { sent: 99, bounced: 9 } });
  await sesEvent(project.id, "Bounce");
  expect(await pausedAt(project.id)).toBeNull();

  // 3 complaints in 20,000 is under 0.03%.
  await prisma.projectEmailDay.updateMany({ where: { projectId: project.id }, data: { sent: 20_000, bounced: 0, complained: 2 } });
  await sesEvent(project.id, "Complaint");
  expect(await pausedAt(project.id)).toBeNull();
  await sesEvent(project.id, "Complaint");
  await sesEvent(project.id, "Complaint");
  expect(await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { emailPausedReason: true } })).toEqual({
    emailPausedReason: "5 people marked emails as spam in the last 2 weeks",
  });
});

test("on a server that doesn't sell plans, nothing is counted or paused, and a pause from before holds nothing", async () => {
  vi.stubEnv("BILLING_CONFIG", "");
  const { project, team } = await setup();
  await prisma.projectEmailDay.updateMany({ where: { projectId: project.id }, data: { sent: 100, bounced: 50 } });
  await sesEvent(project.id, "Bounce");
  expect(await pausedAt(project.id)).toBeNull();

  await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date() } });
  const emailed = await twoReplies(project, team);
  await handlers.sendConversationReplies({}, log);
  expect(emailed()).toBe(2);
});

test("the operator's link still works a month on: it's the only one a pause sends", async () => {
  const { project } = await setup();
  const pausedAt = new Date(Date.now() - 40 * 24 * 60 * 60_000);
  await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: pausedAt, emailPausedReason: "2.0% of emails bounced" } });
  expect(await resumeEmailSending(resumeToken(project.id, pausedAt, pausedAt.getTime()))).toEqual({});
});

test("if SNS stops trying before the operator is told, the tell-email-pauses job tells them", async () => {
  const { project } = await setup();
  await prisma.projectEmailDay.updateMany({ where: { projectId: project.id }, data: { sent: 100, bounced: 1 } });
  const told = () => emailsTo(OPERATOR).filter((email) => email.subject === `${project.name}'s email is paused`);
  mailbox.refuseNext(OPERATOR);
  await expect(postEvent(snsEvent(project.id, "Bounce"))).rejects.toThrow();
  expect(told()).toEqual([]);
  // A worker without the web app's auth secret can't sign a working link: it waits for it.
  const secret = process.env.BETTER_AUTH_SECRET!;
  vi.stubEnv("BETTER_AUTH_SECRET", "");
  await handlers.tellEmailPauses({}, log);
  expect(told()).toEqual([]);
  vi.stubEnv("BETTER_AUTH_SECRET", secret);
  await handlers.tellEmailPauses({}, log);
  expect(told()).toHaveLength(1);
  // Once.
  await handlers.tellEmailPauses({}, log);
  expect(told()).toHaveLength(1);
});
