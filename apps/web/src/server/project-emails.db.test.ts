import { billingFile } from "@tuti/testkit";
import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { changelogEmailNeeds, handlers } from "@tuti/jobs";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { actAs, createProject, signUp, subscribeToChangelog, type TestUser } from "@/test/helpers";
import { postEmail, rawEmail } from "@/test/inbound";
import { mailbox } from "@/test/mailbox";
import { request } from "@/test/next-headers";

import { mailSubdomain, supportAddress } from "./inbound";
import { createChangelogEntry, publishChangelogEntry, sendChangelogTest } from "./operations/changelog";
import { replyToConversation } from "./operations/conversations";
import { createComment, createPost } from "./operations/create";
import { createInvitation } from "./operations/invitations";
import { updatePost } from "./operations/manage";
import { addPortalReaders } from "./operations/portal";
import { removeEmailDomain, setEmailSender } from "./operations/support";
import { emailPasswordReset, setNewPassword } from "@/test/password-resets";
import { emailSignInLink } from "@/test/sign-in-links";

/**
 * What a project sends its users comes from the project (docs/plan.md, Support inbox, item 13):
 * sign-in links, password resets, "<name> gave you access" and "shipped", from its updates@ address
 * under its SES tenant, Reply-To its support address while its inbox is on. They go through the provider's API
 * (docs/plan.md, Email providers, EP1 and EP13), which Tuti's own email never uses.
 */

const DOMAIN = "tuti.email";
const ses = await startSesFake();
afterAll(() => ses.close());
beforeEach(() => {
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  for (const [name, value] of Object.entries(ses.env)) {
    vi.stubEnv(name, value);
  }
  request.headers = {};
});
afterEach(() => vi.unstubAllEnvs());

const newAddress = () => `e2e-${randomUUID()}@example.com`;
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    data.set(key, value);
  }
  return data;
};

async function setup() {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  return { owner, project, team };
}

/** Each of the project's emails to a new address: the sign-in link, the password reset, the reader's, the shipped. */
async function sendAll(owner: TestUser, project: Awaited<ReturnType<typeof createProject>>, team: { actor: { kind: "user"; userId: string }; projectId: string }) {
  actAs(null);
  const signIn = newAddress();
  await emailSignInLink(project.slug, "/", form({ email: signIn }));

  const user = await signUp("Pat Portal");
  actAs(null);
  request.host = `${project.slug}.localhost:3100`;
  await emailPasswordReset(form({ email: user.email }));
  request.host = "";

  const reader = newAddress();
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
  actAs(owner);
  await call(addPortalReaders, team, { emails: [reader] });
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PUBLIC" } });

  const voter = await signUp("Val Voter");
  await prisma.user.update({ where: { id: voter.id }, data: { emailVerified: true } });
  const post = await call(createPost, { actor: { kind: "user", userId: voter.id }, projectId: project.id }, { board: "feature-requests", title: "Dark mode" });
  await call(updatePost, team, { number: post.number, status: "completed" });

  const latest = (to: string, subject: RegExp) => mailbox.emails.filter((e) => e.to.includes(to) && subject.test(e.subject)).at(-1);
  return {
    signIn: latest(signIn, /^Sign in to/),
    reset: latest(user.email, /^Reset your password/),
    reader: latest(reader, /./),
    shipped: latest(voter.email, /^Done:/),
  };
}

// Inbox off and on are two tests: as one, the file's first test also paid for its cold start (the first sign-up's password
// hashing, the first email) and ran past its time on a loaded runner.
test("from the project's updates@ address under its tenant, through the provider; Tuti's own email over the server's SMTP", async () => {
  const { owner, project, team } = await setup();
  const subdomain = await mailSubdomain(project.id);
  const from = `"${project.name}" <updates@${subdomain}.${DOMAIN}>`;

  const before = await sendAll(owner, project, team);
  for (const email of Object.values(before)) {
    expect(email).toMatchObject({ from });
    expect(ses.sentAs(email!.headers["message-id"])).toMatchObject({ tenant: "tuti-test_shared", configurationSet: "tuti-test", tags: { project: project.id } });
    expect(ses.sentAs(email!.headers["message-id"])!.tags).toEqual({ project: project.id });
  }
  // An invite to the team is Tuti's own email: over SMTP_*, under no tenant, whatever provider is listed.
  const invited = newAddress();
  actAs(owner);
  await call(createInvitation, team, { email: invited, role: "MEMBER" });
  const invite = await mailbox.latestTo(invited);
  expect(invite).toMatchObject({ from: '"Tuti Test" <test@example.com>', login: null });
  expect(ses.sentAs(invite.headers["message-id"])).toBeUndefined();
  // Inbox off: as before (the reader's goes back to who added them; the rest have none).
  expect(before.reader!.replyTo).toContain(owner.email);
  expect(before.signIn!.replyTo).toBeFalsy();
  // One-click unsubscribe as before.
  expect(before.shipped!.headers["list-unsubscribe-post"]).toBe("List-Unsubscribe=One-Click");
});

test("Reply-To the project's support address once its inbox is on, not while the Inbox product is off", async () => {
  const { owner, project, team } = await setup();
  const subdomain = await mailSubdomain(project.id);
  const from = `"${project.name}" <updates@${subdomain}.${DOMAIN}>`;
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  const after = await sendAll(owner, project, team);
  for (const email of Object.values(after)) {
    expect(email).toMatchObject({ from });
    expect(email!.replyTo).toContain(`support@${subdomain}.${DOMAIN}`);
  }
  // Mail to an Inbox that's off is read by nobody: answers go where they did before it was on.
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["INBOX"] } });
  const off = await sendAll(owner, project, team);
  expect(off.reader!.replyTo).toContain(owner.email);
  expect(Object.values(off).filter((email) => email!.replyTo?.includes("support@"))).toEqual([]);
});

test("with projects' addresses on the host, from and Reply-To <name>@ it", async () => {
  vi.stubEnv("PROJECT_EMAIL_ON_HOST", "true");
  const { owner, project, team } = await setup();
  const subdomain = await mailSubdomain(project.id);
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  const sent = await sendAll(owner, project, team);
  for (const email of Object.values(sent)) {
    expect(email).toMatchObject({ from: `"${project.name}" <${subdomain}@${DOMAIN}>` });
    expect(email!.replyTo).toContain(`${subdomain}@${DOMAIN}`);
  }
});

test("from updates@ the team's own domain once SES has it verified", async () => {
  const { owner, project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await prisma.emailDomain.create({ data: { projectId: project.id, domain, address: `support@${domain}`, dkimTokens: [], verifiedAt: new Date() } });
  ses.identities.set(domain, { tags: { "tuti-project": project.id }, tokens: [], configurationSet: "tuti-test", verified: true });

  for (const email of Object.values(await sendAll(owner, project, team))) {
    expect(email).toMatchObject({ from: `"${project.name}" <updates@${domain}>` });
  }
  expect(ses.tenants.get(`tuti-test_${project.id}`)!.resources).toContain(`arn:aws:ses:us-east-1:000000000000:identity/${domain}`);
});

test("the answer to mail for an Inbox that's off goes the same way: through the provider, under the project's tenant", async () => {
  vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
  const { project } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["INBOX"] } });
  const address = supportAddress(await mailSubdomain(project.id), DOMAIN);
  const kim = newAddress();
  expect(await postEmail(rawEmail({ from: kim, to: address, subject: "Refund" }), { recipient: address })).toMatchObject({ body: { outcome: "inbox_off" } });
  const answer = await mailbox.latestTo(kim);
  expect(ses.sentAs(answer.headers["message-id"])?.tenant).toBe("tuti-test_shared");
});

test("with no provider listed, a project's email goes over the server's own SMTP, under no tenant", async () => {
  vi.stubEnv("PROJECT_EMAIL_PROVIDERS", "");
  const { owner, project, team } = await setup();
  const calls = ses.calls.length;
  const subdomain = await mailSubdomain(project.id);
  for (const email of Object.values(await sendAll(owner, project, team))) {
    expect(email).toMatchObject({ from: `"${project.name}" <updates@${subdomain}.${DOMAIN}>`, login: null });
  }
  expect(ses.calls).toHaveLength(calls);
});

test("without SUPPORT_EMAIL_DOMAIN, all of it comes from EMAIL_FROM as before", async () => {
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "");
  const { owner, project, team } = await setup();
  const sent = await sendAll(owner, project, team);
  for (const email of Object.values(sent)) {
    expect(email!.from).toBe('"Tuti Test" <test@example.com>');
    expect(ses.sentAs(email!.headers["message-id"])).toBeUndefined();
  }
  expect(sent.reader!.replyTo).toContain(owner.email);
});

test("on a server selling plans, while the project's email is paused, shipped emails wait; sign-in links don't", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  const { owner, project, team } = await setup();
  // A plan with private portals, so readers can be added; a week old, past the new-project cap.
  await prisma.project.update({
    where: { id: project.id },
    data: { plan: "business", createdAt: new Date(Date.now() - 8 * 24 * 60 * 60_000), emailPausedAt: new Date(), emailPausedReason: "2.0% of emails bounced" },
  });
  const sent = await sendAll(owner, project, team);
  expect(sent.signIn).toBeDefined();
  expect(sent.reset).toBeDefined();
  expect(sent.shipped).toBeUndefined();
  // Held, not dropped yet: still due while paused. Resuming drops what the pause held (email-limits.db.test.ts).
  expect(await prisma.post.findFirst({ where: { projectId: project.id, shippedEmailsDueAt: { not: null } } })).not.toBeNull();
});

test("readers are added even when the project's sender can't be set up; the email is what fails", async () => {
  const { owner, project, team } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
  ses.failing.add("/v2/email/tenants/resources");
  actAs(owner);
  const reader = newAddress();
  expect(await call(addPortalReaders, team, { emails: [reader] })).toEqual({ added: [reader], emailed: 0 });
  ses.failing.clear();
});

/** A domain of the project's own, verified at the provider: its first (`email_domain`) or one added beside it. */
async function verifiedDomain(projectId: string, domain: string, first: boolean) {
  const data = { projectId, domain, address: `support@${domain}`, token: randomUUID().replaceAll("-", "").slice(0, 20), verifiedAt: new Date() };
  await (first ? prisma.emailDomain.create({ data: { ...data, dkimTokens: [] } }) : prisma.projectEmailDomain.create({ data }));
  ses.identities.set(domain, { tags: { "tuti-project": projectId }, tokens: [], configurationSet: "tuti-test", verified: true });
}

/** One email of three kinds, each from another sender: a changelog entry to a subscriber, a reply in a conversation, a sign-in link. */
async function sendSome(project: Awaited<ReturnType<typeof createProject>>, team: { actor: { kind: "user"; userId: string }; projectId: string }) {
  const subscriber = newAddress();
  await prisma.changelogSubscriber.create({ data: { projectId: project.id, email: subscriber, confirmedAt: new Date() } });
  const title = `Dark mode ${randomUUID()}`;
  const { number } = await call(createChangelogEntry, team, { title, body: "Switch themes." });
  await call(publishChangelogEntry, team, { number, emailSubscribers: true });

  const kim = newAddress();
  const address = supportAddress(await mailSubdomain(project.id), DOMAIN);
  await postEmail(rawEmail({ from: kim, to: address, subject: "Invoice missing" }), { recipient: address });
  const conversation = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id, email: kim } });
  await call(replyToConversation, team, { number: conversation.number, body: "It's under Billing." });
  // A minute on, as the reply job waits for.
  await prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '2 minutes' WHERE "conversationId" = ${conversation.id}`;
  await handlers.sendConversationReplies({}, { info: () => {}, warn: () => {} });

  const signIn = newAddress();
  actAs(null);
  await emailSignInLink(project.slug, "/", form({ email: signIn }));
  return { number, title, changelog: latest(subscriber), reply: latest(kim), signIn: latest(signIn) };
}

const latest = (to: string, subject?: RegExp) => mailbox.emails.findLast((e) => e.to.includes(to) && (!subject || subject.test(e.subject)));

/**
 * Every send of every kind: sendSome's, sendAll's, the changelog entry's test email, a subscription's confirmation, the
 * team's reply to voters, a comment to a post's author, and the notice after a password reset.
 */
async function sendEveryKind(owner: TestUser, project: Awaited<ReturnType<typeof createProject>>, team: { actor: { kind: "user"; userId: string }; projectId: string }) {
  const { number, title, ...some } = await sendSome(project, team);
  await call(sendChangelogTest, team, { number });
  const confirming = newAddress();
  actAs(null);
  await subscribeToChangelog(project.slug, confirming);

  // The post's author (a voter on it) hears the team's reply to voters, and a reader's comment once its batch's wait is over.
  const author = await signUp("Ada Author");
  const post = await call(createPost, { actor: { kind: "user", userId: author.id }, projectId: project.id }, { board: "feature-requests", title: "Exports" });
  await call(createComment, team, { number: post.number, body: "Next week.", emailVoters: true });
  const reader = await signUp("Sam Reader");
  await call(createComment, { actor: { kind: "user", userId: reader.id }, projectId: project.id }, { number: post.number, body: "Same here." });
  await prisma.comment.updateMany({ where: { projectId: project.id, authorEmailDueAt: { not: null } }, data: { authorEmailDueAt: new Date(Date.now() - 1000) } });
  await handlers.commentEmailsDue({}, { info: () => {}, warn: () => {} });

  const sent = await sendAll(owner, project, team);
  // The reset's link used: the notice that the password changed.
  const link = new URL(sent.reset!.text.split(/\s+/).find((word) => word.includes("/reset-password?"))!);
  request.host = link.host;
  actAs(null);
  expect(await setNewPassword(form({ token: link.searchParams.get("token")!, password: "a brand new password", confirm: "a brand new password" }))).toEqual({ location: expect.stringContaining("reset=done") });
  request.host = "";
  const changed = latest(sent.reset!.to[0]!, /^Your password was changed/);

  return {
    ...some,
    ...sent,
    changed,
    changelogTest: latest(owner.email, new RegExp(title)),
    confirmation: latest(confirming),
    voters: latest(author.email, /^Re: Exports/),
    comment: latest(author.email, /^New comment/),
  };
}

const froms = (sent: object) =>
  Object.fromEntries(Object.entries(sent).flatMap(([kind, email]: [string, unknown]) => (email && typeof email === "object" && "from" in email ? [[kind, email.from]] : [])));

const identity = (domain: string) => `arn:aws:ses:us-east-1:000000000000:identity/${domain}`;

/** A project with two verified domains and senders on both: the default and sign-in links on its first, the changelog and feedback on the other. */
async function withSenders() {
  vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
  const { owner, project, team } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  const subdomain = await mailSubdomain(project.id);
  const [first, second] = [`${project.slug}.example.com`, `news-${project.slug}.example.com`];
  await verifiedDomain(project.id, first, true);
  await verifiedDomain(project.id, second, false);
  actAs(owner);
  await call(setEmailSender, team, { kind: "default", address: `hello@${first}` });
  await call(setEmailSender, team, { kind: "changelog", address: `News@${second}`, name: "Acme News" });
  await call(setEmailSender, team, { kind: "feedback", address: `ideas@${second}` });
  const settings = await call(setEmailSender, team, { kind: "signIn", address: `login@${first}`, name: "Acme Accounts" });
  return { owner, project, team, subdomain, first, second, settings };
}

test("each kind of mail goes from its sender on the project's domains, the rest from the default sender", async () => {
  const { owner, project, team, subdomain, first, second, settings } = await withSenders();
  expect(settings.email!.ownDomain!.senders).toEqual([
    { kind: "default", name: null, address: `hello@${first}` },
    { kind: "changelog", name: "Acme News", address: `news@${second}` },
    { kind: "feedback", name: null, address: `ideas@${second}` },
    { kind: "signIn", name: "Acme Accounts", address: `login@${first}` },
  ]);

  const sent = await sendEveryKind(owner, project, team);
  expect(froms(sent)).toEqual({
    signIn: `"Acme Accounts" <login@${first}>`,
    reset: `"Acme Accounts" <login@${first}>`,
    reader: `"Acme Accounts" <login@${first}>`,
    changed: `"Acme Accounts" <login@${first}>`,
    shipped: `"${project.name}" <ideas@${second}>`,
    voters: `"${project.name}" <ideas@${second}>`,
    comment: `"${project.name}" <ideas@${second}>`,
    changelog: `"Acme News" <news@${second}>`,
    changelogTest: `"Acme News" <news@${second}>`,
    confirmation: `"Acme News" <news@${second}>`,
    // Conversations have no sender of their own: the default, under the teammate's name as before.
    reply: `"Olive Owner at ${project.name}" <hello@${first}>`,
  });
  // Answers still come back to the project's support address.
  expect(sent.reply!.replyTo).toContain(`@${subdomain}.${DOMAIN}`);
  expect(sent.shipped!.replyTo).toContain(`support@${subdomain}.${DOMAIN}`);
});

test("each domain sent from is on the project's own tenant, and a second round sets nothing up again", async () => {
  const { project, team, first, second } = await withSenders();
  await sendSome(project, team);
  expect([...ses.tenants.get(`tuti-test_${project.id}`)!.resources]).toEqual(expect.arrayContaining([identity(first), identity(second)]));
  const setUps = ses.calls.filter((path) => path.includes("/tenants")).length;
  await sendSome(project, team);
  expect(ses.calls.filter((path) => path.includes("/tenants"))).toHaveLength(setUps);
});

test("conversations given a named sender of their own: replies go from it, the teammate's name at the sender's", async () => {
  const { project, team, second } = await withSenders();
  const withConversations = await call(setEmailSender, team, { kind: "conversations", address: `help@${second}`, name: "Acme Support" });
  expect(withConversations.email!.ownDomain!.senders).toContainEqual({ kind: "conversations", name: "Acme Support", address: `help@${second}` });
  expect(froms(await sendSome(project, team))).toMatchObject({ reply: `"Olive Owner at Acme Support" <help@${second}>`, changelog: `"Acme News" <news@${second}>` });
});

test("a domain the release before removed (its setup line left behind) and added back is set up on the project's tenant again", async () => {
  const { project, team, second } = await withSenders();
  expect(froms(await sendSome(project, team))).toMatchObject({ changelog: `"Acme News" <news@${second}>` });
  const tenant = `tuti-test_${project.id}`;
  expect(ses.tenants.get(tenant)!.resources).toContain(identity(second));
  // As the release before removes a further domain: off the tenant and gone, the project's setup left as it was.
  ses.tenants.get(tenant)!.resources.delete(identity(second));
  await prisma.projectEmailDomain.delete({ where: { domain: second } });
  // Added back and verified: its next email associates it with the tenant again, or SES would refuse it.
  await verifiedDomain(project.id, second, false);
  expect(froms(await sendSome(project, team))).toMatchObject({ changelog: `"Acme News" <news@${second}>` });
  expect(ses.tenants.get(tenant)!.resources).toContain(identity(second));
});

test("a sender whose domain goes falls back to the default sender; added back, it sends again", async () => {
  const { project, team, first, second } = await withSenders();
  // Sent from once, so the project's tenant has it.
  expect(froms(await sendSome(project, team))).toMatchObject({ changelog: `"Acme News" <news@${second}>` });
  // Its domain removed, a kind's mail goes from the default sender, never refused.
  await call(removeEmailDomain, team, { domain: second });
  expect(froms(await sendSome(project, team))).toMatchObject({ changelog: `"${project.name}" <hello@${first}>` });
  // Added back and verified, its senders, kept, send from it again, under the tenant set up anew.
  await verifiedDomain(project.id, second, false);
  expect(froms(await sendSome(project, team))).toMatchObject({ changelog: `"Acme News" <news@${second}>` });
  expect(ses.tenants.get(`tuti-test_${project.id}`)!.resources).toContain(identity(second));
});

test("the default sender's domain no longer verified: the first domain sends nothing, so what has no other sender goes from the support address", async () => {
  const { project, team, subdomain, second } = await withSenders();
  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { verifiedAt: null } });
  expect(froms(await sendSome(project, team))).toMatchObject({
    signIn: `"${project.name}" <updates@${subdomain}.${DOMAIN}>`,
    reply: `"Olive Owner at ${project.name}" <support@${subdomain}.${DOMAIN}>`,
    changelog: `"Acme News" <news@${second}>`,
  });
  // The changelog can still be emailed (its sender's domain sends), so the portal's subscribe box and the editor say so;
  // without that sender, the first domain's the one it needs verified.
  expect(await changelogEmailNeeds(project.id)).toBeNull();
  await call(setEmailSender, team, { kind: "changelog", address: null });
  expect(await changelogEmailNeeds(project.id)).toBe("verify");
});

test("a sender's address must be on one of the project's verified domains; null removes it", async () => {
  const { owner, project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await prisma.emailDomain.create({ data: { projectId: project.id, domain, address: `support@${domain}`, dkimTokens: [], token: "t".repeat(20) } });
  actAs(owner);
  for (const address of [`news@${domain}`, `news@elsewhere-${project.slug}.example.com`, `news@${(await mailSubdomain(project.id))}.${DOMAIN}`]) {
    await expect(call(setEmailSender, team, { kind: "changelog", address })).rejects.toMatchObject({ status: 409, code: "not_verified" });
  }
  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { verifiedAt: new Date() } });
  expect((await call(setEmailSender, team, { kind: "changelog", address: `news@${domain}`, name: "" })).email!.ownDomain!.senders).toEqual([{ kind: "changelog", name: null, address: `news@${domain}` }]);
  expect((await call(setEmailSender, team, { kind: "changelog", address: null })).email!.ownDomain!.senders).toEqual([]);
});

test("an address on another project's verified domain is refused", async () => {
  const { owner, team } = await setup();
  const other = await setup();
  const theirs = `${other.project.slug}.example.com`;
  await verifiedDomain(other.project.id, theirs, true);
  actAs(owner);
  await expect(call(setEmailSender, team, { kind: "changelog", address: `news@${theirs}` })).rejects.toMatchObject({ status: 409, code: "not_verified" });
});

test("a sender stored on another project's domain (it moved there since) is never sent from: its changelog goes from the project's first domain", async () => {
  vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
  const { owner, project, team } = await setup();
  const first = `${project.slug}.example.com`;
  await verifiedDomain(project.id, first, true);
  const other = await setup();
  const theirs = `${other.project.slug}.example.com`;
  await verifiedDomain(other.project.id, theirs, true);
  await prisma.projectEmailSender.create({ data: { projectId: project.id, kind: "CHANGELOG", address: `news@${theirs}` } });
  actAs(owner);
  expect(froms(await sendSome(project, team))).toMatchObject({ changelog: `"${project.name}" <updates@${first}>` });
});
