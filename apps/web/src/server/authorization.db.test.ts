
import { fileKey, imageKey, imageWidths } from "@tuti/content/media";
import { Prisma, type TeamRole, prisma } from "@tuti/db";
import { importsSettled, knowledgeReadsSettled, languageTranslationsDone, translationSource } from "@tuti/jobs";
import { exportsSettled } from "./operations/exports";
import { contentHash } from "@tuti/shared";
import sharp from "sharp";
import { billingFile, type BrowserUseFake, configFile, startBrowserUseFake, type DnsFake, FAKE_FEATUREBASE_KEY, type FeaturebaseFake, type GithubFake, type ModelFake, type S3Fake, type SiteFake, startDnsFake, startFeaturebaseFake, startGithubFake, startModelFake, startS3Fake, startSiteFake, startStripeFake, startWebhookReceiver, type StripeFake, type WebhookReceiver } from "@tuti/testkit";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

import { hashInvitationToken } from "@tuti/jobs";
import { claimToken } from "@/server/appsumo";
import { call, call as callOperation } from "@/test/call";
import { actAs, callerAs, createProject, inGroupNamed, onPortal, signUp, type TestUser } from "@/test/helpers";
import { testLicensePrivateKey } from "@/test/license";
import { mailbox } from "@/test/mailbox";
import { TRPCError } from "@trpc/server";
import type { all, OperationName } from "./operations";
import { type InputOf, OperationError } from "./operations/define";
import { PRODUCT_NAMES, productsOf } from "./operations/products";
import { request } from "@/test/next-headers";

import { getTranslation, saveTranslation } from "./operations/translations";
import { upsertProjectUser } from "./project-users";
import { createApiReference } from "./operations/api-references";
import { createCollection, createTab } from "./operations/docs";

/**
 * Every operation, who may call it through the router, and a valid call: `procedures` (by role), `PUBLIC_PROCEDURES`
 * (anyone, on the app's own host) and `PORTAL_PROCEDURES` (anyone on a portal's address).
 * `procedures`' type lists every operation the others don't, so a new one doesn't compile until it has its row. There's
 * no list of operations exempt from a row: every one has a role to check.
 *
 * Each must refuse everyone below its level (signed out, other projects' teams, lower roles) without changing anything,
 * and work for the lowest level allowed (so the refusals aren't just bad arguments).
 */
const MATRIX_SPEC = JSON.stringify({ openapi: "3.1.0", info: { title: "Matrix", version: "1" }, paths: { "/posts": { get: { summary: "List posts", responses: { 200: { description: "OK" } } } } } });

type Level = "public" | "signed in" | TeamRole;

type Case = {
  allowed: Level;
  /** Takes ids of the project's records: another project's team must not reach them through their own slug. */
  takesIds?: true;
  /** Users who signed in through another project's SSO can't do this (they only exist on that portal). */
  refusesSsoUsers?: true;
  /** Runs before the allowed call only (e.g. scripting the model's reply). */
  before?: () => void;
  call: (slug: string, fixture: Fixture) => Promise<unknown>;
};

const ROLES: TeamRole[] = ["MEMBER", "ADMIN", "OWNER"];
/** The reader cookie of the anonymous reader who asked the fixture's question that can be escalated. */
const MATRIX_READER = "00000000-0000-4000-8000-00000000000a";

/** Who's acting: a role on the project's team, or someone from outside it. */
type Actor = TeamRole | "signed out" | "other project's owner" | "other project's SSO user";

/** Runs `fn` with these env vars, then puts them back. */
/** With Amazon SES (the fake) on: the fixture's project sends from its own verified domain (see createFixture). */
/** A Slack app on this server (its authorize page is built, never visited). */
const SLACK_APP = { SLACK_CLIENT_ID: "matrix-client", SLACK_CLIENT_SECRET: "matrix-secret", SLACK_SIGNING_SECRET: "matrix-signing" };
const withSes = <T>(fn: () => Promise<T>): Promise<T> => withEnv({ ...ses.env, SUPPORT_EMAIL_DOMAIN: "tuti.email" }, fn);

async function withEnv<T>(vars: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const before = Object.keys(vars).map((name) => [name, process.env[name] ?? ""] as const);
  for (const [name, value] of Object.entries(vars)) {
    vi.stubEnv(name, value);
  }
  try {
    return await fn();
  } finally {
    for (const [name, value] of before) {
      vi.stubEnv(name, value);
    }
  }
}

let s3: S3Fake;
let dns: DnsFake;
let site: SiteFake;
let model: ModelFake;
let githubFake: GithubFake;
let stripe: StripeFake;
let featurebaseFake: FeaturebaseFake;
let receiver: WebhookReceiver;
let browserUse: BrowserUseFake;
let users: Record<TeamRole | "outsider" | "ssoUser", TestUser>;
let otherProject: Awaited<ReturnType<typeof createProject>>;

const ses = await startSesFake();

beforeAll(async () => {
  s3 = await startS3Fake();
  // Webhook fixtures deliver to a local fake receiver.
  receiver = await startWebhookReceiver();
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true");
  model = await startModelFake();
  githubFake = await startGithubFake();
  // Buying credits and plans opens the local Stripe fake's pages (with credits or plans on just for that call).
  stripe = await startStripeFake();
  featurebaseFake = await startFeaturebaseFake();
  browserUse = await startBrowserUseFake();
  for (const [name, value] of Object.entries({ ...s3.env, ...model.env, ...stripe.env, ...featurebaseFake.env })) {
    vi.stubEnv(name, value);
  }
  dns = await startDnsFake();
  vi.stubEnv("TUTI_CONFIG", configFile({ customDomains: { target: "customers.example.net" } }));
  vi.stubEnv("DNS_LOOKUP_URL", dns.url);
  site = await startSiteFake();
  // Licence checks ask the local site, never tuti.so: it has no licence server (its own 404), so "unreachable".
  vi.stubEnv("LICENSE_SERVER_URL", site.origin);
  const [OWNER, ADMIN, MEMBER, outsider, ssoUser] = await Promise.all(
    ["Owner", "Admin", "Member", "Outsider", "SSO user"].map((name) => signUp(name)),
  );
  users = { OWNER: OWNER!, ADMIN: ADMIN!, MEMBER: MEMBER!, outsider: outsider!, ssoUser: ssoUser! };
  otherProject = await createProject(users.outsider);
  // The account that's allowed to act on its own email invites (allowedActor for "signed in"), and the ones allowed to
  // send invites (only from a verified address). The SSO user verified too: unverified, it has no session at all here
  // (this server sends email), so it would only be refused as someone signed out.
  await prisma.user.updateMany({ where: { id: { in: [users.outsider.id, users.OWNER.id, users.ADMIN.id, users.ssoUser.id] } }, data: { emailVerified: true } });
  await prisma.ssoIdentity.create({
    data: { projectId: otherProject.id, externalId: "ext-1", userId: users.ssoUser.id },
  });
  // Its own conversation #1: a call naming it (another project's slug) that skipped the project check would find one,
  // so it's the check that refuses it, not a 404 for a number it hasn't got.
  await prisma.conversation.create({ data: { projectId: otherProject.id, number: 1, subject: "Theirs", origin: "API", email: "e2e-theirs@example.com" } });
  // An article of theirs with the fixture's draft's slug: a row taking this project's revision ids reaches the revision
  // check through their own article (another project's revision, through it, reads nothing).
  await prisma.article.create({ data: { projectId: otherProject.id, slug: "matrix-draft", title: "Their draft" } });
  // Their own post #1 and published changelog entry #1: a row taking this project's comment ids gets past the post or
  // entry to the comment's check (another project's comment, through them, reaches nothing).
  await prisma.post.create({ data: { projectId: otherProject.id, boardId: otherProject.boards[0]!.id, authorId: users.outsider.id, number: 1, title: "Their post", body: "" } });
  await prisma.changelogEntry.create({ data: { projectId: otherProject.id, number: 1, title: "Their entry", publishedAt: new Date() } });
  // Messages on, so its "Ask a person" and the widget's Messages refuse another project's ids and its private portal's
  // non-readers for that, not for being off.
  await prisma.project.update({ where: { id: otherProject.id }, data: { postCount: 1, changelogCount: 1, supportInbox: true } });
});

afterAll(() => Promise.all([s3.close(), receiver.close(), model.close(), dns.close(), site.close(), githubFake.close(), stripe.close(), featurebaseFake.close(), ses.close(), browserUse.close()]));
// Refused calls never reach the model; allowed ones use the reply they scripted.
afterEach(() => model.done());
// Each case's own project goes with everything in it: left, every table a later case reads whole (snapshot) would be longer.
afterEach(async () => {
  await prisma.project.deleteMany({ where: { id: { not: otherProject.id } } });
});

type Fixture = Awaited<ReturnType<typeof createFixture>>;

/** Installation ids are unique: one per fixture. */
let installations = 0;

/**
 * A new title for a post the matrix creates, with its own vector: unrelated to every other post, so creating it finds no
 * duplicate to ask the model about (titles without one get a vector from their hash, and two can collide).
 */
let ideas = 0;
function matrixIdea() {
  const n = ideas++;
  const title = `Matrix idea ${n}`;
  // The fake takes 64 numbers at most: a rerun's or repeat's titles reuse slots, still unrelated within one project.
  const slot = n % 64;
  model.embeddings.setVector(title, Array.from({ length: slot + 1 }, (_, i) => (i === slot ? 1 : 0)));
  return title;
}

/** A project with one of everything the actions work on. */
async function createFixture(own: "domain" | "site" = "domain") {
  const project = await createProject(users.OWNER);
  const projectId = project.id;
  // A Stripe customer (it had a plan once), for Manage plan; its email paused, for the operator's resume link.
  await prisma.project.update({ where: { id: projectId }, data: { stripeCustomerId: `cus_matrix_${projectId}`, emailPausedAt: new Date(), emailPausedReason: "2.0% of emails bounced" } });
  // Replies from its own domain, verified (Settings → Inbox › Email), which SES (the fake) has for it.
  const emailDomain = `${project.slug}.example.com`;
  await prisma.emailDomain.create({ data: { projectId, domain: emailDomain, address: `support@${emailDomain}`, dkimTokens: [], verifiedAt: new Date() } });
  ses.identities.set(emailDomain, { tags: { "tuti-project": projectId }, tokens: [], configurationSet: "tuti-test", verified: true });
  await prisma.teamMember.createMany({
    data: [
      { projectId, userId: users.ADMIN.id, role: "ADMIN" },
      { projectId, userId: users.MEMBER.id, role: "MEMBER" },
    ],
  });
  // German besides English (Settings → Languages): Manual for new pages, so publishing asks no model for a translation.
  await prisma.projectLanguage.create({ data: { projectId, code: "de", automatic: false } });
  const target = await prisma.user.create({
    data: { id: crypto.randomUUID(), name: "Target", email: `e2e-${crypto.randomUUID()}@example.com` },
  });
  const targetMember = await prisma.teamMember.create({ data: { projectId, userId: target.id, role: "MEMBER" } });
  const board = project.boards[0]!;
  const emptyBoard = await prisma.board.create({ data: { projectId, slug: "empty", name: "Empty" } });
  const tag = await prisma.postTag.create({ data: { projectId, name: "Billing" } });
  const [post, duplicate] = await Promise.all(
    [1, 2].map((number) =>
      prisma.post.create({
        data: { projectId, boardId: board.id, authorId: users.OWNER.id, number, title: `Post ${number}`, body: "" },
      }),
    ),
  );
  await prisma.project.update({ where: { id: projectId }, data: { postCount: 2, conversationCount: 1 } });
  // Conversation #1, from an email address.
  await prisma.conversation.create({
    data: {
      projectId,
      number: 1,
      subject: "Help",
      origin: "API",
      email: "e2e-asker@example.com",
      waitingSince: new Date(),
      messages: { create: { projectId, author: "USER", channel: "API", body: "Help" } },
    },
  });
  const suggestion = await prisma.duplicateSuggestion.create({
    data: { projectId, postId: duplicate!.id, originalId: post!.id, similarity: 0.9 },
  });
  const comment = await prisma.comment.create({ data: { projectId, postId: post!.id, authorId: users.OWNER.id, body: "A comment to like" } });
  const invitationToken = crypto.randomUUID();
  const invitation = await prisma.invitation.create({
    data: {
      projectId,
      tokenHash: hashInvitationToken(invitationToken),
      createdById: users.OWNER.id,
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  const emailInvitation = await prisma.invitation.create({
    data: {
      projectId,
      email: users.outsider.email,
      tokenHash: hashInvitationToken(crypto.randomUUID()),
      createdById: users.OWNER.id,
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  const unsentInvitation = await prisma.invitation.create({
    data: {
      projectId,
      email: `e2e-${crypto.randomUUID()}@example.com`,
      tokenHash: hashInvitationToken(crypto.randomUUID()),
      createdById: users.OWNER.id,
      expiresAt: new Date(Date.now() + 60_000),
      sentAt: null,
    },
  });
  // An upload by the account that's allowed to act as "signed in", waiting to be finished. Made two
  // hours ago, so one per case doesn't use up that account's hourly upload limit.
  const upload = await prisma.media.create({
    data: { projectId, uploaderId: users.outsider.id, size: 4, createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) },
  });
  s3.objects.set(`uploads/${upload.id}`, { body: Buffer.from("fake"), contentType: "image/png" });
  // A finished text file, for knowledge.addFile: made two hours ago, so it doesn't count towards the owner's hourly uploads.
  const knowledgeFile = await prisma.media.create({ data: { projectId, uploaderId: users.OWNER.id, size: 20, status: "READY", filename: "matrix.txt", createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) } });
  // A finished image (a reference for images.generate), its one stored size in place.
  const image = await prisma.media.create({ data: { projectId, uploaderId: users.OWNER.id, size: 4, status: "READY", width: 32, height: 20 } });
  for (const width of imageWidths(32)) {
    s3.objects.set(imageKey(image.id, width), { body: await sharp({ create: { width, height: 20, channels: 3, background: "#3a7" } }).webp().toBuffer(), contentType: "image/webp" });
  }
  // An uploaded CSV file (imports.csvMapping), made two hours ago so it counts toward no hourly upload limit.
  const csv = await prisma.media.create({ data: { projectId, uploaderId: users.OWNER.id, size: 40, status: "READY", filename: "people.csv", createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) } });
  s3.objects.set(fileKey(csv.id), { body: Buffer.from("Email,Name\ne2e-csv@example.com,Casey\n"), contentType: "text/csv" });
  const apiKey = await prisma.apiKey.create({
    data: { projectId, name: "Key", scope: "READ", keyHash: crypto.randomUUID(), prefix: "tuti_x", createdById: users.OWNER.id },
  });
  const link = await prisma.postLink.create({
    data: {
      projectId,
      postId: post!.id,
      kind: "ISSUE",
      repo: "acme/app",
      number: 9,
      url: "https://github.com/acme/app/issues/9",
      source: "MANUAL",
    },
  });
  await prisma.project.update({ where: { id: projectId }, data: { changelogCount: 3 } });
  await prisma.changelogEntry.createMany({
    data: [
      { projectId, number: 1, title: "Matrix entry", publishedAt: new Date() },
      { projectId, number: 2, title: "Matrix draft", body: "Shipped" },
      // A line asking for a screenshot, for Take screenshots.
      { projectId, number: 3, title: "Matrix screenshots", body: "[Screenshot: The dashboard]" },
    ],
  });
  const entryComment = await prisma.changelogComment.create({
    data: { entry: { connect: { projectId_number: { projectId, number: 1 } } }, author: { connect: { id: users.outsider.id } }, body: "A comment", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "A comment" }] }] } },
  });
  await prisma.portalReader.create({ data: { projectId, email: "e2e-reader@example.com" } });
  const redirect = await prisma.portalRedirect.create({ data: { projectId, from: "/old/matrix", to: "/help" } });
  // A workflow, to move and delete.
  const spamRule = await prisma.spamRule.create({ data: { projectId, field: "subject", matcher: "contains", value: "matrix" } });
  const workflow = await prisma.workflow.create({ data: { projectId, name: "Matrix workflow", trigger: "conversation_started", position: 0, actions: [{ kind: "mark_priority" }] } });
  // Screenshots set up, for their Test.
  await prisma.screenshotSettings.create({ data: { projectId, appUrl: "https://app.example.com" } });
  // The portal's own address, one or the other like a real project's: the portal on a site, waiting
  // for its check, which the site answers (for the site actions); else a custom domain waiting for
  // DNS, with its TXT record there to verify it.
  if (own === "site") {
    await prisma.siteMount.create({ data: { projectId, origin: site.origin, path: `/${project.slug}`, verificationToken: "matrix" } });
    site.answer(`/${project.slug}/.well-known/tuti-site`, "tuti-site=matrix");
    site.answer("/_tuti/.well-known/tuti-site", "tuti-site=matrix");
  } else {
    const domain = await prisma.customDomain.create({ data: { projectId, hostname: `docs.${project.slug}.example.com`, verificationToken: "matrix" } });
    dns.txt(`_tuti.${domain.hostname}`, ["tuti-verify=matrix"]);
  }
  const tab = await prisma.docsTab.create({ data: { projectId, slug: "docs", name: "Docs" } });
  const basics = await prisma.collection.create({ data: { projectId, slug: "basics", name: "Basics", tabId: tab.id } });
  await prisma.collection.create({ data: { projectId, slug: "guides", name: "Guides", order: 1, tabId: tab.id } });
  await call(createApiReference, { actor: { kind: "user", userId: users.OWNER.id }, projectId }, { name: "Matrix API", spec: MATRIX_SPEC });
  // One read from a URL (the local site), to sync.
  site.answer("/matrix-openapi.json", MATRIX_SPEC);
  site.answer("/matrix-openapi-2.json", MATRIX_SPEC);
  await call(createApiReference, { actor: { kind: "user", userId: users.OWNER.id }, projectId }, { name: "Matrix URL API", url: `${site.origin}/matrix-openapi.json` });
  // Set up, not something the matrix checks: it doesn't count against the owner's fetch limit (one a project, over many).
  await prisma.apiReferenceFetch.deleteMany({ where: { userId: users.OWNER.id } });
  // A reader group no collection is for.
  await prisma.readerGroup.create({ data: { projectId, key: "beta", name: "Beta", conditions: inGroupNamed("beta") } });
  await prisma.article.createMany({
    data: [
      { projectId, slug: "matrix-article", title: "Matrix article", publishedAt: new Date(), collectionId: basics.id },
      { projectId, slug: "matrix-draft", title: "Matrix draft" },
      // A line asking for a screenshot, for Take screenshots.
      { projectId, slug: "matrix-screenshots", title: "Matrix screenshots", body: "[Screenshot: The dashboard]" },
    ],
  });
  // The published article's German (Manual in the fixture), for its editor's language pill.
  const translated = await prisma.article.findFirstOrThrow({ where: { projectId, slug: "matrix-article" }, select: { id: true } });
  // A section of the team's whose English went since: behind, for Update those sections (the job takes it out).
  const gone = { type: "doc", content: [{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Weg" }] }, { type: "paragraph", content: [{ type: "text", text: "Nicht mehr da." }] }] };
  await prisma.articleTranslation.create({
    data: { articleId: translated.id, projectId, language: "de", automatic: false, title: "Matrix-Artikel", content: gone, sections: [{ key: "Gone\u001f0", hash: "gone", own: true }], publishedAt: new Date() },
  });
  const question = await prisma.docsQuestion.create({
    data: { projectId, askerId: "matrix-reader", question: "How do I invite?", source: "PORTAL", status: "ANSWERED", answer: "From the Team page." },
  });
  // "Ask a person" is on (it starts a conversation in the inbox), and an anonymous reader just got "I don't know".
  await prisma.project.update({ where: { id: projectId }, data: { supportInbox: true } });
  const escalatable = await prisma.docsQuestion.create({
    data: { projectId, askerId: MATRIX_READER, question: "Can I pay with crypto?", source: "PORTAL", status: "NO_ANSWER", cause: "NO_RELEVANT_SECTION" },
  });
  // An earlier version of the draft, to restore.
  const revision = await prisma.articleRevision.create({
    data: { article: { connect: { projectId_slug: { projectId, slug: "matrix-draft" } } }, title: "Matrix draft, before", body: "Older" },
  });
  // Unpublished changes to the published article, to publish or discard.
  await prisma.articleChanges.create({
    data: { article: { connect: { projectId_slug: { projectId, slug: "matrix-article" } } }, title: "Matrix article, edited" },
  });
  const webhook = await prisma.webhook.create({
    data: { projectId, url: receiver.url, secret: "whsec_x", events: ["post.created"], createdById: users.OWNER.id },
  });
  // A repository it has seen and not included yet.
  const githubRepoId = ++installations;
  await prisma.githubInstallation.create({
    data: {
      projectId,
      installationId: githubRepoId,
      accountLogin: "acme",
      createdById: users.OWNER.id,
      repositories: [{ id: githubRepoId, fullName: `acme/app-${githubRepoId}` }],
      // One included already, for Verify to read.
      // And one an API reference is read from.
      included: {
        create: [
          { repoId: 90_000 + githubRepoId, fullName: `acme/docs-${githubRepoId}` },
          { repoId: 95_000 + githubRepoId, fullName: `acme/spec-${githubRepoId}` },
        ],
      },
    },
  });
  // Merged pull requests on the included repository (GitHub, the fake): #5 to add to the changelog, #4 in draft #2 to take out.
  githubFake.pullRequest(`acme/docs-${githubRepoId}`, { number: 5, title: "Add a dark theme", mergedAt: new Date().toISOString() });
  githubFake.pullRequest(`acme/docs-${githubRepoId}`, { number: 4, title: "Speed up search", mergedAt: new Date().toISOString() });
  await prisma.changelogEntryPullRequest.create({
    data: {
      entry: { connect: { projectId_number: { projectId, number: 2 } } },
      url: `https://github.com/acme/docs-${githubRepoId}/pull/4`,
      repo: `acme/docs-${githubRepoId}`,
      number: 4,
      title: "Speed up search",
    },
  });
  // An API reference read from a file in that repository (GitHub, the fake), to change to another file.
  githubFake.repository(`acme/spec-${githubRepoId}`, { commit: `matrix-${githubRepoId}`, files: { "openapi.json": MATRIX_SPEC, "openapi-2.json": MATRIX_SPEC } });
  await withEnv(githubFake.env, () =>
    call(createApiReference, { actor: { kind: "user", userId: users.OWNER.id }, projectId }, { name: "Matrix GitHub API", github: { repoId: 95_000 + githubRepoId, path: "openapi.json" } }),
  );
  await prisma.apiReferenceFetch.deleteMany({ where: { userId: users.OWNER.id } });
  // A merged pull request's code change, with a link to apply and a proposal to dismiss.
  const codeChange = await prisma.codeChange.create({
    data: {
      projectId,
      repoId: githubRepoId,
      repo: `acme/app-${githubRepoId}`,
      number: 1,
      url: `https://github.com/acme/app-${githubRepoId}/pull/1`,
      title: "Matrix pull request",
      author: "octo",
      mergedAt: new Date(),
      state: "READY",
      actions: {
        create: [
          { kind: "LINKS", postId: post!.id, probability: 0.9 },
          // Approved already, to undo (it put nothing back to put back).
          { kind: "RESOLVES", postId: post!.id, probability: 0.9, status: "APPLIED", payload: { undo: { linked: false } } },
          // Going out by itself later: to publish now, and to stop.
          { kind: "MOVES_FORWARD", postId: post!.id, probability: 0.97, status: "SCHEDULED", dueAt: new Date(Date.now() + 86_400_000), payload: { comment: "Out now" } },
          { kind: "ARTICLE_EDIT", probability: 0.97, status: "SCHEDULED", dueAt: new Date(Date.now() + 86_400_000) },
          { kind: "MOVES_FORWARD", postId: duplicate!.id, probability: 0.5, payload: { comment: "Getting there" } },
        ],
      },
    },
    select: { id: true, actions: { select: { id: true, kind: true, status: true } } },
  });
  const planLicense = await prisma.planLicense.create({ data: { source: "manual", externalKey: crypto.randomUUID(), plan: "pro", userId: users.ADMIN.id } });
  const unclaimed = await prisma.planLicense.create({ data: { source: "appsumo", externalKey: crypto.randomUUID(), plan: "pro" } });
  const outsiderProject = await createProject(users.outsider);
  const assignedPlanLicense = await prisma.planLicense.create({
    data: { source: "manual", externalKey: crypto.randomUUID(), plan: "pro", userId: users.outsider.id, projectId: outsiderProject.id },
  });
  // A company, to read and set the users of.
  const company = await prisma.company.create({ data: { projectId, name: "Matrix company" } });
  // A ready export, to download.
  const projectExport = await prisma.projectExport.create({
    data: { projectId, requestedById: users.ADMIN.id, state: "READY", key: `attachments/${projectId}/exports/matrix.zip`, readyAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) },
  });
  return {
    slug: project.slug,
    projectId,
    planLicenseId: planLicense.id,
    assignedPlanLicenseId: assignedPlanLicense.id,
    planLicenseClaim: claimToken("appsumo", unclaimed.externalKey),
    codeChangeId: codeChange.id,
    linkActionId: codeChange.actions.find((action) => action.kind === "LINKS")!.id,
    dismissActionId: codeChange.actions.find((action) => action.kind === "MOVES_FORWARD" && action.status === "PENDING")!.id,
    appliedActionId: codeChange.actions.find((action) => action.kind === "RESOLVES")!.id,
    scheduledActionId: codeChange.actions.find((action) => action.kind === "MOVES_FORWARD" && action.status === "SCHEDULED")!.id,
    stoppableActionId: codeChange.actions.find((action) => action.kind === "ARTICLE_EDIT")!.id,
    githubRepoId,
    specRepoId: 95_000 + githubRepoId,
    redirectId: redirect.id,
    workflowId: workflow.id,
    spamRuleId: spamRule.id,
    linkId: link.id,
    webhookId: webhook.id,
    apiKeyId: apiKey.id,
    mediaId: upload.id,
    imageId: image.id,
    csvId: csv.id,
    knowledgeFileId: knowledgeFile.id,
    emailInvitationId: emailInvitation.id,
    boardId: board.id,
    emptyBoardId: emptyBoard.id,
    tagId: tag.id,
    postId: post!.id,
    commentId: comment.id,
    entryCommentId: entryComment.id,
    duplicateId: duplicate!.id,
    suggestionId: suggestion.id,
    invitationId: invitation.id,
    invitationToken,
    unsentInvitationId: unsentInvitation.id,
    targetMemberId: targetMember.id,
    questionId: question.id,
    escalatableId: escalatable.id,
    revisionId: revision.id,
    companyId: company.id,
    exportId: projectExport.id,
  };
}

function refusedActors(rule: Case): Actor[] {
  if (rule.allowed === "public") {
    return [];
  }
  if (rule.allowed === "signed in") {
    return rule.refusesSsoUsers ? ["signed out", "other project's SSO user"] : ["signed out"];
  }
  // Another project's single sign-on user too: signed in, with an identity elsewhere, and on no team here.
  return ["signed out", "other project's owner", "other project's SSO user", ...ROLES.slice(0, ROLES.indexOf(rule.allowed))];
}

/** The lowest level that may act, to show the action works. */
function allowedActor(rule: Case): Actor {
  return rule.allowed === "public" ? "signed out" : rule.allowed === "signed in" ? "other project's owner" : rule.allowed;
}

function userFor(actor: Actor): TestUser | null {
  switch (actor) {
    case "signed out":
      return null;
    case "other project's owner":
      return users.outsider;
    case "other project's SSO user":
      return users.ssoUser;
    default:
      return users[actor];
  }
}

/** Every table's contents, except sessions (reading a session may refresh it). */
async function snapshot(): Promise<Record<string, string>> {
  const tables = await prisma.$queryRaw<{ name: string }[]>`
    SELECT table_name AS name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name NOT IN ('session', '_prisma_migrations')`;
  const entries = await Promise.all(
    tables.map(async ({ name }) => {
      const [row] = await prisma.$queryRawUnsafe<{ hash: string }[]>(
        `SELECT md5(coalesce(string_agg(t::text, ',' ORDER BY t::text), '')) AS hash FROM "${name}" t`,
      );
      return [name, row!.hash] as const;
    }),
  );
  return Object.fromEntries(entries);
}

/** The actions for the portal under a path of the team's site, which get a project on one (the rest get one with a custom domain). */
/** On a project whose portal is on its own site (createFixture's "site"), not a custom domain. */
const SITE_ACTIONS = new Set(["site.remove", "site.set", "site.verify"]);

/**
 * Procedures (server/trpc), as the app, REST and MCP call them: one per kind of `access`, each refused to everyone below
 * its level without changing anything (signed out, another project's team or single sign-on user, a portal's session,
 * lower roles, a key with another project's slug, a read-only key for a write) and run by the lowest level allowed and
 * by a read and write key. Screens add theirs here as they move onto the router (docs/plan.md, "One way in").
 */
type Caller = Awaited<ReturnType<typeof callerAs>>;
/**
 * `peopleOnly`: a key, even a read and write one, is refused (`people_only`). `uploadersOwn`: the allowed actor's own (the
 * fixture's upload, or their conversation in the widget's Messages), so anyone else, a portal's reader too, is refused. `seed`: what the call acts
 * on, put there before the refused calls (so the snapshot shows they left it) and again before the read and write key's
 * call (after the allowed one took it away).
 */
type ProcedureCase = Omit<Case, "call" | "takesIds"> & {
  scope: "read" | "write";
  peopleOnly?: boolean;
  uploadersOwn?: true;
  seed?: (fixture: Fixture) => Promise<unknown>;
  /** Takes ids of the project's rows: another project's team, with its own slug and this project's ids, changes nothing. */
  takesIds?: true;
  /** The allowed call comes from the mobile app: their app session's token, which the operation needs (a cookie is refused). */
  fromTheApp?: true;
  /** The allowed call deletes the fixture's project, and its keys with it: the read and write key is tried before it. */
  deletesProject?: true;
  call: (caller: Caller, slug: string, fixture: Fixture) => Promise<unknown>;
};

/** Post #9, held for approval (posts.approve, posts.reject). */
const heldPost = (f: Fixture) =>
  prisma.post.upsert({
    where: { projectId_number: { projectId: f.projectId, number: 9 } },
    create: { projectId: f.projectId, boardId: f.boardId, authorId: users.OWNER.id, number: 9, title: "Held", body: "", heldAt: new Date() },
    update: { heldAt: new Date() },
  });
/** A comment on the fixture's post #1, held for approval (comments.approve, comments.reject). */
const heldCommentId = (f: Fixture) => `held-${f.postId}`;
const heldComment = (f: Fixture) =>
  prisma.comment.upsert({
    where: { id: heldCommentId(f) },
    create: { id: heldCommentId(f), projectId: f.projectId, postId: f.postId, authorId: users.OWNER.id, body: "Held", heldAt: new Date() },
    update: { heldAt: new Date() },
  });

/** The allowed member's phone, under their app session, for devices.remove. */
const memberPhone = async () => {
  const session = await prisma.session.findFirstOrThrow({ where: { userId: users.MEMBER.id }, orderBy: { createdAt: "desc" }, select: { id: true } });
  await prisma.device.upsert({
    where: { userId_deviceId: { userId: users.MEMBER.id, deviceId: "matrix-phone" } },
    create: { userId: users.MEMBER.id, deviceId: "matrix-phone", token: "ExponentPushToken[matrix]", platform: "ios", sessionId: session.id },
    update: {},
  });
};

/** Conversation #1 linked to post #1, for Unlink. */
const linkFirstPost = async (fixture: Fixture) => {
  const [conversation, post] = await Promise.all([
    prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId: fixture.projectId, number: 1 } }, select: { id: true } }),
    prisma.post.findUniqueOrThrow({ where: { projectId_number: { projectId: fixture.projectId, number: 1 } }, select: { id: true } }),
  ]);
  await prisma.conversationPost.createMany({ data: [{ conversationId: conversation.id, postId: post.id }], skipDuplicates: true });
};

/** Messages on, and conversation #900 of the account allowed to act ("signed in": the other project's owner), for the widget's Messages. */
async function messagesOn(f: { projectId: string }) {
  await prisma.project.update({ where: { id: f.projectId }, data: { supportInbox: true } });
  // An earlier procedure's, on the same project: theirs now (the allowed account is made afresh with each fixture).
  const earlier = await prisma.conversation.updateMany({ where: { projectId: f.projectId, number: 900 }, data: { userId: users.outsider.id } });
  if (earlier.count === 0) {
    await prisma.conversation.create({
      data: {
        projectId: f.projectId,
        number: 900,
        subject: "Matrix",
        origin: "WIDGET",
        userId: users.outsider.id,
        messages: { create: { projectId: f.projectId, author: "USER", authorId: users.outsider.id, channel: "WIDGET", body: "Matrix" } },
      },
    });
  }
}

/** Messages on, with the AI's vote card (chat-votes.ts) for the fixture's post in conversation #900, not yet confirmed. */
async function cardOn(f: { projectId: string; postId: string }) {
  await messagesOn(f);
  const conversation = await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId: f.projectId, number: 900 } }, select: { id: true } });
  const aiCard = { kind: "vote", postId: f.postId, title: "Matrix", board: "Feedback" };
  const id = `matrix-card-${f.projectId}`;
  await prisma.conversationMessage.upsert({
    where: { id },
    create: { id, projectId: f.projectId, conversationId: conversation.id, author: "AI", channel: "WIDGET", body: "Add your vote?", aiCard },
    update: { aiCard },
  });
}

/** An Autopilot update put back to `status`, for a procedure case that decides it. */
const actionIs = (id: string, status: "PENDING" | "SCHEDULED" | "APPLIED") =>
  prisma.codeChangeAction.update({ where: { id }, data: { status, ...(status === "SCHEDULED" && { dueAt: new Date(Date.now() + 86_400_000) }) } });

/** Every operation `PUBLIC_PROCEDURES` and `PORTAL_PROCEDURES` don't have: a new one doesn't compile until it has its row. */
type RoleChecked = Exclude<OperationName, keyof typeof PUBLIC_PROCEDURES | keyof typeof PORTAL_PROCEDURES>;

/** The fixture's knowledge source, for knowledge.remove and knowledge.readAgain: its only one (seedKnowledge). */
const knowledgeSourceId = (f: Fixture) => `matrix-source-${f.projectId}`;
/** The project's sources down to the fixture's one (a website on the local site, which has no such page), so adding again isn't refused as a second. */
async function seedKnowledge(f: Fixture) {
  await prisma.knowledgeSource.deleteMany({ where: { projectId: f.projectId } });
  await prisma.knowledgeSource.create({ data: { id: knowledgeSourceId(f), projectId: f.projectId, kind: "WEBSITE", name: "matrix", url: `${site.origin}/matrix-knowledge`, state: "READY" } });
}
/** A call that starts a read in the background, which is waited for so the next case starts clean. */
async function readsSettled<T>(call: Promise<T>) {
  const result = await call;
  await knowledgeReadsSettled();
  return result;
}

// Require an explicit decision for top-level id fields, including optional ones. Other names
// (revision, group) and nested ids still need a manual decision when adding the fixture.
type IdField = "id" | "ids" | `${string}Id` | `${string}Ids`;
type IdCases = {
  [Op in (typeof all)[number] as Op["name"] extends RoleChecked
    ? Extract<keyof InputOf<Op>, IdField> extends never ? never : Op["name"]
    : never]: { takesIds: true } | { idScope: "account" | "external" | "empty result" };
};

const procedures: { [N in RoleChecked]: ProcedureCase } & IdCases = {
  // A claim for an unclaimed license (from AppSumo's sign-in), to the account that makes it.
  "account.claimLicense": { allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, scope: "write", call: (caller, _, f) => caller.account.claimLicense({ claim: f.planLicenseClaim }) },
  "account.get": { allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, scope: "read", call: (caller) => caller.account.get({}) },
  "account.licenses": { allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, scope: "read", call: (caller) => caller.account.licenses({}) },
  // The account's own (no project): anyone signed in to the app; never a key, nor a portal's session.
  "account.projects": { allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, scope: "read", call: (caller) => caller.account.projects({}) },
  "account.setAutopilotEmails": { allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, scope: "write", call: (caller) => caller.account.setAutopilotEmails({ choice: "OFF" }) },
  "account.setAvatar": { allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, scope: "write", call: (caller) => caller.account.setAvatar({ media: null }) },
  "account.shell": { allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, scope: "read", call: (caller) => caller.account.shell({}) },
  // The license "signed in" holds, on its own project.
  "account.unassignLicense": { idScope: "account", allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, scope: "write", call: (caller, _, f) => caller.account.unassignLicense({ licenseId: f.assignedPlanLicenseId }) },
  "aiFirst.get": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.aiFirst.get({ project: slug }) },
  "aiFirst.update": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.aiFirst.update({ project: slug, widget: false, email: true, name: "Ada" }) },
  "aiModels.get": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.aiModels.get({ project: slug }) },
  "aiModels.setting": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.aiModels.setting({ project: slug }) },
  "aiModels.update": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.aiModels.update({ project: slug, levels: { changelog: "balanced" } }) },
  "apiKeys.create": { allowed: "ADMIN", scope: "write", peopleOnly: true, call: (caller, slug) => caller.apiKeys.create({ project: slug, name: "Zapier", scope: "READ" }) },
  "apiKeys.revoke": { allowed: "ADMIN", scope: "write", peopleOnly: true, takesIds: true, call: (caller, slug, f) => caller.apiKeys.revoke({ project: slug, id: f.apiKeyId }) },
  // Docs → API reference: the add dialog, the page's switches, Publish and its spec, its Settings and Delete.
  "apiReferences.create": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.apiReferences.create({ project: slug, name: `API ${crypto.randomUUID().slice(0, 8)}`, spec: MATRIX_SPEC }) },
  "apiReferences.delete": {
    allowed: "MEMBER",
    scope: "write",
    // Back for the next caller once one deleted it.
    seed: async (f) => {
      if (!(await prisma.apiReference.findFirst({ where: { projectId: f.projectId, slug: "matrix-api" } }))) {
        await call(createApiReference, { actor: { kind: "user", userId: users.OWNER.id }, projectId: f.projectId }, { name: "Matrix API", spec: MATRIX_SPEC });
      }
    },
    call: (caller, slug) => caller.apiReferences.delete({ project: slug, slug: "matrix-api" }),
  },
  "apiReferences.get": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.apiReferences.get({ project: slug, slug: "matrix-api" }) },
  "apiReferences.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.apiReferences.list({ project: slug }) },
  // The add dialog's Fetch, from an address; and from GitHub, the fixture's repository: another project's team naming it is refused.
  "apiReferences.preview": {
    allowed: "MEMBER",
    scope: "read",
    takesIds: true,
    call: (caller, slug, f) => withEnv(githubFake.env, () => caller.apiReferences.preview({ project: slug, github: { repoId: f.specRepoId, path: "openapi.json" } })),
  },
  "apiReferences.replace": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.apiReferences.replace({ project: slug, slug: "matrix-api", spec: MATRIX_SPEC.replace("List posts", "Every post") }) },
  // Settings' Source moved to another file on GitHub: the fixture's repository, refused to another project's team.
  "apiReferences.sync": {
    allowed: "MEMBER",
    scope: "write",
    takesIds: true,
    call: (caller, slug, f) => withEnv(githubFake.env, () => caller.apiReferences.sync({ project: slug, slug: "matrix-github-api", github: { repoId: f.specRepoId, path: "openapi-2.json", ref: "main" } })),
  },
  // Try it on the help center (the route sends it): anyone who can read the portal and the reference's tab.
  "apiReferences.tryTarget": { allowed: "public", scope: "read", call: (caller, slug) => caller.apiReferences.tryTarget({ project: slug, reference: "matrix-api", operation: "list-posts" }) },
  "apiReferences.update": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.apiReferences.update({ project: slug, slug: "matrix-api", hide: ["GET /posts"], published: false }) },
  // A token for the account itself (none while ownPortal.widgetProject has SSO off; see app-widget.db.test.ts).
  "appWidget.token": { allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, scope: "write", call: (caller) => caller.appWidget.token({}) },
  // The docs' tree: an article dropped into a collection.
  // The article editor's Save (a new draft, or changes) and its Settings panel, and an article's own actions.
  "articles.create": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.articles.create({ project: slug, title: "From the matrix", body: "Read me", collection: "basics" }) },
  "articles.delete": {
    allowed: "MEMBER",
    scope: "write",
    // Back for the next caller once one deleted it.
    seed: (f) => prisma.article.update({ where: { projectId_slug: { projectId: f.projectId, slug: "matrix-article" } }, data: { deletedAt: null } }),
    call: (caller, slug) => caller.articles.delete({ project: slug, slug: "matrix-article" }) },
  "articles.discardChanges": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.articles.discardChanges({ project: slug, slug: "matrix-article" }) },
  // "Was this helpful?" on an article: anyone signed in who may act here.
  "articles.feedback": { allowed: "signed in", refusesSsoUsers: true, scope: "write", call: (caller, slug) => caller.articles.feedback({ project: slug, slug: "matrix-article", helpful: false, comment: "From the matrix" }) },
  "articles.get": { allowed: "signed in", refusesSsoUsers: true, scope: "read", call: (caller, slug) => caller.articles.get({ project: slug, slug: "matrix-article" }) },
  "articles.getTranslation": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.articles.getTranslation({ project: slug, slug: "matrix-article", language: "de" }) },
  // An article's version in another language, from its editor: Keep up to date, against the version as read.
  "articles.keepTranslationUpToDate": {
    allowed: "MEMBER",
    scope: "write",
    call: async (caller, slug, f) => {
      const read = await callOperation(getTranslation, { actor: { kind: "user", userId: users.OWNER.id }, projectId: f.projectId }, { slug: "matrix-article", language: "de" });
      return caller.articles.keepTranslationUpToDate({ project: slug, slug: "matrix-article", language: "de", keepUpToDate: false, version: read.version });
    },
  },
  // The German version's own slug: a new one for each call.
  "articles.languageSlug": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.articles.languageSlug({ project: slug, slug: "matrix-article", language: "de", newSlug: `matrix-seite-${crypto.randomUUID().slice(0, 8)}` }) },
  "articles.list": { allowed: "signed in", refusesSsoUsers: true, scope: "read", call: (caller, slug) => caller.articles.list({ project: slug }) },
  "articles.publish": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.articles.publish({ project: slug, slug: "matrix-draft" }) },
  "articles.publishChanges": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.articles.publishChanges({ project: slug, slug: "matrix-article" }) },
  // Publishing the German version's draft: the version put back as the fixture made it, and a draft saved on it, for each call.
  "articles.publishTranslation": {
    allowed: "MEMBER",
    scope: "write",
    seed: async (f) => {
      const owner = { actor: { kind: "user" as const, userId: users.OWNER.id }, projectId: f.projectId };
      const article = await prisma.article.findUniqueOrThrow({ where: { projectId_slug: { projectId: f.projectId, slug: "matrix-article" } }, select: { id: true } });
      await prisma.articleTranslation.deleteMany({ where: { articleId: article.id, language: "de" } });
      const gone = { type: "doc", content: [{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Weg" }] }, { type: "paragraph", content: [{ type: "text", text: "Nicht mehr da." }] }] };
      await prisma.articleTranslation.create({
        data: { articleId: article.id, projectId: f.projectId, language: "de", automatic: false, title: "Matrix-Artikel", content: gone, sections: [{ key: "Gone\u001f0", hash: "gone", own: true }], publishedAt: new Date() },
      });
      const read = await callOperation(getTranslation, owner, { slug: "matrix-article", language: "de" });
      await callOperation(saveTranslation, owner, { slug: "matrix-article", language: "de", version: read.version, content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Neu." }] }] } });
    },
    call: (caller, slug) => caller.articles.publishTranslation({ project: slug, slug: "matrix-article", language: "de" }),
  },
  "articles.reorder": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.articles.reorder({ project: slug, slug: "matrix-draft", collection: "basics", position: 0 }) },
  "articles.restore": {
    allowed: "MEMBER",
    scope: "write",
    takesIds: true,
    // As it was: a restore renames the draft after the version's title (and adds a version).
    seed: async (f) => {
      const { articleId } = await prisma.articleRevision.findUniqueOrThrow({ where: { id: f.revisionId }, select: { articleId: true } });
      await prisma.article.update({ where: { id: articleId }, data: { slug: "matrix-draft", title: "Matrix draft" } });
      await prisma.articleRevision.deleteMany({ where: { articleId, id: { not: f.revisionId } } });
    },
    call: (caller, slug, f) => caller.articles.restore({ project: slug, slug: "matrix-draft", revision: f.revisionId }) },
  "articles.restoreTakesOut": { allowed: "MEMBER", scope: "read", takesIds: true, call: (caller, slug, f) => caller.articles.restoreTakesOut({ project: slug, slug: "matrix-draft", revision: f.revisionId }) },
  "articles.revisions": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.articles.revisions({ project: slug, slug: "matrix-article" }) },
  // The German version's draft, from the version its editor read.
  "articles.saveTranslation": {
    allowed: "MEMBER",
    scope: "write",
    call: async (caller, slug, f) => {
      const read = await callOperation(getTranslation, { actor: { kind: "user", userId: users.OWNER.id }, projectId: f.projectId }, { slug: "matrix-article", language: "de" });
      const content = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Von der Matrix." }] }] };
      return caller.articles.saveTranslation({ project: slug, slug: "matrix-article", language: "de", version: read.version, content });
    },
  },
  // Its Save (and Publish), in one go.
  "articles.saveVersion": {
    allowed: "MEMBER",
    scope: "write",
    call: async (caller, slug, f) => {
      const read = await callOperation(getTranslation, { actor: { kind: "user", userId: users.OWNER.id }, projectId: f.projectId }, { slug: "matrix-article", language: "de" });
      const content = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Von der Matrix." }] }] });
      return caller.articles.saveVersion({ project: slug, slug: "matrix-article", language: "de", title: "Matrix-Artikel", content, version: read.version, publish: false, take: [] });
    },
  },
  "articles.screenshotsStatus": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.articles.screenshotsStatus({ project: slug, slug: "matrix-article" }) },
  "articles.search": { allowed: "signed in", refusesSsoUsers: true, scope: "read", call: (caller, slug) => caller.articles.search({ project: slug, q: "matrix" }) },
  // Owners and admins, as screenshots.take. Inline, by Browser Use's fake.
  // The Verify panel's ask while a run goes: settles a stopped one.
  "articles.settleVerifications": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.articles.settleVerifications({ project: slug, slug: "matrix-article" }) },
  "articles.takeScreenshots": {
    allowed: "ADMIN",
    scope: "write",
    // Its line back, and no run: one taken fills it (or is still running).
    seed: async (f) => {
      await prisma.screenshotRun.deleteMany({ where: { projectId: f.projectId } });
      await prisma.article.update({ where: { projectId_slug: { projectId: f.projectId, slug: "matrix-screenshots" } }, data: { body: "[Screenshot: The dashboard]", content: Prisma.DbNull } });
    },
    call: (caller, slug) => withEnv(browserUse.env, () => caller.articles.takeScreenshots({ project: slug, slug: "matrix-screenshots", shots: [{ show: "The dashboard" }] })) },
  // The published article taken off the portal, published again for the next caller.
  "articles.unpublish": {
    allowed: "MEMBER",
    scope: "write",
    seed: (f) => prisma.article.update({ where: { projectId_slug: { projectId: f.projectId, slug: "matrix-article" } }, data: { publishedAt: new Date() } }),
    call: (caller, slug) => caller.articles.unpublish({ project: slug, slug: "matrix-article" }),
  },
  "articles.update": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.articles.update({ project: slug, slug: "matrix-draft", listing: "unlisted", keywords: ["matrix"], description: "By the matrix" }) },
  // A version for the editor: one a merged save left (the newest, after a refused save, is the operations matrix's).
  // Update those sections: the fixture's German has a section behind (its English went), so there's one to update.
  "articles.updateTranslation": {
    allowed: "MEMBER",
    scope: "write",
    // Behind again for the next caller once one updated it (its job, done first, took the section out).
    seed: async (f) => {
      await languageTranslationsDone();
      await prisma.articleTranslation.updateMany({
        where: { projectId: f.projectId, language: "de", article: { slug: "matrix-article" } },
        data: {
          automatic: false,
          title: "Matrix-Artikel",
          content: { type: "doc", content: [{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Weg" }] }, { type: "paragraph", content: [{ type: "text", text: "Nicht mehr da." }] }] },
          sections: [{ key: "Gone\u001f0", hash: "gone", own: true }],
          draft: Prisma.DbNull,
        },
      });
    },
    call: async (caller, slug, f) => {
      const read = await callOperation(getTranslation, { actor: { kind: "user", userId: users.OWNER.id }, projectId: f.projectId }, { slug: "matrix-article", language: "de" });
      return caller.articles.updateTranslation({ project: slug, slug: "matrix-article", language: "de", sections: ["Gone\u001f0"], version: read.version });
    },
  },
  "articles.verifications": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.articles.verifications({ project: slug, slug: "matrix-article" }) },
  // With AI on and a repository: GitHub isn't set up here, so the run stops there, unread.
  "articles.verify": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.articles.verify({ project: slug, slug: "matrix-article" }) },
  // Each published article's run stops at GitHub, unread, as Verify's does.
  "articles.verifyAll": { allowed: "MEMBER", scope: "write", peopleOnly: true, call: (caller, slug) => caller.articles.verifyAll({ project: slug }) },
  // Another project's revision id, with this team's own slug, reads nothing.
  "articles.version": {
    allowed: "MEMBER",
    scope: "read",
    takesIds: true,
    call: (caller, slug, f) => caller.articles.version({ project: slug, slug: "matrix-draft", revision: f.revisionId, since: f.revisionId }),
  },
  // An article's selection (the model fake answers, twice: the teammate's call and the read and write key's); nothing is saved.
  "askAi.rewrite": {
    allowed: "MEMBER",
    scope: "write",
    before: () => {
      model.reply(JSON.stringify({ notes: "Shipped." }));
      model.reply(JSON.stringify({ notes: "Shipped." }));
    },
    call: (caller, slug) =>
      caller.askAi.rewrite({
        project: slug,
        kind: "article",
        text: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "We shipped it today." }] }] },
        instruction: "Shorter",
      }),
  },
  "assistant.get": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.assistant.get({ project: slug }) },
  "assistant.update": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.assistant.update({ project: slug, length: "short", instructions: "Say hi", offLimits: ["refund"] }) },
  // Autopilot's pages: the team's. Another project's ids find nothing here (null), never its data.
  "autopilot.activity": { idScope: "empty result", allowed: "MEMBER", scope: "read", call: (caller, slug, f) => caller.autopilot.activity({ project: slug, id: f.codeChangeId }) },
  "autopilot.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.autopilot.list({ project: slug }) },
  "autopilot.notices": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.autopilot.notices({ project: slug }) },
  "autopilot.record": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.autopilot.record({ project: slug }) },
  "autopilot.reviewPath": { allowed: "MEMBER", scope: "read", call: (caller, slug, f) => caller.autopilot.reviewPath({ project: slug, change: f.codeChangeId, update: f.linkActionId }) },
  "autopilot.target": { idScope: "empty result", allowed: "MEMBER", scope: "read", call: (caller, slug, f) => caller.autopilot.target({ project: slug, type: "feedback", id: f.postId }) },
  "autopilot.update": { allowed: "OWNER", scope: "write", call: (caller, slug) => caller.autopilot.update({ project: slug, switches: { complete: true }, tellAdmins: true }) },
  // Feedback → Boards: the team reads it; owners and admins change boards.
  "boards.create": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.boards.create({ project: slug, name: "Ideas", slug: `ideas-${crypto.randomUUID().slice(0, 8)}` }) },
  "boards.delete": {
    allowed: "ADMIN",
    scope: "write",
    takesIds: true,
    // Back for the next caller once one deleted it.
    seed: (f) => prisma.board.upsert({ where: { id: f.emptyBoardId }, create: { id: f.emptyBoardId, projectId: f.projectId, slug: "empty", name: "Empty" }, update: {} }),
    call: (caller, slug, f) => caller.boards.delete({ project: slug, board: f.emptyBoardId }),
  },
  "boards.getTranslations": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.boards.getTranslations({ project: slug, slug: "feature-requests" }) },
  "boards.list": { allowed: "signed in", refusesSsoUsers: true, scope: "read", call: (caller, slug) => caller.boards.list({ project: slug }) },
  "boards.page": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.boards.page({ project: slug }) },
  "boards.setOff": { allowed: "ADMIN", scope: "write", takesIds: true, call: (caller, slug, f) => caller.boards.setOff({ project: slug, board: f.emptyBoardId, off: true }) },
  "boards.update": { allowed: "ADMIN", scope: "write", takesIds: true, call: (caller, slug, f) => caller.boards.update({ project: slug, board: f.boardId, name: "Ideas", slug: "ideas" }) },
  // Settings → Boards & tags → a board's Translations (owners and admins, as its settings): German, which the fixture adds.
  "boards.updateTranslation": {
    allowed: "ADMIN",
    scope: "write",
    call: (caller, slug) => caller.boards.updateTranslation({ project: slug, slug: "feature-requests", language: "de", keepUpToDate: false, name: "Funktionswünsche", description: "" }),
  },
  "branding.get": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.branding.get({ project: slug }) },
  "branding.update": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.branding.update({ project: slug, seo: { title: "Matrix" } }) },
  // The editor's Add changes…: GitHub (the fake), the fixture's repository's merged pull request #5, and #4 in draft #2.
  "changelog.addChanges": { allowed: "MEMBER", scope: "read", call: (caller, slug) => withEnv(githubFake.env, () => caller.changelog.addChanges({ project: slug })) },
  "changelog.addPicked": {
    allowed: "MEMBER",
    scope: "write",
    // Adding it would analyse it (queued, asking the model after the test): off, as a team turns it off.
    seed: (f) => prisma.project.update({ where: { id: f.projectId }, data: { analyseCodeChanges: false } }),
    call: (caller, slug, f) => withEnv(githubFake.env, () => caller.changelog.addPicked({ project: slug, pullRequests: [{ repo: `acme/docs-${f.githubRepoId}`, number: 5 }] })),
  },
  // An included repository's merged pull request, into the running draft (analysing it off, as a team turns it off).
  "changelog.addPullRequests": {
    allowed: "MEMBER",
    scope: "write",
    seed: (f) => prisma.project.update({ where: { id: f.projectId }, data: { analyseCodeChanges: false } }),
    call: (caller, slug, f) => withEnv(githubFake.env, () => caller.changelog.addPullRequests({ project: slug, pullRequests: [{ repo: `acme/docs-${f.githubRepoId}`, number: 5 }] })),
  },
  // The editor's Make a cover (it replaces the cover, so a second call makes it again).
  "changelog.composeCover": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.changelog.composeCover({ project: slug, number: 1, design: "title" }) },
  "changelog.cover": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.changelog.cover({ project: slug, number: 1, design: "title" }) },
  // The editor's Save, for a new draft.
  "changelog.create": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.changelog.create({ project: slug, title: "From the matrix" }) },
  "changelog.delete": {
    allowed: "MEMBER",
    scope: "write",
    // Entry #1 there again for the key's call after the teammate's deleted it.
    seed: (f) =>
      prisma.changelogEntry.upsert({
        where: { projectId_number: { projectId: f.projectId, number: 1 } },
        create: { projectId: f.projectId, number: 1, title: "Matrix entry", publishedAt: new Date() },
        update: {},
      }),
    call: (caller, slug) => caller.changelog.delete({ project: slug, number: 1 }),
  },
  // Draft with AI on draft #2: the model's notes for each call allowed (the teammate's, then the key's).
  "changelog.draft": {
    allowed: "MEMBER",
    scope: "write",
    seed: async () => model.reply(JSON.stringify({ title: "Matrix release", notes: "Shipped." })),
    call: (caller, slug) => caller.changelog.draft({ project: slug, number: 2 }),
  },
  "changelog.editSection": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.changelog.editSection({ project: slug, number: 2, append: true, markdown: "Added by the matrix." }) },
  // The entry editor's page (its read, and what its opening puts in first): any teammate.
  "changelog.editor": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.changelog.editor({ project: slug, number: 1 }) },
  // The editor's Link post….
  "changelog.findPosts": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.changelog.findPosts({ project: slug, q: "Post" }) },
  "changelog.get": { allowed: "signed in", refusesSsoUsers: true, scope: "read", call: (caller, slug) => caller.changelog.get({ project: slug, number: 1 }) },
  // The published entry's German (none yet: its editor's empty version).
  "changelog.getTranslation": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.changelog.getTranslation({ project: slug, number: 1, language: "de" }) },
  "changelog.list": { allowed: "signed in", refusesSsoUsers: true, scope: "read", call: (caller, slug) => caller.changelog.list({ project: slug }) },
  // The included repositories' pull requests not in an entry yet (GitHub's fake).
  "changelog.missingChanges": { allowed: "MEMBER", scope: "read", call: (caller, slug) => withEnv(githubFake.env, () => caller.changelog.missingChanges({ project: slug })) },
  "changelog.myReactions": { allowed: "signed in", refusesSsoUsers: true, scope: "read", call: (caller, slug) => caller.changelog.myReactions({ project: slug, number: 1 }) },
  "changelog.newEntry": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.changelog.newEntry({ project: slug }) },
  "changelog.portalByEmail": { allowed: "public", scope: "read", call: (caller, slug) => caller.changelog.portalByEmail({ project: slug }) },
  // The portal's changelog pages: for whoever may read the portal.
  "changelog.portalEntry": { allowed: "public", scope: "read", call: (caller, slug) => caller.changelog.portalEntry({ project: slug, number: 1 }) },
  "changelog.portalList": { allowed: "public", scope: "read", call: (caller, slug) => caller.changelog.portalList({ project: slug, page: 1 }) },
  "changelog.portalMenu": { allowed: "public", scope: "read", call: (caller, slug) => caller.changelog.portalMenu({ project: slug }) },
  // Draft #2 published, a draft again for the next caller.
  "changelog.publish": {
    allowed: "MEMBER",
    scope: "write",
    seed: (f) => prisma.changelogEntry.update({ where: { projectId_number: { projectId: f.projectId, number: 2 } }, data: { publishedAt: null } }),
    call: (caller, slug) => caller.changelog.publish({ project: slug, number: 2 }),
  },
  // The editor's Publish.
  "changelog.publishWithCover": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.changelog.publishWithCover({ project: slug, number: 1 }) },
  // A reader's reaction to the published entry, on the portal.
  "changelog.react": { allowed: "signed in", refusesSsoUsers: true, scope: "write", call: (caller, slug) => caller.changelog.react({ project: slug, number: 1, reaction: "tada", reacted: true }) },
  // Taking #4 out of draft #2, put back for the key's call after the teammate's.
  "changelog.removePullRequest": {
    allowed: "MEMBER",
    scope: "write",
    seed: async (f) => {
      const url = `https://github.com/acme/docs-${f.githubRepoId}/pull/4`;
      const entry = await prisma.changelogEntry.findUniqueOrThrow({ where: { projectId_number: { projectId: f.projectId, number: 2 } }, select: { id: true } });
      if (!(await prisma.changelogEntryPullRequest.count({ where: { entryId: entry.id, url } }))) {
        await prisma.changelogEntryPullRequest.create({ data: { entryId: entry.id, url, repo: `acme/docs-${f.githubRepoId}`, number: 4, title: "Speed up search" } });
      }
    },
    call: (caller, slug, f) => withEnv(githubFake.env, () => caller.changelog.removePullRequest({ project: slug, number: 2, url: `https://github.com/acme/docs-${f.githubRepoId}/pull/4` })),
  },
  // The published entry's German (Manual in the fixture), written from its editor's language pill: a first version, from
  // the token changelog.getTranslation gives for none (put back to none for the key's call).
  "changelog.saveTranslation": {
    allowed: "MEMBER",
    scope: "write",
    seed: (f) => prisma.changelogTranslation.deleteMany({ where: { entry: { projectId: f.projectId, number: 1 }, language: "de" } }),
    call: (caller, slug) =>
      caller.changelog.saveTranslation({
        project: slug,
        number: 1,
        language: "de",
        title: "Matrix-Eintrag",
        content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Von der Matrix." }] }] },
        version: contentHash(JSON.stringify([null, translationSource({ title: "Matrix entry", body: "", content: null }).hash])),
      }),
  },
  // The editors' polls while screenshots are taken (the cover and screenshot routes), and the covers to pick from: an
  // entry's for the team, Settings → Changelog's samples for owners and admins.
  "changelog.screenshotsStatus": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.changelog.screenshotsStatus({ project: slug, number: 1 }) },
  // Owners and admins, as screenshots.take: what's asked for goes into the agent's task beside the sign-in. Inline, by Browser Use's fake.
  "changelog.seen": { allowed: "signed in", refusesSsoUsers: true, scope: "write", call: (caller, slug) => caller.changelog.seen({ project: slug, at: new Date().toISOString() }) },
  // The editor's Send test email: to the local SMTP fake, at the caller's own address.
  "changelog.sendTest": {
    allowed: "MEMBER",
    scope: "write",
    peopleOnly: true,
    call: (caller, slug) => withEnv({ SMTP_HOST: mailbox.host, SMTP_PORT: String(mailbox.port) }, () => caller.changelog.sendTest({ project: slug, number: 1 })),
  },
  "changelog.takeScreenshots": {
    allowed: "ADMIN",
    scope: "write",
    // Its line back, and no run: one taken fills it (or is still running).
    seed: async (f) => {
      await prisma.screenshotRun.deleteMany({ where: { projectId: f.projectId } });
      await prisma.changelogEntry.update({ where: { projectId_number: { projectId: f.projectId, number: 3 } }, data: { body: "[Screenshot: The dashboard]", content: Prisma.DbNull } });
    },
    call: (caller, slug) => withEnv(browserUse.env, () => caller.changelog.takeScreenshots({ project: slug, number: 3, shots: [{ show: "The dashboard" }] })),
  },
  // The team's Changelog list (its page): any teammate.
  "changelog.team": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.changelog.team({ project: slug }) },
  "changelog.unpublish": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.changelog.unpublish({ project: slug, number: 1 }) },
  "changelog.update": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.changelog.update({ project: slug, number: 1, title: "Renamed by the matrix" }) },
  // A published entry's comments, through the router: anyone signed in reads and writes them.
  "changelogComments.create": { allowed: "signed in", refusesSsoUsers: true, scope: "write", call: (caller, slug) => caller.changelogComments.create({ project: slug, number: 1, body: "Me too" }) },
  // Its author's own (the fixture's, by the account allowed to act), or any for the team: a portal's reader may delete only
  // their own. Back for the next caller once one deleted it. (Editing is its author's alone, a key's too: not this table's.)
  "changelogComments.delete": {
    allowed: "signed in",
    refusesSsoUsers: true,
    uploadersOwn: true,
    takesIds: true,
    scope: "write",
    seed: (f) =>
      prisma.changelogComment.upsert({
        where: { id: f.entryCommentId },
        create: { id: f.entryCommentId, entry: { connect: { projectId_number: { projectId: f.projectId, number: 1 } } }, author: { connect: { id: users.outsider.id } }, body: "A comment", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "A comment" }] }] } },
        update: {},
      }),
    call: (caller, slug, f) => caller.changelogComments.delete({ project: slug, number: 1, id: f.entryCommentId }),
  },
  "changelogComments.list": { allowed: "signed in", refusesSsoUsers: true, scope: "read", call: (caller, slug) => caller.changelogComments.list({ project: slug, number: 1 }) },
  // Whose own comments are which, for the widget's Edit and Delete: anyone who may comment.
  "changelogComments.mine": { allowed: "signed in", refusesSsoUsers: true, scope: "read", call: (caller, slug) => caller.changelogComments.mine({ project: slug, number: 1 }) },
  // Its author's own edit (the fixture's comment is the account allowed to act's): a person's, never a key's.
  "changelogComments.update": {
    allowed: "signed in",
    refusesSsoUsers: true,
    peopleOnly: true,
    uploadersOwn: true,
    takesIds: true,
    scope: "write",
    call: (caller, slug, f) => caller.changelogComments.update({ project: slug, number: 1, id: f.entryCommentId, body: `Edited by the matrix ${crypto.randomUUID()}` }),
  },
  "changelogStyle.cover": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.changelogStyle.cover({ project: slug, design: "title" }) },
  "changelogStyle.get": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.changelogStyle.get({ project: slug }) },
  "changelogStyle.settings": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.changelogStyle.settings({ project: slug }) },
  "changelogStyle.update": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.changelogStyle.update({ project: slug, tone: "Matrix tone" }) },
  "changelogSubscribers.add": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.changelogSubscribers.add({ project: slug, emails: [`e2e-${crypto.randomUUID()}@example.com`] }) },
  // Users → Subscribers: any teammate reads them.
  "changelogSubscribers.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.changelogSubscribers.list({ project: slug }) },
  // Users → Subscribers' Remove: owners and admins.
  "changelogSubscribers.remove": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.changelogSubscribers.remove({ project: slug, emails: ["e2e-matrix-subscriber@example.com"] }) },
  // The portal's "Get updates by email": anyone who can read the portal, signed in or not.
  "changelogSubscribers.request": { allowed: "public", scope: "write", call: (caller, slug) => caller.changelogSubscribers.request({ project: slug, email: "e2e-matrix-request@example.com" }) },
  // Autopilot's review and Home: each update put back as it was before each call that decides it (the read and write
  // key's after the allowed one's).
  "codeChangeActions.apply": {
    allowed: "MEMBER",
    scope: "write",
    takesIds: true,
    seed: (f) => actionIs(f.linkActionId, "PENDING"),
    // `.apply.call`: the caller's `.apply(…)` is Function.prototype.apply to tRPC's proxy, not the procedure.
    call: (caller, slug, f) => caller.codeChangeActions.apply.call(undefined, { project: slug, id: f.linkActionId }),
  },
  // Not `takesIds`: another project's ids aren't refused but come back failed ("Action not found") in its results.
  "codeChangeActions.applyMany": {
    allowed: "MEMBER",
    scope: "write",
    seed: (f) => actionIs(f.linkActionId, "PENDING"),
    call: (caller, slug, f) => caller.codeChangeActions.applyMany({ project: slug, actions: [{ id: f.linkActionId }] }),
  },
  "codeChangeActions.dismiss": {
    allowed: "MEMBER",
    scope: "write",
    takesIds: true,
    seed: (f) => actionIs(f.dismissActionId, "PENDING"),
    call: (caller, slug, f) => caller.codeChangeActions.dismiss({ project: slug, id: f.dismissActionId, reason: "Not this one" }),
  },
  "codeChangeActions.publishNow": {
    allowed: "MEMBER",
    scope: "write",
    takesIds: true,
    seed: (f) => actionIs(f.scheduledActionId, "SCHEDULED"),
    call: (caller, slug, f) => caller.codeChangeActions.publishNow({ project: slug, id: f.scheduledActionId }),
  },
  "codeChangeActions.publishSeveralNow": {
    allowed: "MEMBER",
    scope: "write",
    takesIds: true,
    seed: (f) => actionIs(f.scheduledActionId, "SCHEDULED"),
    call: (caller, slug, f) => caller.codeChangeActions.publishSeveralNow({ project: slug, ids: [f.scheduledActionId] }),
  },
  "codeChangeActions.stop": {
    allowed: "MEMBER",
    scope: "write",
    takesIds: true,
    seed: (f) => actionIs(f.stoppableActionId, "SCHEDULED"),
    call: (caller, slug, f) => caller.codeChangeActions.stop({ project: slug, id: f.stoppableActionId }),
  },
  "codeChangeActions.stopSeveral": {
    allowed: "MEMBER",
    scope: "write",
    takesIds: true,
    seed: (f) => actionIs(f.stoppableActionId, "SCHEDULED"),
    call: (caller, slug, f) => caller.codeChangeActions.stopSeveral({ project: slug, ids: [f.stoppableActionId] }),
  },
  "codeChangeActions.undo": { allowed: "MEMBER", scope: "write", takesIds: true, seed: (f) => actionIs(f.appliedActionId, "APPLIED"), call: (caller, slug, f) => caller.codeChangeActions.undo({ project: slug, id: f.appliedActionId }) },
  // Analysed inline with AI on (its repository isn't the project's, so it stops there, unread).
  "codeChanges.analyse": { allowed: "MEMBER", scope: "write", takesIds: true, call: (caller, slug, f) => caller.codeChanges.analyse({ project: slug, id: f.codeChangeId }) },
  // What an Autopilot email's button acts on (the act route).
  "codeChanges.button": { idScope: "empty result", allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.codeChanges.button({ project: slug, id: "none", actions: [] }) },
  "codeChanges.get": { allowed: "MEMBER", scope: "read", takesIds: true, call: (caller, slug, f) => caller.codeChanges.get({ project: slug, id: f.codeChangeId }) },
  "codeChanges.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.codeChanges.list({ project: slug }) },
  "codeChanges.resume": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.codeChanges.resume({ project: slug }) },
  "codeChanges.target": { allowed: "MEMBER", scope: "read", takesIds: true, call: (caller, slug, f) => caller.codeChanges.target({ project: slug, type: "feedback", id: f.postId }) },
  "codeChanges.targets": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.codeChanges.targets({ project: slug }) },
  "codeChangesTuning.get": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.codeChangesTuning.get({ project: slug }) },
  // Owners only (plans are off here, so every project has Advanced tuning).
  "codeChangesTuning.update": { allowed: "OWNER", scope: "write", call: (caller, slug) => caller.codeChangesTuning.update({ project: slug, "decide.rounds": 6 }) },
  // Docs: a collection's and a tab's New, settings, Who can read, moves, Delete and Translations.
  "collections.create": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.collections.create({ project: slug, name: `Billing ${crypto.randomUUID().slice(0, 8)}` }) },
  "collections.delete": {
    allowed: "MEMBER",
    scope: "write",
    // Back for the next caller once one deleted it.
    seed: async (f) => {
      if (!(await prisma.collection.findFirst({ where: { projectId: f.projectId, slug: "basics" } }))) {
        await call(createCollection, { actor: { kind: "user", userId: users.OWNER.id }, projectId: f.projectId }, { name: "Basics" });
      }
    },
    call: (caller, slug) => caller.collections.delete({ project: slug, slug: "basics" }),
  },
  "collections.getTranslations": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.collections.getTranslations({ project: slug, slug: "guides" }) },
  "collections.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.collections.list({ project: slug }) },
  "collections.reorder": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.collections.reorder({ project: slug, slug: "guides", parent: "basics", position: 0 }) },
  "collections.update": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.collections.update({ project: slug, slug: "basics", description: "By the matrix" }) },
  "collections.updateTranslation": {
    allowed: "MEMBER",
    scope: "write",
    call: (caller, slug) => caller.collections.updateTranslation({ project: slug, slug: "guides", language: "de", keepUpToDate: false, name: "Anleitungen", description: "" }),
  },
  // A post's comment and its like, from the portal's and the team's post pages: anyone who may act in the project.
  "commandMenu.search": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.commandMenu.search({ project: slug, q: "matrix" }) },
  // Feedback's "Awaiting approval": the team's. The fixture's comment held again for each caller.
  "comments.approve": { allowed: "MEMBER", scope: "write", takesIds: true, seed: heldComment, call: (caller, slug, f) => caller.comments.approve({ project: slug, number: 1, id: heldCommentId(f) }) },
  "comments.create": { allowed: "signed in", refusesSsoUsers: true, scope: "write", call: (caller, slug) => caller.comments.create({ project: slug, number: 1, body: "Me too" }) },
  "comments.like": { allowed: "signed in", refusesSsoUsers: true, takesIds: true, scope: "write", call: (caller, slug, f) => caller.comments.like({ project: slug, number: 1, id: f.commentId, liked: true }) },
  "comments.list": { allowed: "signed in", refusesSsoUsers: true, scope: "read", call: (caller, slug) => caller.comments.list({ project: slug, number: 1 }) },
  "comments.reject": { allowed: "MEMBER", scope: "write", takesIds: true, seed: heldComment, call: (caller, slug, f) => caller.comments.reject({ project: slug, number: 1, id: heldCommentId(f) }) },
  "companies.get": { allowed: "MEMBER", scope: "read", takesIds: true, call: (caller, slug, f) => caller.companies.get({ project: slug, company: f.companyId }) },
  "companies.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.companies.list({ project: slug }) },
  "companies.page": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.companies.page({ project: slug, name: "Matrix company" }) },
  "companies.setMembers": {
    allowed: "ADMIN",
    scope: "write",
    takesIds: true,
    seed: (f) => upsertProjectUser(f.projectId, "matrix-user", { name: "Matrix user" }),
    call: (caller, slug, f) => caller.companies.setMembers({ project: slug, company: f.companyId, users: ["matrix-user"] }),
  },
  "companies.upsert": { idScope: "external", allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.companies.upsert({ project: slug, externalId: "matrix", name: "Matrix company" }) },
  // Its details beside it (who it's with is inbox.conversation's `person`): its Activity, and its posts (Link a post's
  // search, Link and Unlink).
  "conversations.activity": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.conversations.activity({ project: slug, number: 1 }) },
  "conversations.articles": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.conversations.articles({ project: slug, number: 1, q: "Getting started" }) },
  "conversations.assignees": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.conversations.assignees({ project: slug }) },
  "conversations.create": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.conversations.create({ project: slug, email: `e2e-${crypto.randomUUID()}@example.com`, body: "From the matrix" }) },
  "conversations.get": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.conversations.get({ project: slug, number: 1 }) },
  "conversations.linkPost": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.conversations.linkPost({ project: slug, number: 1, post: 1 }) },
  "conversations.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.conversations.list({ project: slug }) },
  "conversations.markRead": { allowed: "MEMBER", scope: "write", peopleOnly: true, call: (caller, slug) => caller.conversations.markRead({ project: slug, number: 1, seen: new Date().toISOString() }) },
  "conversations.person": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.conversations.person({ project: slug, number: 1 }) },
  // The reply box: Send, its preview (translation is off in the fixture: no preview, and the model isn't asked), Draft
  // with AI (nothing in the docs is close: no draft, and the model isn't asked), a file for it (people only), Insert
  // article's search, and the conversation's language after a reply couldn't be translated.
  "conversations.reply": { idScope: "external", allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.conversations.reply({ project: slug, number: 1, body: "Thanks!" }) },
  // No message's translation failed in the fixture: nothing is queued.
  "conversations.retryTranslation": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.conversations.retryTranslation({ project: slug, number: 1 }) },
  "conversations.suggestReply": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.conversations.suggestReply({ project: slug, number: 1 }) },
  // Twice: the teammate's call and the read and write key's.
  "conversations.summarize": {
    allowed: "MEMBER",
    scope: "write",
    before: () => {
      model.reply("They want an invoice.");
      model.reply("They want an invoice.");
    },
    call: (caller, slug) => caller.conversations.summarize({ project: slug, number: 1 }),
  },
  "conversations.translateReply": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.conversations.translateReply({ project: slug, number: 1, body: "Thanks!" }) },
  "conversations.unlinkPost": { allowed: "MEMBER", scope: "write", seed: linkFirstPost, call: (caller, slug) => caller.conversations.unlinkPost({ project: slug, number: 1, post: 1 }) },
  "conversations.update": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.conversations.update({ project: slug, number: 1, status: "closed" }) },
  "conversations.upload": {
    allowed: "MEMBER",
    scope: "write",
    peopleOnly: true,
    call: (caller, slug) => caller.conversations.upload({ project: slug, filename: "invoice.pdf", contentType: "application/pdf", size: 1000 }),
  },
  "conversations.views": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.conversations.views({ project: slug }) },
  "credits.get": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.credits.get({ project: slug }) },
  // Buy credits: a Stripe Checkout page from the local fake, with credits on for this call only.
  "credits.topUp": {
    allowed: "ADMIN",
    scope: "write",
    call: (caller, slug) => withEnv({ TUTI_CONFIG: configFile({ customDomains: { target: "customers.example.net" }, credits: { enabled: true } }) }, () => caller.credits.topUp({ project: slug, dollars: 10 })),
  },
  "customize.preview": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.customize.preview({ project: slug, path: "/" }) },
  // A teammate's own phones, from the app (each call names a project they're on): never a key, nor a portal's session.
  "devices.register": {
    idScope: "external",
    allowed: "MEMBER",
    scope: "write",
    peopleOnly: true,
    fromTheApp: true,
    call: (caller, slug) => caller.devices.register({ project: slug, deviceId: "matrix-phone", token: "ExponentPushToken[matrix]", platform: "ios" }),
  },
  // The allowed member's phone, there for the refused calls to leave (and for the key's after the member removed it).
  "devices.remove": { idScope: "external", allowed: "MEMBER", scope: "write", peopleOnly: true, seed: memberPhone, call: (caller, slug) => caller.devices.remove({ project: slug, deviceId: "matrix-phone" }) },
  // Docs' pages: a collection's, the home, a tab's, the tree beside every page and a collection's Settings: the team's.
  "docs.article": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.docs.article({ project: slug, slug: "matrix-article", verify: true, history: true }) },
  "docs.articleVersion": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.docs.articleVersion({ project: slug, slug: "matrix-article", language: "de" }) },
  // Ask AI for a key (the portal's is readerDocs.ask): nothing in the fixture is close to the question, so the model isn't asked.
  "docs.ask": { allowed: "signed in", refusesSsoUsers: true, scope: "read", call: (caller, slug) => caller.docs.ask({ project: slug, q: "How do I invite my team?" }) },
  // Docs → Insights' broken links, and "Check now".
  "docs.brokenLinks": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.docs.brokenLinks({ project: slug }) },
  "docs.checkLinks": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.docs.checkLinks({ project: slug }) },
  "docs.collection": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.docs.collection({ project: slug, slug: "basics" }) },
  "docs.collectionSettings": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.docs.collectionSettings({ project: slug, slug: "basics" }) },
  // "Dismiss" on a question in Reporting's Unanswered questions and Searches.
  "docs.dismissGap": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.docs.dismissGap({ project: slug, question: "How do I invite?" }) },
  // Asking a person after Ask AI (the portal's is readerDocs.escalate): only its asker passes it on. Not passed on yet for
  // each call, asked by the account allowed to act; once they passed it on, by the read and write key whose call is next (a
  // key's questions are asked under its own id).
  "docs.escalate": {
    allowed: "signed in",
    refusesSsoUsers: true,
    uploadersOwn: true,
    takesIds: true,
    scope: "write",
    seed: async (f) => {
      const { escalatedAt } = await prisma.docsQuestion.findUniqueOrThrow({ where: { id: f.questionId }, select: { escalatedAt: true } });
      const key = escalatedAt && (await prisma.apiKey.findFirstOrThrow({ where: { projectId: f.projectId, scope: "WRITE" }, select: { id: true } }));
      await prisma.docsQuestion.update({ where: { id: f.questionId }, data: { askerId: key ? key.id : users.outsider.id, escalatedAt: null, conversationId: null } });
      // A support address, so a key's asker can be emailed the team's replies.
      await prisma.mailSubdomain.upsert({ where: { projectId: f.projectId }, create: { subdomain: `matrix-${f.projectId.slice(-8)}`, projectId: f.projectId }, update: {} });
      // The summary of what they need, for the call that passes it on.
      model.reply("They want to invite their team.");
    },
    call: (caller, slug, f) => withSes(() => caller.docs.escalate({ project: slug, questionId: f.questionId, email: `e2e-${crypto.randomUUID()}@example.com`, note: "From the matrix" })),
  },
  "docs.home": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.docs.home({ project: slug }) },
  "docs.insights": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.docs.insights({ project: slug }) },
  "docs.newArticle": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.docs.newArticle({ project: slug }) },
  "docs.portalOperation": { allowed: "public", scope: "read", call: (caller, slug) => caller.docs.portalOperation({ project: slug, reference: "matrix-api", operation: "list-posts" }) },
  "docs.portalPage": { allowed: "public", scope: "read", call: (caller, slug) => caller.docs.portalPage({ project: slug, slug: null }) },
  "docs.portalSearch": { allowed: "public", scope: "read", call: (caller, slug) => caller.docs.portalSearch({ project: slug, q: "invite" }) },
  "docs.tab": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.docs.tab({ project: slug, slug: "docs" }) },
  "docs.tree": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.docs.tree({ project: slug }) },
  "docsHome.getTranslations": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.docsHome.getTranslations({ project: slug }) },
  "docsHome.updateTranslation": {
    allowed: "ADMIN",
    scope: "write",
    call: (caller, slug) => caller.docsHome.updateTranslation({ project: slug, language: "de", keepUpToDate: false, title: "Hilfe", subtitle: "" }),
  },
  "domain.get": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.domain.get({ project: slug }) },
  // Back for the next caller once one removed it.
  "domain.remove": {
    allowed: "ADMIN",
    scope: "write",
    seed: (f) => prisma.customDomain.upsert({ where: { projectId: f.projectId }, create: { projectId: f.projectId, hostname: `docs.${f.slug}.example.com`, verificationToken: "matrix" }, update: {} }),
    call: (caller, slug) => caller.domain.remove({ project: slug }),
  },
  "domain.set": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.domain.set({ project: slug, hostname: `help.${slug}.example.org` }) },
  "domain.verify": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.domain.verify({ project: slug }) },
  // A post's page: "Not a duplicate" (back to pending for the next caller).
  "duplicates.dismiss": {
    allowed: "MEMBER",
    scope: "write",
    takesIds: true,
    seed: (f) => prisma.duplicateSuggestion.update({ where: { id: f.suggestionId }, data: { status: "PENDING" } }),
    call: (caller, slug, f) => caller.duplicates.dismiss({ project: slug, id: f.suggestionId }),
  },
  "duplicates.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.duplicates.list({ project: slug }) },
  // A portal's Account: the reader's own email settings.
  "emailPreferences.update": { allowed: "signed in", refusesSsoUsers: true, scope: "write", call: (caller, slug) => caller.emailPreferences.update({ project: slug, followedPosts: false }) },
  // Settings → Import & export, and the export's emailed link: owners and admins, people only (a key has no inbox to email
  // and isn't signed in to download), an owner or admin at that moment (a removed admin: its own test below).
  "exports.download": { allowed: "ADMIN", scope: "read", peopleOnly: true, takesIds: true, call: (caller, slug, f) => caller.exports.download({ project: slug, id: f.exportId }) },
  "exports.get": { allowed: "ADMIN", scope: "read", peopleOnly: true, call: (caller, slug) => caller.exports.get({ project: slug }) },
  // Its build runs inline after it answers: waited for, so the next case starts clean.
  "exports.start": {
    allowed: "ADMIN",
    scope: "write",
    peopleOnly: true,
    call: async (caller, slug) => {
      const started = await caller.exports.start({ project: slug });
      await exportsSettled();
      return started;
    },
  },
  // Feedback's list, the team's.
  "feedback.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.feedback.list({ project: slug }) },
  // Feedback's menu, beside its list, the Roadmap, Boards and a post.
  "feedback.menu": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.feedback.menu({ project: slug }) },
  // The portal's Feedback: for whoever may read the portal.
  "feedback.portalBoard": { allowed: "public", scope: "read", call: (caller, slug) => caller.feedback.portalBoard({ project: slug, board: "feature-requests" }) },
  "feedback.portalOverview": { allowed: "public", scope: "read", call: (caller, slug) => caller.feedback.portalOverview({ project: slug }) },
  "feedback.portalPost": { allowed: "public", scope: "read", call: (caller, slug) => caller.feedback.portalPost({ project: slug, number: 1 }) },
  // Settings → Feedback's guests and hold: owners and admins.
  "feedback.settings": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.feedback.settings({ project: slug, holdComments: true }) },
  // Back for the next caller once one disconnected it.
  "github.disconnect": {
    allowed: "ADMIN",
    scope: "write",
    seed: (f) =>
      prisma.githubInstallation.upsert({
        where: { projectId: f.projectId },
        create: { projectId: f.projectId, installationId: f.githubRepoId, accountLogin: "acme", createdById: users.OWNER.id, repositories: [{ id: f.githubRepoId, fullName: `acme/app-${f.githubRepoId}` }] },
        update: {},
      }),
    call: (caller, slug) => caller.github.disconnect({ project: slug }),
  },
  // Reads the installation's repositories from GitHub (the fake), with the App's own access.
  "github.refreshRepositories": { allowed: "ADMIN", scope: "write", call: (caller, slug) => withEnv(githubFake.env, () => caller.github.refreshRepositories({ project: slug })) },
  "github.setRepository": { allowed: "ADMIN", scope: "write", takesIds: true, call: (caller, slug, f) => caller.github.setRepository({ project: slug, repoId: f.githubRepoId, included: true }) },
  // Connecting GitHub (the /api/github routes): owners and admins, as Settings → Integrations. A state that isn't ours
  // finishes nothing, for whoever may.
  "githubConnect.finish": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.githubConnect.finish({ project: slug, state: "not-a-state" }) },
  "githubConnect.get": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.githubConnect.get({ project: slug }) },
  // The add dialog's GitHub panel: the repositories to pick from.
  "githubRepositories.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.githubRepositories.list({ project: slug }) },
  "glossary.get": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.glossary.get({ project: slug }) },
  "glossary.update": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.glossary.update({ project: slug, terms: [{ term: "Acme", keep: true }, { term: "Board", translations: { de: "Tafel" } }] }) },
  "groups.create": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.groups.create({ project: slug, name: "Enterprise", conditions: inGroupNamed("enterprise") }) },
  // The fixture's Beta, by its key; put back before the key's call, after the allowed one deleted it.
  "groups.delete": {
    allowed: "ADMIN",
    scope: "write",
    takesIds: true,
    seed: (f) => prisma.readerGroup.upsert({ where: { projectId_key: { projectId: f.projectId, key: "beta" } }, create: { projectId: f.projectId, key: "beta", name: "Beta", conditions: inGroupNamed("beta") }, update: {} }),
    call: (caller, slug) => caller.groups.delete({ project: slug, group: "beta" }),
  },
  "groups.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.groups.list({ project: slug }) },
  // Names the project's SSO users, like Settings → User data.
  "groups.preview": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.groups.preview({ project: slug, conditions: [{ property: "plan", op: "is", value: "pro" }] }) },
  "groups.update": { allowed: "ADMIN", scope: "write", takesIds: true, call: (caller, slug) => caller.groups.update({ project: slug, group: "beta", name: "Beta testers" }) },
  // The values the project's SSO users have, like the preview.
  "groups.values": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.groups.values({ project: slug, property: "plan" }) },
  // A project's Home: the team's.
  "home.page": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.home.page({ project: slug }) },
  // The editors' Edit with AI on images and the image generator: the model fake makes it; uploads keep it.
  "images.generate": {
    allowed: "MEMBER",
    scope: "write",
    takesIds: true,
    call: (caller, slug, f) => caller.images.generate({ project: slug, prompt: "A lighthouse", width: 320, height: 200, references: [f.imageId] }),
  },
  // The decision model maps it, where it's allowed (done() forgets the answers after each case).
  "imports.csvMapping": {
    allowed: "ADMIN",
    scope: "write",
    // Another project's team can't read this project's upload.
    takesIds: true,
    call: (caller, slug, f) => {
      model.otherwiseDecide({ "*": { email: 0.9, name: 0.04, company: 0.03, property: 0.02, none: 0.01 } }, '"file":"people"');
      return caller.imports.csvMapping({ project: slug, mediaId: f.csvId, kind: "people" });
    },
  },
  "imports.get": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.imports.get({ project: slug }) },
  // Against the Featurebase fake; its pages come across in the background, waited for so the next case starts clean. A
  // person's only: a key that holds another tool's key isn't something to start an import with.
  "imports.start": {
    allowed: "ADMIN",
    scope: "write",
    peopleOnly: true,
    call: async (caller, slug) => {
      const started = await caller.imports.start({ project: slug, source: "featurebase", key: FAKE_FEATUREBASE_KEY, parts: ["contacts"] });
      await importsSettled();
      return started;
    },
  },
  // The Inbox's conversation page: what it reads, and its buttons (status, assignee, snooze, spam, priority, take over and
  // hand back are all conversations.update), Summarize, Try again on a translation, and marking it read.
  "inbox.conversation": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.inbox.conversation({ project: slug, number: 1 }) },
  "inbox.findPosts": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.inbox.findPosts({ project: slug, q: "Post" }) },
  "inbox.language": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.inbox.language({ project: slug, number: 1 }) },
  // The team's names and roles, and the project's own setup: the team's (a key counts as the team), never anyone signed in.
  // The Inbox's list pane, and a teammate's own "Email me new conversations" (a key: its creator's).
  "inbox.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.inbox.list({ project: slug, q: "Post", overview: true }) },
  "inbox.newConversationEmails": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.inbox.newConversationEmails({ project: slug, on: false }) },
  // Joining (the account's own, no project): the token is the permission, anyone signed in to the app who has it may join.
  "invitations.accept": { allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, scope: "write", call: (caller, _slug, f) => caller.invitations.accept({ token: f.invitationToken }) },
  // Only for invites addressed to the account's own verified email (see invitations.db.test.ts).
  "invitations.acceptMine": { idScope: "account", allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, scope: "write", call: (caller, _slug, f) => caller.invitations.acceptMine({ id: f.emailInvitationId }) },
  "invitations.create": { allowed: "ADMIN", scope: "write", peopleOnly: true, call: (caller, slug) => caller.invitations.create({ project: slug, email: `e2e-${crypto.randomUUID()}@example.com`, role: "MEMBER" }) },
  "invitations.decline": { idScope: "account", allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, scope: "write", call: (caller, _slug, f) => caller.invitations.decline({ id: f.emailInvitationId }) },
  "invitations.mine": { allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, scope: "read", call: (caller) => caller.invitations.mine({}) },
  "invitations.revoke": { allowed: "ADMIN", scope: "write", peopleOnly: true, takesIds: true, call: (caller, slug, f) => caller.invitations.revoke({ project: slug, id: f.invitationId }) },
  // An invite an import made, not sent yet.
  "invitations.send": { allowed: "ADMIN", scope: "write", peopleOnly: true, takesIds: true, call: (caller, slug, f) => caller.invitations.send({ project: slug, id: f.unsentInvitationId }) },
  "invitations.sendAll": { allowed: "ADMIN", scope: "write", peopleOnly: true, call: (caller, slug) => caller.invitations.sendAll({ project: slug }) },
  // Settings → Tuti AI → Answers' websites and files (KS1): each read in the background against the local site (which has no such page) or
  // without media storage, failing; waited for.
  "knowledge.addFile": { allowed: "ADMIN", scope: "write", takesIds: true, seed: seedKnowledge, call: (caller, slug, f) => readsSettled(caller.knowledge.addFile({ project: slug, mediaId: f.knowledgeFileId })) },
  "knowledge.addWebsite": { allowed: "ADMIN", scope: "write", seed: seedKnowledge, call: (caller, slug) => readsSettled(caller.knowledge.addWebsite({ project: slug, url: `${site.origin}/matrix-added` })) },
  "knowledge.list": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.knowledge.list({ project: slug }) },
  "knowledge.readAgain": { allowed: "ADMIN", scope: "write", takesIds: true, seed: seedKnowledge, call: (caller, slug, f) => readsSettled(caller.knowledge.readAgain({ project: slug, id: knowledgeSourceId(f) })) },
  "knowledge.remove": { allowed: "ADMIN", scope: "write", takesIds: true, seed: seedKnowledge, call: (caller, slug, f) => caller.knowledge.remove({ project: slug, id: knowledgeSourceId(f) }) },
  "languages.add": {
    allowed: "ADMIN",
    scope: "write",
    // French is Automatic for new pages: the published article and changelog entry are translated, in the background
    // (done before the next case). Taken off again before each adding (seed), so a key's adds it as anew.
    seed: (f) => prisma.projectLanguage.deleteMany({ where: { projectId: f.projectId, code: "fr" } }),
    before: () => {
      model.otherwise(JSON.stringify({ segments: { "1": "Article de la matrice" } }), "Matrix article");
      model.otherwise(JSON.stringify({ segments: { "1": "Entrée de la matrice" } }), "Matrix entry");
      // Its collection and tab names too (docs/plan.md L13), and its boards' (L14).
      model.otherwise(
        JSON.stringify({ segments: { "0.n": "Bases", "1.n": "Guides pratiques", "2.n": "Documentation", "3.n": "Demandes de fonctionnalités", "4.n": "Vide" } }),
        '"0.n":"Basics"',
      );
      // Its API reference's words too (L18).
      model.otherwise(JSON.stringify({ segments: { r0: "Autre", r1: "Lister les publications", r2: "D'accord" } }), '"r1":"List posts"');
    },
    call: async (caller, slug) => {
      const result = await caller.languages.add({ project: slug, code: "fr" });
      await languageTranslationsDone();
      return result;
    },
  },
  "languages.change": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.languages.change({ project: slug, code: "de", live: true, instructions: "Use du." }) },
  "languages.cost": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.languages.cost({ project: slug, code: "de", action: "retranslate" }) },
  "languages.get": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.languages.get({ project: slug }) },
  "languages.remove": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.languages.remove({ project: slug, code: "de" }) },
  "languages.retranslate": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.languages.retranslate({ project: slug, code: "de", waiting: true }) },
  "languages.update": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.languages.update({ project: slug, languages: [{ code: "de", instructions: "Use du." }] }) },
  // Asks the local site, which has no licence server (LICENSE_SERVER_URL): "unreachable".
  "license.check": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.license.check({ project: slug }) },
  // A post's page: unlinking a GitHub link (back for the next caller).
  "links.remove": {
    allowed: "MEMBER",
    scope: "write",
    takesIds: true,
    seed: (f) =>
      prisma.postLink.upsert({
        where: { id: f.linkId },
        create: { id: f.linkId, projectId: f.projectId, postId: f.postId, kind: "ISSUE", repo: "acme/app", number: 9, url: "https://github.com/acme/app/issues/9", source: "MANUAL" },
        update: {},
      }),
    call: (caller, slug, f) => caller.links.remove({ project: slug, number: 1, id: f.linkId }),
  },
  // /api/live's check, as the stream opens and at each keepalive.
  "live.inbox": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.live.inbox({ project: slug }) },
  // The widget's Messages stream: the widget's person, a visitor by their token, or someone signed in who may act here
  // (Messages on); never a key.
  "live.widget": {
    allowed: "signed in",
    refusesSsoUsers: true,
    peopleOnly: true,
    scope: "read",
    seed: (f) => prisma.project.update({ where: { id: f.projectId }, data: { supportInbox: true } }),
    call: (caller, slug) => caller.live.widget({ project: slug }),
  },
  // A teammate's own, for all their projects; a key reads its creator's, but changes nothing.
  "navigation.getTranslations": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.navigation.getTranslations({ project: slug }) },
  "navigation.updateTranslation": {
    allowed: "ADMIN",
    scope: "write",
    call: (caller, slug) => caller.navigation.updateTranslation({ project: slug, language: "de", keepUpToDate: false, texts: { Docs: "Doku" } }),
  },
  "notifications.get": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.notifications.get({ project: slug }) },
  "notifications.update": { allowed: "MEMBER", scope: "write", peopleOnly: true, call: (caller, slug) => caller.notifications.update({ project: slug, showMessageText: false }) },
  "officeHours.get": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.officeHours.get({ project: slug }) },
  "officeHours.update": {
    allowed: "ADMIN",
    scope: "write",
    call: (caller, slug) => caller.officeHours.update({ project: slug, hours: { timeZone: "Europe/Berlin", days: { mon: [{ start: "09:00", end: "17:00" }] } } }),
  },
  // Powered by tuti's add-on removed (adding is refused on the free plan; removing always works), with plans on for this call only.
  "plan.badge": { allowed: "ADMIN", scope: "write", call: (caller, slug) => withEnv({ BILLING_CONFIG: billingFile() }, () => caller.plan.badge({ project: slug, on: false })) },
  "plan.get": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.plan.get({ project: slug }) },
  // Manage plan: Stripe's portal for the fixture's customer (the local fake).
  "plan.manage": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.plan.manage({ project: slug }) },
  // A plan's Stripe Checkout page (the local fake), with plans on for this call only.
  "plan.subscribe": { allowed: "ADMIN", scope: "write", call: (caller, slug) => withEnv({ BILLING_CONFIG: billingFile() }, () => caller.plan.subscribe({ project: slug, plan: "pro", interval: "month" })) },
  // The fixture's admin's own license, onto the project.
  "planLicenses.assign": { allowed: "ADMIN", scope: "write", peopleOnly: true, takesIds: true, call: (caller, slug, f) => caller.planLicenses.assign({ project: slug, licenseId: f.planLicenseId }) },
  "planLicenses.unassign": {
    allowed: "ADMIN",
    scope: "write",
    peopleOnly: true,
    takesIds: true,
    // The admin's license on the project, as Billing shows it.
    seed: (f) => prisma.planLicense.update({ where: { id: f.planLicenseId }, data: { projectId: f.projectId } }),
    call: (caller, slug, f) => caller.planLicenses.unassign({ project: slug, licenseId: f.planLicenseId }),
  },
  // The portal's gate: anyone who can read the portal, signed in or not (a private one: portal-readers.db.test.ts).
  "portal.access": { allowed: "public", scope: "read", call: (caller, slug) => caller.portal.access({ project: slug }) },
  "portal.get": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.portal.get({ project: slug }) },
  "portal.update": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.portal.update({ project: slug, home: "docs" }) },
  // The portal's files for crawlers and feed readers: anyone who can read the portal (a private one: route.db.test.ts beside each).
  "portalFiles.article": { allowed: "public", scope: "read", call: (caller, slug) => caller.portalFiles.article({ project: slug, slug: "matrix-article" }) },
  "portalFiles.card": { allowed: "public", scope: "read", call: (caller, slug) => caller.portalFiles.card({ project: slug, path: ["roadmap"] }) },
  "portalFiles.entry": { allowed: "public", scope: "read", call: (caller, slug) => caller.portalFiles.entry({ project: slug, number: "1" }) },
  "portalFiles.llms": { allowed: "public", scope: "read", call: (caller, slug) => caller.portalFiles.llms({ project: slug }) },
  "portalFiles.llmsFull": { allowed: "public", scope: "read", call: (caller, slug) => caller.portalFiles.llmsFull({ project: slug }) },
  "portalFiles.operation": { allowed: "public", scope: "read", call: (caller, slug) => caller.portalFiles.operation({ project: slug, reference: "matrix-api", operation: "list-posts" }) },
  "portalFiles.post": { allowed: "public", scope: "read", call: (caller, slug) => caller.portalFiles.post({ project: slug, board: "feature-requests", post: "1" }) },
  "portalFiles.robots": { allowed: "public", scope: "read", call: (caller, slug) => caller.portalFiles.robots({ project: slug }) },
  "portalFiles.rss": { allowed: "public", scope: "read", call: (caller, slug) => caller.portalFiles.rss({ project: slug }) },
  "portalFiles.sitemap": { allowed: "public", scope: "read", call: (caller, slug) => caller.portalFiles.sitemap({ project: slug }) },
  // Any Tuti account may sign in to any portal as itself (the portal's state proves it asked: see portal-handoff.db.test.ts).
  "portalHandoff.continue": { allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, scope: "write", call: (caller, slug) => caller.portalHandoff.continue({ portal: slug, state: "a".repeat(43), redirect: "/" }) },
  "portalReaders.add": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.portalReaders.add({ project: slug, emails: ["e2e-matrix-reader@example.com"] }) },
  "portalReaders.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.portalReaders.list({ project: slug }) },
  // The fixture's reader, by address; put back before the key's call, after the allowed one removed it.
  "portalReaders.remove": {
    allowed: "ADMIN",
    scope: "write",
    takesIds: true,
    seed: (f) => prisma.portalReader.upsert({ where: { projectId_email: { projectId: f.projectId, email: "e2e-reader@example.com" } }, create: { projectId: f.projectId, email: "e2e-reader@example.com" }, update: {} }),
    call: (caller, slug) => caller.portalReaders.remove({ project: slug, email: "e2e-reader@example.com" }),
  },
  // Posting from the portal's and the widget's form: signed in, never another project's SSO user.
  // Feedback's "Awaiting approval": the team's. Post #9, held again for each caller.
  "posts.approve": { allowed: "MEMBER", scope: "write", seed: heldPost, call: (caller, slug) => caller.posts.approve({ project: slug, number: 9 }) },
  "posts.create": { allowed: "signed in", refusesSsoUsers: true, scope: "write", call: (caller, slug) => caller.posts.create({ project: slug, board: "feature-requests", title: matrixIdea() }) },
  "posts.get": { allowed: "signed in", refusesSsoUsers: true, scope: "read", call: (caller, slug) => caller.posts.get({ project: slug, number: 1 }) },
  "posts.list": { allowed: "signed in", refusesSsoUsers: true, scope: "read", call: (caller, slug) => caller.posts.list({ project: slug }) },
  // A post's page, its suggestions and Feedback's bulk bar: #2 merged into #1 (unmerged again for the next caller).
  "posts.merge": {
    allowed: "MEMBER",
    scope: "write",
    seed: (f) => prisma.post.update({ where: { id: f.duplicateId }, data: { duplicateOfId: null } }),
    call: (caller, slug) => caller.posts.merge({ project: slug, number: 2, into: 1 }),
  },
  // Feedback's pane beside the list, and a post's page: the team's.
  "posts.moveEmails": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.posts.moveEmails({ project: slug, numbers: [1] }) },
  "posts.pane": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.posts.pane({ project: slug, number: 1 }) },
  // A post's page: Pin in a comment's menu, the fixture's comment on #1 (unpinned again for the next caller); another
  // project's team, through its own post #1, reaches no comment of this project's.
  "posts.pinComment": {
    allowed: "MEMBER",
    scope: "write",
    takesIds: true,
    seed: (f) => prisma.post.updateMany({ where: { projectId: f.projectId }, data: { pinnedCommentId: null } }),
    call: (caller, slug, f) => caller.posts.pinComment({ project: slug, number: 1, comment: f.commentId }),
  },
  "posts.reject": { allowed: "MEMBER", scope: "write", seed: heldPost, call: (caller, slug) => caller.posts.reject({ project: slug, number: 9 }) },
  // A post's tags: the team's.
  "posts.setTags": {
    allowed: "MEMBER",
    scope: "write",
    takesIds: true,
    seed: (f) => prisma.postTag.upsert({ where: { id: f.tagId }, create: { id: f.tagId, projectId: f.projectId, name: "Billing" }, update: {} }),
    call: (caller, slug, f) => caller.posts.setTags({ project: slug, number: 1, add: [f.tagId] }),
  },
  // Similar posts while typing a new one: anyone who can read the portal (a POST: its check may spend credits).
  "posts.similar": { allowed: "public", scope: "read", call: (caller, slug) => caller.posts.similar({ project: slug, title: "Dark mode please" }) },
  "posts.team": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.posts.team({ project: slug, number: 1 }) },
  // A post's page, Feedback's pane and bulk bar, the Roadmap: its status, board, visibility, owner and ETA.
  "posts.update": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.posts.update({ project: slug, number: 1, eta: "2026-12" }) },
  // Owners only, in the app: never a key (people only); typing its name.
  "project.delete": { allowed: "OWNER", scope: "write", peopleOnly: true, deletesProject: true, call: (caller, slug) => caller.project.delete({ project: slug, name: `Project ${slug}` }) },
  "project.get": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.project.get({ project: slug }) },
  "project.shell": { allowed: "MEMBER", scope: "read", peopleOnly: true, call: (caller, slug) => caller.project.shell({ project: slug }) },
  "project.update": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.project.update({ project: slug, name: "Renamed by the matrix" }) },
  "projects.create": { allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, scope: "write", call: (caller) => caller.projects.create({ name: "New project", slug: `new-${crypto.randomUUID().slice(0, 8)}` }) },
  "propertyFormats.update": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.propertyFormats.update({ project: slug, formats: { mrr: { label: "MRR", format: "money" } } }) },
  // The portal's and the widget's readers: anyone who can read the portal, signed in or not, never a key. Answering "Was
  // this helpful?" under a published article.
  "readerDocs.answer": {
    allowed: "public",
    peopleOnly: true,
    scope: "write",
    call: (caller, slug) => caller.readerDocs.answer({ project: slug, slug: "matrix-article", helpful: false, comment: "From the matrix" }),
  },
  // Ask AI on the portal and in the widget (docs.ask and docs.escalate are a key's).
  "readerDocs.ask": {
    allowed: "public",
    peopleOnly: true,
    scope: "read",
    // Nothing in the fixture is close to the question, so the model isn't asked.
    call: (caller, slug) => caller.readerDocs.ask({ project: slug, q: "How do I invite my team?" }),
  },
  // Only the asker (here the browser with MATRIX_READER's cookie; someone signed in is known by their account instead).
  "readerDocs.escalate": {
    allowed: "public",
    peopleOnly: true,
    // The asker's own question only: anyone else (a portal's reader too) is refused.
    uploadersOwn: true,
    takesIds: true,
    scope: "write",
    // The summary of what they need.
    before: () => model.reply("They want to pay with crypto."),
    call: async (caller, slug, f) => {
      const cookie = request.cookie;
      request.cookie = [cookie, `tuti_reader=${MATRIX_READER}`].filter(Boolean).join("; ");
      try {
        return await caller.readerDocs.escalate({ project: slug, questionId: f.escalatableId, email: `e2e-${crypto.randomUUID()}@example.com`, note: "From the matrix" });
      } finally {
        request.cookie = cookie;
      }
    },
  },
  // A search from the box, counted in the team's insights.
  "readerDocs.logSearch": { allowed: "public", peopleOnly: true, scope: "write", call: (caller, slug) => caller.readerDocs.logSearch({ project: slug, q: "matrix", results: 1 }) },
  "readerDocs.rate": {
    allowed: "public",
    peopleOnly: true,
    takesIds: true,
    scope: "write",
    call: (caller, slug, f) => caller.readerDocs.rate({ project: slug, questionId: f.questionId, helpful: false }),
  },  // The search box as the reader types.
  "readerDocs.search": { allowed: "public", peopleOnly: true, scope: "read", call: (caller, slug) => caller.readerDocs.search({ project: slug, q: "matr" }) },
  // A published article's view.
  "readerDocs.view": { allowed: "public", peopleOnly: true, scope: "write", call: (caller, slug) => caller.readerDocs.view({ project: slug, slug: "matrix-article" }) },

  // Each caller's own old address: a second for the same one is a conflict.
  "redirects.create": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.redirects.create({ project: slug, from: `/hc/${crypto.randomUUID()}`, to: "/help" }) },
  // Back for the next caller once one deleted it.
  "redirects.delete": {
    allowed: "ADMIN",
    scope: "write",
    takesIds: true,
    seed: (f) => prisma.portalRedirect.upsert({ where: { id: f.redirectId }, create: { id: f.redirectId, projectId: f.projectId, from: "/old/matrix", to: "/help" }, update: {} }),
    call: (caller, slug, f) => caller.redirects.delete({ project: slug, id: f.redirectId }),
  },
  "redirects.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.redirects.list({ project: slug }) },
  "redirects.removeImported": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.redirects.removeImported({ project: slug }) },
  "reports.get": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.reports.get({ project: slug }) },
  // Reporting's pages (a project without Reporting reads made-up numbers).
  "reports.page": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.reports.page({ project: slug, report: "docs" }) },
  "roadmap.get": { allowed: "signed in", refusesSsoUsers: true, scope: "read", call: (caller, slug) => caller.roadmap.get({ project: slug }) },
  "roadmap.portal": { allowed: "public", scope: "read", call: (caller, slug) => caller.roadmap.portal({ project: slug }) },
  // Feedback → Roadmap, the team's.
  "roadmap.team": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.roadmap.team({ project: slug }) },
  "sampleContent.add": { allowed: "ADMIN", scope: "write", peopleOnly: true, call: (caller, slug) => caller.sampleContent.add({ project: slug }) },
  "sampleContent.get": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.sampleContent.get({ project: slug }) },
  "sampleContent.remove": { allowed: "ADMIN", scope: "write", peopleOnly: true, call: (caller, slug) => caller.sampleContent.remove({ project: slug }) },
  "screenshotSettings.get": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.screenshotSettings.get({ project: slug }) },
  // Reading the app's sign-in services (Browser Use's fake).
  "screenshotSettings.scan": { allowed: "ADMIN", scope: "write", call: (caller, slug) => withEnv(browserUse.env, () => caller.screenshotSettings.scan({ project: slug })) },
  "screenshotSettings.signInDomains": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.screenshotSettings.signInDomains({ project: slug }) },
  // Browser Use (the fake) signs in and takes the screen it lands on, inline; the fixture's project is set up for it.
  "screenshotSettings.test": { allowed: "ADMIN", scope: "write", call: (caller, slug) => withEnv(browserUse.env, () => caller.screenshotSettings.test({ project: slug })) },
  "screenshotSettings.update": {
    allowed: "ADMIN",
    scope: "write",
    call: (caller, slug) =>
      caller.screenshotSettings.update({ project: slug, appUrl: "https://app.example.com", signIn: "password", username: "e2e-demo@example.com", password: "demo", window: "phone" }),
  },
  // A screenshot run (one the fixture's owner started, made before the calls).
  "screenshots.get": {
    allowed: "MEMBER",
    scope: "read",
    takesIds: true,
    seed: async (f) => {
      if (!(await prisma.screenshotRun.count({ where: { projectId: f.projectId } }))) {
        await prisma.screenshotRun.create({ data: { projectId: f.projectId, startedById: users.OWNER.id, state: "DONE" } });
      }
    },
    call: async (caller, slug, f) => {
      const run = await prisma.screenshotRun.findFirstOrThrow({ where: { projectId: f.projectId }, select: { id: true } });
      return caller.screenshots.get({ project: slug, id: run.id });
    },
  },
  // Screenshots for a change's draft (Browser Use's fake), no run left for the next caller.
  "screenshots.take": {
    allowed: "ADMIN",
    scope: "write",
    seed: (f) => prisma.screenshotRun.deleteMany({ where: { projectId: f.projectId } }),
    call: (caller, slug) => withEnv(browserUse.env, () => caller.screenshots.take({ project: slug, shots: [{ show: "The dashboard" }] })),
  },
  // Settings' gate: each settings page asks it.
  "settings.access": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.access({ project: slug }) },
  "settings.asking": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.asking({ project: slug }) },
  "settings.autopilot": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.autopilot({ project: slug }) },
  "settings.autopilotTuning": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.autopilotTuning({ project: slug }) },
  "settings.billing": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.billing({ project: slug }) },
  "settings.branding": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.branding({ project: slug }) },
  "settings.contentActions": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.contentActions({ project: slug }) },
  "settings.developers": { allowed: "ADMIN", scope: "read", peopleOnly: true, call: (caller, slug) => caller.settings.developers({ project: slug }) },
  "settings.domain": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.domain({ project: slug }) },
  "settings.domainConnect": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.domainConnect({ project: slug }) },
  "settings.emailDomainConnect": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.emailDomainConnect({ project: slug }) },
  "settings.emailReceiver": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.emailReceiver({ project: slug }) },
  "settings.github": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.github({ project: slug }) },
  "settings.groups": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.groups({ project: slug }) },
  "settings.import": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.import({ project: slug }) },
  "settings.inbox": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.inbox({ project: slug }) },
  "settings.integrations": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.integrations({ project: slug }) },
  "settings.languages": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.languages({ project: slug }) },
  "settings.portal": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.portal({ project: slug }) },
  "settings.properties": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.properties({ project: slug }) },
  "settings.role": { allowed: "MEMBER", scope: "read", peopleOnly: true, call: (caller, slug) => caller.settings.role({ project: slug }) },
  "settings.team": { allowed: "MEMBER", scope: "read", peopleOnly: true, call: (caller, slug) => caller.settings.team({ project: slug }) },
  "settings.widget": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.widget({ project: slug }) },
  "settings.workflowGroups": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.settings.workflowGroups({ project: slug }) },
  "site.get": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.site.get({ project: slug }) },
  // Back for the next caller once one removed it.
  "site.remove": {
    allowed: "ADMIN",
    scope: "write",
    seed: (f) => prisma.siteMount.upsert({ where: { projectId: f.projectId }, create: { projectId: f.projectId, origin: site.origin, path: `/${f.slug}`, verificationToken: "matrix" }, update: {} }),
    call: (caller, slug) => caller.site.remove({ project: slug }),
  },
  "site.set": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.site.set({ project: slug, url: `${site.origin}/support` }) },
  "site.verify": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.site.verify({ project: slug }) },
  // Adding Slack (the /api/slack routes): owners and admins, as Settings → Integrations. Slack's authorize page needs the
  // app's settings; a state that isn't ours finishes nothing.
  "slack.connect": { allowed: "ADMIN", scope: "read", call: (caller, slug) => withEnv(SLACK_APP, () => caller.slack.connect({ project: slug })) },
  "slack.finish": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.slack.finish({ project: slug, state: "not-a-state" }) },
  // Back for the next caller once one removed it.
  "slack.remove": {
    allowed: "ADMIN",
    scope: "write",
    seed: (f) =>
      prisma.slackInstallation.upsert({
        where: { projectId: f.projectId },
        create: { projectId: f.projectId, teamId: `T-${f.projectId}`, teamName: "Acme", botToken: "sealed" },
        update: {},
      }),
    call: (caller, slug) => caller.slack.remove({ project: slug }),
  },
  "slack.status": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.slack.status({ project: slug }) },
  "spam.get": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.spam.get({ project: slug }) },
  "spam.messages": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.spam.messages({ project: slug }) },
  "spam.try": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.spam.try({ project: slug, name: "Kim", sender: "e2e-matrix-kim@example.com", subject: "Hi", text: "Hello" }) },
  // Removing a rule by its id: the fixture's, put back before each call that may remove it.
  "spam.update": {
    allowed: "ADMIN",
    scope: "write",
    takesIds: true,
    seed: (f) => prisma.spamRule.upsert({ where: { id: f.spamRuleId }, create: { id: f.spamRuleId, projectId: f.projectId, field: "subject", matcher: "contains", value: "matrix" }, update: {} }),
    call: (caller, slug, f) => caller.spam.update({ project: slug, removeRules: [f.spamRuleId] }),
  },
  "sso.disable": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.sso.disable({ project: slug }) },
  "sso.get": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.sso.get({ project: slug }) },
  "sso.rotate": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.sso.rotate({ project: slug }) },
  "sso.update": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.sso.update({ project: slug, signInUrl: "https://app.example.com/login" }) },
  // A post's Subscribe on the portal: signed in, never another project's SSO user.
  "subscriptions.set": { allowed: "signed in", refusesSsoUsers: true, scope: "write", call: (caller, slug) => caller.subscriptions.set({ project: slug, number: 1, subscribed: true }) },
  "support.checkEmailDomain": { allowed: "ADMIN", scope: "write", call: (caller, slug) => withSes(() => caller.support.checkEmailDomain({ project: slug })) },
  "support.get": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.support.get({ project: slug }) },
  "support.removeEmailDomain": {
    allowed: "ADMIN",
    scope: "write",
    // The fixture's address back (and its SES identity), for the next caller.
    seed: async (f) => {
      const domain = `${f.slug}.example.com`;
      await prisma.emailDomain.upsert({ where: { projectId: f.projectId }, create: { projectId: f.projectId, domain, address: `support@${domain}`, dkimTokens: [], verifiedAt: new Date() }, update: {} });
      ses.identities.set(domain, { tags: { "tuti-project": f.projectId }, tokens: [], configurationSet: "tuti-test", verified: true });
    },
    call: (caller, slug) => withSes(() => caller.support.removeEmailDomain({ project: slug })),
  },
  "support.setEmailDomain": { allowed: "ADMIN", scope: "write", call: (caller, slug) => withSes(() => caller.support.setEmailDomain({ project: slug, address: `help@${slug}.example.com` })) },
  "support.setEmailSender": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.support.setEmailSender({ project: slug, kind: "changelog", address: null }) },
  // To the local SMTP fake, from the fixture's verified address.
  "support.testEmailDomain": {
    allowed: "ADMIN",
    scope: "write",
    peopleOnly: true,
    call: (caller, slug) => withSes(() => withEnv({ SMTP_HOST: mailbox.host, SMTP_PORT: String(mailbox.port) }, () => caller.support.testEmailDomain({ project: slug }))),
  },
  "support.update": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.support.update({ project: slug, draftInstructions: "" }) },
  "tabs.create": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.tabs.create({ project: slug, name: `API ${crypto.randomUUID().slice(0, 8)}` }) },
  "tabs.delete": {
    allowed: "MEMBER",
    scope: "write",
    // Back for the next caller once one deleted it.
    seed: async (f) => {
      if (!(await prisma.docsTab.findFirst({ where: { projectId: f.projectId, slug: "docs" } }))) {
        await call(createTab, { actor: { kind: "user", userId: users.OWNER.id }, projectId: f.projectId }, { name: "Docs" });
      }
    },
    call: (caller, slug) => caller.tabs.delete({ project: slug, slug: "docs" }),
  },
  "tabs.getTranslations": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.tabs.getTranslations({ project: slug, slug: "docs" }) },
  "tabs.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.tabs.list({ project: slug }) },
  "tabs.reorder": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.tabs.reorder({ project: slug, slug: "docs", position: 0 }) },
  "tabs.update": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.tabs.update({ project: slug, slug: "docs", access: "signed_in" }) },
  "tabs.updateTranslation": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.tabs.updateTranslation({ project: slug, slug: "docs", language: "de", keepUpToDate: false, name: "Dokumentation" }) },
  // Tags: the team lists them and makes one from a post's picker; owners and admins rename and delete them.
  "tags.create": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.tags.create({ project: slug, name: "Mobile" }) },
  "tags.delete": {
    allowed: "ADMIN",
    scope: "write",
    takesIds: true,
    // Back for the next caller once one deleted it.
    seed: (f) => prisma.postTag.upsert({ where: { id: f.tagId }, create: { id: f.tagId, projectId: f.projectId, name: "Billing" }, update: {} }),
    call: (caller, slug, f) => caller.tags.delete({ project: slug, id: f.tagId }),
  },
  "tags.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.tags.list({ project: slug }) },
  "tags.update": {
    allowed: "ADMIN",
    scope: "write",
    takesIds: true,
    seed: (f) => prisma.postTag.upsert({ where: { id: f.tagId }, create: { id: f.tagId, projectId: f.projectId, name: "Billing" }, update: {} }),
    call: (caller, slug, f) => caller.tags.update({ project: slug, id: f.tagId, name: "Billing" }),
  },
  "team.changeRole": { allowed: "ADMIN", scope: "write", peopleOnly: true, takesIds: true, call: (caller, slug, f) => caller.team.changeRole({ project: slug, memberId: f.targetMemberId, role: "ADMIN" }) },
  "team.leave": { allowed: "MEMBER", scope: "write", peopleOnly: true, call: (caller, slug) => caller.team.leave({ project: slug }) },
  "team.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.team.list({ project: slug }) },
  "team.remove": { allowed: "ADMIN", scope: "write", peopleOnly: true, takesIds: true, call: (caller, slug, f) => caller.team.remove({ project: slug, memberId: f.targetMemberId }) },
  // Anyone who may post in the project may upload; finishing and status are the uploader's own. A person's, never a key's.
  "uploads.create": { allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, scope: "write", call: (caller, slug) => caller.uploads.create({ project: slug, type: "image/png", size: 1000 }) },
  "uploads.finish": { allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, takesIds: true, scope: "write", call: (caller, slug, f) => caller.uploads.finish({ project: slug, mediaId: f.mediaId }) },
  "uploads.status": { allowed: "signed in", refusesSsoUsers: true, peopleOnly: true, uploadersOwn: true, takesIds: true, scope: "read", call: (caller, slug, f) => caller.uploads.status({ project: slug, mediaId: f.mediaId }) },
  "usage.get": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.usage.get({ project: slug, months: 3 }) },
  // A person from the project's app, made again for the next caller.
  "users.delete": {
    allowed: "ADMIN",
    scope: "write",
    seed: (f) => upsertProjectUser(f.projectId, "matrix-user", { name: "Matrix user" }),
    call: (caller, slug) => caller.users.delete({ project: slug, user: "matrix-user" }),
  },
  // A person from the project's app (users.sync's), made here for each case.
  "users.get": {
    allowed: "MEMBER",
    scope: "read",
    seed: (f) => upsertProjectUser(f.projectId, "matrix-user", { name: "Matrix user" }),
    call: (caller, slug) => caller.users.get({ project: slug, user: "matrix-user" }),
  },
  "users.list": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.users.list({ project: slug }) },
  // Users: the page's read beside its lists, and a user's page (another project's user's id finds no one here).
  "users.page": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.users.page({ project: slug, view: "people" }) },
  "users.person": { idScope: "external", allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.users.person({ project: slug, id: "ext-1" }) },
  "users.sync": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.users.sync({ project: slug, users: [{ id: "matrix-user", properties: { plan: "pro" } }] }) },
  // Docs' home, when its read says the Verify all is stuck: moves it on.
  "verify.resume": { allowed: "MEMBER", scope: "write", call: (caller, slug) => caller.verify.resume({ project: slug }) },
  "votes.set": { allowed: "signed in", refusesSsoUsers: true, scope: "write", call: (caller, slug) => caller.votes.set({ project: slug, number: 1, voted: true }) },
  "webhooks.create": { allowed: "ADMIN", scope: "write", peopleOnly: true, call: (caller, slug) => caller.webhooks.create({ project: slug, url: receiver.url, events: ["post.created"] }) },
  "webhooks.delete": { allowed: "ADMIN", scope: "write", peopleOnly: true, takesIds: true, call: (caller, slug, f) => caller.webhooks.delete({ project: slug, id: f.webhookId }) },
  "webhooks.test": { allowed: "ADMIN", scope: "write", peopleOnly: true, takesIds: true, call: (caller, slug, f) => caller.webhooks.test({ project: slug, id: f.webhookId }) },
  "widget.docs": { allowed: "public", scope: "read", call: (caller, slug) => caller.widget.docs({ project: slug }) },
  "widget.frame": { allowed: "public", scope: "read", call: (caller, slug) => caller.widget.frame({ project: slug }) },
  "widget.get": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.widget.get({ project: slug }) },
  "widget.getTranslations": { allowed: "MEMBER", scope: "read", call: (caller, slug) => caller.widget.getTranslations({ project: slug }) },
  "widget.home": { allowed: "public", scope: "read", call: (caller, slug) => caller.widget.home({ project: slug, docs: true }) },
  // What's new for the widget's person (/api/widget/seen): anyone who may act in the project.
  "widget.seen": { allowed: "signed in", refusesSsoUsers: true, scope: "read", call: (caller, slug) => caller.widget.seen({ project: slug }) },
  "widget.update": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.widget.update({ project: slug, label: "Help", color: "#5b21b6", position: "bottom-left" }) },
  "widget.updateTranslation": {
    allowed: "ADMIN",
    scope: "write",
    call: (caller, slug) => caller.widget.updateTranslation({ project: slug, language: "de", keepUpToDate: false, texts: {} }),
  },
  "widget.whatsNew": { allowed: "public", scope: "read", call: (caller, slug) => caller.widget.whatsNew({ project: slug }) },
  // The widget's Feedback and Home: what the portal shows whoever's asking, and the news of their own ideas.
  "widgetIdeas.list": { allowed: "public", scope: "read", call: (caller, slug) => caller.widgetIdeas.list({ project: slug }) },
  "widgetIdeas.news": { allowed: "public", scope: "read", call: (caller, slug) => caller.widgetIdeas.news({ project: slug }) },
  // The widget's Messages: the widget's person, a visitor by their token, or someone signed in who may act here (Messages
  // on); never a key. Their own conversations, and who's refused opening or adding to someone else's: widget-inbox.db.test.ts.
  "widgetMessages.askPerson": {
    allowed: "signed in",
    refusesSsoUsers: true,
    peopleOnly: true,
    // Their own conversation only: anyone else's is missing to them.
    uploadersOwn: true,
    scope: "write",
    seed: messagesOn,
    call: (caller, slug) => caller.widgetMessages.askPerson({ project: slug, number: 900 }),
  },
  // "Add my vote" on the AI's card: their own conversation's, as they could vote on the portal.
  "widgetMessages.confirm": {
    allowed: "signed in",
    refusesSsoUsers: true,
    peopleOnly: true,
    // Their own conversation only: anyone else's is missing to them.
    uploadersOwn: true,
    scope: "write",
    seed: cardOn,
    call: (caller, slug, f) => caller.widgetMessages.confirm({ project: slug, number: 900, message: `matrix-card-${f.projectId}` }),
  },
  "widgetMessages.get": {
    allowed: "signed in",
    refusesSsoUsers: true,
    peopleOnly: true,
    // Their own conversation only: anyone else's is missing to them.
    uploadersOwn: true,
    scope: "read",
    seed: messagesOn,
    call: (caller, slug) => caller.widgetMessages.get({ project: slug, number: 900 }),
  },
  "widgetMessages.here": {
    allowed: "signed in",
    refusesSsoUsers: true,
    peopleOnly: true,
    scope: "write",
    seed: (f) => prisma.project.update({ where: { id: f.projectId }, data: { supportInbox: true } }),
    call: (caller, slug) => caller.widgetMessages.here({ project: slug }),
  },
  "widgetMessages.list": {
    allowed: "signed in",
    refusesSsoUsers: true,
    peopleOnly: true,
    scope: "read",
    seed: (f) => prisma.project.update({ where: { id: f.projectId }, data: { supportInbox: true } }),
    call: (caller, slug) => caller.widgetMessages.list({ project: slug }),
  },
  "widgetMessages.seen": {
    allowed: "signed in",
    refusesSsoUsers: true,
    peopleOnly: true,
    // Their own conversation only: anyone else's is missing to them.
    uploadersOwn: true,
    scope: "write",
    seed: messagesOn,
    call: (caller, slug) => caller.widgetMessages.seen({ project: slug, number: 900 }),
  },
  "widgetMessages.send": {
    allowed: "signed in",
    refusesSsoUsers: true,
    peopleOnly: true,
    // Their own conversation only: anyone else's is missing to them.
    uploadersOwn: true,
    scope: "write",
    seed: messagesOn,
    call: (caller, slug) => caller.widgetMessages.send({ project: slug, number: 900, text: "From the matrix" }),
  },
  // Signed out too, with their address (a visitor's first message): never a key.
  "widgetMessages.start": {
    allowed: "public",
    peopleOnly: true,
    scope: "write",
    seed: messagesOn,
    call: (caller, slug) => caller.widgetMessages.start({ project: slug, text: "From the matrix", email: "e2e-matrix-visitor@example.com" }),
  },
  "widgetMessages.upload": {
    allowed: "signed in",
    refusesSsoUsers: true,
    peopleOnly: true,
    scope: "write",
    seed: messagesOn,
    call: (caller, slug) => caller.widgetMessages.upload({ project: slug, filename: "matrix.png", contentType: "image/png", size: 1000 }),
  },

  "workflows.create": { allowed: "ADMIN", scope: "write", call: (caller, slug) => caller.workflows.create({ project: slug, name: "Priority", trigger: "conversation_started", actions: [{ kind: "mark_priority" }] }) },
  // Back for the next caller once one deleted it.
  "workflows.delete": {
    allowed: "ADMIN",
    scope: "write",
    takesIds: true,
    seed: (f) =>
      prisma.workflow.upsert({
        where: { id: f.workflowId },
        create: { id: f.workflowId, projectId: f.projectId, name: "Matrix workflow", trigger: "conversation_started", position: 0, actions: [{ kind: "mark_priority" }] },
        update: {},
      }),
    call: (caller, slug, f) => caller.workflows.delete({ project: slug, id: f.workflowId }),
  },
  "workflows.get": { allowed: "ADMIN", scope: "read", takesIds: true, call: (caller, slug, f) => caller.workflows.get({ project: slug, id: f.workflowId }) },
  "workflows.list": { allowed: "ADMIN", scope: "read", call: (caller, slug) => caller.workflows.list({ project: slug }) },
  "workflows.move": { allowed: "ADMIN", scope: "write", takesIds: true, call: (caller, slug, f) => caller.workflows.move({ project: slug, id: f.workflowId, position: 0 }) },
  "workflows.update": { allowed: "ADMIN", scope: "write", takesIds: true, call: (caller, slug, f) => caller.workflows.update({ project: slug, id: f.workflowId, name: "Priority" }) },
};

/** What a procedure call did: ok, or the tRPC error's code (any other failure fails the test). */
async function procedureOutcome(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return "ok";
  } catch (error) {
    if (error instanceof TRPCError) {
      return error.code;
    }
    throw error;
  }
}

const REFUSED = /^(UNAUTHORIZED|FORBIDDEN|NOT_FOUND)$/;

test.each(Object.entries(procedures).map(([name, rule]) => ({ name, rule })))("procedure $name", async ({ name, rule }) => {
  const fixture = await createFixture(SITE_ACTIONS.has(name) ? "site" : "domain");
  const readKey = { apiKeyId: fixture.apiKeyId };
  const writeKey = {
    apiKeyId: (await prisma.apiKey.create({ data: { projectId: fixture.projectId, name: "Write", scope: "WRITE", keyHash: crypto.randomUUID(), prefix: "tuti_w", createdById: users.OWNER.id } })).id,
  };
  // Another project's key, naming this project.
  const otherKey = { apiKeyId: (await prisma.apiKey.create({ data: { projectId: otherProject.id, name: "Other", scope: "WRITE", keyHash: crypto.randomUUID(), prefix: "tuti_o", createdById: users.outsider.id } })).id };
  await rule.seed?.(fixture);
  const before = await snapshot();
  // A person as the rule is called: by their cookie, or (fromTheApp) by their app session's token, so the refusals below
  // are the project's, not the cookie's.
  const asPerson = async (user: TestUser | null) => {
    if (!rule.fromTheApp || !user) {
      return callerAs(user);
    }
    const session = await prisma.session.findFirstOrThrow({ where: { userId: user.id, boundTo: "app" }, orderBy: { createdAt: "desc" }, select: { id: true } });
    return callerAs({ kind: "user", userId: user.id, sessionId: session.id });
  };

  for (const actor of refusedActors({ ...rule, call: async () => {} })) {
    expect({ actor, outcome: await procedureOutcome(rule.call(await asPerson(userFor(actor)), fixture.slug, fixture)) }).toEqual({ actor, outcome: expect.stringMatching(REFUSED) });
  }
  // A teammate naming another project's slug (for the team's procedures: anyone signed in may act in another project), and
  // keys naming a project not theirs.
  if (rule.allowed !== "signed in" && rule.allowed !== "public") {
    expect(await procedureOutcome(rule.call(await asPerson(users.OWNER), otherProject.slug, fixture))).toMatch(REFUSED);
  }
  expect(await procedureOutcome(rule.call(await callerAs(writeKey), otherProject.slug, fixture))).toMatch(REFUSED);
  expect(await procedureOutcome(rule.call(await callerAs(otherKey), fixture.slug, fixture))).toMatch(REFUSED);
  if (rule.takesIds) {
    // Their own project's slug, with this project's ids: allowed there, but never on this project's rows.
    expect(await procedureOutcome(rule.call(await asPerson(users.outsider), otherProject.slug, fixture))).not.toBe("ok");
  }
  if (rule.scope === "write") {
    expect(await procedureOutcome(rule.call(await callerAs(readKey), fixture.slug, fixture))).toBe("FORBIDDEN");
  }
  expect(await snapshot()).toEqual(before);
  // What anyone who can read a portal may do, on another project's private one (its team only; its Messages are on, so
  // the widget's Messages are refused for the privacy, not for being off).
  if (rule.allowed === "public") {
    await prisma.project.update({ where: { id: otherProject.id }, data: { portalAccess: "PRIVATE" } });
    expect(await procedureOutcome(rule.call(await callerAs(users.OWNER), otherProject.slug, fixture))).toMatch(REFUSED);
    expect(await procedureOutcome(rule.call(await callerAs(null), otherProject.slug, fixture))).toMatch(REFUSED);
    await prisma.project.update({ where: { id: otherProject.id }, data: { portalAccess: "PUBLIC" } });
  }

  // A portal's session, even an owner's: a reader's, never the team's.
  const reader = await signUp("Portal reader");
  await prisma.teamMember.create({ data: { projectId: fixture.projectId, userId: reader.id, role: "OWNER" } });
  await onPortal(reader, { id: fixture.projectId, slug: fixture.slug });
  // As the portal left things: a refused call changes nothing of it.
  const asPortal = await snapshot();
  // Their cookie on the request too, as on /api/trpc (where next/headers is that request): what reads the request's
  // session (a portal's is a reader's) sees theirs.
  actAs(reader);
  const asReader = await procedureOutcome(rule.call(await callerAs(reader), fixture.slug, fixture));
  actAs(null);
  if ((rule.allowed === "signed in" || rule.allowed === "public") && !rule.uploadersOwn) {
    expect(asReader).toBe("ok");
  } else {
    expect(asReader).toMatch(REFUSED);
    expect(await snapshot()).toEqual(asPortal);
  }
  request.host = "";

  const allowed = userFor(allowedActor({ ...rule, call: async () => {} }));
  if (rule.fromTheApp) {
    // The web app's cookie, theirs too: refused (app_only), changing nothing.
    expect(await procedureOutcome(rule.call(await callerAs(allowed), fixture.slug, fixture))).toBe("FORBIDDEN");
    expect(await snapshot()).toEqual(asPortal);
  }
  // Each of its products switched off in turn (operations/products.ts): refused to whoever may call it, changing nothing;
  // back on, it works (below).
  for (const product of productsOf(name)) {
    await prisma.project.update({ where: { id: fixture.projectId }, data: { productsOff: [product] } });
    const off = await snapshot();
    const refusal = await rule.call(await asPerson(allowed), fixture.slug, fixture).then(
      () => "ok",
      (error: unknown) => {
        const cause = error instanceof TRPCError ? error.cause : error;
        return cause instanceof OperationError ? `${cause.code}: ${cause.message}` : error;
      },
    );
    expect(refusal).toBe(`product_off: ${PRODUCT_NAMES[product]} is off in this project`);
    expect(await snapshot()).toEqual(off);
    await prisma.project.update({ where: { id: fixture.projectId }, data: { productsOff: [] } });
  }
  rule.before?.();
  const byKey = rule.peopleOnly ? "FORBIDDEN" : "ok";
  if (rule.deletesProject) {
    expect(await procedureOutcome(rule.call(await callerAs(writeKey), fixture.slug, fixture))).toBe(byKey);
    expect(await snapshot()).toEqual(asPortal);
  }
  expect(await procedureOutcome(rule.call(await asPerson(allowed), fixture.slug, fixture))).toBe("ok");
  if (rule.deletesProject) {
    return;
  }
  if (rule.scope === "read") {
    expect(await procedureOutcome(rule.call(await callerAs(readKey), fixture.slug, fixture))).toBe(byKey);
  }
  await rule.seed?.(fixture);
  expect(await procedureOutcome(rule.call(await callerAs(writeKey), fixture.slug, fixture))).toBe(byKey);
});

test("exports.download: an admin who asked for the export, removed from the team since, is refused", async () => {
  const fixture = await createFixture();
  const admin = await signUp("Removed admin");
  const membership = await prisma.teamMember.create({ data: { projectId: fixture.projectId, userId: admin.id, role: "ADMIN" } });
  await prisma.projectExport.update({ where: { id: fixture.exportId }, data: { requestedById: admin.id } });
  const download = async () => procedureOutcome((await callerAs(admin)).exports.download({ project: fixture.slug, id: fixture.exportId }));
  expect(await download()).toBe("ok");
  await prisma.teamMember.delete({ where: { id: membership.id } });
  expect(await download()).toMatch(REFUSED);
});

test("Autopilot's pages: another project's team, with its own slug and this project's ids, finds nothing", async () => {
  const fixture = await createFixture();
  const caller = await callerAs(users.outsider);
  const project = otherProject.slug;
  const button = { id: fixture.codeChangeId, actions: [fixture.linkActionId] };
  expect((await caller.codeChanges.button({ project, ...button })).actions).toEqual([]);
  expect((await caller.autopilot.activity({ project, id: fixture.codeChangeId })).change).toBeNull();
  expect((await caller.autopilot.reviewPath({ project, change: fixture.codeChangeId, update: fixture.linkActionId })).path).toBeNull();
  expect((await caller.autopilot.target({ project, type: "feedback", id: fixture.postId })).review).toBeNull();
  // The same ids find it in its own project, so the nulls above are the project's scoping.
  const team = await callerAs(users.MEMBER);
  expect((await team.codeChanges.button({ project: fixture.slug, ...button })).actions).toMatchObject([{ id: fixture.linkActionId }]);
  expect((await team.autopilot.activity({ project: fixture.slug, id: fixture.codeChangeId })).change).not.toBeNull();
  expect((await team.autopilot.reviewPath({ project: fixture.slug, change: fixture.codeChangeId, update: fixture.linkActionId })).path).not.toBeNull();
  expect((await team.autopilot.target({ project: fixture.slug, type: "feedback", id: fixture.postId })).review).not.toBeNull();
});

/**
 * Signing in and buying a licence (`access: "public"`, docs/plan.md "One way in"): anyone, signed out too, on a private portal too, on the
 * portal the request came to (its host, never the input); never an API key, and never from another site's page.
 */
const PUBLIC_PROCEDURES = {
  // Anyone with tuti.so/app/license's link may pay for the licence it names (see license-checkout.db.test.ts).
  "licenseCheckout.start": (caller: Caller) =>
    withEnv({ LICENSE_PRIVATE_KEY: testLicensePrivateKey, BILLING_CONFIG: billingFile(), APP_URL: "https://app.tuti.example" }, () =>
      caller.licenseCheckout.start({ installation: "matrix-installation", projectId: `matrix-${crypto.randomUUID()}`, interval: "month" }),
    ),
  // Asked on the portal (or the app): only the address's owner can use what it sends (see password-reset.db.test.ts).
  "passwordResets.request": (caller: Caller) => caller.passwordResets.request({ email: `e2e-${crypto.randomUUID()}@example.com` }),
  // A dead token, and on a portal's host: back to "Forgot your password?" (passwords are set on the app's host only).
  "passwordResets.complete": (caller: Caller) => caller.passwordResets.complete({ token: "not-a-token", password: "a-new-password", confirm: "a-new-password" }),
  // Anyone may choose the portal's language (its default here), signed in or not: a private portal's sign-in page has the switcher.
  "readerLanguage.choose": (caller: Caller) => caller.readerLanguage.choose({ code: "en" }),
  "signInLinks.send": (caller: Caller) => caller.signInLinks.send({ email: `e2e-${crypto.randomUUID()}@example.com`, next: "/" }),
  // A dead token: back to the sign-in page (the emailed token is the permission; see sign-in-link.db.test.ts).
  "signInLinks.confirm": (caller: Caller) => caller.signInLinks.confirm({ token: "not-a-token", next: "/" }),
  // A visitor token for a guest only where the project takes guests (none here); it's who they'd be, nothing more (see widget.db.test.ts).
  "widgetSession.guest": (caller: Caller) => caller.widgetSession.guest({}),
  // A dead token signs nobody in (see widget.db.test.ts); signing out only clears the caller's own cookie.
  "widgetSession.signIn": (caller: Caller) => caller.widgetSession.signIn({ token: "not-a-jwt" }),
  "widgetSession.signOut": (caller: Caller) => caller.widgetSession.signOut({}),
} satisfies Partial<Record<OperationName, (caller: Caller) => Promise<unknown>>>;

test.each(Object.entries(PUBLIC_PROCEDURES).map(([name, call]) => ({ name, call })))("public procedure $name", async ({ name, call }) => {
  const fixture = await createFixture("domain");
  await prisma.project.update({ where: { id: fixture.projectId }, data: { portalAccess: "PRIVATE" } });
  request.host = `${fixture.slug}.localhost:3100`;
  // Signed out, on a private portal, and signed in as a reader who isn't on it: both go through.
  expect(await procedureOutcome(call(await callerAs(null)))).toBe("ok");
  expect(await procedureOutcome(call(await callerAs(users.outsider)))).toBe("ok");
  // A key signs nobody in, its own project's portal or not.
  expect(await procedureOutcome(call(await callerAs({ apiKeyId: fixture.apiKeyId })))).toBe("FORBIDDEN");
  // Another site's page, cookie or not: refused (it would sign the browser in as someone else).
  const [{ createCaller }, { requestContext }] = await Promise.all([import("@/server/trpc/server"), import("@/server/trpc/context")]);
  const elsewhere = createCaller(await requestContext(new Headers({ host: request.host, "sec-fetch-site": "cross-site", origin: "https://elsewhere.example" })));
  expect(await procedureOutcome(call(elsewhere as unknown as Caller))).toBe("FORBIDDEN");
  // Off a portal (the app's own host), there's no portal to email a link for (a link opened there goes back to sign in).
  request.host = "";
  if (name === "signInLinks.send") {
    expect(await procedureOutcome(call(await callerAs(null)))).toBe("NOT_FOUND");
  }
});

/**
 * What a portal shows anyone on its address (`access: "portal"`): the portal's, from its host (never an input), to anyone,
 * signed in or not, never a key, never off a portal. On a private portal someone who may not read it gets only what its
 * sign-in page shows (`nonReader`: nothing that tells its contents).
 */
const PORTAL_PROCEDURES = {
  // Every page's frame: the portal's name, address and look, its languages and who's signed in; never its boards or whether
  // an announcement is new, never what only a reader's pages use, and the team's HTML only on the team's own origin (a
  // Tuti address here, so none).
  "portal.frame": {
    call: (caller: Caller) => caller.portal.frame({}),
    nonReader: (shown: unknown) => {
      const { brand, ...rest } = shown as { brand: Record<string, unknown> };
      expect(rest).toMatchObject({ readable: false, boards: [], newChangelog: false, ownOrigin: null, onSite: false });
      expect({ contentActions: brand.contentActions, customHtml: brand.customHtml, docsHome: brand.docsHome, sidebarLinks: brand.sidebarLinks }).toEqual({
        contentActions: { menu: false, copyMarkdown: false, chatGpt: false, claude: false, updatedDate: false },
        customHtml: "",
        docsHome: { title: "", subtitle: "", popular: false },
        sidebarLinks: [],
      });
    },
  },
  // The Account page: the signed-in person's own (signed out, no one's), never which boards there are.
  "account.portal": {
    call: (caller: Caller) => caller.account.portal({}),
    nonReader: (shown: unknown) => {
      expect(Object.keys(shown as object).sort()).toEqual(["boards", "changelog", "feedback", "name", "posts", "preferences", "sso", "user", "votes", "whyNot"]);
      expect(shown).toMatchObject({ posts: [], votes: [], boards: false, feedback: false });
    },
  },
  // Its name, address, live languages and the look its sign-in page's search listing and link card show (the colours, fonts, logo,
  // theme and "Powered by"); never the page it opens on (it names a board), the project's own name, or Docs' home (a reader's).
  "portal.shell": {
    call: (caller: Caller) => caller.portal.shell({}),
    nonReader: (shown: unknown) => {
      const { brand, ...rest } = shown as { brand: Record<string, unknown> };
      expect(rest).toEqual({ name: expect.any(String), projectName: null, address: expect.any(String), languages: { default: "en", live: [] }, home: null });
      expect(Object.keys(brand).sort()).toEqual(["color", "colorScheme", "docsHome", "fonts", "logo", "logoDark", "logoText", "poweredBy", "seo", "seoImage"]);
      expect(brand.docsHome).toBeNull();
    },
  },
  // Its sign-in page: the project's name, that it's private, no single sign-on here; for someone signed in it refuses, their
  // own address. Never the sign-on's secret.
  "portal.signIn": {
    call: (caller: Caller) => caller.portal.signIn({}),
    nonReader: (shown: unknown) => {
      expect(shown).toEqual({
        name: expect.any(String),
        private: true,
        sso: null,
        keepPage: false,
        refused: (shown as { signedIn: boolean }).signedIn ? expect.stringMatching(/@/) : null,
        unverified: false,
        signedIn: expect.any(Boolean),
      });
    },
  },
} satisfies Partial<Record<OperationName, { call: (caller: Caller) => Promise<unknown>; nonReader: (shown: unknown) => void }>>;

test.each(Object.entries(PORTAL_PROCEDURES).map(([name, rule]) => ({ name, rule })))("portal procedure $name", async ({ rule }) => {
  const fixture = await createFixture("domain");
  // Its team's HTML and a docs home to keep from them.
  await prisma.project.update({ where: { id: fixture.projectId }, data: { portalAccess: "PRIVATE", customHtml: "<script>team()</script>", docsTitle: "Acme's docs" } });
  request.host = `${fixture.slug}.localhost:3100`;
  // Signed out, and signed in as someone who isn't a reader: what the private portal's sign-in page shows, and only that.
  rule.nonReader(await rule.call(await callerAs(null)));
  rule.nonReader(await rule.call(await callerAs(users.outsider)));
  // Never a key, its own project's portal or not.
  expect(await procedureOutcome(rule.call(await callerAs({ apiKeyId: fixture.apiKeyId })))).toBe("FORBIDDEN");
  // Another portal's address: that portal's, never this one's (the portal is never an input).
  request.host = `${otherProject.slug}.localhost:3100`;
  expect(await rule.call(await callerAs(null))).toMatchObject({ name: otherProject.name });
  // A portal's address with no project, or a host Tuti doesn't serve: none. The app's own host: refused.
  request.host = "no-such-portal.localhost:3100";
  expect(await procedureOutcome(rule.call(await callerAs(null)))).toBe("NOT_FOUND");
  request.host = "";
  expect(await procedureOutcome(rule.call(await callerAs(null)))).toBe("NOT_FOUND");
  request.host = "tuti.localhost:3100";
  expect(await procedureOutcome(rule.call(await callerAs(null)))).toBe("FORBIDDEN");
  request.host = "";
});

test("the portal's shell names the page it opens on to whoever may read the portal: anyone on a public one, its readers on a private one", async () => {
  const fixture = await createFixture("domain");
  request.host = `${fixture.slug}.localhost:3100`;
  expect(await (await callerAs(null)).portal.shell({})).toMatchObject({ home: expect.stringMatching(/^\//) });
  // Private: a reader signed in on it (its session, as mayRead reads the request's) gets it; someone who isn't, none.
  await prisma.project.update({ where: { id: fixture.projectId }, data: { portalAccess: "PRIVATE" } });
  const reader = await signUp("Reader");
  await prisma.user.update({ where: { id: reader.id }, data: { emailVerified: true } });
  await prisma.portalReader.create({ data: { projectId: fixture.projectId, email: reader.email } });
  await onPortal(reader, { id: fixture.projectId, slug: fixture.slug });
  actAs(reader);
  expect(await (await callerAs(reader)).portal.shell({})).toMatchObject({ home: expect.stringMatching(/^\//) });
  await prisma.portalReader.deleteMany({ where: { projectId: fixture.projectId, email: reader.email } });
  expect(await (await callerAs(reader)).portal.shell({})).toMatchObject({ home: null });
});
