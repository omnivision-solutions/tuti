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

test("Home: what waits on the team in lanes (customers waiting, then a row a kind), each with where it's done, and this week's trending feedback", async () => {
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
  // One waiting ten days, assigned: past a week, so not a row of its own.
  await prisma.conversation.create({ data: { projectId: project.id, number: 4, subject: "Refund please", status: "OPEN", origin: "API", lastMessageAt: ago(10), waitingSince: ago(10), assigneeId: owner.id } });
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
  // Customers waiting: how many, how many with nobody assigned; those under a week a row each, the longest first
  // (the reopened one by its last message); the one past a week counted apart, opening the oldest.
  expect(home.replies).toEqual({
    total: 3,
    unassigned: 2,
    href: `${base}/inbox`,
    rows: [
      { number: 1, title: "Can't log in", at: ago(5), href: `${base}/inbox/1` },
      { number: 3, title: "Reopened", at: ago(1), href: `${base}/inbox/3` },
    ],
    long: { count: 1, at: ago(10), href: `${base}/inbox/4` },
  });
  // Nothing goes out by itself.
  expect(home.scheduled).toBeNull();
  // Decisions, a row a kind: how many, the first few's titles (the oldest first), and the list that has them.
  expect(home.next).toEqual([{ key: "triage", count: 2, label: "2 posts to triage", titles: ["Dark mode", "Exports"], action: "Triage", href: `${base}/feedback` }]);
  // Housekeeping: the searches that found nothing, opening Reporting's list of them.
  expect(home.later).toEqual([{ key: "docs", count: 1, label: "1 help center search with no results", titles: ["“refund”"], action: "View searches", href: `${base}/reporting/searches` }]);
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
  expect([fresh.replies, fresh.scheduled, fresh.next, fresh.later, fresh.started]).toEqual([null, null, [], [], false]);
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
      ["github", "see", "Connect GitHub", "Tuti AI follows what you ship.", "Connect"],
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

test("Inbox › General's setup steps (the widget seen with its Messages tab, the first email in where the server takes email, single sign-on), and the ways in are Contact us's", async () => {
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
    // The widget seen on a site with Messages off (a new project's default): nobody can write from it, so not done.
    await prisma.project.update({ where: { id: project.id }, data: { widgetSeenAt: new Date() } });
    expect((await setup()).widget).toBe(false);
    // Messages on: the widget, and the support address, as Contact us gives them.
    await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
    expect((await read()).contact).toEqual({ messages: true, email: true });
    expect((await postEmail(rawEmail({ from: "e2e-kim@example.com", to: address }), { recipient: address })).body).toEqual({ outcome: "added" });
    await prisma.project.update({ where: { id: project.id }, data: { ssoSecret: "e2e-secret" } });
    expect(await setup()).toEqual({ widget: true, email: true, sso: true });
    // Messages hidden on Widget: no Messages tab, email still; the widget's step waits again.
    await prisma.project.update({ where: { id: project.id }, data: { widgetHidden: ["messages"] } });
    expect(await read()).toEqual({ setup: { widget: false, email: true, sso: true }, contact: { messages: false, email: true } });
  } finally {
    vi.unstubAllEnvs();
  }
});

test("Home's lanes stay short however much waits: a few customers waiting, Tuti AI's updates going out apart from those to review, and no merge Feedback wouldn't list", async () => {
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

  // 20 conversations waiting about a day (each a minute after the one before), and one set back to Open by hand whose last message is over a week old.
  await prisma.conversation.createMany({
    data: Array.from({ length: 20 }, (_, i) => ({ projectId: project.id, number: i + 1, subject: `Question ${i + 1}`, status: "OPEN" as const, origin: "API" as const, lastMessageAt: ago(1), waitingSince: new Date(ago(1).getTime() + i * 60_000) })),
  });
  await prisma.conversation.create({ data: { projectId: project.id, number: 21, subject: "Reopened", status: "OPEN", origin: "API", lastMessageAt: ago(8) } });

  const home = await homeOverview(project.id, project.slug);
  const base = `/app/${project.slug}`;
  // The three waiting longest under a week a row each, the oldest first; the one past a week counted apart.
  expect([home.replies!.total, home.replies!.rows.map((row) => row.title), home.replies!.long]).toEqual([21, ["Question 1", "Question 2", "Question 3"], { count: 1, at: ago(8), href: `${base}/inbox/21` }]);
  // The update going out by itself in its own lane, with what Stop and Publish now need; the rest to review, a new
  // article's draft each (no article yet), as To review counts them. No duplicates: the one suggested is settled.
  expect(home.scheduled).toMatchObject({ total: 1, updates: [{ ids: [expect.any(String)], emails: 0, posts: 0, href: expect.stringMatching(`^${base}/code-changes/articles/`) }] });
  expect(home.next.map((row) => [row.key, row.count, row.titles.length])).toEqual([
    ["triage", 2, 2],
    ["review", 103, 3],
  ]);
  expect(home.later).toEqual([]);
});

test("mail from services leaves the Reply lane for one Likely automated row, its senders grouped by domain, the most first; with no person waiting, the row is in Later", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const base = `/app/${project.slug}`;
  let number = 0;
  const conversation = (data: { email: string | null; name?: string; userId?: string; likelyAutomated?: boolean; waitingSince?: Date }) =>
    prisma.conversation.create({ data: { projectId: project.id, number: ++number, subject: `Email ${number}`, status: "OPEN", origin: "EMAIL", lastMessageAt: data.waitingSince ?? ago(1), waitingSince: ago(1), ...data } });
  // Notices: one service's three under its From name (two addresses, one on a subdomain), another's unnamed (its domain),
  // three more with one each.
  for (const email of ["e2e-billing@pay.example.com", "e2e-receipts@pay.example.com", "e2e-billing@mail.pay.example.com"]) await conversation({ email, name: "Paybox", likelyAutomated: true });
  for (let i = 0; i < 2; i += 1) await conversation({ email: "e2e-noreply@deploys.example.com", likelyAutomated: true });
  for (const [email, name] of [["e2e-news@a.example.com", "Alpha"], ["e2e-news@b.example.com", "Beta"], ["e2e-news@c.example.com", "Gamma"]]) await conversation({ email: email!, name, likelyAutomated: true });
  // Only notices wait: no Reply lane; the row in Later, naming the three most, then how many senders more.
  const automated = { count: 8, senders: "Paybox 3 · deploys.example.com 2 · Alpha 1 · +2 more", href: `${base}/inbox?view=automated` };
  const quiet = await homeOverview(project.id, project.slug);
  expect([quiet.replies, quiet.automated]).toEqual([null, automated]);

  // A customer waiting, and one over a week, assigned: the Reply lane counts and lists the people only.
  await conversation({ email: "e2e-carol@example.com", name: "Carol" });
  await conversation({ email: "e2e-dan@example.com", name: "Dan", waitingSince: ago(9) });
  await prisma.conversation.update({ where: { projectId_number: { projectId: project.id, number } }, data: { assigneeId: owner.id } });
  const home = await homeOverview(project.id, project.slug);
  expect(home.replies).toMatchObject({ total: 2, unassigned: 1, rows: [{ number: 9 }], long: { count: 1, href: `${base}/inbox/10` } });
  expect(home.automated).toEqual(automated);

  // Two services under one generic From name stay two senders, each named by its domain.
  for (const email of ["e2e-a@hub.example.com", "e2e-b@hub.example.com", "e2e-c@paynet.example.com", "e2e-d@paynet.example.com"]) await conversation({ email, name: "Notifications", likelyAutomated: true });
  expect((await homeOverview(project.id, project.slug)).automated?.senders).toBe("Paybox 3 · deploys.example.com 2 · hub.example.com 2 · +4 more");

  // A platform's customers on its subdomains, under names of their own, stay apart from it and each other.
  await prisma.conversation.deleteMany({ where: { projectId: project.id, likelyAutomated: true } });
  await conversation({ email: "e2e-noreply@desk.example.com", name: "Desk", likelyAutomated: true });
  for (let i = 0; i < 3; i += 1) await conversation({ email: "e2e-support@acme.desk.example.com", name: "Acme Support", likelyAutomated: true });
  for (let i = 0; i < 2; i += 1) await conversation({ email: "e2e-help@beta.desk.example.com", name: "Beta Help", likelyAutomated: true });
  expect((await homeOverview(project.id, project.slug)).automated?.senders).toBe("Acme Support 3 · Beta Help 2 · Desk 1");
  // Nor does a platform without a From name take them in: it's its domain.
  await prisma.conversation.updateMany({ where: { projectId: project.id, email: "e2e-noreply@desk.example.com" }, data: { name: null } });
  expect((await homeOverview(project.id, project.slug)).automated?.senders).toBe("Acme Support 3 · Beta Help 2 · desk.example.com 1");
  // An unnamed subdomain of a customer's joins that customer, its nearest parent, not the platform past it.
  await prisma.conversation.updateMany({ where: { projectId: project.id, email: "e2e-noreply@desk.example.com" }, data: { name: "Desk" } });
  for (let i = 0; i < 2; i += 1) await conversation({ email: "e2e-bounce@mail.acme.desk.example.com", likelyAutomated: true });
  expect((await homeOverview(project.id, project.slug)).automated?.senders).toBe("Acme Support 5 · Beta Help 2 · Desk 1");
  // Nor past a customer to a platform of its name: a "Desk" under Acme's subdomain is a sender of its own.
  await conversation({ email: "e2e-status@status.acme.desk.example.com", name: "Desk", likelyAutomated: true });
  expect((await homeOverview(project.id, project.slug)).automated?.senders).toBe("Acme Support 5 · Beta Help 2 · desk.example.com 1 · +1 more");
  // A known user's notices (the conversation on the user, no address of its own) are named as the Inbox names them.
  for (let i = 0; i < 3; i += 1) await conversation({ email: null, userId: owner.id, likelyAutomated: true });
  expect((await homeOverview(project.id, project.slug)).automated?.senders).toBe("Acme Support 5 · Olive Owner 3 · Beta Help 2 · +2 more");
  // A user is one person, never a service's domain: an unnamed notice from a subdomain of their address's stays apart.
  const ownerDomain = owner.email.split("@")[1]!;
  await conversation({ email: `e2e-status@status.${ownerDomain}`, likelyAutomated: true });
  expect((await homeOverview(project.id, project.slug)).automated?.senders).toBe("Acme Support 5 · Olive Owner 3 · Beta Help 2 · +3 more");

  // An unnamed middle domain doesn't split one service: it goes by the name of the service it joins.
  await prisma.conversation.deleteMany({ where: { projectId: project.id, likelyAutomated: true } });
  for (const [email, name] of [["e2e-a@pay.example.com", "Paybox"], ["e2e-b@mail.pay.example.com", undefined], ["e2e-c@eu.mail.pay.example.com", "Paybox"]]) await conversation({ email: email!, name, likelyAutomated: true });
  expect((await homeOverview(project.id, project.slug)).automated?.senders).toBe("Paybox 3");
});

test("searches that found nothing, the most searched first as Insights lists them, counted as distinct queries; one dismissed there leaves Home until searched again on a later day, then as new", async () => {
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
    const docs = (await homeOverview(project.id, project.slug)).later.find((row) => row.key === "docs")!;
    return { titles: docs.titles.slice(0, 2), total: docs.count };
  };
  // Named for what it counts (distinct queries), unlike the tile below it, which counts every failed search.
  expect(await searches()).toEqual({ titles: ["“refund”", "“hellp”"], total: 23 });

  // Dismissed (as Insights' Gaps do, whatever the case and spacing).
  actAs(owner);
  // As its Dismiss button sends it (docs.dismissGap through the router).
  expect(await (await callerNow()).docs.dismissGap({ project: project.slug, question: "  Hellp " })).toEqual({ dismissed: "Hellp" });
  // Today, by the test's clock (the database's may have passed midnight).
  await prisma.docsGapDismissal.updateMany({ where: { projectId: project.id }, data: { dismissedAt: new Date() } });
  expect(await searches()).toEqual({ titles: ["“refund”", "“other 0”"], total: 22 });

  // Searched again tomorrow: back, as new: its count and age start then.
  await prisma.docsFailedSearchDay.deleteMany({ where: { projectId: project.id, query: { startsWith: "other" } } });
  await prisma.docsFailedSearchDay.create({ data: { projectId: project.id, day: ago(-1), query: "hellp", count: 1 } });
  expect((await searches()).titles).toEqual(["“refund”", "“hellp”"]);
});

test("posts and comments held for approval wait as one row, the oldest first, opening where the oldest is approved (a comment's post, or Feedback's held posts); the post page marks a held comment", async () => {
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

  const home = await homeOverview(project.id, project.slug);
  // Oldest first, posts and comments together: the comment was held a day before the post, so Review opens its post (Feedback's held list has posts only).
  expect(home.next.map((row) => [row.key, row.count, row.label, row.titles, row.href])).toEqual([
    ["held", 2, "2 posts and comments held for approval", ["“Me too”", "Buy cheap watches"], `${base}/p/${published.number}`],
    ["triage", 1, "1 post to triage", ["Dark mode"], `${base}/feedback`],
  ]);
  // The post held first: Feedback's held posts.
  await prisma.comment.update({ where: { id: comment.id }, data: { heldAt: ago(1) } });
  expect((await homeOverview(project.id, project.slug)).next[0]!.href).toBe(`${base}/feedback?show=held`);
  await prisma.comment.update({ where: { id: comment.id }, data: { heldAt: ago(3) } });
  // Only comments held: Feedback's list has none of them, so the first one's post.
  await prisma.post.deleteMany({ where: { projectId: project.id, number: held.number } });
  expect((await homeOverview(project.id, project.slug)).next[0]).toMatchObject({ key: "held", count: 1, label: "1 comment held for approval", href: `${base}/p/${published.number}` });
  // An image alone: named as one.
  await prisma.comment.update({ where: { id: comment.id }, data: { body: "" } });
  expect((await homeOverview(project.id, project.slug)).next[0]!.titles).toEqual(["A comment with an image"]);

  const { post } = await call(getTeamPost, team, { number: published.number });
  expect(post.comments.map((c) => [c.id, c.held])).toEqual([[comment.id, true]]);
});

test("a new post with this week's possible duplicates as one incident (three reports or more), about the word every title shares; its posts leave Next's triage row and Later's pairs say they include them", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  actAs(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const base = `/app/${project.slug}`;
  const post = async (title: string, createdAt: Date, data: { status?: "PLANNED"; heldAt?: Date } = {}) => {
    const { number } = await call(createPost, team, { board: "feature-requests", title });
    const { id } = await prisma.post.update({ where: { projectId_number: { projectId: project.id, number } }, data: { createdAt, ...data } });
    return { id, number };
  };
  const pair = (duplicate: { id: string }, original: { id: string }, status: "PENDING" | "DISMISSED" = "PENDING") =>
    prisma.duplicateSuggestion.create({ data: { projectId: project.id, postId: duplicate.id, originalId: original.id, similarity: 0.9, status } });
  const home = () => homeOverview(project.id, project.slug);

  await post("Dark mode", ago(3));
  const csv = await post("CSV exports are empty", ago(2));
  const button = await post("Export button does nothing", ago(1));
  // Two reports, and another pair: no incident yet.
  await pair(button, csv);
  await pair(await post("Slack alerts", ago(0.8)), await post("Slack alert digest", ago(0.7)));
  expect((await home()).incident).toBeNull();

  // A third this week (planned, still a report), and three that don't count: a pair from before this week, one dismissed, one held.
  const timeout = await post("Exports time out", new Date());
  const pdf = await post("PDF export misses pages", ago(1.5), { status: "PLANNED" });
  await pair(timeout, csv);
  await pair(pdf, csv);
  // Two of its possible duplicates flagged as each other's too: one more pair under Later, no more reports.
  await pair(timeout, button);
  await pair(await post("Export history", ago(9)), csv);
  await pair(await post("Exports again", ago(0.6)), csv, "DISMISSED");
  await pair(await post("Exports are broken", ago(0.5), { heldAt: ago(0.5) }), csv);
  const burst = await home();
  // Its reports from the oldest to the newest; about the word they share as the newest says it.
  expect(burst.incident).toEqual({
    title: "4 reports about Exports in 2 days",
    sub: "1 new post to triage · 3 possible duplicates",
    href: `${base}/p/${csv.number}`,
    posts: [csv, timeout, button, pdf].map(({ number }) => ({ number, title: expect.any(String), votes: 1, href: `${base}/p/${number}` })),
    more: 0,
    includes: "Includes 4 about Exports",
  });
  expect(burst.incident!.posts.map((p) => p.title)).toEqual(["CSV exports are empty", "Exports time out", "Export button does nothing", "PDF export misses pages"]);
  // Its posts leave Next's triage row: the one from before this week, the dismissed one, Dark mode and the Slack pair stay. Later counts
  // every pair as before (not the held post's), with the incident's four under it.
  expect(burst.next.map((row) => [row.key, row.count, row.titles])).toEqual([
    ["held", 1, ["Exports are broken"]],
    ["triage", 5, ["Export history", "Dark mode", "Slack alerts"]],
  ]);
  expect(burst.later.map((row) => [row.key, row.label, row.titles])).toEqual([["duplicates", "6 possible duplicate pairs", ["Includes 4 about Exports"]]]);

  // Six reports: the first five listed, the rest counted.
  await pair(await post("Export to Excel fails", ago(0.4)), csv);
  await pair(await post("Exports stuck at 99%", ago(0.3)), csv);
  expect((await home()).incident).toMatchObject({ title: "6 reports about Exports in 2 days", posts: { length: 5 }, more: 1 });
  // A seventh, still to triage, past the five listed: it stays in Next's triage row, so Home still names it.
  const dialog = await post("Export dialog closes", ago(1.8));
  await pair(dialog, csv);
  const seven = await home();
  expect(seven.incident).toMatchObject({ title: "7 reports about Exports in 2 days", posts: { length: 5 }, more: 2 });
  expect(seven.next.find((row) => row.key === "triage")).toMatchObject({ count: 6, titles: ["Export history", "Dark mode", "Export dialog closes"] });
  await prisma.duplicateSuggestion.updateMany({ where: { postId: dialog.id }, data: { status: "DISMISSED" } });

  // No word every title shares: similar reports.
  await prisma.post.update({ where: { id: timeout.id }, data: { title: "Timeouts on large boards" } });
  expect((await home()).incident).toMatchObject({ title: "6 similar reports in 2 days", includes: "Includes 6 in Triage" });
  // All within the last day: today. All within an hour five days ago: not today.
  await prisma.post.updateMany({ where: { id: { in: [csv.id, button.id, pdf.id] } }, data: { createdAt: ago(0.5) } });
  expect((await home()).incident!.title).toBe("6 similar reports today");
  await prisma.post.updateMany({ where: { createdAt: { gte: ago(1) }, projectId: project.id, id: { not: timeout.id } }, data: { createdAt: ago(5) } });
  await prisma.post.update({ where: { id: timeout.id }, data: { createdAt: new Date(ago(5).getTime() + 3_600_000) } });
  expect((await home()).incident!.title).toBe("6 similar reports in 1 day");
});

test("of two incidents with as many reports, Home shows the newer", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  actAs(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const post = async (title: string, createdAt: Date) => {
    const { number } = await call(createPost, team, { board: "feature-requests", title });
    return prisma.post.update({ where: { projectId_number: { projectId: project.id, number } }, data: { createdAt }, select: { id: true, number: true } });
  };
  // The newer burst's pairs suggested first, so the older one's are the newest pairs.
  const pairs = async (lead: { id: string }, others: { id: string }[], at: Date) => {
    for (const other of others) {
      await prisma.duplicateSuggestion.create({ data: { projectId: project.id, postId: other.id, originalId: lead.id, similarity: 0.9, createdAt: at } });
    }
  };
  const newer = await post("Login fails", ago(1));
  await pairs(newer, [await post("Can't log in", ago(1)), await post("Login loops", ago(1))], ago(0.2));
  const older = await post("Search is slow", ago(3));
  await pairs(older, [await post("Slow search", ago(3)), await post("Search takes ages", ago(3))], ago(0.1));
  expect((await homeOverview(project.id, project.slug)).incident!.href).toBe(`/app/${project.slug}/p/${newer.number}`);
});
