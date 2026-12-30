import { randomUUID } from "node:crypto";

import { fileKey, originalKey } from "@tuti/content";
import { prisma } from "@tuti/db";
import { billingFile, type BrowserUseFake, configFile, type DnsFake, FAKE_FEATUREBASE_KEY, type FeaturebaseFake, startBrowserUseFake, startFeaturebaseFake, type GithubFake, type ModelFake, type S3Fake, type SiteFake, startDnsFake, startGithubFake, startModelFake, startS3Fake, startSiteFake, startStripeFake, startWebhookReceiver, type StripeFake, type WebhookReceiver } from "@tuti/testkit";
import { type ApiDoc, readSpec, settle } from "@tuti/shared/api-reference";
import { type SesFake, startSesFake } from "@tuti/testkit/ses";
import { hashInvitationToken, importsSettled, knowledgeReadsSettled, languageTranslationsDone, releasePlanLicense, translationSource } from "@tuti/jobs";
import { exportsSettled } from "./exports";
import { contentHash } from "@tuti/shared";
import { afterAll, afterEach, beforeAll, expect, onTestFinished, test, vi } from "vitest";

import { DELETE, GET, PATCH, POST } from "@/app/api/v1/[...path]/route";
import { createApiKey } from "@/test/developers";
import { claimToken } from "@/server/appsumo";
import { testLicensePrivateKey } from "@/test/license";
import { upsertProjectUser } from "@/server/project-users";
import { requestContext } from "@/server/trpc/context";
import { createCaller } from "@/server/trpc/server";
import { actAs, callerAs, createProject, inGroupNamed, signUp, type TestUser } from "@/test/helpers";
import { request } from "@/test/next-headers";

import { allOperations, type OperationName, operations, type PublicOperation } from "./index";
import { errorStatuses } from "./openapi";

/**
 * Every operation on the API surface (REST; MCP serves the same operations with
 * the same key check, see app/api/mcp/mcp.db.test.ts): a read-only key may run reads
 * and is refused writes without changing anything; a read and write key may run
 * everything; another project's key never reaches this project's data. In the
 * app, operations run through server actions, which the authorization matrix
 * (server/authorization.db.test.ts) covers. The type lists every operation, so a
 * new one doesn't compile until it's added here.
 */

type Fixture = Awaited<ReturnType<typeof createFixture>>;
/** An API reference's spec, with one operation (key "GET /matrix"). */
const MATRIX_SPEC = JSON.stringify({ openapi: "3.1.0", info: { title: "Matrix API", version: "1" }, paths: { "/matrix": { get: { summary: "List matrix" } } } });
/** A valid call: path values and the rest of the input. */
const cases: Record<OperationName, (f: Fixture) => Record<string, unknown>> = {
  "account.claimLicense": (f) => ({ claim: f.planLicenseClaim }),
  "account.get": () => ({}),
  "account.licenses": () => ({}),
  // The account's own: the owner's projects (no project of its own; the `project` the matrix sends is ignored).
  "account.portal": () => ({}),
  "account.projects": () => ({}),
  "account.setAutopilotEmails": () => ({ choice: "DIGEST", timeZone: "Europe/Berlin" }),
  "account.setAvatar": () => ({ media: null }),
  "account.shell": () => ({}),
  "account.unassignLicense": (f) => ({ licenseId: f.planLicenseId }),
  "aiFirst.get": () => ({}),
  // Each changed from the fixture's, so a refused write would show.
  "aiFirst.update": () => ({ widget: false, email: true, name: "Ada", closeAfterDays: 7 }),
  // Like usage.get: admins only in the app (the AI level, on Tuti AI › General).
  "aiModels.get": () => ({}),
  "aiModels.setting": () => ({}),
  "aiModels.update": () => ({ answers: "acme/tiny", changelog: "" }),
  "apiKeys.create": () => ({ name: "Zapier", scope: "READ" }),
  "apiKeys.revoke": (f) => ({ id: f.apiKeyId }),
  "apiReferences.create": () => ({ name: "Public API", spec: MATRIX_SPEC }),
  "apiReferences.delete": () => ({ slug: "matrix-reference" }),
  "apiReferences.get": () => ({ slug: "matrix-reference", spec: true }),
  "apiReferences.list": () => ({}),
  // Internal (tRPC only): through the caller, below. The spec the URL reference is read from.
  "apiReferences.preview": () => ({ url: `${site.origin}/matrix-openapi.json` }),
  "apiReferences.replace": () => ({ slug: "matrix-reference", spec: MATRIX_SPEC.replace("List matrix", "List them") }),
  "apiReferences.sync": () => ({ slug: "matrix-url-reference" }),
  // Try it on the help center: the fixture's published reference, its one operation.
  "apiReferences.tryTarget": () => ({ reference: "matrix-reference", operation: "list-matrix" }),
  "apiReferences.update": () => ({ slug: "matrix-reference", name: "Renamed by the matrix", hide: ["GET /matrix"] }),
  // Tuti's own widget in the team app: none to give with no ownPortal.widgetProject.
  "appWidget.token": () => ({}),
  "articles.create": () => ({ title: "From the matrix", body: "Read me", collection: "basics" }),
  "articles.delete": () => ({ slug: "matrix-article" }),
  "articles.discardChanges": () => ({ slug: "matrix-article" }),
  "articles.feedback": () => ({ slug: "matrix-article", helpful: false, comment: "From the matrix", author: { id: "matrix-reader" } }),
  "articles.get": () => ({ slug: "matrix-article" }),
  "articles.getTranslation": () => ({ slug: "matrix-article", language: "de" }),
  // Turned off (as the fixture's German is, or becomes): from the read's `version`, as articles.getTranslation gives it.
  "articles.keepTranslationUpToDate": (f) => ({ slug: "matrix-article", language: "de", keepUpToDate: false, version: f.translationVersion }),
  "articles.languageSlug": () => ({ slug: "matrix-article", language: "de", newSlug: "matrix-seite" }),
  "articles.list": () => ({}),
  "articles.publish": (f) => ({ slug: "matrix-draft", revision: f.revisionId }),
  "articles.publishChanges": () => ({ slug: "matrix-article" }),
  "articles.publishTranslation": () => ({ slug: "matrix-article", language: "de" }),
  "articles.reorder": () => ({ slug: "matrix-draft", collection: "basics", position: 0 }),
  "articles.restore": (f) => ({ slug: "matrix-draft", revision: f.revisionId }),
  "articles.restoreTakesOut": (f) => ({ slug: "matrix-draft", revision: f.revisionId }),
  "articles.revisions": () => ({ slug: "matrix-article" }),
  "articles.saveTranslation": (f) => ({ slug: "matrix-article", language: "de", version: f.translationVersion, content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Von der Matrix." }] }] } }),
  // Internal (tRPC only): the version editor's Save (and Publish), in one go.
  "articles.saveVersion": (f) => ({ slug: "matrix-article", language: "de", version: f.translationVersion, title: "Matrix-Artikel", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Von der Matrix." }] }] }, publish: false, take: [] }),
  "articles.screenshotsStatus": () => ({ slug: "matrix-screenshots" }),
  "articles.search": () => ({ q: "matrix" }),
  // Internal (tRPC only): the Verify panel's ask while a run goes.
  "articles.settleVerifications": () => ({ slug: "matrix-article" }),
  "articles.takeScreenshots": () => ({ slug: "matrix-screenshots", shots: [{ show: "The dashboard" }] }),
  "articles.unpublish": () => ({ slug: "matrix-article" }),
  "articles.update": () => ({ slug: "matrix-draft", title: "Renamed by the matrix", collection: null }),
  // Its one section (the text before any heading), translated again in the background (see the write's case below).
  "articles.updateTranslation": () => ({ slug: "matrix-article", language: "de", sections: ["\u001f0"] }),
  "articles.verifications": () => ({ slug: "matrix-article" }),
  // With AI on (see below) and a repository: GitHub isn't set up here, so the run stops there, unread.
  "articles.verify": () => ({ slug: "matrix-article" }),
  // People only: every key is refused (below).
  "articles.verifyAll": () => ({}),
  // Internal (tRPC only): the editor's newest version, after a refused save.
  "articles.version": () => ({ slug: "matrix-draft" }),
  "askAi.rewrite": () => ({ kind: "article", text: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "We shipped it today." }] }] }, instruction: "Shorter" }),
  "assistant.get": () => ({}),
  // Like widget.update: admins only in the app (see the authorization matrix).
  "assistant.update": () => ({ tone: "Plain", length: "short", instructions: "Say hi", offLimits: ["refund"] }),
  "autopilot.activity": (f) => ({ id: f.codeChangeId }),
  "autopilot.list": () => ({}),
  "autopilot.notices": () => ({}),
  "autopilot.record": () => ({}),
  "autopilot.reviewPath": (f) => ({ change: f.codeChangeId, update: f.linkActionId }),
  "autopilot.target": (f) => ({ type: "feedback", id: f.postId }),
  "autopilot.update": () => ({ switches: { complete: true }, limits: { minSure: 90, maxReach: 30, maxViews: 400, holdHours: 12 } }),
  "boards.create": () => ({ name: "Matrix board", slug: `matrix-${randomUUID().slice(0, 8)}` }),
  "boards.delete": (f) => ({ board: f.emptyBoardId }),
  "boards.getTranslations": () => ({ slug: "feature-requests" }),
  "boards.list": () => ({}),
  // Internal (tRPC only): through the caller, below.
  "boards.page": () => ({}),
  "boards.setOff": (f) => ({ board: f.emptyBoardId, off: true }),
  "boards.update": (f) => ({ board: f.boardId, name: "Feature requests", slug: "feature-requests", description: "Renamed by the matrix" }),
  "boards.updateTranslation": () => ({ slug: "feature-requests", language: "de", keepUpToDate: false, name: "Funktionswünsche" }),
  "branding.get": () => ({}),
  // Like widget.update: admins only in the app (see the authorization matrix).
  "branding.update": () => ({ color: "#5b21b6", headerLinks: [{ label: "Docs", url: "https://docs.example.com" }], poweredBy: true }),
  // The editor's Add changes…: the missing pull requests and what adding one costs.
  "changelog.addChanges": () => ({}),
  // The editor's Add changes…'s Add, in batches.
  "changelog.addPicked": () => ({ pullRequests: [{ repo: "acme/matrix", number: 5 }] }),
  "changelog.addPullRequests": () => ({ pullRequests: [{ repo: "acme/matrix", number: 5 }] }),
  "changelog.composeCover": () => ({ number: 1 }),
  "changelog.cover": () => ({ number: 1, design: "title" }),
  "changelog.create": () => ({ title: "From the matrix", body: "Shipped", tags: ["new"], posts: [1] }),
  "changelog.delete": () => ({ number: 1 }),
  "changelog.draft": () => ({ number: 2 }),
  "changelog.editSection": () => ({ number: 1, append: true, markdown: "Added by the matrix." }),
  // The entry editor's page: everything it shows, in German (the fixture's language).
  "changelog.editor": () => ({ number: 1, language: "de" }),
  // The editor's Link post…, for the posts a draft completes.
  "changelog.findPosts": () => ({ q: "matrix" }),
  "changelog.get": () => ({ number: 1 }),
  // The published entry's German (Manual in the fixture): read it, then turn Keep up to date off (a write that needs no `version`).
  "changelog.getTranslation": () => ({ number: 1, language: "de" }),
  "changelog.list": () => ({}),
  "changelog.missingChanges": () => ({}),
  "changelog.myReactions": () => ({ number: 1 }),
  // A new entry's editor: what it offers before anything is saved.
  "changelog.newEntry": () => ({}),
  "changelog.portalByEmail": () => ({}),
  // The portal's changelog pages: an entry's, the list's first page and its menu.
  "changelog.portalEntry": () => ({ number: 1 }),
  "changelog.portalList": () => ({ page: 1 }),
  "changelog.portalMenu": () => ({}),
  "changelog.publish": () => ({ number: 1 }),
  // The editor's Publish, with the cover picked in its dialog composed first.
  "changelog.publishWithCover": () => ({ number: 1, cover: "title" }),
  "changelog.react": () => ({ number: 1, reaction: "tada", reacted: true }),
  "changelog.removePullRequest": () => ({ number: 2, url: "https://github.com/acme/matrix/pull/4" }),
  "changelog.saveTranslation": (f) => ({ number: 1, language: "de", keepUpToDate: false, version: f.changelogVersion }),
  // The editors' polls while screenshots are taken, and the covers to pick from.
  "changelog.screenshotsStatus": () => ({ number: 3 }),
  "changelog.seen": () => ({ at: "2026-10-20T09:00:00Z", author: { id: "matrix-reader" } }),
  // The editor's Send test email, to the caller's own address (the SMTP fake).
  "changelog.sendTest": () => ({ number: 1 }),
  "changelog.takeScreenshots": () => ({ number: 3, shots: [{ show: "The dashboard" }] }),
  // The team's Changelog list, searched.
  "changelog.team": () => ({ q: "matrix" }),
  "changelog.unpublish": () => ({ number: 1 }),
  "changelog.update": () => ({ number: 1, title: "Renamed by the matrix" }),
  "changelogComments.create": () => ({ number: 1, body: "From the matrix" }),
  "changelogComments.delete": (f) => ({ number: 1, id: f.entryCommentId }),
  "changelogComments.list": () => ({ number: 1 }),
  "changelogComments.mine": () => ({ number: 1 }),
  // The key's creator wrote it.
  "changelogComments.update": (f) => ({ number: 1, id: f.entryCommentId, body: "Edited by the matrix" }),
  "changelogStyle.cover": () => ({ design: "title" }),
  "changelogStyle.get": () => ({}),
  "changelogStyle.settings": () => ({}),
  "changelogStyle.update": () => ({ tone: "Friendly", examples: [1] }),
  "changelogSubscribers.add": () => ({ emails: ["e2e-matrix-subscriber@example.com"] }),
  "changelogSubscribers.list": () => ({}),
  "changelogSubscribers.remove": () => ({ emails: ["e2e-matrix-subscriber@example.com"] }),
  "changelogSubscribers.request": () => ({ email: "e2e-matrix-request@example.com" }),
  "codeChangeActions.apply": (f) => ({ id: f.linkActionId }),
  "codeChangeActions.applyMany": (f) => ({ actions: [{ id: f.linkActionId }] }),
  "codeChangeActions.dismiss": (f) => ({ id: f.dismissActionId, reason: "Not this one" }),
  "codeChangeActions.publishNow": (f) => ({ id: f.scheduledActionId }),
  "codeChangeActions.publishSeveralNow": (f) => ({ ids: [f.scheduledActionId] }),
  "codeChangeActions.stop": (f) => ({ id: f.stoppableActionId }),
  "codeChangeActions.stopSeveral": (f) => ({ ids: [f.stoppableActionId] }),
  "codeChangeActions.undo": (f) => ({ id: f.appliedActionId }),
  // With AI on (see below); its repository isn't the project's, so it stops there, unread.
  "codeChanges.analyse": (f) => ({ id: f.codeChangeId }),
  "codeChanges.button": (f) => ({ id: f.codeChangeId, actions: [f.linkActionId] }),
  "codeChanges.get": (f) => ({ id: f.codeChangeId }),
  "codeChanges.list": () => ({}),
  // With AI on and nothing paused, it resumes none.
  "codeChanges.resume": () => ({}),
  "codeChanges.target": (f) => ({ type: "feedback", id: f.postId }),
  "codeChanges.targets": () => ({}),
  // Owners only in the app; a key works while whoever created it owns the project (see code-changes-tuning.db.test.ts).
  "codeChangesTuning.get": () => ({}),
  "codeChangesTuning.update": () => ({ "decide.rounds": 6 }),
  "collections.create": () => ({ name: "Billing" }),
  "collections.delete": () => ({ slug: "basics" }),
  // German, which the fixture adds: the team's own (keeping it up to date would queue the labels job).
  "collections.getTranslations": () => ({ slug: "guides" }),
  "collections.list": () => ({}),
  "collections.reorder": () => ({ slug: "guides", parent: "basics", position: 0 }),
  "collections.update": () => ({ slug: "basics", name: "The basics", parent: "guides" }),
  "collections.updateTranslation": () => ({ slug: "guides", language: "de", keepUpToDate: false, name: "Anleitungen" }),
  // The app's command menu (⌘K), searching for what the fixture names.
  "commandMenu.search": () => ({ q: "matrix" }),
  "comments.approve": (f) => ({ number: 1, id: f.heldCommentId }),
  "comments.create": () => ({ number: 1, body: "From the matrix" }),
  "comments.like": (f) => ({ number: 1, id: f.commentId, liked: true }),
  "comments.list": () => ({ number: 1 }),
  "comments.reject": (f) => ({ number: 1, id: f.heldCommentId }),
  "companies.get": (f) => ({ company: f.companyId }),
  "companies.list": () => ({}),
  "companies.page": () => ({ name: "acme" }),
  "companies.setMembers": (f) => ({ company: f.companyId, users: ["matrix-user"] }),
  "companies.upsert": () => ({ externalId: "acme", name: "Acme", domain: "acme.com", properties: { plan: "enterprise" } }),
  "conversations.activity": () => ({ number: 1 }),
  "conversations.articles": () => ({ number: 1, q: "matrix" }),
  "conversations.assignees": () => ({}),
  "conversations.create": () => ({ email: "e2e-matrix-asker@example.com", body: "From the matrix" }),
  "conversations.get": () => ({ number: 1 }),
  "conversations.linkPost": () => ({ number: 1, post: 1 }),
  "conversations.list": () => ({ status: "open", q: "matrix" }),
  "conversations.markRead": () => ({ number: 1, seen: new Date().toISOString() }),
  "conversations.person": () => ({ number: 1 }),
  "conversations.reply": () => ({ number: 1, body: "From the matrix", requestId: `matrix-${randomUUID()}` }),
  // No message's translation failed in the fixture: nothing is queued.
  "conversations.retryTranslation": () => ({ number: 1 }),
  // Nothing in the fixture's docs is close to what was asked: no draft, and the model isn't asked.
  "conversations.suggestReply": () => ({ number: 1 }),
  "conversations.summarize": () => ({ number: 1 }),
  // Translation is off in the fixture: not_translated, and the model isn't asked.
  "conversations.translateReply": () => ({ number: 1, body: "From the matrix" }),
  "conversations.unlinkPost": () => ({ number: 1, post: 1 }),
  "conversations.update": () => ({ number: 1, status: "closed" }),
  // People only: every key is refused (below).
  "conversations.upload": () => ({ filename: "matrix.pdf", contentType: "application/pdf", size: 1000 }),
  "conversations.views": () => ({}),
  // Like usage.get: admins only in the app (Settings → Billing).
  "credits.get": () => ({}),
  // Like credits.get: admins only in the app (Buy credits); a Stripe Checkout page from the local fake.
  "credits.topUp": () => ({ dollars: 10 }),
  "customize.preview": () => ({ path: "/" }),
  // People only too, and a device only from the app's session (devices.db.test.ts).
  "devices.register": () => ({ deviceId: "matrix-phone", token: "ExponentPushToken[matrix]", platform: "ios" }),
  "devices.remove": () => ({ deviceId: "matrix-phone" }),
  // Internal (tRPC only): the article editor, with its Verify panel and History.
  "docs.article": () => ({ slug: "matrix-article", verify: true, history: true }),
  "docs.articleVersion": () => ({ slug: "matrix-article", language: "de" }),
  "docs.ask": () => ({ q: "How do I invite my team?" }),
  "docs.brokenLinks": () => ({}),
  "docs.checkLinks": () => ({}),
  // Internal (tRPC only): the Docs pages' reads.
  "docs.collection": () => ({ slug: "basics" }),
  "docs.collectionSettings": () => ({ slug: "basics" }),
  "docs.dismissGap": () => ({ question: "How do I invite?" }),
  // A question the read and write key asked (another key's question is refused: see docs-escalate.db.test.ts).
  "docs.escalate": (f) => ({ questionId: f.questionId, email: `e2e-${crypto.randomUUID()}@example.com`, note: "From the matrix" }),
  "docs.home": () => ({}),
  "docs.insights": () => ({}),
  "docs.newArticle": () => ({}),
  "docs.portalOperation": () => ({ reference: "matrix-reference", operation: "list-matrix" }),
  "docs.portalPage": () => ({ slug: null }),
  "docs.portalSearch": () => ({ q: "invite" }),
  "docs.tab": () => ({ slug: "docs" }),
  "docs.tree": () => ({}),
  "docsHome.getTranslations": () => ({}),
  "docsHome.updateTranslation": () => ({ language: "de", keepUpToDate: false, title: "Hilfe" }),
  "domain.get": () => ({}),
  "domain.remove": () => ({}),
  // Like portal.update: admins only in the app.
  "domain.set": () => ({ hostname: "help.example.org" }),
  "domain.verify": () => ({}),
  "duplicates.dismiss": (f) => ({ id: f.suggestionId }),
  "duplicates.list": () => ({}),
  "emailPreferences.update": () => ({ followedPosts: false, author: { id: "matrix-reader" } }),
  // Internal (tRPC only): the export built inline after it answers (waited for below), emailed to the owner; the fixture's ready one, downloaded.
  "exports.download": (f) => ({ id: f.exportId }),
  "exports.get": () => ({}),
  "exports.start": () => ({}),
  // Internal (tRPC only): through the caller, below. Every filter set.
  "feedback.list": () => ({ status: "OPEN", board: "feature-requests", group: "beta", q: "matrix", sort: "trending", page: 2 }),
  // Internal (tRPC only): through the caller, below.
  "feedback.menu": () => ({}),
  // The portal's Feedback: a board's page (searched, Mine), and the boards' overview searched.
  "feedback.portalBoard": () => ({ board: "feature-requests", q: "matrix", sort: "mine", page: 2 }),
  "feedback.portalOverview": () => ({ q: "matrix" }),
  "feedback.portalPost": () => ({ number: 1 }),
  // Off with comments held: changed, never to what this release refuses (guests on, everyone held).
  "feedback.settings": () => ({ moderation: "off", holdComments: true }),
  "github.disconnect": () => ({}),
  "github.refreshRepositories": () => ({}),
  // Removing the fixture's repository (adding needs it listed by GitHub: app/api/github/github.db.test.ts).
  "github.setRepository": () => ({ repoId: 77_001, included: false }),
  // Connecting GitHub (the /api/github routes): a state that isn't ours finishes nothing ("expired").
  "githubConnect.finish": () => ({ state: "not-a-state" }),
  "githubConnect.get": () => ({}),
  "githubRepositories.list": () => ({}),
  "glossary.get": () => ({}),
  "glossary.update": () => ({ terms: [{ term: "Acme", keep: true }, { term: "Board", translations: { de: "Tafel" } }] }),
  // Like portal.update: admins only in the app.
  "groups.create": () => ({ name: "Enterprise", conditions: [{ property: "plan", op: "is_any_of", value: ["enterprise", "custom"] }] }),
  "groups.delete": () => ({ group: "beta" }),
  "groups.list": () => ({}),
  "groups.preview": () => ({ conditions: [{ property: "plan", op: "is", value: "pro" }] }),
  "groups.update": () => ({ group: "beta", name: "Beta testers", conditions: [{ property: "beta", op: "is", value: "true" }] }),
  "groups.values": () => ({ property: "plan" }),
  "home.page": () => ({}),
  "images.generate": () => ({ prompt: "A lighthouse", width: 320, height: 200 }),
  // The decision model maps it (scripted below).
  "imports.csvMapping": (f) => ({ mediaId: f.csvId, kind: "people" }),
  "imports.get": () => ({}),
  // People only: every key is refused (below).
  // Against the Featurebase fake (its pages come across in the background, waited for below).
  "imports.start": () => ({ source: "featurebase", key: FAKE_FEATUREBASE_KEY, parts: ["contacts"] }),
  // Internal (tRPC only): through the caller, below.
  "inbox.conversation": () => ({ number: 1, view: "closed", q: "matrix" }),
  "inbox.findPosts": () => ({ q: "matrix" }),
  "inbox.language": () => ({ number: 1 }),
  // Internal (the app's only, through tRPC): run through the caller as a teammate, below.
  "inbox.list": () => ({ q: "matrix", overview: true }),
  "inbox.newConversationEmails": () => ({ on: false }),
  "invitations.accept": (f) => ({ token: f.joinToken }),
  "invitations.acceptMine": (f) => ({ id: f.ownersInvitationId }),
  "invitations.create": () => ({ email: `e2e-${crypto.randomUUID()}@example.com`, role: "MEMBER" }),
  "invitations.decline": (f) => ({ id: f.ownersInvitationId }),
  "invitations.mine": () => ({}),
  "invitations.revoke": (f) => ({ id: f.pendingInvitationId }),
  "invitations.send": (f) => ({ id: f.unsentInvitationId }),
  "invitations.sendAll": () => ({}),
  // Read in the background against the local site (which has no such page) or without media storage, failing; waited for (below).
  "knowledge.addFile": (f) => ({ mediaId: f.knowledgeFileId }),
  "knowledge.addWebsite": () => ({ url: `${site.origin}/matrix-added` }),
  "knowledge.list": () => ({}),
  "knowledge.readAgain": (f) => ({ id: f.knowledgeSourceId }),
  "knowledge.remove": (f) => ({ id: f.knowledgeSourceId }),
  "languages.add": () => ({ code: "fr" }),
  "languages.change": () => ({ code: "de", instructions: "Use du." }),
  "languages.cost": () => ({ code: "de", action: "retranslate" }),
  "languages.get": () => ({}),
  "languages.remove": () => ({ code: "de" }),
  // German, which the fixture adds (Manual for new pages, so nothing is asked of the model).
  "languages.retranslate": () => ({ code: "de", waiting: true }),
  "languages.update": () => ({ languages: [{ code: "de", instructions: "Use du." }] }),
  // Like branding.update: admins only in the app (Check now, Customize → Branding → Powered by tuti).
  "license.check": () => ({}),
  "licenseCheckout.start": () => ({ installation: "matrix-installation", projectId: `matrix-${randomUUID()}`, interval: "month" as const }),
  "links.remove": (f) => ({ number: 1, id: f.linkId }),
  "live.inbox": () => ({}),
  // The widget's Messages stream: Messages on (below), as the owner signed in on the portal's own site.
  "live.widget": () => ({}),
  // A key reads its creator's.
  "navigation.getTranslations": () => ({}),
  "navigation.updateTranslation": () => ({ language: "de", keepUpToDate: false, texts: { Docs: "Doku" } }),
  "notifications.get": () => ({}),
  "notifications.update": () => ({ showMessageText: false }),
  "officeHours.get": () => ({}),
  "officeHours.update": () => ({ hours: { timeZone: "Europe/Berlin", days: { mon: [{ start: "09:00", end: "17:00" }] } } }),
  // A dead token: back to "Forgot your password?".
  "passwordResets.complete": () => ({ token: "not-a-token", password: "a-new-password", confirm: "a-new-password" }),
  "passwordResets.request": () => ({ email: "e2e-matrix-reset@example.com" }),
  // Off on the free plan: nothing to remove (adding it is in plans.db.test.ts).
  "plan.badge": () => ({ on: false }),
  // Like credits.topUp, with plans on for it only; plan.manage opens Stripe's portal for the project's customer (see beforeAll).
  "plan.get": () => ({}),
  "plan.manage": () => ({}),
  "plan.subscribe": () => ({ plan: "pro", interval: "month" }),
  "planLicenses.assign": (f) => ({ licenseId: f.planLicenseId }),
  "planLicenses.unassign": (f) => ({ licenseId: f.planLicenseId }),
  "portal.access": () => ({}),
  // Like branding.update: admins only in the app. The team's keys keep working on a private portal (portal-access.db.test.ts).
  "portal.frame": () => ({}),
  "portal.get": () => ({}),
  // What the portal shows anyone on its address (its sign-in page's name, branding and languages).
  "portal.shell": () => ({}),
  "portal.signIn": () => ({}),
  "portal.update": () => ({ access: "private", home: "docs" }),
  // What the portal's pages show, as Markdown: the fixture's published article, entry, post (308 to its current path) and reference.
  "portalFiles.article": () => ({ slug: "matrix-article" }),
  "portalFiles.card": () => ({ path: ["roadmap"] }),
  "portalFiles.entry": () => ({ number: "1" }),
  "portalFiles.llms": () => ({}),
  "portalFiles.llmsFull": () => ({}),
  "portalFiles.operation": () => ({ reference: "matrix-reference", operation: "list-matrix" }),
  "portalFiles.post": () => ({ board: "feature-requests", post: "1" }),
  "portalFiles.robots": () => ({}),
  "portalFiles.rss": () => ({}),
  "portalFiles.sitemap": () => ({}),
  "portalHandoff.continue": () => ({ portal: project.slug, state: "a".repeat(43), redirect: "/" }),
  "portalReaders.add": () => ({ emails: ["e2e-matrix-reader@example.com"] }),
  // Like portal.update: admins only in the app.
  "portalReaders.list": () => ({}),
  "portalReaders.remove": () => ({ email: "e2e-reader@example.com" }),
  "posts.approve": () => ({ number: 9 }),
  "posts.create": () => ({ board: "feature-requests", title: "From the matrix" }),
  "posts.get": () => ({ number: 1 }),
  "posts.list": () => ({}),
  "posts.merge": () => ({ number: 2, into: 1 }),
  // Internal (tRPC only): through the caller, below.
  "posts.moveEmails": () => ({ numbers: [1] }),
  // Internal (tRPC only): through the caller, below.
  "posts.pane": () => ({ number: 1 }),
  "posts.pinComment": () => ({ number: 1, comment: null }),
  "posts.reject": () => ({ number: 9 }),
  "posts.setTags": (f) => ({ number: 1, add: [f.tagId] }),
  // Internal (tRPC only): through the caller, below.
  "posts.similar": () => ({ title: "Dark mode please" }),
  "posts.team": () => ({ number: 1 }),
  "posts.update": () => ({ number: 1, status: "planned" }),
  // Internal (tRPC only): its own project, the owner's, typing its name (the next cases need the matrix's).
  "project.delete": () => ({ project: doomed.slug, name: doomed.name }),
  "project.get": () => ({}),
  "project.shell": () => ({}),
  "project.update": () => ({ name: "Renamed by the matrix" }),
  "projects.create": () => ({ name: "Matrix new", slug: `matrix-${crypto.randomUUID().slice(0, 8)}` }),
  "propertyFormats.update": () => ({ formats: { mrr: { label: "MRR", format: "money" } } }),
  // Ask AI as the portal's reader (the owner, signed in): the AI fake answers; their own answered question to rate and pass on.
  "readerDocs.answer": () => ({ slug: "matrix-article", helpful: false, comment: "From the matrix" }),
  "readerDocs.ask": () => ({ q: "How do I invite my team?" }),
  "readerDocs.escalate": (f) => ({ questionId: f.ownersQuestionId, email: "e2e-matrix-asker@example.com", note: "From the matrix" }),
  "readerDocs.logSearch": () => ({ q: "matrix", results: 1 }),
  "readerDocs.rate": (f) => ({ questionId: f.ownersQuestionId, helpful: false }),
  "readerDocs.search": () => ({ q: "matr" }),
  "readerDocs.view": () => ({ slug: "matrix-article" }),
  // The portal's language switcher, to its default.
  "readerLanguage.choose": () => ({ code: "en" }),
  // Like the rest of Customize: admins only in the app.
  "redirects.create": () => ({ from: "/hc/en-us/articles/1", to: "/help" }),
  "redirects.delete": (f) => ({ id: f.redirectId }),
  "redirects.list": () => ({}),
  "redirects.removeImported": () => ({}),
  "reports.get": () => ({}),
  "reports.page": () => ({ report: "docs" }),
  "roadmap.get": () => ({}),
  // The portal's roadmap, one board's.
  "roadmap.portal": () => ({ board: "feature-requests" }),
  // Internal (tRPC only): through the caller, below.
  "roadmap.team": () => ({ board: "feature-requests" }),
  "sampleContent.add": () => ({}),
  "sampleContent.get": () => ({}),
  "sampleContent.remove": () => ({}),
  // Like the rest of Settings: admins only in the app. The agent is Browser Use's fake; the secret never comes back.
  "screenshotSettings.get": () => ({}),
  "screenshotSettings.scan": () => ({}),
  "screenshotSettings.signInDomains": () => ({}),
  "screenshotSettings.test": () => ({}),
  "screenshotSettings.update": () => ({ signIn: "password", username: "e2e-demo@example.com", password: "matrix-password", window: "phone" }),
  "screenshots.get": (f) => ({ id: f.screenshotRunId }),
  "screenshots.take": () => ({ shots: [{ show: "The dashboard" }] }),
  "settings.access": () => ({}),
  "settings.asking": () => ({}),
  "settings.autopilot": () => ({}),
  "settings.autopilotTuning": () => ({}),
  "settings.billing": () => ({}),
  "settings.branding": () => ({}),
  "settings.contentActions": () => ({}),
  "settings.developers": () => ({}),
  "settings.domain": () => ({}),
  "settings.domainConnect": () => ({}),
  "settings.emailDomainConnect": () => ({}),
  "settings.emailReceiver": () => ({}),
  "settings.github": () => ({}),
  "settings.groups": () => ({}),
  "settings.import": () => ({}),
  "settings.inbox": () => ({}),
  "settings.integrations": () => ({}),
  "settings.languages": () => ({}),
  "settings.portal": () => ({}),
  "settings.properties": () => ({}),
  "settings.role": () => ({}),
  "settings.team": () => ({}),
  "settings.widget": () => ({}),
  "settings.workflowGroups": () => ({}),
  // A dead token: back to the sign-in page.
  "signInLinks.confirm": () => ({ token: "not-a-token", next: "/" }),
  "signInLinks.send": () => ({ email: "e2e-matrix-link@example.com", next: "/" }),
  "site.get": () => ({}),
  "site.remove": () => ({}),
  // Like domain.set: admins only in the app.
  "site.set": () => ({ url: `${site.origin}/support` }),
  "site.verify": () => ({}),
  "slack.connect": () => ({}),
  "slack.finish": () => ({ state: "not-a-state" }),
  "slack.remove": () => ({}),
  "slack.status": () => ({}),
  "spam.get": () => ({}),
  "spam.messages": () => ({ folder: "spam" }),
  "spam.try": () => ({ sender: "e2e-matrix-kim@example.com", subject: "Facebook Admin", text: "Your page will be disabled." }),
  "spam.update": () => ({ addRules: [{ field: "subject_or_body", matcher: "contains", value: "facebook admin" }], block: ["spam.example"], allow: ["e2e-matrix-forms@example.com"] }),
  "sso.disable": () => ({}),
  "sso.get": () => ({}),
  "sso.rotate": () => ({}),
  "sso.update": () => ({ signInUrl: "https://app.example.com/login" }),
  "subscriptions.set": () => ({ number: 1, subscribed: true }),
  "support.checkEmailDomain": () => ({}),
  // Like widget.update: admins only in the app (Settings → Inbox › General).
  "support.get": () => ({}),
  "support.removeEmailDomain": () => ({}),
  // With Amazon SES (the fake; see below): the fixture's project sends from matrix.example.com, so another project can't take it.
  "support.setEmailDomain": () => ({ address: "help@matrix.example.com" }),
  // Removing the changelog's sender (the fixture has one): setting one takes a verified domain, which the fixture's isn't.
  "support.setEmailSender": () => ({ kind: "changelog", address: null }),
  "support.testEmailDomain": () => ({}),
  // Off: the fixture has it on (for docs.escalate), so a refused write would show.
  "support.update": () => ({ inbox: false }),
  "tabs.create": () => ({ name: "API" }),
  "tabs.delete": () => ({ slug: "docs" }),
  // German, which the fixture adds: the team's own (keeping it up to date would queue the labels job).
  "tabs.getTranslations": () => ({ slug: "docs" }),
  "tabs.list": () => ({}),
  "tabs.reorder": () => ({ slug: "docs", position: 0 }),
  "tabs.update": () => ({ slug: "docs", name: "Documentation" }),
  "tabs.updateTranslation": () => ({ slug: "docs", language: "de", keepUpToDate: false, name: "Dokumentation" }),
  "tags.create": () => ({ name: `Mobile ${randomUUID().slice(0, 8)}` }),
  "tags.delete": (f) => ({ id: f.tagId }),
  "tags.list": () => ({}),
  "tags.update": (f) => ({ id: f.tagId, name: `Payments ${randomUUID().slice(0, 8)}` }),
  "team.changeRole": (f) => ({ memberId: f.teammateMemberId, role: "ADMIN" }),
  "team.leave": () => ({}),
  "team.list": () => ({}),
  "team.remove": (f) => ({ memberId: f.teammateMemberId }),
  "uploads.create": () => ({ type: "image/png", size: 1000 }),
  "uploads.finish": (f) => ({ mediaId: f.uploadId }),
  "uploads.status": (f) => ({ mediaId: f.uploadId }),
  // Like license.check: admins only in the app (Settings → Usage).
  "usage.get": () => ({ months: 3 }),
  "users.delete": () => ({ user: "matrix-user" }),
  "users.get": () => ({ user: "matrix-user" }),
  "users.list": () => ({}),
  "users.page": () => ({ view: "people" }),
  "users.person": () => ({ id: "matrix-user" }),
  // Like groups.create: admins only in the app.
  "users.sync": () => ({ users: [{ id: "matrix-user", properties: { plan: "pro" } }, { id: "matrix-new", email: "e2e-matrix-user@example.com" }] }),
  // Internal (tRPC only): Docs' home asks it when its read says the Verify all is stuck.
  "verify.resume": () => ({}),
  "votes.set": () => ({ number: 1, voted: true }),
  // The local receiver (private addresses allowed, as in webhooks.db.test.ts): no DNS lookup.
  "webhooks.create": () => ({ url: receiver.url, events: ["post.created"] }),
  "webhooks.delete": (f) => ({ id: f.webhookId }),
  "webhooks.test": (f) => ({ id: f.webhookId }),
  "widget.docs": () => ({}),
  "widget.frame": () => ({}),
  "widget.get": () => ({}),
  "widget.getTranslations": () => ({}),
  "widget.home": () => ({ docs: true }),
  // What's new for the widget's person (/api/widget/seen, by the site's SSO token).
  "widget.seen": () => ({}),
  // Keys act as the team (only owners and admins create them); in the app, widget.update is admins only (see the authorization matrix).
  "widget.update": () => ({ label: "Matrix", color: "#5b21b6", links: [{ label: "Status", url: "https://status.example.com" }] }),
  "widget.updateTranslation": () => ({ language: "de", keepUpToDate: false, texts: { Status: "Status" } }),
  "widget.whatsNew": () => ({}),
  // The widget's Feedback (its caller's own) and Home.
  "widgetIdeas.list": () => ({ mine: true }),
  "widgetIdeas.news": () => ({}),
  // The widget's Messages, as the owner signed in (their own conversation #3; Messages are on).
  "widgetMessages.askPerson": () => ({ number: 3 }),
  // "Add my vote" on the AI's card in #3, for post #1.
  "widgetMessages.confirm": (f) => ({ number: 3, message: f.cardMessageId }),
  "widgetMessages.get": () => ({ number: 3 }),
  "widgetMessages.here": () => ({}),
  "widgetMessages.list": () => ({}),
  "widgetMessages.seen": () => ({ number: 3 }),
  "widgetMessages.send": () => ({ number: 3, text: "From the matrix" }),
  "widgetMessages.start": () => ({ text: "From the matrix" }),
  "widgetMessages.upload": () => ({ filename: "matrix.png", contentType: "image/png", size: 1000 }),
  // Guests off in the fixture: no token.
  "widgetSession.guest": () => ({}),
  // A token that isn't this project's signs nobody in; signing out clears the cookie.
  "widgetSession.signIn": () => ({ token: "not-a-jwt" }),
  "widgetSession.signOut": () => ({}),
  // For a group the fixture has. Owners and admins only in the app (see the authorization matrix).
  "workflows.create": () => ({ name: "Beta first", trigger: "conversation_started", conditions: [{ kind: "in_group", group: "beta" }], actions: [{ kind: "mark_priority" }] }),
  "workflows.delete": (f) => ({ id: f.workflowId }),
  "workflows.get": (f) => ({ id: f.workflowId }),
  "workflows.list": () => ({}),
  "workflows.move": (f) => ({ id: f.workflowId, position: 0 }),
  "workflows.update": (f) => ({ id: f.workflowId, name: "Renamed by the matrix", trigger: "user_replied", enabled: false }),
};

let owner: TestUser;
/** The fixture's waiting upload (createFixture), replaced by each new one. */
let fixtureUpload = "";
/** A member of the team, for Team' changes (team.leave leaves as them: the owner is the only one). */
let teammate: TestUser;
let model: ModelFake;
let dns: DnsFake;
let site: SiteFake;
let stripe: StripeFake;
let ses: SesFake;
let s3: S3Fake;
let github: GithubFake;
let browserUse: BrowserUseFake;
let featurebase: FeaturebaseFake;
let receiver: WebhookReceiver;
let keys: { read: string; write: string; otherWrite: string };
let project: Awaited<ReturnType<typeof createProject>>;
/** A project of the owner's for project.delete to delete. */
let doomed: Awaited<ReturnType<typeof createProject>>;

beforeAll(async () => {
  model = await startModelFake();
  for (const [name, value] of Object.entries(model.env)) {
    vi.stubEnv(name, value);
  }
  dns = await startDnsFake();
  vi.stubEnv("TUTI_CONFIG", configFile({ customDomains: { target: "customers.example.net" } }));
  vi.stubEnv("DNS_LOOKUP_URL", dns.url);
  // Portals under a path of a site: on, and the site is local.
  site = await startSiteFake();
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true");
  // license.check asks the local site, which has no licence server (its own 404): "unreachable".
  vi.stubEnv("LICENSE_SERVER_URL", site.origin);
  // Top-ups pay on Stripe: the local fake (with credits on, only for credits.topUp; see below).
  stripe = await startStripeFake();
  for (const [name, value] of Object.entries(stripe.env)) {
    vi.stubEnv(name, value);
  }
  ses = await startSesFake();
  s3 = await startS3Fake();
  browserUse = await startBrowserUseFake();
  // Another tool to import from (imports.start).
  featurebase = await startFeaturebaseFake();
  // Where the fixture's webhook delivers (webhooks.test).
  receiver = await startWebhookReceiver();
  // GitHub, for the changelog's pull requests: a merged one on the fixture's repository.
  github = await startGithubFake();
  github.pullRequest("acme/matrix", { number: 5, title: "Add a dark theme" });
  // The one entry #2 has, which taking it out reads (what it is, to keep the team's word on).
  github.pullRequest("acme/matrix", { number: 4, title: "Speed up search" });
  owner = await signUp("Olive Owner");
  teammate = await signUp("Tess Teammate");
  actAs(owner);
  project = await createProject(owner);
  doomed = await createProject(owner);
  // A Stripe customer (it had a plan once), for plan.manage.
  await prisma.project.update({ where: { id: project.id }, data: { stripeCustomerId: "cus_matrix" } });
  const other = await createProject(owner);
  keys = {
    read: (await createApiKey(project.slug, "Read", "READ")).key!,
    write: (await createApiKey(project.slug, "Write", "WRITE")).key!,
    otherWrite: (await createApiKey(other.slug, "Other", "WRITE")).key!,
  };
});

afterAll(() => Promise.all([model.close(), dns.close(), site.close(), stripe.close(), ses.close(), s3.close(), github.close(), browserUse.close(), featurebase.close(), receiver.close()]));
// Refused calls never reach the model; the allowed one uses its reply.
afterEach(() => model.done());

/** Fresh posts #1 and #2 (with a link on #1) for each case; numbers restart per fixture. */
async function createFixture(own: "domain" | "site" = "domain") {
  // The project sends from its own domain (support.checkEmailDomain checks it; support.removeEmailDomain removes it).
  await prisma.emailDomain.upsert({
    where: { projectId: project.id },
    create: { projectId: project.id, domain: "matrix.example.com", address: "support@matrix.example.com", dkimTokens: ["matrixtoken1"] },
    update: {},
  });
  ses.identities.set("matrix.example.com", { tags: { "tuti-project": project.id }, tokens: ["matrixtoken1"], configurationSet: "tuti-test", verified: true });
  // The changelog's sender (support.setEmailSender removes it), so a refused call that touched it would show.
  await prisma.projectEmailSender.upsert({
    where: { projectId_kind: { projectId: project.id, kind: "CHANGELOG" } },
    create: { projectId: project.id, kind: "CHANGELOG", address: "news@matrix.example.com" },
    update: {},
  });
  await prisma.post.deleteMany({ where: { projectId: project.id } });
  // German only (Manual: publishing asks no model), whatever languages.add or languages.remove left.
  await prisma.projectLanguage.deleteMany({ where: { projectId: project.id, code: { not: "de" } } });
  await prisma.projectLanguage.upsert({ where: { projectId_code: { projectId: project.id, code: "de" } }, create: { projectId: project.id, code: "de", automatic: false }, update: {} });
  await prisma.changelogEntry.deleteMany({ where: { projectId: project.id } });
  // Who's asking on `seats`, so companies.list has a total to return.
  await prisma.project.update({ where: { id: project.id }, data: { postCount: 2, changelogCount: 3, askingProperty: "seats" } });
  // A published entry #1, so reads find it (and unpublish has something to do), a draft #2 to draft with AI, and a
  // draft #3 with a line asking for a screenshot.
  await prisma.changelogEntry.createMany({
    data: [
      { projectId: project.id, number: 1, title: "Matrix entry", publishedAt: new Date() },
      { projectId: project.id, number: 2, title: "Matrix draft", body: "Shipped" },
      { projectId: project.id, number: 3, title: "Matrix screenshots", body: "[Screenshot: The dashboard]" },
    ],
  });
  // A merged pull request in the draft, to take out.
  await prisma.changelogEntryPullRequest.create({
    data: { entry: { connect: { projectId_number: { projectId: project.id, number: 2 } } }, url: "https://github.com/acme/matrix/pull/4", repo: "acme/matrix", number: 4, title: "Speed up search" },
  });
  // A comment on #1 by the keys' creator, to edit and delete.
  const entryComment = await prisma.changelogComment.create({
    data: {
      entry: { connect: { projectId_number: { projectId: project.id, number: 1 } } },
      author: { connect: { id: owner.id } },
      body: "A comment",
      content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "A comment" }] }] },
    },
  });
  // A tab, a collection in it, a published article in that and a draft.
  await prisma.article.deleteMany({ where: { projectId: project.id } });
  await prisma.collection.deleteMany({ where: { projectId: project.id } });
  await prisma.apiReference.deleteMany({ where: { projectId: project.id } });
  await prisma.docsTab.deleteMany({ where: { projectId: project.id } });
  // A reader group no collection is for.
  await prisma.readerGroup.deleteMany({ where: { projectId: project.id } });
  await prisma.readerGroup.create({ data: { projectId: project.id, key: "beta", name: "Beta", conditions: inGroupNamed("beta") } });
  // One of the project's users, at a company (for companies.list), and none the sync would add.
  await prisma.ssoIdentity.deleteMany({ where: { projectId: project.id, externalId: "matrix-new" } });
  const matrixUser = await upsertProjectUser(project.id, "matrix-user", { name: "Matrix user", properties: { plan: "free", company: "Acme", seats: 5 } });
  // Their company, as their `company` property made it (companies.get reads it, companies.setMembers sets its users).
  const company = await prisma.company.findFirstOrThrow({ where: { projectId: project.id, name: "Acme" } });
  // The portal's own address, one or the other like a real project's: the portal on a site, waiting
  // for its check, which the site answers (for site.*); else a custom domain waiting for DNS, with
  // its TXT record there to verify it.
  await prisma.customDomain.deleteMany({ where: { projectId: project.id } });
  await prisma.siteMount.deleteMany({ where: { projectId: project.id } });
  if (own === "site") {
    await prisma.siteMount.create({ data: { projectId: project.id, origin: site.origin, path: "/portal", verificationToken: "matrix" } });
    site.answer("/portal/.well-known/tuti-site", "tuti-site=matrix");
    site.answer("/_tuti/.well-known/tuti-site", "tuti-site=matrix");
  } else {
    await prisma.customDomain.create({ data: { projectId: project.id, hostname: "docs.example.com", verificationToken: "matrix" } });
    dns.txt("_tuti.docs.example.com", ["tuti-verify=matrix"]);
  }
  // A reader, to remove.
  await prisma.portalReader.deleteMany({ where: { projectId: project.id } });
  await prisma.portalReader.create({ data: { projectId: project.id, email: "e2e-reader@example.com" } });
  // A tab with both collections in it.
  const docs = await prisma.docsTab.create({ data: { projectId: project.id, slug: "docs", name: "Docs" } });
  const basics = await prisma.collection.create({ data: { projectId: project.id, slug: "basics", name: "Basics", tabId: docs.id } });
  // Another, to move one into the other.
  await prisma.collection.create({ data: { projectId: project.id, slug: "guides", name: "Guides", order: 1, tabId: docs.id } });
  // An API reference in the tab, as apiReferences.create stores one.
  const reference = JSON.parse(JSON.stringify(settle(null, (readSpec(MATRIX_SPEC) as { doc: ApiDoc }).doc))) as { doc: object; state: object };
  await prisma.apiReference.create({
    data: { projectId: project.id, tabId: docs.id, slug: "matrix-reference", name: "Matrix reference", format: "OPENAPI", spec: MATRIX_SPEC, doc: reference.doc, state: reference.state, operationCount: 1, shownCount: 1, publishedAt: new Date() },
  });
  // And one read from a URL (the local site), to sync.
  site.answer("/matrix-openapi.json", MATRIX_SPEC.replace("List matrix", "List them"));
  await prisma.apiReference.create({
    data: {
      ...{ projectId: project.id, tabId: docs.id, slug: "matrix-url-reference", name: "Matrix URL reference", format: "OPENAPI", spec: MATRIX_SPEC, doc: reference.doc, state: reference.state },
      ...{ source: "URL", sourceUrl: `${site.origin}/matrix-openapi.json`, operationCount: 1, shownCount: 1, order: 1 },
    },
  });
  await prisma.article.createMany({
    data: [
      { projectId: project.id, slug: "matrix-article", title: "Matrix article", body: "Matrix text.", publishedAt: new Date(), collectionId: basics.id },
      { projectId: project.id, slug: "matrix-draft", title: "Matrix draft" },
      // A draft with a line asking for a screenshot.
      { projectId: project.id, slug: "matrix-screenshots", title: "Matrix screenshots", body: "[Screenshot: The dashboard]" },
    ],
  });
  // The published article's German version (German is the fixture's language), to give its own slug.
  const matrixArticle = await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug: "matrix-article" } });
  const translation = await prisma.articleTranslation.create({
    data: {
      articleId: matrixArticle.id,
      projectId: project.id,
      language: "de",
      automatic: false,
      title: "Matrix-Artikel",
      slug: "matrix-artikel",
      publishedAt: new Date(),
      // Unpublished changes, to publish.
      draft: { title: "Matrix-Artikel", titleEdited: false, content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Matrix-Text." }] }] }, sections: [] },
    },
  });
  // An earlier version of the draft, to restore.
  const revision = await prisma.articleRevision.create({
    data: { article: { connect: { projectId_slug: { projectId: project.id, slug: "matrix-draft" } } }, title: "Matrix draft, before", body: "Older" },
  });
  // Unpublished changes to the published article, to publish or discard.
  await prisma.articleChanges.create({
    data: { article: { connect: { projectId_slug: { projectId: project.id, slug: "matrix-article" } } }, title: "Matrix article, edited" },
  });
  const board = project.boards[0]!;
  const marker = `matrix-${crypto.randomUUID()}`;
  const [first, second] = await Promise.all(
    [1, 2].map((number) =>
      prisma.post.create({
        data: { projectId: project.id, boardId: board.id, authorId: owner.id, number, title: `${marker} ${number}`, body: "" },
      }),
    ),
  );
  // Conversations #1 (with one of the project's users), #2 (an email address) and #3 (the owner's own, for the widget's
  // Messages, which they open as themselves).
  await prisma.conversation.deleteMany({ where: { projectId: project.id } });
  await prisma.project.update({ where: { id: project.id }, data: { conversationCount: 3 } });
  for (const [number, who] of [[1, { userId: matrixUser }], [2, { email: "e2e-asker@example.com" }], [3, { userId: owner.id }]] as const) {
    await prisma.conversation.create({
      data: {
        projectId: project.id,
        number,
        subject: `${marker} ${number}`,
        origin: "API",
        ...who,
        waitingSince: new Date(),
        messages: { create: { projectId: project.id, author: "USER", authorId: "userId" in who ? who.userId : null, channel: "API", body: marker } },
      },
    });
  }
  // The AI's vote card for post #1 in #3 (widgetMessages.confirm).
  const card = await prisma.conversationMessage.create({
    data: {
      projectId: project.id,
      conversationId: (await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: 3 } } })).id,
      author: "AI",
      channel: "WIDGET",
      body: "Add your vote?",
      aiCard: { kind: "vote", postId: first!.id, title: first!.title, board: board.name },
    },
  });
  // A workflow for everyone (no group's, so groups.delete has nothing in its way), second in its list, to move first.
  await prisma.workflow.deleteMany({ where: { projectId: project.id } });
  await prisma.workflow.create({ data: { projectId: project.id, name: "Another", trigger: "conversation_started", position: 0, actions: [{ kind: "mark_priority" }] } });
  // A teammate on the team (team.changeRole and team.remove change them, team.leave is them leaving), an invite
  // pending (invitations.revoke) and one an import made, not sent (invitations.send, invitations.sendAll).
  const teammateMember = await prisma.teamMember.upsert({
    where: { projectId_userId: { projectId: project.id, userId: teammate.id } },
    create: { projectId: project.id, userId: teammate.id, role: "MEMBER" },
    update: { role: "MEMBER" },
  });
  await prisma.invitation.deleteMany({ where: { projectId: project.id } });
  const invite = (sentAt: Date | null) =>
    prisma.invitation.create({
      data: { projectId: project.id, email: `e2e-${crypto.randomUUID()}@example.com`, tokenHash: hashInvitationToken(crypto.randomUUID()), createdById: owner.id, expiresAt: new Date(Date.now() + 60_000), sentAt },
    });
  const [pendingInvitation, unsentInvitation] = [await invite(new Date()), await invite(null)];
  // A link invite (no address: invitations.accept with its token) and one to the owner's own address
  // (invitations.acceptMine, invitations.decline): the owner's on the team already, so accepting just opens the project.
  const joinToken = crypto.randomUUID();
  await prisma.invitation.create({ data: { projectId: project.id, tokenHash: hashInvitationToken(joinToken), createdById: owner.id, expiresAt: new Date(Date.now() + 60_000), sentAt: new Date() } });
  const ownersInvitation = await prisma.invitation.create({
    data: { projectId: project.id, email: owner.email.toLowerCase(), tokenHash: hashInvitationToken(crypto.randomUUID()), createdById: owner.id, expiresAt: new Date(Date.now() + 60_000), sentAt: new Date() },
  });
  const workflow = await prisma.workflow.create({
    data: { projectId: project.id, name: `${marker} workflow`, trigger: "conversation_started", position: 1, actions: [{ kind: "mark_priority" }] },
  });
  const comment = await prisma.comment.create({ data: { projectId: project.id, postId: first!.id, authorId: owner.id, body: "A comment to like" } });
  // Held for approval (posts.approve, posts.reject, comments.approve, comments.reject): post #9 and a comment on #1.
  await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: owner.id, number: 9, title: `${marker} held`, body: "", heldAt: new Date() } });
  const heldComment = await prisma.comment.create({ data: { projectId: project.id, postId: first!.id, authorId: owner.id, body: "A comment held", heldAt: new Date() } });
  const link = await prisma.postLink.create({
    data: {
      projectId: project.id,
      postId: first!.id,
      kind: "ISSUE",
      repo: "acme/app",
      number: 9,
      url: "https://github.com/acme/app/issues/9",
      source: "MANUAL",
    },
  });
  const suggestion = await prisma.duplicateSuggestion.create({
    data: { projectId: project.id, postId: second!.id, originalId: first!.id, similarity: 0.9 },
  });
  // "Ask a person" is on (it starts a conversation in the inbox, with a support address to email replies from), and the read and write key just got "I don't know".
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  await prisma.mailSubdomain.upsert({ where: { projectId: project.id }, create: { projectId: project.id, subdomain: "matrix" }, update: {} });
  const writeKey = await prisma.apiKey.findFirstOrThrow({ where: { projectId: project.id, scope: "WRITE" }, select: { id: true } });
  // One at a time: questions count against docs.ask's hourly limit per key.
  await prisma.docsQuestion.deleteMany({ where: { projectId: project.id } });
  const question = await prisma.docsQuestion.create({
    data: { projectId: project.id, askerId: writeKey.id, question: "Can I pay with crypto?", source: "API", status: "NO_ANSWER" },
  });
  // And one the owner asked on the portal, answered: theirs to rate, and to pass to a person (readerDocs.*).
  const ownersQuestion = await prisma.docsQuestion.create({
    data: { projectId: project.id, askerId: owner.id, question: "How do I invite my team?", answer: "From Team.", source: "PORTAL", status: "ANSWERED" },
  });
  // A redirect, to delete (redirects.create adds another, from its own address).
  await prisma.portalRedirect.deleteMany({ where: { projectId: project.id } });
  const redirect = await prisma.portalRedirect.create({ data: { projectId: project.id, from: "/old/matrix", to: "/help" } });
  // A GitHub repository, for Verify (articles.verify) to read.
  const installation = await prisma.githubInstallation.upsert({
    where: { projectId: project.id },
    create: { projectId: project.id, installationId: 77_001, accountLogin: "acme", createdById: owner.id },
    update: {},
  });
  await prisma.githubRepository.upsert({ where: { repoId: 77_001 }, create: { connectionId: installation.id, repoId: 77_001, fullName: "acme/matrix" }, update: {} });
  // A merged pull request's code change, with a link to apply and a proposal to dismiss.
  await prisma.codeChange.deleteMany({ where: { projectId: project.id } });
  const codeChange = await prisma.codeChange.create({
    data: {
      projectId: project.id,
      repoId: 1,
      repo: "acme/app",
      number: 1,
      url: "https://github.com/acme/app/pull/1",
      title: marker,
      author: "octo",
      mergedAt: new Date(),
      state: "READY",
      actions: {
        create: [
          { kind: "LINKS", postId: first!.id, probability: 0.9 },
          // Approved already, to undo (it put nothing back to put back).
          { kind: "RESOLVES", postId: first!.id, probability: 0.9, status: "APPLIED", payload: { undo: { linked: false } } },
          // Going out by itself later: to publish now, and to stop.
          { kind: "MOVES_FORWARD", postId: first!.id, probability: 0.97, status: "SCHEDULED", dueAt: new Date(Date.now() + 86_400_000), payload: { comment: "Out now" } },
          { kind: "ARTICLE_EDIT", probability: 0.97, status: "SCHEDULED", dueAt: new Date(Date.now() + 86_400_000) },
          { kind: "MOVES_FORWARD", postId: second!.id, probability: 0.5, payload: { comment: "Getting there" } },
        ],
      },
    },
    select: { id: true, actions: { select: { id: true, kind: true, status: true } } },
  });
  // Screenshots set up (a demo account), and a run of them to read.
  await prisma.screenshotRun.deleteMany({ where: { projectId: project.id } });
  await prisma.screenshotSettings.upsert({
    where: { projectId: project.id },
    create: { projectId: project.id, appUrl: "https://app.example.com" },
    update: { appUrl: "https://app.example.com", signIn: "NONE", username: "", password: null, window: "DESKTOP" },
  });
  // The owner's upload, waiting to be finished (uploads.finish, uploads.status): made afresh each time, the last one gone,
  // so the fixture's uploads don't add up to the owner's hourly limit (UPLOADS_PER_HOUR_TEAM) as the file runs.
  await prisma.media.deleteMany({ where: { id: fixtureUpload } });
  const upload = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 4 } });
  fixtureUpload = upload.id;
  s3.objects.set(originalKey(upload.id), { body: Buffer.from("fake"), contentType: "image/png" });
  // An uploaded CSV file (imports.csvMapping), made two hours ago so it counts toward no hourly upload limit.
  const csv = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 40, status: "READY", filename: "people.csv", createdAt: new Date(Date.now() - 2 * 60 * 60_000) } });
  s3.objects.set(fileKey(csv.id), { body: Buffer.from("Email,Name\ne2e-csv@example.com,Casey\n"), contentType: "text/csv" });
  // A knowledge source (its project's only one) and a finished text file to add as another, made two hours ago (as the upload above).
  await prisma.knowledgeSource.deleteMany({ where: { projectId: project.id } });
  const knowledgeSource = await prisma.knowledgeSource.create({ data: { projectId: project.id, kind: "WEBSITE", name: "matrix", url: `${site.origin}/matrix-knowledge`, state: "READY" } });
  const knowledgeFile = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 20, status: "READY", filename: "matrix.txt", createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) } });
  const screenshotRun = await prisma.screenshotRun.create({
    data: { projectId: project.id, startedById: owner.id, state: "DONE", screenshots: { create: { projectId: project.id, position: 0, show: marker, failed: "Not reached" } } },
  });
  // An empty board beside the first, for boards.delete (a project keeps one).
  const emptyBoard = await prisma.board.create({ data: { projectId: project.id, name: "Empty", slug: `empty-${randomUUID().slice(0, 8)}` } });
  const tag = await prisma.postTag.create({ data: { projectId: project.id, name: `Billing ${randomUUID().slice(0, 8)}` } });
  // A webhook (webhooks.test, webhooks.delete) and a key to revoke (apiKeys.revoke), made afresh each time.
  await Promise.all([prisma.webhook.deleteMany({ where: { projectId: project.id } }), prisma.apiKey.deleteMany({ where: { projectId: project.id, name: { in: ["Spare", "Zapier"] } } })]);
  const webhook = await prisma.webhook.create({ data: { projectId: project.id, url: receiver.url, secret: "whsec_matrix", events: ["post.created"], createdById: owner.id } });
  const apiKey = await prisma.apiKey.create({ data: { projectId: project.id, name: "Spare", scope: "READ", keyHash: randomUUID(), prefix: "tuti_s", createdById: owner.id } });
  // The owner's plan license, on no project (planLicenses.unassign and account.unassignLicense put it on this one first).
  const planLicense = await prisma.planLicense.create({ data: { source: "manual", externalKey: randomUUID(), plan: "pro", userId: owner.id } });
  // One on no account yet, with the claim AppSumo's sign-in gives for it (account.claimLicense).
  const unclaimed = await prisma.planLicense.create({ data: { source: "appsumo", externalKey: randomUUID(), plan: "pro" } });
  // A ready export, to download (exports.download).
  const ready = await prisma.projectExport.create({
    data: { projectId: project.id, requestedById: owner.id, state: "READY", key: `attachments/${project.id}/exports/matrix.zip`, readyAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) },
  });
  return {
    marker,
    exportId: ready.id,
    cardMessageId: card.id,
    webhookId: webhook.id,
    apiKeyId: apiKey.id,
    planLicenseId: planLicense.id,
    planLicenseClaim: claimToken("appsumo", unclaimed.externalKey),
    boardId: board.id,
    emptyBoardId: emptyBoard.id,
    tagId: tag.id,
    // What articles.saveTranslation's `version` is for the German version as it is (articles.getTranslation's).
    // What changelog.getTranslation gives for entry #1's German, which has no version yet.
    changelogVersion: contentHash(JSON.stringify([null, translationSource({ title: "Matrix entry", body: "", content: null }).hash])),
    translationVersion: contentHash(JSON.stringify([translation.title, translation.content, translation.draft, translationSource(matrixArticle).hash])),
    screenshotRunId: screenshotRun.id,
    uploadId: upload.id,
    csvId: csv.id,
    knowledgeSourceId: knowledgeSource.id,
    knowledgeFileId: knowledgeFile.id,
    linkId: link.id,
    commentId: comment.id,
    heldCommentId: heldComment.id,
    companyId: company.id,
    entryCommentId: entryComment.id,
    suggestionId: suggestion.id,
    revisionId: revision.id,
    questionId: question.id,
    ownersQuestionId: ownersQuestion.id,
    redirectId: redirect.id,
    workflowId: workflow.id,
    teammateMemberId: teammateMember.id,
    pendingInvitationId: pendingInvitation.id,
    joinToken,
    ownersInvitationId: ownersInvitation.id,
    unsentInvitationId: unsentInvitation.id,
    codeChangeId: codeChange.id,
    postId: first!.id,
    linkActionId: codeChange.actions.find((action) => action.kind === "LINKS")!.id,
    dismissActionId: codeChange.actions.find((action) => action.kind === "MOVES_FORWARD" && action.status === "PENDING")!.id,
    appliedActionId: codeChange.actions.find((action) => action.kind === "RESOLVES")!.id,
    scheduledActionId: codeChange.actions.find((action) => action.kind === "MOVES_FORWARD" && action.status === "SCHEDULED")!.id,
    stoppableActionId: codeChange.actions.find((action) => action.kind === "ARTICLE_EDIT")!.id,
  };
}


/** Calls an operation over REST like a client would. */
async function call(operation: PublicOperation, input: Record<string, unknown>, key: string) {
  const values = { ...input };
  const path = operation.path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = String(values[name]);
    delete values[name];
    return encodeURIComponent(value);
  });
  const url = new URL(`http://tuti.localhost:3100/api/v1${path}`);
  if (operation.method === "GET") {
    for (const [name, value] of Object.entries(values)) {
      url.searchParams.set(name, String(value));
    }
  }
  const request = new Request(url, {
    method: operation.method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    ...(operation.method !== "GET" && { body: JSON.stringify(values) }),
  });
  const handler = { GET, POST, PATCH, DELETE }[operation.method];
  const response = await handler(request, { params: Promise.resolve({ path: url.pathname.split("/").slice(3) }) });
  // Whatever it answers, the spec lists: an error it can give and doesn't list goes in its `errors`.
  expect([200, ...errorStatuses(operation)], `${operation.name} answered ${response.status}`).toContain(response.status);
  return { status: response.status, text: await response.text() };
}

/** This project's data, to show refused calls change nothing. */
const snapshot = () =>
  Promise.all([
    prisma.conversationRead.findMany({ where: { conversation: { projectId: project.id } } }),
    prisma.post.findMany({ where: { projectId: project.id }, orderBy: { number: "asc" } }),
    prisma.comment.findMany({ where: { projectId: project.id } }),
    prisma.postLink.findMany({ where: { projectId: project.id } }),
    prisma.vote.findMany({ where: { projectId: project.id } }),
    prisma.duplicateSuggestion.findMany({ where: { projectId: project.id } }),
    prisma.changelogEntry.findMany({ where: { projectId: project.id }, include: { posts: true, reactions: true, comments: true }, orderBy: { number: "asc" } }),
    prisma.project.findUnique({
      where: { id: project.id },
      select: {
        name: true,
        changelogTone: true,
        changelogExampleIds: true,
        widgetLabel: true,
        widgetColor: true,
        widgetLinks: true,
        brandColor: true,
        headerLinks: true,
        poweredBy: true,
        portalAccess: true,
        portalHome: true,
        assistantTone: true,
        assistantLength: true,
        assistantInstructions: true,
        assistantOffLimits: true,
        supportInbox: true,
        spamPhrases: true,
        widgetAiFirst: true,
        emailAiFirst: true,
        aiName: true,
      },
    }),
    prisma.docsQuestion.findMany({ where: { projectId: project.id, escalatedAt: { not: null } } }),
    prisma.article.findMany({ where: { projectId: project.id }, orderBy: { slug: "asc" } }),
    prisma.articleRevision.findMany({ where: { article: { projectId: project.id } }, orderBy: { id: "asc" } }),
    prisma.articleChanges.findMany({ where: { article: { projectId: project.id } }, orderBy: { articleId: "asc" } }),
    prisma.collection.findMany({ where: { projectId: project.id }, orderBy: { slug: "asc" } }),
    prisma.apiReference.findMany({ where: { projectId: project.id }, orderBy: { slug: "asc" } }),
    prisma.readerGroup.findMany({ where: { projectId: project.id }, orderBy: { key: "asc" } }),
    prisma.workflow.findMany({ where: { projectId: project.id }, orderBy: { id: "asc" } }),
    prisma.articleFeedback.findMany({ where: { article: { projectId: project.id } } }),
    prisma.docsGapDismissal.findMany({ where: { projectId: project.id } }),
    prisma.changelogSeen.findMany({ where: { projectId: project.id } }),
    prisma.customDomain.findMany({ where: { projectId: project.id } }),
    prisma.siteMount.findMany({ where: { projectId: project.id } }),
    prisma.ssoIdentity.findMany({ where: { projectId: project.id }, include: { user: true }, orderBy: { externalId: "asc" } }),
    prisma.codeChange.findMany({ where: { projectId: project.id }, include: { actions: { orderBy: { id: "asc" } } } }),
    prisma.conversation.findMany({ where: { projectId: project.id }, include: { messages: { orderBy: { id: "asc" } }, posts: true }, orderBy: { number: "asc" } }),
    prisma.emailDomain.findUnique({ where: { projectId: project.id } }),
    prisma.projectEmailSender.findMany({ where: { projectId: project.id }, orderBy: { kind: "asc" } }),
    prisma.spamSender.findMany({ where: { projectId: project.id }, orderBy: { sender: "asc" } }),
    prisma.spamRule.findMany({ where: { projectId: project.id }, orderBy: { id: "asc" } }),
    prisma.verifyAll.findMany({ where: { projectId: project.id } }),
    prisma.dataImport.findMany({ where: { projectId: project.id } }),
    // The keys' creator's phones and notification settings.
    prisma.device.findMany({ where: { userId: owner.id } }),
    prisma.user.findUniqueOrThrow({ where: { id: owner.id }, select: { pushShowsText: true } }),
    prisma.articleVerification.findMany({ where: { projectId: project.id }, orderBy: { id: "asc" } }),
    prisma.screenshotSettings.findUnique({ where: { projectId: project.id } }),
    prisma.screenshotRun.findMany({ where: { projectId: project.id }, include: { screenshots: true }, orderBy: { id: "asc" } }),
  ]);

/**
 * Every table's contents but what a call itself counts: sessions (reading one may refresh it), API keys (each request
 * counts against its key's rate limit and marks it used) and the day's count of docs searches (articles.search tallies
 * each one for Help center insights, a read counted as the rate limit counts it).
 */
async function everyTable(): Promise<Record<string, string>> {
  const tables = await prisma.$queryRaw<{ name: string }[]>`
    SELECT table_name AS name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name NOT IN ('session', 'api_key', 'docs_search_day', '_prisma_migrations')`;
  const entries = await Promise.all(
    tables.map(async ({ name }) => {
      const [row] = await prisma.$queryRawUnsafe<{ hash: string }[]>(`SELECT md5(coalesce(string_agg(t::text, ',' ORDER BY t::text), '')) AS hash FROM "${name}" t`);
      return [name, row!.hash] as const;
    }),
  );
  return Object.fromEntries(entries);
}

test("every operation is in this matrix", () => {
  expect(allOperations.map((o) => o.name).sort()).toEqual(Object.keys(cases).sort());
});

/**
 * Internal operations (the app's only: not in REST, MCP or the docs) through the caller, as the app calls them: the
 * project's owner can run each, and a GET leaves every table as it was. Who's refused is the authorization matrix's.
 */
test.each(allOperations.filter((operation) => operation.internal).map((operation) => ({ name: operation.name, operation })))("$name (internal)", async ({ operation }) => {
  const fixture = await createFixture("domain");
  if (operation.name === "planLicenses.unassign" || operation.name === "account.unassignLicense") {
    await prisma.planLicense.update({ where: { id: fixture.planLicenseId }, data: { projectId: project.id } });
  }
  if (operation.name === "planLicenses.assign") {
    // Off again, so the cases after it find the project on its own plan.
    onTestFinished(() => prisma.$transaction((tx) => releasePlanLicense(tx, fixture.planLicenseId)));
  }
  // A test email: from the fixture's address, verified, through SES's settings (to the SMTP fake every database test
  // has: test/setup.ts). Set or cleared for every case, as the loops below do, so no case runs with the last one's.
  const testEmail = operation.name === "support.testEmailDomain";
  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { verifiedAt: testEmail ? new Date() : null } });
  for (const [key, value] of Object.entries({ ...ses.env, SUPPORT_EMAIL_DOMAIN: "tuti.email" })) {
    vi.stubEnv(key, testEmail ? value : "");
  }
  // A licence's checkout: Tuti's licence server, selling the add-on's price. Set or cleared for every case, as above.
  const checkout = operation.name === "licenseCheckout.start";
  vi.stubEnv("LICENSE_PRIVATE_KEY", checkout ? testLicensePrivateKey : "");
  vi.stubEnv("BILLING_CONFIG", checkout ? billingFile() : "");
  // Uploads, for the uploads.* procedures and the widget's attachments.
  for (const [key, value] of Object.entries(s3.env)) {
    // The editor's Publish keeps the cover it composes as an upload; a reply's attachment is one too.
    vi.stubEnv(key, operation.name.startsWith("uploads.") || ["widgetMessages.upload", "changelog.publishWithCover", "conversations.upload", "imports.csvMapping", "exports.start", "exports.download"].includes(operation.name) ? value : "");
  }
  // GitHub (the fake) for Refresh list, which reads the installation's repositories with the App's own access.
  for (const [key, value] of Object.entries(github.env)) {
    // Add changes… reads the merged pull requests from GitHub.
    vi.stubEnv(key, ["github.refreshRepositories", "changelog.addChanges", "changelog.addPicked"].includes(operation.name) ? value : "");
  }
  // Slack's app for Add to Slack (its authorize page is built, never visited), and an install for Remove to delete.
  for (const key of ["SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET", "SLACK_SIGNING_SECRET"]) {
    vi.stubEnv(key, operation.name === "slack.connect" ? "matrix" : "");
  }
  if (operation.name === "slack.remove") {
    await prisma.slackInstallation.create({ data: { projectId: project.id, teamId: "T-matrix", teamName: "Acme", botToken: "sealed" } });
  }
  // Adding a pull request would analyse it (queued, asking the model after the test): off, as a team turns it off and as
  // changelog.addPullRequests' case does.
  await prisma.project.update({ where: { id: project.id }, data: { analyseCodeChanges: operation.name !== "changelog.addPicked" } });
  // The summary of what they need, for the team's note on Ask a person.
  if (operation.name === "readerDocs.escalate") {
    model.reply("They want to invite their team.");
  }
  if (operation.name === "askAi.rewrite") {
    model.reply(JSON.stringify({ notes: "Shipped." }));
  }
  if (operation.name === "languages.add") {
    // Without AI: the language is added, its pages wait to be translated (what adding one translates: authorization.db.test.ts).
    for (const name of Object.keys(model.env)) {
      vi.stubEnv(name, "");
    }
    // Back on for the cases after it (stubs here last the file).
    onTestFinished(() => {
      for (const [name, value] of Object.entries(model.env)) {
        vi.stubEnv(name, value);
      }
    });
  }
  // Signing in, and what a portal shows anyone: on the project's portal, the request's host (the portal is never an input).
  if (operation.access === "public" || operation.access === "portal") {
    request.host = `${project.slug}.localhost:3100`;
    onTestFinished(() => {
      request.host = "";
    });
  }
  const [group, name] = operation.name.split(".") as [string, string];
  for (const [key, value] of Object.entries(featurebase.env)) {
    vi.stubEnv(key, operation.name === "imports.start" ? value : "");
  }
  // A phone's own (its registration, and the settings it shows) from the app's session, as the app calls them: the owner's
  // token with Tuti-Client. Everything else as a page calls it.
  const fromTheApp = operation.name.startsWith("devices.") || operation.name.startsWith("notifications.");
  const caller = (
    fromTheApp
      ? createCaller(await requestContext(new Headers({ authorization: `Bearer ${/session_token=([^;]+)/.exec(owner.cookie)![1]!}`, "tuti-client": "mobile" })))
      : await callerAs(operation.name === "team.leave" ? teammate : owner)
  ) as unknown as Record<string, Record<string, (input: unknown) => Promise<unknown>>>;
  if (operation.name === "imports.csvMapping") {
    model.decide({ "*": { email: 0.9, name: 0.04, company: 0.03, property: 0.02, none: 0.01 } });
  }
  const untouched = operation.method === "GET" ? await everyTable() : null;
  await caller[group]![name]!({ project: project.slug, ...cases[operation.name as OperationName](fixture) });
  if (operation.name === "imports.start") {
    await importsSettled();
  }
  if (operation.name === "exports.start") {
    await exportsSettled();
  }
  if (untouched) {
    expect(await everyTable()).toEqual(untouched);
  }
  // What it queued in the background (inline here, as a language added translates) is done before the next case.
  await languageTranslationsDone();
});

test.each(operations.map((operation) => ({ name: operation.name, operation })))("$name", async ({ operation }) => {
  const input = () => cases[operation.name as OperationName](fixture);
  const own = operation.name.startsWith("site.") ? "site" : "domain";
  let fixture = await createFixture(own);
  // Credits on for buying them only: elsewhere a project with none would be refused its AI. Custom domains on, as above.
  vi.stubEnv("TUTI_CONFIG", configFile({ customDomains: { target: "customers.example.net" }, credits: { enabled: operation.name === "credits.topUp" } }));
  vi.stubEnv("BILLING_CONFIG", operation.name === "plan.subscribe" ? billingFile() : "");
  // Email, and Amazon SES for teams' own domains, for the support settings; for a key's escalation, which only email answers.
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", operation.name.startsWith("support.") || operation.name === "docs.escalate" ? "tuti.email" : "");
  for (const [name, value] of Object.entries(ses.env)) {
    vi.stubEnv(name, operation.name.startsWith("support.") ? value : "");
  }
  // Uploads, for the cover an entry's composed one is kept as, AI images and screenshots' images; Browser Use, for screenshots.
  const screenshots = operation.name.startsWith("screenshot") || operation.name.endsWith(".takeScreenshots");
  for (const [name, value] of Object.entries(s3.env)) {
    vi.stubEnv(name, ["changelog.composeCover", "images.generate"].includes(operation.name) || screenshots ? value : "");
  }
  for (const [name, value] of Object.entries(browserUse.env)) {
    vi.stubEnv(name, screenshots ? value : "");
  }
  // Adding a pull request to the changelog would analyse it (inline here, asking the model): off for that one, as a
  // team turns it off (the analysis has its own tests, code-changes.db.test.ts).
  await prisma.project.update({ where: { id: project.id }, data: { analyseCodeChanges: operation.name !== "changelog.addPullRequests" } });
  // GitHub answers for the changelog's pull requests only: elsewhere it isn't set up (see articles.verify's case).
  for (const [name, value] of Object.entries(github.env)) {
    vi.stubEnv(name, ["changelog.missingChanges", "changelog.addPullRequests", "changelog.removePullRequest"].includes(operation.name) ? value : "");
  }

  if (["languages.update", "languages.retranslate"].includes(operation.name)) {
    // The collection, tab and board names there are, branding.update's "Docs" link and widget.update's launcher label "Matrix" and link "Status", translated into the language
    // (docs/plan.md L13, L14, L15), whichever project's key.
    model.otherwise(JSON.stringify({ segments: { "0.n": "Abrechnung", "1.n": "Schnittstelle", "2.n": "Funktionswünsche", "3.n": "Doku", "4.n": "Matrix", "5.n": "Status" } }), '"0.n":"Billing"');
  }
  if (["languages.update", "languages.retranslate", "glossary.update"].includes(operation.name)) {
    // A project whose only label is its first board (L14): the other project's, whichever key.
    model.otherwise(JSON.stringify({ segments: { "0.n": "Funktionswünsche" } }), '"0.n":"Feature requests"');
    // The "Docs" link or the widget's "Status" alone (L15): its labels translated before it, or a glossary change remaking it.
    model.otherwise(JSON.stringify({ segments: { "0.n": "Doku" } }), '"0.n":"Docs"');
    model.otherwise(JSON.stringify({ segments: { "0.n": "Status" } }), '"0.n":"Status"');
    model.otherwise(JSON.stringify({ segments: { "0.n": "Matrix", "1.n": "Status" } }), '"0.n":"Matrix"');
    // Its API reference's words too (L18), whichever project's key.
    model.otherwise(JSON.stringify({ segments: { r0: "Andere", r1: "Matrix auflisten" } }), '"r1":"List matrix"');
  }
  // Another project's key: nothing of this project comes back, and nothing changes.
  if (operation.name === "conversations.summarize") {
    // The other project has a conversation #1 too: its own is summarized.
    model.reply("Their own conversation.");
  }
  const before = await snapshot();
  const other = await call(operation, input(), keys.otherWrite);
  expect(other.text).not.toContain(fixture.marker);
  expect(other.text).not.toContain(project.slug);
  expect(await snapshot()).toEqual(before);

  // A read-only key: reads work, writes are refused without changing anything.
  const read = await call(operation, input(), keys.read);
  if (operation.scope === "read") {
    expect(read.status).toBe(200);
  } else {
    expect(read.status).toBe(403);
    expect(await snapshot()).toEqual(before);
  }

  // A read and write key can run it.
  fixture = await createFixture(own);
  if (operation.name === "changelog.draft") {
    model.reply(JSON.stringify({ title: "Matrix release", notes: "Shipped." }));
  }
  if (operation.name === "docs.escalate") {
    model.reply("They want to pay with crypto.");
  }
  if (operation.name === "conversations.summarize") {
    model.reply("They want an invoice for October.");
  }
  if (operation.name === "articles.updateTranslation") {
    model.reply(JSON.stringify({ segments: { "1": "Matrix-Artikel", "2": "Matrix-Text." } }));
  }
  const untouched = operation.method === "GET" ? await everyTable() : null;
  const result = await call(operation, input(), keys.write);
  // Its result is checked against its output as it runs (defineOperation).
  expect(result).toMatchObject({ status: 200 });
  // A GET (a tRPC query) writes nothing, starts nothing and spends nothing: every table as it was.
  if (untouched) {
    expect(await everyTable()).toEqual(untouched);
  }
  // What it queued in the background (inline here) is done before the next case.
  await languageTranslationsDone();
  await knowledgeReadsSettled();
});
