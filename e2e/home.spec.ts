import { randomUUID } from "node:crypto";

import { expect, type Page, test } from "./fixtures";
import pg from "pg";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL, portalUrl, SUPPORT_EMAIL_DOMAIN } from "./env";
import { apiFor, createProject, holdActions, signUp } from "./helpers";
import { rawEmail, receive } from "./inbound";
import { latestEmailTo } from "./mail";

/** "Waiting on you"'s rows: each one's title, then its kind and age (or what it says instead). */
const waiting = (page: Page) => page.getByRole("region", { name: "Waiting on you" }).getByRole("listitem");

test("Home: what waits on the team as one list, the most recent across kinds, oldest first, each with its button; a pill filters it by kind, in the address; the numbers open their lists; on a phone each row reads in two lines", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  // Seven posts waiting for triage (more than Home lists of a kind), and one already planned.
  const titles = ["Dark mode", "Exports", "Merge accounts from the same company", "Slack alerts", "Single sign-on", "Jira sync", "Weekly digest"];
  for (const title of titles) {
    await api("/posts", { board: "feature-requests", title });
  }
  await api("/posts", { board: "feature-requests", title: "Calendar view" });
  await api("/posts/8", { status: "planned" }, "PATCH");
  // Votes this week beyond each author's own: two more on Dark mode, one more on Exports (the rest trend with one each).
  for (const [number, voter] of [[1, "ada"], [1, "bo"], [2, "ada"]] as const) {
    await api(`/posts/${number}/vote`, { voted: true, author: { id: `e2e-${voter}`, name: voter, email: `e2e-${voter}-${slug}@example.com` } });
  }
  // A sample post (as Home's "Add sample content" makes), with an update waiting on it below.
  await api("/posts", { board: "feature-requests", title: "Try exporting to PDF" });
  // A customer waiting for a reply, after them.
  await api("/conversations", { email: "e2e-asker@example.com", body: "Do you have a discount for nonprofits?" });
  // A merged pull request with two new articles' drafts: one waiting for the team and one going out by itself.
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  try {
    await db.query(
      `WITH change AS (
         INSERT INTO code_change (id, "projectId", "repoId", repo, number, url, title, author, "mergedAt", state, "updatedAt")
         SELECT gen_random_uuid()::text, id, 1, 'acme/app', 7, 'https://github.com/acme/app/pull/7', 'Dark theme for the whole app', 'octo', now(), 'READY', now()
         FROM project WHERE slug = $1 RETURNING id
       )
       INSERT INTO code_change_action (id, "codeChangeId", kind, probability, status, "dueAt", payload)
       SELECT gen_random_uuid()::text, change.id, 'NEW_ARTICLE', 0.9, s.status::"CodeChangeActionStatus", s.due, jsonb_build_object('title', s.title) FROM change,
         (VALUES ('PENDING', NULL::timestamp, 'Pick a theme'), ('SCHEDULED', now() + interval '1 hour', 'Use the dark theme')) AS s(status, due, title)`,
      [slug],
    );
    await db.query(`UPDATE post SET sample = true WHERE number = 9 AND "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
    await db.query(
      `INSERT INTO code_change_action (id, "codeChangeId", kind, probability, status, "postId", payload)
       SELECT gen_random_uuid()::text, c.id, 'MOVES_FORWARD', 0.9, 'PENDING', p.id, '{"comment": "Soon."}'::jsonb
       FROM project pr JOIN code_change c ON c."projectId" = pr.id JOIN post p ON p."projectId" = pr.id AND p.number = 9 WHERE pr.slug = $1`,
      [slug],
    );
  } finally {
    await db.end();
  }

  await owner.goto(`/app/${slug}`);
  // One pane on the canvas, titled Home in its header; the last 30 days as Reporting's tiles, side by side: a team using
  // everything sees conversations, the AI's share (article views where the server's AI can't answer), first reply and
  // searches that found nothing.
  const home = owner.getByRole("region", { name: "Home" });
  await expect(home.locator('[data-slot="pane-header"]').getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
  const numbers = home.getByRole("region", { name: "Last 30 days" }).getByRole("group");
  await expect(numbers).toHaveCount(4);
  expect(await numbers.evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute("aria-label")))).toEqual([
    "Conversations",
    // Journeys run with the AI (a fake): its tile is second (without it, Article views would come fourth).
  "Answered by AI",
    "First reply",
    "Searches that found nothing",
  ]);
  const tops = await numbers.evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
  // A pill for all of it and one for each kind that has any.
  const attention = owner.getByRole("region", { name: "Waiting on you" });
  const pills = attention.getByRole("navigation", { name: "Waiting on you" }).getByRole("link");
  await expect(pills).toHaveText([/^All\s*10$/, /^Needs reply\s*1$/, /^To review\s*2$/, /^To triage\s*7$/]);
  // All: the eight most recent across kinds (the five newest posts, the customer, the two drafts), oldest first, each
  // saying what it is, with its own button; no See all.
  await expect(waiting(owner)).toHaveCount(8);
  await expect(waiting(owner).first()).toContainText(/^Merge accounts from the same companyTo triage · (just now|\d+ (seconds?|minutes?) ago)Triage$/);
  await expect(waiting(owner).first().getByRole("link", { name: "Triage" })).toHaveAttribute("href", `/app/${slug}/p/3`);
  await expect(waiting(owner).filter({ hasText: "Do you have a discount" }).getByRole("link", { name: "Reply" })).toHaveAttribute("href", `/app/${slug}/inbox/1`);
  await expect(waiting(owner).filter({ hasText: "Pick a theme" })).toContainText("To review · ");
  await expect(attention.getByRole("link", { name: /^See all/ })).toHaveCount(0);
  // A pill filters it to one kind, in the address: its oldest first, and See all opens its list (Feedback's Needs triage).
  await pills.filter({ hasText: "To triage" }).click();
  await owner.waitForURL(`**/app/${slug}?show=triage`);
  await expect(pills.filter({ hasText: "To triage" })).toHaveAttribute("aria-current", "page");
  await expect(waiting(owner)).toHaveCount(7);
  await expect(waiting(owner).first().getByRole("link", { name: "Triage" })).toHaveAttribute("href", `/app/${slug}/p/1`);
  await expect(attention.getByRole("link", { name: "See all: To triage" })).toHaveAttribute("href", `/app/${slug}/feedback`);
  await checkpoint(owner, "home-filtered");
  await pills.filter({ hasText: "All" }).click();
  await owner.waitForURL(`**/app/${slug}`);
  await expect(waiting(owner)).toHaveCount(8);
  await checkpoint(owner, "home-all");
  // A kind with nothing waiting (its last one done, or an old Feedback link): All.
  await owner.goto(`/app/${slug}?show=duplicates`);
  await owner.waitForURL(`**/app/${slug}`);
  await expect(pills.first()).toHaveAttribute("aria-current", "page");
  // People wait in the Inbox: its count in the sidebar is in the highlight colour; Feedback's (the team's own queue) is not.
  const counts = owner.locator('[data-slot="sidebar"][data-state] [data-sidebar="menu-badge"]');
  await expect(counts.filter({ hasText: /^\d+ open$/ })).toHaveClass(/\bbg-highlight\b/);
  await expect(counts.filter({ hasText: /to triage$/ })).not.toHaveClass(/\bbg-highlight\b/);
  // The sidebar starts collapsed to icons; its counts still show, on the icons.
  await expect(owner.locator('[data-slot="sidebar"][data-state]')).toHaveAttribute("data-state", "collapsed");
  for (const count of [/^\d+ open$/, /to triage$/, /to review$/]) await expect(counts.filter({ hasText: count })).toBeVisible();
  // Autopilot's rows are To review's: a post or article each (here the two drafts, from one pull request), counted
  // as the tile above and the sidebar count them, each opening its review.
  await expect(owner.locator('[data-sidebar="menu-button"][href$="/code-changes"]')).toHaveAccessibleDescription("2 to review");
  await expect(waiting(owner).getByRole("link", { name: "Pick a theme" })).toHaveAttribute("href", new RegExp(`^/app/${slug}/code-changes/articles/`));
  const change = waiting(owner).filter({ hasText: "Use the dark theme" });
  await expect(change).toContainText(/(just now|ago) · 1 update goes out (today|tomorrow) at/);
  // Under way with posts of its own: Get set up for what's left, but no sample content offered.
  const step = owner.getByRole("region", { name: "Get set up" }).getByRole("link", { name: "Import", exact: true });
  await expect(step).toHaveAttribute("href", `/app/${slug}/settings/import-export`);
  // With no Add sample content on the page, the step's button is the filled primary.
  await expect(step).toHaveClass(/\bbg-primary\b/);
  // Get set up comes first on Home, above the numbers.
  expect((await owner.getByRole("region", { name: "Get set up" }).boundingBox())!.y).toBeLessThan((await owner.getByRole("region", { name: "Last 30 days" }).boundingBox())!.y);
  await expect(owner.getByRole("button", { name: "Add sample content" })).toHaveCount(0);
  // Trending feedback in a column beside "Waiting on you", each post with its votes this week, the top one's bar the longest.
  const trending = owner.getByRole("region", { name: "Trending feedback" });
  const trendingRows = trending.getByRole("listitem");
  await expect(trendingRows).toHaveCount(5);
  await expect(trendingRows.nth(0)).toContainText(/^Dark mode\s*\+3 votes this week$/);
  await expect(trendingRows.nth(1)).toContainText(/^Exports\s*\+2 votes this week$/);
  for (const row of (await trendingRows.all()).slice(2)) await expect(row).toContainText(/\+1 vote this week$/);
  const bars = await trendingRows.evaluateAll((rows) => rows.map((row) => row.querySelector("[aria-hidden] > span")!.getBoundingClientRect().width));
  expect(Math.max(...bars.slice(1))).toBeLessThan(bars[0]!);
  const besideBox = (await trending.boundingBox())!;
  const listBox = (await attention.boundingBox())!;
  expect(besideBox.x).toBeGreaterThanOrEqual(listBox.x + listBox.width);
  expect(besideBox.y).toBeLessThan(listBox.y + listBox.height);
  await checkpoint(owner, "home");

  // On a phone: a row's title and its meta read in two lines; Autopilot's buttons go under them, not beside.
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const title = change.getByRole("link", { name: "Use the dark theme" });
  const lineHeight = await title.evaluate((link) => parseFloat(getComputedStyle(link).lineHeight));
  expect((await title.boundingBox())!.height).toBeLessThanOrEqual(lineHeight * 1.5);
  const publish = change.getByRole("button", { name: "Publish now" });
  expect((await publish.boundingBox())!.y).toBeGreaterThan((await title.boundingBox())!.y + (await title.boundingBox())!.height);
  for (const row of await waiting(owner).all()) {
    expect((await row.locator("a").first().boundingBox())!.height).toBeLessThanOrEqual(lineHeight * 2.5);
  }
  // Trending feedback under the list, within the screen's width (its numbers too).
  expect((await trending.boundingBox())!.y).toBeGreaterThanOrEqual((await attention.boundingBox())!.y + (await attention.boundingBox())!.height);
  const topNumber = (await trendingRows.first().getByText("+3").boundingBox())!;
  expect(topNumber.x + topNumber.width).toBeLessThanOrEqual(390);
  await checkpoint(owner, "home-phone");
  // The pills scroll sideways on a phone rather than widening the page.
  await owner.goto(`/app/${slug}?show=review`);
  await expect(waiting(owner)).toHaveCount(2);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(owner, "home-phone-filtered");
  await owner.setViewportSize({ width: 1280, height: 720 });

  // To review lists the sample post's update, labelled Sample, but counts as Home and the sidebar do: 2.
  await owner.goto(`/app/${slug}/code-changes`);
  const list = owner.getByRole("complementary", { name: "Changes" });
  await expect(list.getByRole("tab", { name: "To review 2" })).toBeVisible();
  await expect(list.getByRole("listitem").filter({ has: owner.getByRole("link", { name: "Try exporting to PDF" }) }).last().getByText("Sample", { exact: true })).toBeVisible();
  await expect(owner.locator('[data-sidebar="menu-button"][href$="/code-changes"]')).toHaveAccessibleDescription("2 to review");
  await owner.goto(`/app/${slug}`);

  // Stop, pressed with the keyboard, keeps focus while it runs (its request held here until that's checked), then it's done.
  const release = await holdActions(owner);
  const stop = change.getByRole("button", { name: "Stop" });
  await stop.focus();
  await owner.keyboard.press("Enter");
  await expect(stop).toHaveAttribute("aria-disabled", "true");
  await expect(stop).toBeFocused();
  await release();
  await expect(owner.getByText("Stopped: it waits for you")).toBeVisible();

  // A tile opens its Reporting page over the same 30 days: the one conversation.
  await expect(numbers.first()).toContainText(/^Conversations\s*1/);
  await numbers.first().getByRole("link").click();
  await owner.waitForURL(`**/app/${slug}/reporting/inbox`);
  await expect(owner.getByRole("group", { name: "New conversations" })).toContainText(/^New conversations\s*1/);
});

test("Home's Publish now on a progress update going out by itself asks first, naming whom moving the post emails; published, they're emailed", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const id = randomUUID().slice(0, 8);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const title = `Recurring events ${id}`;
  await api("/posts", { board: "feature-requests", title });
  // A customer asked for it: by itself the update emails nobody, but a teammate's Publish now emails them.
  const ada = `e2e-ada-${id}@example.com`;
  await api("/posts/1/vote", { voted: true, author: { id: "e2e-ada", name: "Ada", email: ada } });
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  try {
    await db.query(
      `WITH change AS (
         INSERT INTO code_change (id, "projectId", "repoId", repo, number, url, title, author, "mergedAt", state, "updatedAt")
         SELECT gen_random_uuid()::text, id, 1, 'acme/app', 7, 'https://github.com/acme/app/pull/7', 'Weekly repeats', 'octo', now(), 'READY', now()
         FROM project WHERE slug = $1 RETURNING id
       )
       INSERT INTO code_change_action (id, "codeChangeId", kind, probability, status, "dueAt", "postId", payload)
       SELECT gen_random_uuid()::text, change.id, 'MOVES_FORWARD', 0.97, 'SCHEDULED', now() + interval '1 hour', p.id, '{"comment": "Weekly repeats are out."}'::jsonb
       FROM change, post p JOIN project pr ON pr.id = p."projectId" WHERE pr.slug = $1 AND p.number = 1`,
      [slug],
    );
  } finally {
    await db.end();
  }

  await owner.goto(`/app/${slug}`);
  const row = waiting(owner).filter({ hasText: title });
  await row.getByRole("button", { name: "Publish now" }).click();
  const ask = owner.getByRole("alertdialog", { name: "Publish it now?" });
  await expect(ask).toContainText("Moving the post to In progress emails up to 1 person who asked for it. That can't be taken back.");
  await checkpoint(owner, "home-publish-progress", { fullPage: false });
  // While it's on its way, the button keeps focus (disabled, still focusable).
  const releasePublish = await holdActions(owner);
  const publish = ask.getByRole("button", { name: "Publish now" });
  await publish.click();
  await expect(publish).toHaveAttribute("aria-disabled", "true");
  await expect(publish).toBeFocused();
  await releasePublish();
  await expect(owner.getByText("Published", { exact: true })).toBeVisible();
  expect((await latestEmailTo(ada, { subject: /^In progress:/ })).subject).toBe(`In progress: ${title}`);
  await owner.goto(`/app/${slug}/p/1`);
  await expect(owner.getByRole("combobox", { name: "Status" })).toContainText("In progress");
});

test("Get set up wraps a long project name inside its card, on a laptop and a phone", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "AcmeAnalyticsPlatformForEnterpriseTeamsAndPartnersWorldwide", slug);
  const setup = owner.getByRole("region", { name: "Get set up" });
  await setup.getByRole("button", { name: /^Add the widget/ }).click();
  const line = setup.getByText("Help, feedback and news inside AcmeAnalyticsPlatformForEnterpriseTeamsAndPartnersWorldwide.");
  await expect(line).toBeVisible();
  // The line stays inside the card, and the card inside the pane.
  const fits = async () => {
    const [box, outer] = [(await line.boundingBox())!, (await setup.boundingBox())!];
    expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
    expect(await line.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  };
  await fits();
  // Home's pane scrolls inside the window: scrolled past its end, the window doesn't bounce (macOS) to show what's under it.
  const windowBounce = () => owner.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY);
  expect(await windowBounce()).toBe("none");
  expect(await owner.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorX)).toBe("auto");
  // A short window: the pane scrolls, not the window (Get set up's hidden "(to do)" labels stay inside the pane).
  await owner.setViewportSize({ width: 1000, height: 590 });
  expect(await owner.evaluate(() => document.documentElement.scrollHeight)).toBe(590);
  // Narrower, the sidebar can leave the pane less than its window-height width: the window may scroll, and bounces.
  await owner.setViewportSize({ width: 900, height: 800 });
  expect(await windowBounce()).toBe("auto");
  await owner.setViewportSize({ width: 390, height: 844 });
  await fits();
  // On a phone the window scrolls the page, and bounces as usual.
  expect(await windowBounce()).toBe("auto");
  // A touch tablet as wide keeps it too: its pull to refresh.
  const tablet = await browser.newContext({ storageState: await owner.context().storageState(), viewport: { width: 1280, height: 800 }, hasTouch: true, isMobile: true });
  const page = await tablet.newPage();
  await page.goto(owner.url());
  await expect(page.getByRole("region", { name: "Get set up" })).toBeVisible();
  await expect(page.locator("[data-panes]")).toBeAttached();
  expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY)).toBe("auto");
});

test("a new project: Home leads with sample content and each setup step's action, no numbers; empty Feedback and Changelog each say what to do", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  await expect(owner.getByText("Nothing here yet")).toBeVisible();
  await expect(owner.getByText("New posts from your portal and widget show up here.")).toBeVisible();
  await expect(owner.getByText("You're all caught up")).toHaveCount(0);
  // No row of 0s before there's anything to count.
  await expect(owner.getByRole("region", { name: "Last 30 days" })).toHaveCount(0);
  // Add sample content is the empty card's main action, Set up your project to its left.
  const attention = owner.getByRole("region", { name: "Waiting on you" });
  await expect(attention.getByRole("button", { name: "Add sample content" })).toHaveClass(/\bbg-primary\b/);
  await expect(attention.getByRole("link", { name: "Set up your project" })).toHaveAttribute("href", `/app/${slug}/setup`);
  // The primary on the right, Set up your project to its left.
  expect((await attention.getByRole("link", { name: "Set up your project" }).boundingBox())!.x).toBeLessThan((await attention.getByRole("button", { name: "Add sample content" }).boundingBox())!.x);
  await expect(owner.getByRole("button", { name: "Add sample content" })).toHaveCount(1);
  // Get set up: its title and how far along; every step in a list by stage, in the order a team does them; the next one shown beside it with its button.
  const setup = owner.getByRole("region", { name: "Get set up" });
  await expect(setup.getByRole("heading", { level: 2, name: "Get set up" })).toBeVisible();
  await expect(setup.getByText("0 of 10 done")).toBeVisible();
  const rows = setup.getByRole("button", { name: /\((to do|done|skipped|in progress|stopped)\)$/ });
  await expect(rows).toHaveText([
    "Import your data(to do)",
    "Add your logo(to do)",
    "Publish an article(to do)",
    "Ask the AI(to do)",
    "Connect GitHub(to do)",
    "Publish an update(to do)",
    "Add the widget(to do)",
    "Set up the inbox(to do)",
    "Set up SSO(to do)",
    "Invite your team(to do)",
  ]);
  // In two stages, each with how many of its steps are done.
  await expect(setup.getByRole("list", { name: "Make it yours" }).getByRole("listitem")).toHaveCount(6);
  await expect(setup.getByRole("list", { name: "Launch" }).getByRole("listitem")).toHaveCount(4);
  await expect(setup.getByText("0/6")).toBeVisible();
  const shown = setup.getByRole("heading", { level: 3 });
  await expect(shown).toHaveText("Import your data");
  await expect(setup.getByText("Next up")).toBeVisible();
  await expect(rows.first()).toHaveAttribute("aria-current", "step");
  await expect(setup.getByRole("link", { name: "Import", exact: true })).toHaveAttribute("href", `/app/${slug}/settings/import-export`);
  // An outline while Add sample content is the page's one primary.
  await expect(owner.getByRole("region", { name: "Home" }).locator(".bg-primary").and(owner.locator("a, button"))).toHaveText(["Add sample content"]);
  // Any step opens from the list, out of order.
  await rows.filter({ hasText: "Publish an article" }).click();
  await expect(shown).toHaveText("Publish an article");
  // Not the next one: its stage's name over it.
  await expect(setup.getByText("Next up")).toHaveCount(0);
  await expect(setup.getByText("Make it yours", { exact: true })).toHaveCount(2);
  await expect(setup.getByText("The start of your help center.")).toBeVisible();
  await expect(setup.getByRole("link", { name: "Write" })).toHaveAttribute("href", `/app/${slug}/help-center/new`);
  // Picked with the keyboard, focus goes to the step (before the list), so Tab goes on to its button.
  await rows.filter({ hasText: "Publish an article" }).focus();
  await owner.keyboard.press("Enter");
  await expect(shown).toBeFocused();
  await owner.keyboard.press("Tab");
  await expect(setup.getByRole("link", { name: "Write" })).toBeFocused();
  // Its buttons are read with its step.
  await expect(setup.getByRole("link", { name: "Write" })).toHaveAccessibleDescription("Publish an article");
  // The question is asked where Ask AI is, the portal's help center: another site, in a new tab.
  await rows.filter({ hasText: "Ask the AI" }).click();
  const ask = setup.getByRole("link", { name: "Ask a question (opens in a new tab)" });
  await expect(ask).toHaveAttribute("href", `${portalUrl(slug)}/help`);
  await expect(ask).toHaveAttribute("target", "_blank");
  await checkpoint(owner, "home-new-project");
  // An import running: in progress, nothing to do on it, so the next step is shown. Opened, it says so, with its progress to view and no Import.
  const imports = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await imports.connect();
  try {
    const run = randomUUID();
    await imports.query(`INSERT INTO data_import (id, "projectId", source) SELECT $1, id, 'CANNY' FROM project WHERE slug = $2`, [run, slug]);
    await owner.reload();
    await expect(rows.first()).toHaveText("Import your data(in progress)");
    await expect(shown).toHaveText("Add your logo");
    // On a phone, a row under the step for the import, which opens it.
    const importing = setup.getByRole("button", { name: "Importing your data" });
    await expect(importing).toBeHidden();
    await owner.setViewportSize({ width: 390, height: 844 });
    await expect(importing).toBeVisible();
    expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await checkpoint(owner, "home-import-running-phone");
    await importing.click();
    await expect(shown).toHaveText("Import your data");
    await expect(shown).toBeFocused();
    await expect(importing).toHaveCount(0);
    await owner.setViewportSize({ width: 1280, height: 720 });
    await expect(setup.getByText("In progress", { exact: true })).toBeVisible();
    await expect(setup.getByRole("link", { name: "View progress" })).toHaveAttribute("href", `/app/${slug}/settings/import-export`);
    await expect(setup.getByRole("link", { name: "Import", exact: true })).toHaveCount(0);
    await expect(setup.getByRole("button", { name: "Skip", exact: true })).toHaveCount(0);
    await checkpoint(owner, "home-import-running");
    // Next step goes on to the one to do.
    await setup.getByRole("button", { name: "Next step" }).click();
    await expect(shown).toHaveText("Add your logo");
    await expect(shown).toBeFocused();
    // The import the only step left (the rest skipped): Get set up shows it, with its progress to view and no step to go on to.
    await imports.query(`UPDATE project SET "setupSkipped" = ARRAY['brand', 'article', 'ask', 'github', 'changelog', 'widget', 'support', 'sso', 'team'] WHERE slug = $1`, [slug]);
    await owner.reload();
    await expect(shown).toHaveText("Import your data");
    await expect(setup.getByText("In progress", { exact: true })).toBeVisible();
    await expect(setup.getByRole("link", { name: "View progress" })).toBeVisible();
    await expect(setup.getByRole("button", { name: "Next step" })).toHaveCount(0);
    await expect(setup.getByRole("button", { name: "Skip", exact: true })).toHaveCount(0);
    await imports.query(`UPDATE project SET "setupSkipped" = '{}' WHERE slug = $1`, [slug]);
    // One that failed stopped: to do again, saying so in the list and over the step, with Try again.
    await imports.query(`UPDATE data_import SET state = 'FAILED', "finishedAt" = now() WHERE id = $1`, [run]);
    await owner.reload();
    await expect(rows.first()).toHaveText("Import your data(stopped)Stopped");
    await expect(shown).toHaveText("Import your data");
    await expect(setup.getByText("Import stopped")).toBeVisible();
    await expect(setup.getByText("What came across so far is kept.")).toBeVisible();
    await expect(setup.getByRole("link", { name: "Try again" })).toHaveAttribute("href", `/app/${slug}/settings/import-export`);
    await checkpoint(owner, "home-import-stopped");
  } finally {
    await imports.end();
  }
  // Skip: the next step takes its place, and the skipped one is marked so in the list.
  await rows.first().click();
  await setup.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(shown).toHaveText("Add your logo");
  await expect(shown).toBeFocused();
  await expect(rows.first()).toHaveText("Import your data(skipped)Skipped");
  await expect(rows.nth(1)).toHaveAttribute("aria-current", "step");

  // On a phone: the step, then a dot a step and All steps, which opens the list.
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(rows.first()).toBeHidden();
  await expect(setup.locator("[data-dot]")).toHaveCount(10);
  await checkpoint(owner, "home-new-project-phone");
  const allSteps = setup.getByRole("button", { name: "All steps" });
  await allSteps.click();
  await expect(allSteps).toHaveAttribute("aria-expanded", "true");
  await expect(rows.first()).toBeVisible();
  // The list comes right after All steps, for Tab and for screen readers.
  await owner.keyboard.press("Tab");
  await expect(rows.first()).toBeFocused();
  await checkpoint(owner, "home-new-project-phone-all-steps");
  await rows.filter({ hasText: "Invite your team" }).click();
  await expect(shown).toHaveText("Invite your team");
  await expect(shown).toBeFocused();
  await expect(rows.first()).toBeHidden();
  // Picking the step already shown closes the list onto it too.
  await allSteps.click();
  await setup.locator('[aria-current="step"]').click();
  await expect(shown).toHaveText("Invite your team");
  await expect(shown).toBeFocused();
  await owner.setViewportSize({ width: 1280, height: 720 });

  // Feedback with nothing in it: the portal's link to copy, and New post on the portal.
  await owner.goto(`/app/${slug}/feedback`);
  await expect(owner.getByText("No feedback yet")).toBeVisible();
  await owner.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await owner.getByRole("button", { name: "Copy portal link" }).click();
  await expect(owner.getByText("Copied")).toBeVisible();
  expect(await owner.evaluate(() => navigator.clipboard.readText())).toBe(portalUrl(slug));
  await expect(owner.getByRole("main").getByRole("link", { name: "New post (on your portal)" }).last()).toHaveAttribute("href", `${portalUrl(slug)}/feedback`);
  await checkpoint(owner, "feedback-empty");

  // The changelog with nothing in it: write the first entry.
  await owner.goto(`/app/${slug}/changelog`);
  await expect(owner.getByText("No entries yet")).toBeVisible();
  await expect(owner.getByRole("link", { name: "Write the first entry" })).toHaveAttribute("href", `/app/${slug}/changelog/new`);
  await checkpoint(owner, "changelog-empty");

  // A reader's search of the docs that found nothing, before the project has anything of its own.
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  try {
    // Its query, listed in Waiting on you.
    await db.query(`INSERT INTO docs_failed_search_day ("projectId", day, query, count) SELECT id, current_date, 'pricing', 1 FROM project WHERE slug = $1`, [slug]);
    // And the rest of the first stage skipped, and single sign-on.
    await db.query(`UPDATE project SET "setupSkipped" = ARRAY['import', 'brand', 'article', 'ask', 'github', 'changelog', 'sso'] WHERE slug = $1`, [slug]);
  } finally {
    await db.end();
  }
  await owner.goto(`/app/${slug}`);
  // The first stage done (here skipped): one line, the steps done or skipped as a ring, the next step and its button.
  await expect(owner.getByRole("progressbar", { name: "Steps done" })).toHaveAttribute("aria-valuenow", "7");
  await expect(setup.getByText("Add the widget", { exact: true }).first()).toBeVisible();
  await expect(setup.getByRole("link", { name: "Get snippet" })).toHaveAttribute("href", `/app/${slug}/settings/widget`);
  await expect(shown).toBeHidden();
  await checkpoint(owner, "home-one-line");
  // Its chevron opens the whole card, the skipped step said to be skipped.
  await setup.getByRole("button", { name: "Get set up" }).click();
  await expect(shown).toHaveText("Add the widget");
  await expect(rows.filter({ hasText: "Set up SSO" })).toHaveText("Set up SSO(skipped)Skipped");
  await checkpoint(owner, "home-one-line-open");
  // Skipped from there, the card stays open on the next step.
  await setup.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(shown).toHaveText("Set up the inbox");
  await expect(shown).toBeFocused();
  await owner.setViewportSize({ width: 390, height: 844 });
  await setup.getByRole("button", { name: "Get set up" }).click();
  await expect(shown).toBeHidden();
  await checkpoint(owner, "home-one-line-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });
  // With something waiting, sample content is still offered, in that section's header (so with Get set up done too), while there's nothing of the project's own.
  await expect(waiting(owner)).toHaveText([/^“pricing”Missing from the help center · 1 searchWrite$/]);
  await expect(attention.getByRole("button", { name: "Add sample content" })).toBeVisible();
  await expect(owner.getByRole("button", { name: "Add sample content" })).toHaveCount(1);
  // The last step skipped: Get set up goes, and focus goes to the next part of Home rather than the page.
  await setup.getByRole("button", { name: "Get set up" }).click();
  await setup.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(shown).toHaveText("Invite your team");
  await setup.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(setup).toHaveCount(0);
  // The part that follows it: here the import that stopped, before Waiting on you.
  await expect(owner.getByRole("heading", { name: "The import from Canny stopped" })).toBeFocused();
});

test("Get set up's support step waits for the inbox's first email once it's on, and is done when it arrives", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/setup?step=use`);
  await expect(owner.getByRole("checkbox", { name: /^Inbox/ })).toBeChecked();
  await owner.getByRole("button", { name: "Continue" }).click();
  await owner.waitForURL(`**/app/${slug}/setup?step=brand`);

  // On (which gives it its address): still to do, waiting for the first email.
  await owner.goto(`/app/${slug}/settings/support`);
  await owner.getByRole("switch", { name: "Messages in the widget" }).click();
  await expect(owner.getByText("Messages on")).toBeVisible();
  await owner.goto(`/app/${slug}/settings/email`);
  await expect(owner.getByRole("button", { name: "Copy support address" })).toBeVisible();
  await owner.goto(`/app/${slug}`);
  const setup = owner.getByRole("region", { name: "Get set up" });
  const row = setup.getByRole("button", { name: /^Set up the inbox/ });
  await expect(row).toHaveText("Set up the inbox(to do)");
  await row.click();
  await expect(setup.getByText("Waiting for your first email")).toBeVisible();
  await expect(setup.getByRole("link", { name: "Set up" })).toHaveAttribute("href", `/app/${slug}/settings/support`);
  await checkpoint(owner, "home-support-waiting");

  // The first email in: done.
  await receive(`support@${slug}.${SUPPORT_EMAIL_DOMAIN}`, rawEmail("Kim Lee <e2e-kim@example.com>", "Hello", "Is this the right address?"));
  await owner.reload();
  await expect(row).toHaveText("Set up the inbox(done)");
  await expect(setup.getByText("Waiting for your first email")).toHaveCount(0);
});

test("a product switched off: its setup steps, numbers and what waits on the team go from Home; the rest stay", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  await api("/conversations", { email: "e2e-asker@example.com", body: "Do you have a discount for nonprofits?" });
  // Nothing in the app switches a product off yet (Project › General will): the switch, set as it would.
  await query(`UPDATE project SET "productsOff" = '{INBOX}' WHERE slug = $1`, [slug]);

  await owner.goto(`/app/${slug}`);
  const setup = owner.getByRole("region", { name: "Get set up" });
  // Nine steps left, none of them the inbox's; SSO stays, for Feedback's posts.
  await expect(setup.getByText("0 of 9 done")).toBeVisible();
  const rows = setup.getByRole("button", { name: /\((to do|done|skipped|in progress|stopped)\)$/ });
  await expect(rows.filter({ hasText: "Set up SSO" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "Set up the inbox" })).toHaveCount(0);
  // The Inbox's numbers make room for the others'.
  const numbers = owner.getByRole("region", { name: "Last 30 days" }).getByRole("group");
  await expect(numbers).toHaveCount(4);
  expect(await numbers.evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute("aria-label")))).toEqual(["Answered by AI", "Searches that found nothing", "Article views", "New posts"]);
  // The post waits to be triaged; the conversation isn't listed, nor anything opening the Inbox.
  await expect(waiting(owner).filter({ hasText: "Dark mode" })).toHaveCount(1);
  await expect(waiting(owner).filter({ hasText: "Do you have a discount" })).toHaveCount(0);
  await expect(owner.getByRole("region", { name: "Home" }).locator(`a[href^="/app/${slug}/inbox"]`)).toHaveCount(0);
  await checkpoint(owner, "home-inbox-off");
});
