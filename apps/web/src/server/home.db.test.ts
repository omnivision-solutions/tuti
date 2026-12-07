import { readFileSync } from "node:fs";

import { prisma } from "@tuti/db";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createPost } from "@/server/operations/create";
import { getTeamPost } from "@/server/operations/team-post";
import { getProject } from "@/server/operations/more";
import { addSampleContent, setProjectUses } from "@/test/projects";
import { call } from "@/test/call";
import { actAs, callerNow, createProject, signUp } from "@/test/helpers";
import { postEmail, rawEmail } from "@/test/inbound";
import { said } from "@/test/team";

import { homeOverview } from "./home";
import { mailSubdomain, supportAddress } from "./inbound";

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

// Midday UTC, held still: the 30-day window can't move past midnight while a test runs (only Date is faked).
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00Z`) });
});
afterEach(() => {
  vi.useRealTimers();
});

test("Home: what waits on the team as one list (oldest first, filtered by kind) with its action, and this week's trending feedback", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  actAs(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const base = `/app/${project.slug}`;

  // A post to triage from three days ago, and one from today; an older one already planned.
  const old = await call(createPost, team, { board: "feature-requests", title: "Dark mode" });
  await prisma.post.updateMany({ where: { projectId: project.id, number: old.number }, data: { createdAt: ago(3) } });
  const fresh = await call(createPost, team, { board: "feature-requests", title: "Exports" });
  const planned = await call(createPost, team, { board: "feature-requests", title: "SSO" });
  await prisma.post.updateMany({ where: { projectId: project.id, number: planned.number }, data: { status: "PLANNED", createdAt: ago(20) } });
  // A conversation waiting for a reply for five days.
  await prisma.conversation.create({ data: { projectId: project.id, number: 1, subject: "Can't log in", status: "OPEN", origin: "API", lastMessageAt: ago(5), waitingSince: ago(5) } });
  // One closed without a reply: not waiting any more. One set back to Open by hand (no `waitingSince`): its last message's age.
  await prisma.conversation.create({ data: { projectId: project.id, number: 2, subject: "Old question", status: "CLOSED", origin: "API", lastMessageAt: ago(9), waitingSince: ago(9) } });
  await prisma.conversation.create({ data: { projectId: project.id, number: 3, subject: "Reopened", status: "OPEN", origin: "API", lastMessageAt: ago(1) } });
  // A docs search that found nothing, twice, two days ago.
  await prisma.docsFailedSearchDay.create({ data: { projectId: project.id, day: ago(2), query: "refund", count: 2 } });
  // A month ago, the day before Insights' 30: not listed.
  await prisma.docsFailedSearchDay.create({ data: { projectId: project.id, day: ago(30), query: "old question", count: 40 } });
  // Votes: two on SSO this week (one old one doesn't count), one on Exports.
  const voters = await Promise.all(["Vera", "Val", "Vic"].map((name) => signUp(name)));
  const idOf = async (number: number) => (await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number } })).id;
  await prisma.vote.createMany({
    data: [
      { projectId: project.id, postId: await idOf(planned.number), userId: voters[0]!.id },
      { projectId: project.id, postId: await idOf(planned.number), userId: voters[1]!.id },
      { projectId: project.id, postId: await idOf(planned.number), userId: voters[2]!.id, createdAt: ago(10) },
      { projectId: project.id, postId: await idOf(fresh.number), userId: voters[0]!.id },
    ],
  });

  const home = await homeOverview(project.id, project.slug);
  // Each kind with how many wait and the list of them all (the filters), customers waiting first.
  expect(home.kinds).toEqual([
    { key: "replies", title: "Needs reply", total: 2, href: `${base}/inbox` },
    { key: "triage", title: "To triage", total: 2, href: `${base}/feedback` },
    { key: "docs", title: "Missing from docs", total: 1, href: `${base}/reporting/searches`, link: "Open Searches" },
  ]);
  // One list across kinds, oldest first, each with its action; a search says how often it was searched instead of its age.
  expect(home.attention.map((item) => [item.kind, item.title, item.detail, item.action, item.href])).toEqual([
    ["replies", "Can't log in", undefined, "Reply", `${base}/inbox/1`],
    ["triage", "Dark mode", undefined, "Triage", `${base}/p/${old.number}`],
    ["docs", "“refund”", "2 searches", "Write", `${base}/docs/new?title=refund`],
    ["replies", "Reopened", undefined, "Reply", `${base}/inbox/3`],
    ["triage", "Exports", undefined, "Triage", `${base}/p/${fresh.number}`],
  ]);
  // Filtered to one kind: only its rows, still oldest first.
  const triage = await homeOverview(project.id, project.slug, "triage");
  expect([triage.show, triage.attention.map((item) => item.title)]).toEqual(["triage", ["Dark mode", "Exports"]]);
  // Votes this week, most first: SSO's two and its author's own (cast today; not the one from ten days ago),
  // Exports' author's and Vera's, Dark mode's author's.
  expect(home.trending.map((post) => [post.title, post.thisWeek])).toEqual([
    ["SSO", 3],
    ["Exports", 2],
    ["Dark mode", 1],
  ]);
  // Under way, with posts and conversations of its own (no sample content offered), and Get set up while steps are left.
  expect(home.started).toBe(true);
  expect(home.setup).not.toBeNull();
});

test("Get set up while steps are left, each as it's done; sample content offered while the project has nothing of its own", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  actAs(owner);
  const home = async () => homeOverview(project.id, project.slug);
  // A new project: nothing waiting, nothing of its own, every step to do. No GitHub and no AI here: no step for either.
  vi.stubEnv("OPENAI_API_KEY", "");
  const fresh = await homeOverview(project.id, project.slug);
  expect([fresh.attention, fresh.started]).toEqual([[], false]);
  expect(fresh.setup!.map((step) => step.key)).toEqual(["import", "brand", "article", "changelog", "widget", "support", "sso", "team"]);
  expect(fresh.setup!.filter((step) => step.done).map((step) => step.key)).toEqual([]);
  // Each says what it's for in a short line, in the project's own name where it's about the team's app.
  expect(fresh.setup!.find((step) => step.key === "widget")).toMatchObject({ description: `Help, feedback and news inside ${project.name}.`, href: `/app/${project.slug}/settings/widget` });
  // Each step as it's done. A revoked invitation invites nobody.
  await prisma.invitation.create({ data: { projectId: project.id, email: "e2e-typo@example.com", tokenHash: "revoked", createdById: owner.id, expiresAt: new Date(Date.now() + DAY), revokedAt: new Date() } });
  await prisma.project.update({ where: { id: project.id }, data: { widgetSeenAt: new Date(), ssoSecret: "s3cret" } });
  expect((await home()).setup!.filter((step) => step.done).map((step) => step.key)).toEqual(["widget", "sso"]);
  // In the order a team does them: a done step stays in its place.
  expect((await home()).setup!.map((step) => step.key)).toEqual(["import", "brand", "article", "changelog", "widget", "support", "sso", "team"]);

  // Sample content, a conversation marked spam, a draft article and the changelog's draft (as Autopilot
  // keeps from merged pull requests) aren't the project's own yet: still to start.
  expect(await addSampleContent(project.slug)).toEqual({});
  await prisma.conversation.create({ data: { projectId: project.id, number: 100, subject: "Cheap watches", status: "OPEN", origin: "API", lastMessageAt: new Date(), spam: true } });
  const sampleArticle = await prisma.article.findFirstOrThrow({ where: { projectId: project.id, sample: true } });
  const draft = await prisma.article.create({ data: { projectId: project.id, collectionId: sampleArticle.collectionId, slug: "mine", title: "Mine" } });
  await prisma.changelogEntry.create({ data: { projectId: project.id, number: 100, title: "Running draft" } });
  expect((await home()).started).toBe(false);
  expect((await home()).setup).not.toBeNull();

  // Its first article published: under way, so no sample content offered; Get set up stays for what's left, the article done.
  await prisma.article.update({ where: { id: draft.id }, data: { publishedAt: new Date() } });
  const published = await home();
  expect(published.started).toBe(true);
  expect(published.setup!.filter((step) => step.done).map((step) => step.key)).toEqual(["article", "widget", "sso"]);

  // On other new projects, the first post, or the first conversation, does the same.
  for (const add of [
    (projectId: string) => call(createPost, { actor: { kind: "user", userId: owner.id }, projectId }, { board: "feature-requests", title: "Dark mode" }),
    (projectId: string) => prisma.conversation.create({ data: { projectId, number: 1, subject: "Can't log in", status: "CLOSED", origin: "API", lastMessageAt: new Date() } }),
  ]) {
    const other = await createProject(owner);
    expect((await homeOverview(other.id, other.slug)).started).toBe(false);
    await add(other.id);
    const after = await homeOverview(other.id, other.slug);
    expect(after.started).toBe(true);
    expect(after.setup).not.toBeNull();
  }
  vi.unstubAllEnvs();
});

test("Get set up's ten steps in two stages; importing, branding and asking the AI are done as they happen; a skipped step stays in place and counts as done", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  actAs(owner);
  // A server with AI and GitHub: every step.
  vi.stubEnv("OPENAI_API_KEY", "sk-or-placeholder");
  for (const name of ["GITHUB_APP_SLUG", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_WEBHOOK_SECRET", "GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY"]) {
    vi.stubEnv(name, "test");
  }
  const setup = async () => (await homeOverview(project.id, project.slug)).setup!;
  const state = async (key: string) => {
    const { done, skipped } = (await setup()).find((step) => step.key === key)!;
    return { done, skipped };
  };
  try {
    expect((await setup()).map((step) => [step.key, step.stage, step.title, step.description, step.action])).toEqual([
      ["import", "see", "Import your data", "Your posts, articles and users come with you.", "Import"],
      ["brand", "see", "Add your logo", "Your portal, widget and emails look like yours.", "Add logo"],
      ["article", "see", "Publish an article", "The start of your help center.", "Write"],
      ["ask", "see", "Ask the AI", "It answers from your articles.", "Ask a question"],
      ["github", "see", "Connect GitHub", "Autopilot follows what you ship.", "Connect"],
      ["changelog", "see", "Publish an update", "Show users what shipped.", "New entry"],
      ["widget", "live", "Add the widget", `Help, feedback and news inside ${project.name}.`, "Get snippet"],
      ["support", "live", "Set up the inbox", "Widget messages and support email, together.", "Set up"],
      ["sso", "live", "Set up SSO", "Posts and messages say who they're from.", "Set up"],
      ["team", "live", "Invite your team", "Share triage and replies.", "Invite"],
    ]);
    const href = async (key: string) => (await setup()).find((step) => step.key === key)!.href;
    const base = `/app/${project.slug}`;
    // Asked where Ask AI is: the portal's help center. The update is a new entry, GitHub connected or not.
    expect([await href("import"), await href("brand"), await href("ask"), await href("changelog")]).toEqual([
      `${base}/settings/import-export`,
      `${base}/settings/branding`,
      `http://${project.slug}.localhost:3100/help`,
      `${base}/changelog/new`,
    ]);
    // Without a key the AI answers with (an OpenAI key embeds only; none at all), nothing to ask.
    for (const key of ["sk-proj-embeddings-only", ""]) {
      vi.stubEnv("OPENAI_API_KEY", key);
      expect((await setup()).map((step) => step.key)).not.toContain("ask");
    }
    vi.stubEnv("OPENAI_API_KEY", "sk-or-placeholder");

    // An import running isn't one finished: it's in progress. One that failed stopped: to do again, saying what's kept.
    const importStep = async () => {
      const { done, inProgress, failed, description, action } = (await setup()).find((step) => step.key === "import")!;
      return { done, inProgress, failed, description, action };
    };
    const toDo = { description: "Your posts, articles and users come with you.", action: "Import" };
    expect(await importStep()).toEqual({ done: false, inProgress: false, failed: false, ...toDo });
    const run = await prisma.dataImport.create({ data: { projectId: project.id, source: "CANNY", createdAt: ago(1) } });
    expect(await importStep()).toEqual({ done: false, inProgress: true, failed: false, ...toDo });
    await prisma.dataImport.update({ where: { id: run.id }, data: { state: "FAILED" } });
    expect(await importStep()).toEqual({ done: false, inProgress: false, failed: true, description: "What came across so far is kept.", action: "Try again" });
    // Tried again: the latest one says, in progress and no longer stopped; then done.
    const again = await prisma.dataImport.create({ data: { projectId: project.id, source: "CANNY" } });
    expect(await importStep()).toEqual({ done: false, inProgress: true, failed: false, ...toDo });
    await prisma.dataImport.update({ where: { id: again.id }, data: { state: "DONE" } });
    expect(await importStep()).toEqual({ done: true, inProgress: false, failed: false, ...toDo });
    // A colour of its own, or a logo.
    await prisma.project.update({ where: { id: project.id }, data: { brandColor: "#123456" } });
    expect(await state("brand")).toEqual({ done: true, skipped: false });
    const logo = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 1 } });
    await prisma.project.update({ where: { id: project.id }, data: { brandColor: null, brandLogoId: logo.id } });
    expect(await state("brand")).toEqual({ done: true, skipped: false });
    // A question the AI answered (docs.ask records the first on the project: docs-ask.db.test.ts); one only asked isn't.
    await prisma.docsQuestion.create({ data: { projectId: project.id, askerId: owner.id, question: "How do I export?", source: "PORTAL", status: "NO_ANSWER" } });
    expect(await state("ask")).toEqual({ done: false, skipped: false });
    await prisma.project.update({ where: { id: project.id }, data: { aiAnsweredAt: new Date() } });
    expect(await state("ask")).toEqual({ done: true, skipped: false });

    // Skipped through project.update, a step at a time, each added to those skipped: two at once (two people, each on a
    // Home loaded before the other's) both stay. Each stays where it is and counts as done.
    const caller = await callerNow();
    await Promise.all([caller.project.update({ project: project.slug, skipSetupStep: "sso" }), caller.project.update({ project: project.slug, skipSetupStep: "team" })]);
    expect((await setup()).map((step) => step.key)).toEqual(["import", "brand", "article", "ask", "github", "changelog", "widget", "support", "sso", "team"]);
    expect([await state("sso"), await state("team")]).toEqual([{ done: false, skipped: true }, { done: false, skipped: true }]);
    // Skipped again: kept once. One already done is just done. Only Get set up's steps; a save without one keeps them.
    await caller.project.update({ project: project.slug, skipSetupStep: "sso" });
    await caller.project.update({ project: project.slug, skipSetupStep: "import" });
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).setupSkipped.toSorted()).toEqual(["import", "sso", "team"]);
    expect((await said(caller.project.update({ project: project.slug, skipSetupStep: "roadmap" as "sso" }))).error).toBeTruthy();
    await caller.project.update({ project: project.slug, name: "Acme" });
    expect([await state("import"), await state("sso"), await state("team")]).toEqual([{ done: true, skipped: false }, { done: false, skipped: true }, { done: false, skipped: true }]);
    expect((await setup()).filter((step) => !step.done && !step.skipped).map((step) => step.key)).toEqual(["article", "github", "changelog", "widget", "support"]);
    // Every step left skipped: setup is over.
    for (const step of ["article", "github", "changelog", "widget", "support"] as const) {
      await caller.project.update({ project: project.slug, skipSetupStep: step });
    }
    expect((await homeOverview(project.id, project.slug)).setup).toBeNull();
  } finally {
    vi.unstubAllEnvs();
  }
});

test("the migration: a project from before the new steps has them skipped, so one that had finished setting up stays finished; a new one has them to do", async () => {
  const sql = readFileSync(new URL("../../../../packages/db/prisma/migrations/20261201100000_setup_skipped/migration.sql", import.meta.url), "utf8");
  const owner = await signUp("Olive Owner");
  const left = async (project: { id: string; slug: string }) => (await homeOverview(project.id, project.slug)).setup?.filter((step) => !step.done && !step.skipped).map((step) => step.key);
  // What a project had to set up before (no GitHub on this server), done: the widget seen, single sign-on, a teammate invited, an article published.
  const finished = async (uses: string[]) => {
    const project = await createProject(owner);
    await prisma.project.update({ where: { id: project.id }, data: { uses, widgetSeenAt: new Date(), ssoSecret: "s3cret" } });
    await prisma.invitation.create({ data: { projectId: project.id, email: "e2e-teammate@example.com", tokenHash: `sent-${project.id}`, createdById: owner.id, expiresAt: new Date(Date.now() + DAY), sentAt: new Date() } });
    await prisma.article.create({ data: { projectId: project.id, slug: "mine", title: "Mine", publishedAt: new Date() } });
    return project;
  };
  // One that picked what it uses: importing and branding were new to it (and asking the AI, where there is one). One
  // that picked nothing: the changelog's and the support inbox's steps too, which showed only once picked. Since Home
  // follows the switches (ST42), the one that left them out of its picks sees their steps again, as decided.
  const [picked, unpicked] = [await finished(["feedback", "docs"]), await finished([])];
  await prisma.$executeRawUnsafe(sql.slice(sql.indexOf('UPDATE "project"')));
  expect([await left(picked), await left(unpicked)]).toEqual([["changelog", "support"], undefined]);
  // Made since: every step.
  expect(await left(await createProject(owner))).toEqual(["import", "brand", "article", "changelog", "widget", "support", "sso", "team"]);
});

test("Get set up follows the switches, not the picks: a product left out of them but on keeps its steps, and a write of the picks, empty or stale, changes no switch", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  // A server that can connect GitHub, so its step is one to pick; no AI here (the test above has it), so no question to it.
  vi.stubEnv("OPENAI_API_KEY", "");
  for (const name of ["GITHUB_APP_SLUG", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_WEBHOOK_SECRET", "GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY"]) {
    vi.stubEnv(name, "test");
  }
  const steps = async () => (await homeOverview(project.id, project.slug)).setup!.map((step) => step.key);
  try {
    const every = ["import", "brand", "article", "github", "changelog", "widget", "support", "sso", "team"];
    expect(await steps()).toEqual(every);

    // Support picked alone (as released apps and API clients still send): stored and read back, but every product is
    // still on, so Home keeps every step.
    actAs(owner);
    expect(await setProjectUses(project.slug, ["support"])).toEqual({});
    expect((await call(getProject, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, {})).uses).toEqual(["support"]);
    expect(await steps()).toEqual(every);
    // The inbox alone on: no GitHub (Code changes updates feedback, docs and the changelog) and no article; the support
    // inbox instead. Importing, branding, the widget and the team are every project's.
    const off = async () => (await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).productsOff.toSorted();
    await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["FEEDBACK", "HELP_CENTER", "CHANGELOG"] } });
    expect(await steps()).toEqual(["import", "brand", "widget", "support", "sso", "team"]);
    // A stale write of the picks naming the off products, or an empty one: stored, and no switch changes.
    expect(await setProjectUses(project.slug, ["feedback", "docs", "changelog", "support"])).toEqual({});
    expect(await setProjectUses(project.slug, [])).toEqual({});
    expect(await off()).toEqual(["CHANGELOG", "FEEDBACK", "HELP_CENTER"]);
    expect(await steps()).toEqual(["import", "brand", "widget", "support", "sso", "team"]);

    // Done once its first email is in: on, it waits for one; one arrives, done.
    vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email.example");
    vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
    const address = supportAddress(await mailSubdomain(project.id), "tuti.email.example");
    const receive = (to: string, headers: Record<string, string> = {}) =>
      postEmail(rawEmail({ from: "e2e-kim@example.com", to, headers }), { recipient: to });
    const support = async () => (await homeOverview(project.id, project.slug)).setup!.find((step) => step.key === "support")!;
    expect(await support()).toMatchObject({ done: false, waiting: undefined });
    await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
    expect(await support()).toMatchObject({ done: false, waiting: "Waiting for your first email" });
    // Not by mail that never reached the Inbox (an auto-reply), nor an email reply to a widget conversation (its own address).
    expect((await receive(address, { "Auto-Submitted": "auto-replied" })).body).toEqual({ outcome: "auto_submitted" });
    const widget = await prisma.conversation.create({ data: { projectId: project.id, number: 99, subject: "From the widget", origin: "WIDGET", email: "e2e-kim@example.com" } });
    expect((await receive(supportAddress(await mailSubdomain(project.id), "tuti.email.example", widget.replyToken))).body).toEqual({ outcome: "added" });
    expect(await support()).toMatchObject({ done: false, waiting: "Waiting for your first email" });
    // Nor once that widget conversation is deleted (past the plan's history).
    await prisma.conversation.delete({ where: { id: widget.id } });
    expect(await support()).toMatchObject({ done: false, waiting: "Waiting for your first email" });
    expect((await receive(address)).body).toEqual({ outcome: "added" });
    expect(await support()).toMatchObject({ done: true, waiting: undefined });
    // Its conversation deleted later (past the plan's history): still done.
    await prisma.conversation.deleteMany({ where: { projectId: project.id, origin: "EMAIL" } });
    expect(await support()).toMatchObject({ done: true, waiting: undefined });
    // A server that takes no email: done once the inbox is on.
    await prisma.inboundEmail.deleteMany({ where: { projectId: project.id } });
    vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "");
    expect(await support()).toMatchObject({ done: true, waiting: undefined });

    expect(await setProjectUses(project.slug, ["docs", "changelog", "docs"])).toEqual({});
    await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["FEEDBACK", "INBOX"] } });
    // No single sign-on (neither Feedback nor Support).
    expect(await steps()).toEqual(["import", "brand", "article", "github", "changelog", "widget", "team"]);
    // Done as it's done: a published entry.
    await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "Dark mode", publishedAt: new Date() } });
    const home = await homeOverview(project.id, project.slug);
    expect(home.setup!.filter((step) => step.done).map((step) => step.key)).toEqual(["changelog"]);

    // Only what's offered is kept.
    expect((await setProjectUses(project.slug, ["roadmap"])).error).toBeTruthy();
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).uses).toEqual(["docs", "changelog"]);
  } finally {
    vi.unstubAllEnvs();
  }
});

test("Inbox › General's setup steps are done as Home's (the widget seen, the first email in where the server takes email, single sign-on), and the ways in are Contact us's", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  actAs(owner);
  const read = async () => (await callerNow()).settings.inbox({ project: project.slug });
  const setup = async () => (await read()).setup;
  try {
    // A server that takes no email: no email step.
    vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "");
    expect(await setup()).toEqual({ widget: false, email: null, sso: false });
    vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email.example");
    vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
    expect(await setup()).toEqual({ widget: false, email: false, sso: false });
    // An address made only to send from (a portal sign-in link's, projectSender): nobody was told it, so it's no way in.
    const address = supportAddress(await mailSubdomain(project.id), "tuti.email.example");
    expect((await read()).contact).toEqual({ messages: false, email: false });
    // Messages on: the widget, and the support address, as Contact us gives them.
    await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
    expect((await read()).contact).toEqual({ messages: true, email: true });
    expect((await postEmail(rawEmail({ from: "e2e-kim@example.com", to: address }), { recipient: address })).body).toEqual({ outcome: "added" });
    await prisma.project.update({ where: { id: project.id }, data: { widgetSeenAt: new Date(), ssoSecret: "e2e-secret" } });
    expect(await setup()).toEqual({ widget: true, email: true, sso: true });
    // Messages hidden on Widget: no Messages tab, email still.
    await prisma.project.update({ where: { id: project.id }, data: { widgetHidden: ["messages"] } });
    expect((await read()).contact).toEqual({ messages: false, email: true });
  } finally {
    vi.unstubAllEnvs();
  }
});

test("a first run ticking only Feedback: its sample content is Feedback's alone (the picks steer it until ST41), and Home has every product that's on", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  actAs(owner);
  vi.stubEnv("OPENAI_API_KEY", "");
  expect(await setProjectUses(project.slug, ["feedback"])).toEqual({});
  expect(await addSampleContent(project.slug)).toEqual({});
  const where = { projectId: project.id, sample: true };
  const counts = await Promise.all([prisma.post.count({ where }), prisma.article.count({ where }), prisma.changelogEntry.count({ where }), prisma.conversation.count({ where })]);
  expect(counts).toEqual([3, 0, 0, 0]);
  expect((await homeOverview(project.id, project.slug)).setup!.map((step) => step.key)).toEqual(["import", "brand", "article", "changelog", "widget", "support", "sso", "team"]);
  vi.unstubAllEnvs();
});

test("Home lists the newest of what waits across kinds, a kind's oldest when filtered, with how many of each; counts Autopilot's posts and articles to review, and offers no merge Feedback wouldn't list", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  actAs(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  // 101 merged pull requests with an update waiting each: more than Home lists.
  await prisma.codeChange.createMany({
    data: Array.from({ length: 101 }, (_, i) => ({
      projectId: project.id,
      repoId: 1,
      repo: "acme/app",
      number: i + 1,
      url: `https://github.com/acme/app/pull/${i + 1}`,
      title: `Change ${i + 1}`,
      author: "octo",
      mergedAt: ago(1),
      state: "READY" as const,
    })),
  });
  const changes = await prisma.codeChange.findMany({ where: { projectId: project.id }, select: { id: true } });
  // Analysed again and failed: its updates still wait (as the sidebar and Autopilot's list count them).
  await prisma.codeChange.update({ where: { id: changes[0]!.id }, data: { state: "FAILED" } });
  await prisma.codeChangeAction.createMany({ data: changes.map((c) => ({ codeChangeId: c.id, kind: "NEW_ARTICLE" as const, probability: 0.9 })) });
  // One with two more waiting, and one more change whose only update goes out by itself.
  await prisma.codeChangeAction.createMany({ data: [0.8, 0.7].map((probability) => ({ codeChangeId: changes[1]!.id, kind: "NEW_ARTICLE" as const, probability })) });
  const scheduled = await prisma.codeChange.create({
    data: { projectId: project.id, repoId: 1, repo: "acme/app", number: 102, url: "https://github.com/acme/app/pull/102", title: "Change 102", author: "octo", mergedAt: ago(1), state: "READY" },
  });
  // Suggested two days ago, all but that one, suggested now.
  await prisma.codeChangeAction.updateMany({ where: { codeChange: { projectId: project.id } }, data: { createdAt: ago(2) } });
  await prisma.codeChangeAction.create({ data: { codeChangeId: scheduled.id, kind: "NEW_ARTICLE", probability: 0.99, status: "SCHEDULED", dueAt: new Date(Date.now() + DAY) } });
  // A possible duplicate whose post was merged meanwhile: settled.
  const ids = await Promise.all(["Dark mode", "Night theme", "Dark theme"].map(async (title) => {
    const { number } = await call(createPost, team, { board: "feature-requests", title });
    return (await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number } })).id;
  }));
  await prisma.post.update({ where: { id: ids[2]! }, data: { duplicateOfId: ids[0]!, status: "CLOSED" } });
  await prisma.duplicateSuggestion.create({ data: { projectId: project.id, postId: ids[2]!, originalId: ids[1]!, similarity: 0.9 } });

  // 20 conversations waiting about a day (each a minute after the one before), and one set back to Open by hand whose last message is a week old: it's among the oldest.
  await prisma.conversation.createMany({
    data: Array.from({ length: 20 }, (_, i) => ({ projectId: project.id, number: i + 1, subject: `Question ${i + 1}`, status: "OPEN" as const, origin: "API" as const, lastMessageAt: ago(1), waitingSince: new Date(ago(1).getTime() + i * 60_000) })),
  });
  await prisma.conversation.create({ data: { projectId: project.id, number: 21, subject: "Reopened", status: "OPEN", origin: "API", lastMessageAt: ago(7) } });

  const home = await homeOverview(project.id, project.slug);
  // A new article's draft each (no article yet): 104 to review, as To review counts them. No duplicates: the one
  // suggested is settled.
  expect(home.kinds.map((kind) => [kind.key, kind.title, kind.total])).toEqual([
    ["replies", "Needs reply", 21],
    ["review", "To review", 104],
    ["triage", "To triage", 2],
  ]);
  // All: the most recent eight across kinds, oldest first: the five newest conversations, then the two posts and the
  // update suggested now (not the ones from two days ago).
  expect(home.attention.slice(0, 5).map((item) => item.title)).toEqual(["Question 16", "Question 17", "Question 18", "Question 19", "Question 20"]);
  expect(home.attention.slice(5).map((item) => item.kind).toSorted()).toEqual(["review", "triage", "triage"]);
  expect(home.attention.find((item) => item.kind === "review")?.scheduled).toBeDefined();
  // One kind: its first eight, the oldest first: the one reopened by hand a week ago, then the day-old ones.
  const replies = (await homeOverview(project.id, project.slug, "replies")).attention;
  expect([replies.length, replies[0]!.title]).toEqual([8, "Reopened"]);
  expect((await homeOverview(project.id, project.slug, "review")).attention).toHaveLength(8);
});

test("a kind whose rows were found but whose count came back 0 (a change between the two queries) stays, its rows listed", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  actAs(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  await call(createPost, team, { board: "feature-requests", title: "Dark mode" });
  const counted = vi.spyOn(prisma.post, "count").mockResolvedValueOnce(0);
  const home = await homeOverview(project.id, project.slug);
  counted.mockRestore();
  expect([home.kinds.find((kind) => kind.key === "triage")?.total, home.attention.map((item) => item.title)]).toEqual([0, ["Dark mode"]]);
});

test("All ranks a search first made today with today's newest, not at that day's midnight", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  await prisma.conversation.create({ data: { projectId: project.id, number: 1, subject: "Can't log in", status: "OPEN", origin: "API", lastMessageAt: ago(1 / 24), waitingSince: ago(1 / 24) } });
  await prisma.docsFailedSearchDay.create({ data: { projectId: project.id, day: new Date(), query: "pricing", count: 1 } });
  expect((await homeOverview(project.id, project.slug)).attention.map((item) => item.title)).toEqual(["Can't log in", "“pricing”"]);
});

test("searches that found nothing, the most searched first as Insights lists them; one dismissed there leaves Home until searched again on a later day, then as new", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  await prisma.docsFailedSearchDay.createMany({
    data: [
      // The older one searched less: Insights' order (the most searched first), not the oldest first.
      { projectId: project.id, day: ago(3), query: "hellp", count: 2 },
      { projectId: project.id, day: ago(2), query: "refund", count: 3 },
      // Newer ones, more than Home lists: its number counts them all.
      ...Array.from({ length: 21 }, (_, i) => ({ projectId: project.id, day: ago(1), query: `other ${i}`, count: 1 })),
    ],
  });
  const searches = async () => {
    const home = await homeOverview(project.id, project.slug);
    const { attention } = await homeOverview(project.id, project.slug, "docs");
    return { titles: attention.map((item) => `${item.title} ${item.detail}`).slice(0, 2), total: home.kinds.find((kind) => kind.key === "docs")!.total };
  };
  // Named for what it counts (distinct queries), unlike the tile above, which counts every failed search.
  expect(await searches()).toEqual({ titles: ["“refund” 3 searches", "“hellp” 2 searches"], total: 23 });
  // All: the newest across kinds, not the most searched.
  expect((await homeOverview(project.id, project.slug)).attention.map((item) => item.title)).not.toContain("“refund”");
  // Its list ranks them as Reporting → Searches does, which lists only the most searched: named for it.
  expect((await homeOverview(project.id, project.slug)).kinds.find((kind) => kind.key === "docs")?.link).toBe("Open Searches");

  // Dismissed (as Insights' Gaps do, whatever the case and spacing).
  actAs(owner);
  // As its Dismiss button sends it (docs.dismissGap through the router).
  expect(await (await callerNow()).docs.dismissGap({ project: project.slug, question: "  Hellp " })).toEqual({ dismissed: "Hellp" });
  // Today, by the test's clock (the database's may have passed midnight).
  await prisma.docsGapDismissal.updateMany({ where: { projectId: project.id }, data: { dismissedAt: new Date() } });
  expect(await searches()).toEqual({ titles: ["“refund” 3 searches", "“other 0” 1 search"], total: 22 });

  // Searched again tomorrow: back, as new: its count and age start then.
  await prisma.docsFailedSearchDay.deleteMany({ where: { projectId: project.id, query: { startsWith: "other" } } });
  await prisma.docsFailedSearchDay.create({ data: { projectId: project.id, day: ago(-1), query: "hellp", count: 1 } });
  expect((await searches()).titles).toEqual(["“refund” 3 searches", "“hellp” 1 search"]);
});

test("posts and comments held for approval wait as their own kind, oldest first, each with what Approve and Reject need; the post page marks a held comment", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  actAs(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const base = `/app/${project.slug}`;
  const idOf = async (number: number) => (await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number } })).id;
  const published = await call(createPost, team, { board: "feature-requests", title: "Dark mode" });
  const held = await call(createPost, team, { board: "feature-requests", title: "Buy cheap watches" });
  await prisma.post.updateMany({ where: { projectId: project.id, number: held.number }, data: { heldAt: ago(2) } });
  const comment = await prisma.comment.create({ data: { projectId: project.id, postId: await idOf(published.number), authorId: owner.id, body: "Me too", heldAt: ago(3) } });
  // On a post still held: it waits for its post.
  await prisma.comment.create({ data: { projectId: project.id, postId: await idOf(held.number), authorId: owner.id, body: "Spam reply", heldAt: ago(1) } });

  const home = await homeOverview(project.id, project.slug, "held");
  expect(home.kinds.map((kind) => [kind.key, kind.total, kind.href])).toEqual([
    ["held", 2, `${base}/feedback?show=held`],
    ["triage", 1, `${base}/feedback`],
  ]);
  // Oldest first, posts and comments together: the comment was held a day before the post.
  expect(home.attention).toMatchObject([
    { kind: "held", title: "“Me too”", about: "Comment on Dark mode", href: `${base}/p/${published.number}`, held: { number: published.number, title: "comment “Me too”", commentId: comment.id } },
    { kind: "held", title: "Buy cheap watches", href: `${base}/p/${held.number}`, held: { number: held.number, title: "Buy cheap watches" } },
  ]);
  expect(home.attention[1]!.held!.commentId).toBeUndefined();
  // Only comments held: Feedback's list has none of them, so no "See held posts".
  await prisma.post.deleteMany({ where: { projectId: project.id, number: held.number } });
  expect((await homeOverview(project.id, project.slug, "held")).kinds[0]).toMatchObject({ key: "held", total: 1, href: "" });
  // An image alone: named as one.
  await prisma.comment.update({ where: { id: comment.id }, data: { body: "" } });
  expect((await homeOverview(project.id, project.slug, "held")).attention).toMatchObject([{ title: "A comment with an image", held: { title: "comment with an image" } }]);

  const { post } = await call(getTeamPost, team, { number: published.number });
  expect(post.comments.map((c) => [c.id, c.held])).toEqual([[comment.id, true]]);
});
