import { randomUUID } from "node:crypto";

import type { Browser, Page } from "@playwright/test";

import { expect, type Locator, type Request, test } from "./fixtures";
import pg from "pg";

import { checkpoints } from "./checkpoint";
import { ownEmailDomain } from "./ses";
import { APP_URL, portalUrl } from "./env";
import { apiFor, callsTrpc, createProject, expectOneRowOfTabs, holdActions, holdNavigations, isSave, newPerson, postFeedback, signUp, skipSetup, trpcRequest } from "./helpers";
import { latestEmailTo } from "./mail";

test("a team collects feedback, merges a duplicate and plans it", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;

  // The team creates a project.
  const team = await signUp(browser, APP_URL, "Tess Team");
  await team.goto("/app/new");
  await team.getByLabel("Name").fill("Acme");
  await team.getByLabel("URL").fill(slug);
  // The portal's address shows as it's typed.
  await expect(team.getByText(`Your portal will be ${new URL(portalUrl(slug)).host}`, { exact: true })).toBeVisible();
  await checkpoint(team, "team-new-project-form");
  await team.getByRole("button", { name: "Create project" }).click();
  await skipSetup(team, slug);
  await checkpoint(team, "team-new-project");

  // Two people post on the portal; the second also upvotes the first post.
  const ada = await signUp(browser, portalUrl(slug), "Ada");
  await ada.goto("/feedback/feature-requests");
  await postFeedback(ada, "Dark mode");
  await checkpoint(ada, "portal-first-post");

  const bo = await signUp(browser, portalUrl(slug), "Bo");
  await bo.goto("/feedback/feature-requests");
  await postFeedback(bo, "Night theme for the editor");
  await checkpoint(bo, "portal-two-posts");
  await bo.getByRole("link", { name: "Dark mode" }).click();
  // The board list has vote buttons too: vote only once the post page is open.
  await bo.waitForURL(/\/feedback\/[a-z0-9-]+\/dark-mode-1$/);
  await bo.getByRole("button", { name: "Upvote" }).click();
  await expect(bo.getByRole("button", { name: "Upvoted" })).toHaveText("Upvoted2");

  // The sidebar counts the posts waiting for triage (Open), where the team works.
  await team.goto(`/app/${slug}/p/2`);
  // With no description and nothing said yet, nothing says so: the reply box is right there.
  await expect(team.getByRole("region", { name: "Comments" })).toHaveText(/^Reply/);
  await expect(team.getByText("No description.")).toHaveCount(0);
  // A note alone is counted as one, with nothing before it.
  await team.getByRole("tab", { name: "Internal note" }).click();
  await team.getByRole("textbox", { name: "Comment" }).fill("Check with Ada.");
  await team.getByRole("button", { name: "Add note" }).click();
  await expect(team.getByRole("region", { name: "Comments" }).getByRole("heading")).toHaveText("1 internal note");
  const feedbackItem = team.locator('[data-slot="sidebar-menu-item"]').filter({ has: team.getByRole("link", { name: "Feedback", exact: true }) });
  await expect(feedbackItem).toContainText("2 to triage");
  await expect(team.getByRole("link", { name: "Feedback", exact: true }).first()).toHaveAccessibleDescription("2 to triage");
  // J and K step to the older post and back (by number). Not while a list of choices is open: a letter there picks one.
  await team.getByLabel("Status", { exact: true }).click();
  await expect(team.getByRole("listbox")).toBeVisible();
  await team.keyboard.press("j");
  // A step would have gone by now (it's not instant: wait for one, and expect none).
  await expect(team.waitForURL(`**/app/${slug}/p/1`, { timeout: 1500 })).rejects.toThrow();
  await team.keyboard.press("Escape");
  await expect(team.getByRole("listbox")).toBeHidden();
  // Closed but still focused, its letters still pick an option: not a step either.
  await team.keyboard.press("j");
  await expect(team.waitForURL(`**/app/${slug}/p/1`, { timeout: 1500 })).rejects.toThrow();
  // Away from it, as clicking elsewhere would.
  await team.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await team.keyboard.press("j");
  await team.waitForURL(`**/app/${slug}/p/1`);
  await team.keyboard.press("k");
  await team.waitForURL(`**/app/${slug}/p/2`);
  // The team merges the duplicate into the original, from the pane header's actions…
  await team.getByRole("button", { name: "Merge into…" }).click();
  await team.getByRole("button", { name: /Dark mode/ }).click();
  await checkpoint(team, "team-merge-confirm", { fullPage: false });
  const merged = trpcRequest(team, "posts.merge");
  await team.getByRole("dialog").getByRole("button", { name: "Merge", exact: true }).click();
  await merged;
  await team.waitForURL(`**/app/${slug}/p/1`);
  // The merged duplicate no longer waits for triage.
  await expect(feedbackItem).toContainText("1 to triage");

  // …then answers and plans it, emailing the answer to its voters: Ada and Bo, whose addresses their sign-ups verified.
  // Before the page's scripts load, the switch and the Internal note tab show they would do nothing yet, so a click
  // then waits for them.
  let load!: () => void;
  const loaded = new Promise<void>((resolve) => (load = resolve));
  await team.route("**/_next/static/chunks/**/*.js", async (route) => {
    await loaded;
    await route.fallback();
  });
  await team.reload({ waitUntil: "commit" });
  const emailVoters = team.getByRole("switch", { name: "Email 2 voters" });
  await expect(emailVoters).toBeDisabled();
  await expect(team.getByRole("tab", { name: "Internal note" })).toBeDisabled();
  await checkpoint(team, "team-reply-before-scripts");
  load();
  await emailVoters.check();
  await team.getByRole("textbox", { name: "Comment" }).fill("Thanks! We're on it.");
  await expect(team.getByRole("button", { name: "Comment and email" })).toBeVisible();
  await checkpoint(team, "team-reply-email-voters");
  // While it's sent, and till the page's refresh makes its box afresh, the Internal note tab is off too: the box's reset
  // would undo a pick made meanwhile.
  const sending = await holdActions(team);
  const refreshing = await holdNavigations(team, /\/p\/1\?_rsc=/);
  await team.getByRole("button", { name: "Comment and email" }).click();
  await expect(team.getByRole("tab", { name: "Internal note" })).toBeDisabled();
  const sent = team.waitForResponse((response) => callsTrpc(response.request(), "comments.create"));
  await sending();
  await sent;
  await expect(team.getByRole("tab", { name: "Internal note" })).toBeDisabled();
  await refreshing();
  const reply = await latestEmailTo(ada.email, { subject: /^Re: Dark mode$/ });
  expect(reply.text).toContain("Thanks! We're on it.");
  // The post's card (its votes, board and status) and the team's tag on the reply.
  expect(reply.text.replace(/\s+/g, " ")).toMatch(/\d+ votes? Feature requests Dark mode \w[\w ]* Tess Team Acme team Thanks! We're on it\./);
  // And a note only the team sees.
  await expect(team.getByText("Thanks! We're on it.")).toBeVisible();
  await team.getByRole("tab", { name: "Internal note" }).click();
  await expect(team.getByRole("button", { name: "Add note" })).toBeVisible();
  await team.getByRole("textbox", { name: "Comment" }).fill("Acme asked for this on their call too.");
  await team.getByRole("button", { name: "Add note" }).click();
  await expect(team.getByRole("listitem").filter({ hasText: "Acme asked for this on their call too." })).toContainText("Internal note");
  await expect(team.getByRole("tab", { name: "Reply" })).toHaveAttribute("aria-selected", "true");
  await team.getByLabel("Status", { exact: true }).click();
  await team.getByRole("option", { name: "Planned" }).click();
  // Asked first: it emails its people.
  await team.getByRole("alertdialog").getByRole("button", { name: "Mark planned" }).click();
  // Saved once the toast shows; the portal is opened only after that.
  await expect(team.getByText("Status: Planned")).toBeVisible();
  // Its properties, beside it: who looks after it, and when it's expected.
  const properties = team.getByRole("complementary", { name: "Properties" });
  await properties.getByRole("combobox", { name: "Owner" }).click();
  const ownerSaved = trpcRequest(team, "posts.update");
  await team.getByRole("option", { name: "Tess Team" }).click();
  await ownerSaved;
  await expect(team.getByText("Owner: Tess Team")).toBeVisible();
  // The month after this one: always among the next two years'.
  const next = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  await properties.getByRole("combobox", { name: "ETA" }).click();
  const etaSaved = trpcRequest(team, "posts.update");
  await team.getByRole("option", { name: next }).click();
  await etaSaved;
  // Readers see it too: the toast says so.
  await expect(team.getByText(`ETA: ${next}, shown on the portal`)).toBeVisible();
  // Who asked for it: its voters, Bo (the duplicate's vote, moved over) and Ada, the latest first.
  await expect(properties.getByRole("list", { name: "Voters" }).getByRole("listitem")).toHaveText([/Bo$/, /Ada$/]);
  // The change is in the post's activity, after the team's answer: who made it, from what to what.
  await expect(team.getByRole("region", { name: "Comments" }).getByRole("listitem").last()).toContainText("Tess Team moved it to Planned");
  // Its title is in the pane header, after the way back to the list, and large over the post; the post merged into
  // it is listed.
  await expect(team.locator('[data-slot="pane-header"]').getByRole("link", { name: "All posts" })).toHaveAttribute("href", `/app/${slug}/feedback?status=all`);
  const heading = team.getByRole("heading", { name: "Dark mode", level: 1 });
  await expect(heading).toBeVisible();
  await expect(team.getByRole("main").locator("p", { hasText: /^Dark mode$/ })).toHaveCSS("font-size", "28px");
  // The post is Feedback's: the sidebar keeps Feedback marked on its page.
  await expect(team.locator('[data-slot="sidebar"][data-state]').getByRole("link", { name: /^Feedback/ })).toHaveAttribute("data-active");
  expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(0);
  await expect(team.locator("main > header")).toBeHidden();
  await expect(properties.getByRole("list", { name: "Merged posts" }).getByRole("link")).toHaveText(["#2 Night theme for the editor"]);
  await checkpoint(team, "team-planned");
  // On a phone its properties come first, folded to a line (status, owner, ETA) that opens them; then the post and its
  // activity; then its voters, as faces (how many is read aloud only: the post's "▲ N votes" says it), and their names.
  await team.setViewportSize({ width: 390, height: 844 });
  const comments = (await team.getByRole("region", { name: "Comments" }).boundingBox())!;
  const fold = (await team.getByRole("button", { name: "Show properties" }).boundingBox())!;
  expect(fold.y + fold.height).toBeLessThanOrEqual(comments.y);
  await expect(properties.getByRole("combobox", { name: "Owner" })).toBeHidden();
  // (After the post in the page's order too, so the keyboard meets them where they're seen.)
  const phoneVoters = team.getByRole("main").getByRole("group", { name: "Voters" });
  expect((await phoneVoters.boundingBox())!.y).toBeGreaterThanOrEqual(comments.y + comments.height);
  await expect(phoneVoters).toContainText("2 voters");
  await expect(phoneVoters.getByText("2 voters")).toHaveClass(/\bsr-only\b/);
  // Its rows name themselves: no "Properties" over them.
  await expect(properties.getByRole("heading", { name: "Properties" })).toHaveCount(0);
  await expect(team.getByRole("main").getByRole("list", { name: "Voters" }).getByRole("listitem")).toHaveText([/Bo$/, /Ada$/]);
  // From the top: scrolled, the full-page shot draws the top bar where the window was.
  await team.evaluate(() => window.scrollTo(0, 0));
  await checkpoint(team, "team-post-phone", { toasts: false });
  await team.setViewportSize({ width: 1280, height: 720 });
  // The merged one says where it went, without the votes and comments that moved there.
  await team.goto(`/app/${slug}/p/2`);
  await expect(team.getByRole("heading", { name: "Night theme for the editor", level: 1 })).toBeVisible();
  await expect(team.getByText("Its votes and comments moved there")).toBeVisible();
  await expect(team.getByRole("paragraph").filter({ hasText: "#2 · Bo · " })).toHaveText(/#2 · Bo · [^·]+$/);
  await expect(team.getByRole("region", { name: "Comments" })).toHaveCount(0);
  await checkpoint(team, "team-post-merged");

  // People on the portal see one post with both votes, the team's answer and the status.
  await bo.goto("/feedback/feature-requests/night-theme-for-the-editor-2");
  await expect(bo).toHaveURL(/\/feedback\/[a-z0-9-]+\/dark-mode-1$/);
  // Bo voted for both, so counts once: Ada + Bo.
  await expect(bo.getByRole("button", { name: "Upvoted" })).toHaveText("Upvoted2");
  await expect(bo.getByText("Thanks! We're on it.")).toBeVisible();
  await expect(bo.getByText("Acme asked for this on their call too.")).toHaveCount(0);
  await expect(bo.getByText("Team", { exact: true })).toBeVisible();
  await expect(bo.getByText("Planned").first()).toBeVisible();
  await checkpoint(bo, "portal-merged-post");

  // The board's status filter finds it under Planned only.
  await bo.goto("/feedback/feature-requests?status=planned");
  await expect(bo.getByRole("link", { name: "Dark mode" })).toBeVisible();
  // Its status above the title, in Planned's colour.
  const label = bo.getByRole("main").getByRole("listitem").filter({ hasText: "Dark mode" }).getByText("Planned", { exact: true });
  const plannedColor = await bo.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("span"));
    probe.style.color = "var(--status-planned)";
    return getComputedStyle(probe).color;
  });
  expect(plannedColor).not.toBe("rgba(0, 0, 0, 0)");
  await expect(label).toHaveCSS("color", plannedColor);
  await bo.goto("/feedback/feature-requests?status=open");
  await expect(bo.getByRole("link", { name: "Dark mode" })).toHaveCount(0);
  await checkpoint(bo, "portal-filtered");

  // The portal's roadmap shows it as planned, with both votes.
  await bo.getByRole("navigation", { name: "Portal" }).getByRole("link", { name: "Roadmap" }).click();
  const planned = bo.getByRole("region", { name: "Planned" });
  await expect(planned.getByRole("link", { name: "Dark mode" })).toHaveAttribute("href", "/feedback/feature-requests/dark-mode-1");
  const card = planned.getByRole("listitem").filter({ hasText: "Dark mode" });
  await expect(card).toContainText("Feature requests");
  await expect(card.getByRole("button", { name: "Remove vote" })).toHaveText("2");
  await expect(bo.getByRole("region", { name: "In progress" })).toContainText("Nothing here yet.");
  await checkpoint(bo, "portal-roadmap");

  // So does the team's feedback list; the merged duplicate isn't listed.
  await team.goto(`/app/${slug}/feedback?status=planned`);
  await expect(team.getByRole("link", { name: /Dark mode/ })).toBeVisible();
  // A link from when the list was the project's first page still finds it, filters and all.
  await team.goto(`/app/${slug}?status=open`);
  await team.waitForURL(`**/app/${slug}/feedback?status=open`);
  await expect(team.getByRole("link", { name: /Dark mode/ })).toHaveCount(0);
  // Feedback opens on what needs triage: nothing now. Each status is a tab with its count.
  await team.goto(`/app/${slug}/feedback`);
  const tabs = team.getByRole("navigation", { name: "Statuses" });
  await expect(tabs.getByRole("link", { name: "Needs triage 0" })).toHaveAttribute("aria-current", "page");
  await expect(team.getByText("Nothing to triage")).toBeVisible();
  // Possible duplicates is a tab only while there are some (or it's open: duplicates.spec.ts).
  await expect(tabs.getByRole("link", { name: /^Possible duplicates/ })).toHaveCount(0);
  await tabs.getByRole("link", { name: "Planned 1" }).click();
  await team.waitForURL(`**/app/${slug}/feedback?status=planned`);
  // A search looks in titles and descriptions, on the tab it's typed on.
  const search = team.getByRole("searchbox", { name: "Search feedback" });
  await search.fill("dark");
  await search.press("Enter");
  await team.waitForURL(`**/app/${slug}/feedback?status=planned&q=dark`);
  await expect(team.getByRole("link", { name: /Dark mode/ })).toBeVisible();
  await search.fill("light");
  await search.press("Enter");
  await expect(team.getByText("No posts match")).toBeVisible();
  // The list's pane header: the view's title, the search and Filters in a row, the status pills in a row of their own
  // under it; beside it Feedback's menu: its views and boards with their counts, the one open marked (the statuses are
  // the pills only).
  await team.setViewportSize({ width: 1920, height: 1080 });
  await team.goto(`/app/${slug}/feedback?status=all`);
  const filtersButton = team.getByRole("button", { name: /^Filters/ });
  const tabsBox = (await tabs.boundingBox())!;
  const searchBox = (await search.boundingBox())!;
  await expect(team.getByRole("heading", { name: "All posts", level: 1 })).toBeVisible();
  expect(tabsBox.y).toBeGreaterThanOrEqual(searchBox.y + searchBox.height);
  expect((await filtersButton.boundingBox())!.y).toBeLessThan(tabsBox.y);
  const menu = team.getByRole("navigation", { name: "Feedback" });
  await expect(menu.getByRole("link", { name: "All posts 1" })).toHaveAttribute("aria-current", "page");
  await expect(menu.getByRole("link", { name: /^(Needs triage|Planned)/ })).toHaveCount(0);
  await expect(tabs.getByRole("link", { name: "Planned 1" })).toHaveAttribute("href", `/app/${slug}/feedback?status=planned`);
  await expect(menu.getByRole("link", { name: "Feature requests 1" })).toHaveAttribute("href", `/app/${slug}/feedback?board=feature-requests&status=all`);
  await expect(menu.getByRole("link", { name: "Roadmap" })).toHaveAttribute("href", `/app/${slug}/feedback/roadmap`);
  await checkpoint(team, "team-feedback-toolbar-wide");
  await team.setViewportSize({ width: 1280, height: 720 });
  // Trending: the most votes this week first; the tab and the search stay. The board, voters and sort are under Filters.
  await filtersButton.click();
  await checkpoint(team, "team-feedback-filters");
  await team.getByRole("combobox", { name: "Sort" }).click();
  await team.getByRole("option", { name: "Trending" }).click();
  await team.waitForURL(`**/app/${slug}/feedback?status=all&sort=trending`);
  await expect(tabs.getByRole("link", { name: "All 1" })).toHaveAttribute("href", `/app/${slug}/feedback?sort=trending&status=all`);
  await expect(team.getByRole("link", { name: /Night theme/ })).toHaveCount(0);
  // A status without a tab (an old link to Closed, say) lists All.
  await team.goto(`/app/${slug}/feedback?status=closed`);
  await expect(tabs.getByRole("link", { name: "All 1" })).toHaveAttribute("aria-current", "page");
  // The menu marks All posts too (the address has no status of its own there).
  await expect(menu.getByRole("link", { name: "All posts 1" })).toHaveAttribute("aria-current", "page");
  await expect(team.getByRole("link", { name: /Dark mode/ })).toBeVisible();
  // A row shows values, no form controls: who posted it and its board in its line, its status's menu.
  const row = team.getByRole("main").getByRole("listitem").filter({ hasText: "Dark mode" });
  await expect(row).toContainText("Ada·Feature requests·");
  await expect(row.getByText("Feature requests", { exact: true }).filter({ visible: true })).toHaveCount(1);
  // On a phone the board is a line of its own over the title, in sentence case.
  await team.setViewportSize({ width: 390, height: 844 });
  const phoneBoard = row.getByText("Feature requests", { exact: true }).filter({ visible: true });
  await expect(phoneBoard).toHaveCSS("text-transform", "none");
  expect((await phoneBoard.boundingBox())!.y).toBeLessThan((await row.getByRole("link", { name: "Dark mode" }).boundingBox())!.y);
  await team.setViewportSize({ width: 1280, height: 720 });
  await expect(row.getByRole("combobox")).toHaveCount(0);
  await row.getByRole("button", { name: "Status: Planned" }).click();
  await checkpoint(team, "team-feedback-status-menu");
  await team.getByRole("menuitemradio", { name: "In progress" }).click();
  // Picked, the menu closes.
  await expect(team.getByRole("menu")).toHaveCount(0);
  // Asked first: it emails Ada. While the change is on its way, the button keeps focus (disabled, still focusable).
  const release = await holdActions(team);
  const confirm = team.getByRole("alertdialog").getByRole("button", { name: "Mark in progress" });
  const changed = trpcRequest(team, "posts.update");
  await confirm.click();
  await changed;
  await expect(confirm).toHaveAttribute("aria-disabled", "true");
  await expect(confirm).toBeFocused();
  await release();
  await expect(team.getByText("Status: In progress")).toBeVisible();
  await expect(row.getByRole("button", { name: "Status: In progress" })).toBeVisible();
  await checkpoint(team, "team-feedback-list");
  // One board's list doesn't say the board on each row (its title does).
  await menu.getByRole("link", { name: "Feature requests 1" }).click();
  await team.waitForURL(`**/app/${slug}/feedback?board=feature-requests&status=all`);
  await expect(row).toContainText("Ada·");
  await expect(row).not.toContainText("Feature requests");
  // Its other tabs keep the board's link marked, as the section (the pill is the page).
  await tabs.getByRole("link", { name: /^Planned/ }).click();
  await team.waitForURL(`**/app/${slug}/feedback?board=feature-requests&status=planned`);
  await expect(menu.getByRole("link", { name: /^Feature requests/ })).toHaveAttribute("aria-current", "true");
});

test("Feedback's statuses are one row of tabs at laptop width and on a phone: too narrow, it scrolls sideways to the current one", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  // Counts of two digits, as a team's are.
  const api = await apiFor(team, slug);
  for (let i = 1; i <= 10; i++) {
    await api("/posts", { board: "feature-requests", title: `Idea number ${i}` });
  }
  const tabs = team.getByRole("navigation", { name: "Statuses" });
  // At laptop width the pills have a row of their own under the view's title, the search, Filters and New post: every
  // one is whole and in the window, Possible duplicates too, none scrolled out of sight.
  await team.setViewportSize({ width: 1280, height: 720 });
  await team.goto(`/app/${slug}/feedback?show=duplicates`);
  await expect(team.getByRole("heading", { name: "Possible duplicates", level: 1 })).toBeVisible();
  await expect(tabs.getByRole("link")).toHaveCount(7);
  await expect.poll(() => tabs.evaluate((row) => row.scrollWidth - row.clientWidth)).toBeLessThanOrEqual(0);
  const viewport = team.viewportSize()!;
  for (const pill of await tabs.getByRole("link").all()) {
    const box = (await pill.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  }
  await checkpoint(team, "feedback-1280-duplicates", { fullPage: false });
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    await team.setViewportSize({ width, height });
    await team.goto(`/app/${slug}/feedback`);
    await expectOneRowOfTabs(team, tabs);
    await checkpoint(team, `feedback-${width}`, { fullPage: false });
  }
  // On a phone the row fades out at the end that has more, and a mouse's wheel scrolls it, not the page.
  await expect(tabs).toHaveAttribute("data-more", "end");
  expect(await tabs.evaluate((row) => getComputedStyle(row).maskImage)).toContain("linear-gradient");
  await tabs.hover();
  await team.mouse.wheel(0, 200);
  await expect.poll(() => tabs.evaluate((row) => row.scrollLeft)).toBeGreaterThan(0);
  expect(await team.evaluate(() => window.scrollY)).toBe(0);
  await expect(tabs).toHaveAttribute("data-more", "both");
  // A tab partly past the row's end, under the fade, is clicked where it is: it opens.
  const all = tabs.getByRole("link", { name: "All 10" });
  await all.evaluate((tab: HTMLElement) => {
    const row = tab.parentElement!;
    row.scrollLeft = tab.offsetLeft + tab.offsetWidth - row.clientWidth - 20;
  });
  const partly = (await all.boundingBox())!;
  await team.mouse.click(partly.x + partly.width / 2, partly.y + partly.height / 2);
  await team.waitForURL(`**/app/${slug}/feedback?status=all`);
  // A tab reached with the keyboard is scrolled clear of the fade (2rem) at the row's end, even one already in the
  // row's width (10px from its end, under the fade): Tab from the tab before it, which is keyboard focus
  // (`:focus-visible`) whatever the last click was. From a page that's settled: the row scrolled to the current tab
  // first (centred, or as near as the row's end allows), so that can't move it again after the scroll set here.
  await team.goto(`/app/${slug}/feedback?status=all`);
  await expect
    .poll(() =>
      all.evaluate((tab: HTMLElement) => {
        const row = tab.parentElement!;
        const centred = Math.min(Math.max(0, tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2), row.scrollWidth - row.clientWidth);
        return Math.abs(row.scrollLeft - centred);
      }),
    )
    .toBeLessThanOrEqual(1);
  // (Completed, a tab with one after it: the row can scroll it past the fade. All, the last, ends the row.)
  const completed = tabs.getByRole("link", { name: "Completed 0" });
  await tabs.getByRole("link", { name: "In progress 0" }).focus();
  await completed.evaluate((tab: HTMLElement) => {
    const row = tab.parentElement!;
    row.scrollLeft = tab.offsetLeft + tab.offsetWidth - row.clientWidth + 10;
  });
  await team.keyboard.press("Tab");
  await expect(completed).toBeFocused();
  expect(await completed.evaluate((tab) => tab.matches(":focus-visible"))).toBe(true);
  const [focused, row] = [(await completed.boundingBox())!, (await tabs.boundingBox())!];
  expect(focused.x + focused.width).toBeLessThanOrEqual(row.x + row.width - 32 + 1);
  // On a phone the last tab is past the window's edge: opened, the row is scrolled to it.
  await team.goto(`/app/${slug}/feedback?show=duplicates`);
  await expect(tabs.getByRole("link", { name: "Possible duplicates 0" })).toHaveAttribute("aria-current", "page");
  await expectOneRowOfTabs(team, tabs);
  await expect(tabs).toHaveAttribute("data-more", "start");
  await checkpoint(team, "feedback-390-last-tab", { fullPage: false });
  // So it is when the list comes back from a post opened in its place.
  await team.goto(`/app/${slug}/feedback?show=duplicates&post=1`);
  await expect(tabs).toBeHidden();
  await team.getByRole("link", { name: "Close" }).click();
  await expect(tabs).toBeVisible();
  await expectOneRowOfTabs(team, tabs);

  // Pinch-zoom (a wheel with Ctrl) is the browser's, not the row's.
  await team.goto(`/app/${slug}/feedback`);
  // The fade is set by the effect that listens to the wheel: once it's there, so is the listener (the page is hydrated).
  await expect(tabs).toHaveAttribute("data-more", "end");
  const pinch = await tabs.evaluate((row) => {
    const event = new WheelEvent("wheel", { deltaY: 200, ctrlKey: true, cancelable: true });
    row.dispatchEvent(event);
    return { prevented: event.defaultPrevented, left: row.scrollLeft };
  });
  expect(pinch).toEqual({ prevented: false, left: 0 });
  // A wheel that counts in pages (Firefox can) scrolls the row by its width, not a pixel.
  const paged = await tabs.evaluate((row) => {
    row.dispatchEvent(new WheelEvent("wheel", { deltaY: 1, deltaMode: WheelEvent.DOM_DELTA_PAGE, cancelable: true }));
    const left = row.scrollLeft;
    row.scrollLeft = 0;
    return left;
  });
  expect(paged).toBeGreaterThan(100);
  // The fade follows the counts: in a window where the row is 3px too wide, a post out of Needs triage (10 to 9)
  // makes it fit, though the row itself is the same size.
  // (Widened until the row is 3px short, as it settles.)
  let width = 390;
  for (let over = await tabs.evaluate((row) => row.scrollWidth - row.clientWidth); over !== 3; ) {
    width += over - 3;
    await team.setViewportSize({ width, height: 844 });
    await expect.poll(() => tabs.evaluate((row) => row.scrollWidth - row.clientWidth)).not.toBe(over);
    over = await tabs.evaluate((row) => row.scrollWidth - row.clientWidth);
  }
  await expect(tabs).toHaveAttribute("data-more", "end");
  const idea = team.getByRole("main").getByRole("listitem").filter({ hasText: "Idea number 10" });
  await idea.getByRole("button", { name: "Status: Open" }).click();
  await team.getByRole("menuitemradio", { name: "Planned" }).click();
  await expect(tabs.getByRole("link", { name: "Needs triage 9" })).toBeVisible();
  await expect(tabs).not.toHaveAttribute("data-more");
});

test("Feedback's menu: beside its pages from tablet width up, a drawer on a phone; its + adds a board", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  await team.setViewportSize({ width: 1280, height: 800 });
  await team.goto(`/app/${slug}/feedback`);
  const menu = team.getByRole("navigation", { name: "Feedback" });
  // Needs triage, a status tab: All posts is marked as the section, not the page (the pill is the page).
  await expect(menu.getByRole("link", { name: /^All posts/ })).toHaveAttribute("aria-current", "true");
  // A board added in Settings is listed under Boards with its posts' count; boards aren't added here.
  await expect(menu.getByRole("button", { name: "Add a board" })).toHaveCount(0);
  await team.goto(`/app/${slug}/settings/boards-tags`);
  await team.getByRole("button", { name: "New board" }).click();
  await team.getByRole("dialog", { name: "New board" }).getByLabel("Name").fill("Bug reports");
  await team.getByRole("dialog", { name: "New board" }).getByRole("button", { name: "Create board" }).click();
  await expect(team.getByText("Board created")).toBeVisible();
  await team.goto(`/app/${slug}/feedback`);
  await expect(menu.getByRole("link", { name: "Bug reports 0" })).toHaveAttribute("href", `/app/${slug}/feedback?board=bug-reports&status=all`);
  // A board's posts: the board's link is the open one, and the list's title says which.
  await menu.getByRole("link", { name: "Bug reports 0" }).click();
  await team.waitForURL(`**/app/${slug}/feedback?board=bug-reports&status=all`);
  await expect(menu.getByRole("link", { name: "Bug reports 0" })).toHaveAttribute("aria-current", "page");
  await expect(menu.getByRole("link", { name: /^All posts/ })).not.toHaveAttribute("aria-current");
  await expect(team.getByRole("heading", { name: "Bug reports", level: 1 })).toBeAttached();
  // The menu is on the Boards page and the Roadmap too, marking it.
  await menu.getByRole("link", { name: "All boards" }).click();
  await team.waitForURL(`**/app/${slug}/feedback/boards`);
  await expect(menu.getByRole("link", { name: "All boards" })).toHaveAttribute("aria-current", "page");
  await checkpoint(team, "feedback-menu-boards");
  // On a phone the menu is a drawer from the pane header's button; a link in it goes there and closes it.
  await team.setViewportSize({ width: 390, height: 844 });
  await team.goto(`/app/${slug}/feedback`);
  await expect(menu).toBeHidden();
  await team.getByRole("button", { name: "Open the menu" }).click();
  const drawer = team.getByRole("dialog", { name: "Feedback" });
  await expect(drawer.getByRole("link", { name: /^All posts/ })).toHaveAttribute("aria-current", "true");
  await checkpoint(team, "feedback-menu-phone");
  await drawer.getByRole("link", { name: "Roadmap" }).click();
  await team.waitForURL(`**/app/${slug}/feedback/roadmap`);
  await expect(drawer).toBeHidden();
  await expect(team.getByRole("heading", { name: "Roadmap", level: 1 })).toBeVisible();
});

test("long lists load 50 posts at a time, keeping the place in the address", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  // 51 posts, "Idea 1" the oldest: with one vote each, the newest come first and it's the one on page two.
  await api("/posts", { board: "feature-requests", title: "Idea 1" });
  for (let start = 2; start <= 51; start += 10) {
    const numbers = Array.from({ length: 10 }, (_, i) => start + i);
    await Promise.all(numbers.map((n) => api("/posts", { board: "feature-requests", title: `Idea ${n}` })));
  }

  const portal = await signUp(browser, portalUrl(slug), "Ada");
  for (const [page, list] of [
    [portal, "/feedback/feature-requests"],
    [team, `/app/${slug}/feedback`],
  ] as const) {
    await page.goto(list);
    await expect(page.getByRole("link", { name: "Idea 51", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Idea 1", exact: true })).toHaveCount(0);
    await page.getByRole("link", { name: "Load more" }).click();
    await page.waitForURL(/\?page=2$/);
    await expect(page.getByRole("link", { name: "Idea 1", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Load more" })).toHaveCount(0);
    await checkpoint(page, page === portal ? "portal-board-page-two" : "team-feedback-page-two");
    // Back from a post on page two comes back to the whole list (the team's opens in the pane, page two kept).
    await page.getByRole("link", { name: "Idea 1", exact: true }).click();
    await page.waitForURL((url) => (page === team ? url.search.includes("post=1") : !url.search.includes("page")));
    await page.goBack();
    await expect(page.getByRole("link", { name: "Idea 1", exact: true })).toBeVisible();
  }
  // On page two too, a board's tab reorders the list where it is: scrolled to the tabs, the page doesn't jump to its top.
  await expect(portal).toHaveURL(/\?page=2$/);
  const sort = portal.getByRole("navigation", { name: "Sort" });
  await sort.evaluate((nav) => window.scrollTo(0, nav.getBoundingClientRect().top + window.scrollY - 100));
  const scrolled = await portal.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(0);
  await sort.getByRole("link", { name: "Top" }).click();
  await portal.waitForURL(/\?sort=top$/);
  await expect(portal.getByRole("link", { name: "Load more" })).toBeVisible();
  await expect.poll(() => portal.evaluate(() => window.scrollY)).toBe(scrolled);
  // Opened by the address (`?new`) and closed, New idea stays shut on the next page: Load more doesn't carry `new` (nor `title`).
  await portal.goto("/feedback/feature-requests?new");
  await expect(portal.getByRole("dialog", { name: "Share an idea" })).toBeVisible();
  await portal.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(portal.getByRole("dialog")).toHaveCount(0);
  await portal.getByRole("link", { name: "Load more" }).click();
  await portal.waitForURL(/\/feedback\/feature-requests\?page=2$/);
  await expect(portal.getByRole("link", { name: "Idea 1", exact: true })).toBeVisible();
  await expect(portal.getByRole("dialog")).toHaveCount(0);
  // All, with more to load and statuses mixed, isn't grouped yet: each row's status shows as its pill.
  // (#2: on page one; #1, the oldest, is on page two.)
  await api("/posts/2", { status: "planned" }, "PATCH");
  await team.goto(`/app/${slug}/feedback?status=all`);
  await expect(team.getByRole("link", { name: "Load more" })).toBeVisible();
  const planned = team.getByRole("main").getByRole("listitem").getByRole("button", { name: "Status: Planned" });
  await expect(planned).toHaveText(/Planned/);
  await expect(team.getByRole("region", { name: "Planned" })).toHaveCount(0);
});

test("a board opens on the ideas not done yet, the latest shipped in one line, the status menu with counts; its box finds similar ideas", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  await api("/posts", { board: "feature-requests", title: "Export to CSV" });
  await api("/posts/2", { status: "completed" }, "PATCH");
  await api("/posts", { board: "feature-requests", title: "Email notifications arrive twice" });
  await api("/posts/3", { status: "completed" }, "PATCH");

  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.goto("/feedback/feature-requests");
  const main = visitor.getByRole("main");
  // The list has what's not done yet; the latest shipped is one line beside it, with the day it shipped.
  await expect(main.getByRole("link", { name: "Dark mode" })).toBeVisible();
  const shipped = main.getByRole("region", { name: "Recently shipped" });
  await expect(shipped).toHaveText(/^Shipped \d{1,2} [A-Z][a-z]{2,3}: Email notifications arrive twice$/);
  await expect(main.getByRole("link", { name: "Export to CSV" })).toHaveCount(0);
  await checkpoint(visitor, "portal-board-recently-shipped");
  // Every one that shipped is in the status menu: each status with its ideas on the board, the one shown ticked.
  const status = main.getByRole("button", { name: /^Status: / });
  await expect(status).toHaveAccessibleName("Status: Not done yet, 1 idea");
  await status.click();
  const menu = visitor.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText(["Not done yet1", "Open1", "Completed2", "Every idea3"]);
  await expect(menu.getByRole("menuitem", { name: /^Not done yet/ })).toHaveAttribute("aria-current", "true");
  await checkpoint(visitor, "portal-board-status-menu");
  await menu.getByRole("menuitem", { name: /^Completed/ }).click();
  await visitor.waitForURL(/\?status=completed$/);
  await expect(main.getByRole("listitem").getByRole("heading", { level: 2 })).toHaveCount(2);
  await expect(main.getByRole("link", { name: "Export to CSV" })).toBeVisible();
  await expect(status).toHaveAccessibleName("Status: Completed, 2 ideas");
  // Back to the default list from the menu: no status in the address.
  await status.click();
  await menu.getByRole("menuitem", { name: /^Not done yet/ }).click();
  await visitor.waitForURL(/\/feedback\/feature-requests$/);
  await expect(main.getByRole("listitem").getByRole("heading", { level: 2 })).toHaveText(["Dark mode"]);
  await visitor.setViewportSize({ width: 390, height: 844 });
  await checkpoint(visitor, "portal-board-recently-shipped-phone");
  await visitor.setViewportSize({ width: 1280, height: 720 });
  // Signed out, New idea's box takes an idea and shows the similar ones as it's typed.
  await visitor.getByRole("button", { name: "New post" }).click();
  const box = visitor.getByRole("dialog", { name: "Share an idea" });
  await box.getByLabel("Title").fill("Dark theme");
  await expect(box.getByRole("status").filter({ hasText: "Already posted? Vote on it instead:" })).toContainText("Dark mode");
  await checkpoint(visitor, "portal-board-share-idea");
  // The similar ideas come after the box's button, for the keyboard too: Tab from the title reaches the button first.
  await box.getByLabel("Title").focus();
  await visitor.keyboard.press("Tab");
  await expect(box.getByRole("button", { name: "Sign in to post" })).toBeFocused();
  // Signing in to post (Enter does it too) comes back to the board as it was: its sort, and the idea in the box.
  await visitor.goto("/feedback/feature-requests?sort=new");
  await visitor.getByRole("button", { name: "New post" }).click();
  await box.getByLabel("Title").fill("Dark theme");
  await box.getByLabel("Title").press("Enter");
  await visitor.waitForURL(/\/sign-in\?next=/);
  expect(new URL(visitor.url()).searchParams.get("next")).toBe("/feedback/feature-requests?sort=new&title=Dark+theme");
  // Back with the title, the box is open with it.
  await visitor.goto("/feedback/feature-requests?sort=new&title=Dark+theme");
  await expect(box.getByLabel("Title")).toHaveValue("Dark theme");
  await visitor.keyboard.press("Escape");
  // Without JavaScript (New idea can't open), the board's box is in the page: "Sign in to post" goes to sign-in, back to the board as it was.
  const noScript = await browser.newContext({ baseURL: portalUrl(slug), javaScriptEnabled: false });
  const early = await noScript.newPage();
  await early.goto("/feedback/feature-requests?sort=new");
  await early.getByRole("main").getByLabel("Title").fill("Dark theme");
  await early.getByRole("main").getByRole("button", { name: "Sign in to post" }).click();
  await early.waitForURL(/\/sign-in\?/);
  expect(new URL(early.url()).searchParams.get("next")).toBe("/feedback/feature-requests?sort=new");
  // Signing in there comes back with the title too (the team's "Sign in with Tuti" link carries where it goes).
  await expect(early.getByRole("link", { name: "Sign in with Tuti" })).toHaveAttribute(
    "href",
    `/continue?${new URLSearchParams({ redirect: "/feedback/feature-requests?sort=new&title=Dark+theme" })}`,
  );
  // On a phone the search is a round button whose box opens with JavaScript: without it, the box is in the page and searches.
  await early.setViewportSize({ width: 390, height: 844 });
  await early.goto("/feedback/feature-requests");
  await early.getByRole("searchbox", { name: "Search ideas" }).fill("dark");
  await early.getByRole("searchbox", { name: "Search ideas" }).press("Enter");
  await early.waitForURL(/\/feedback\/feature-requests\?q=dark$/);
  await expect(early.getByRole("main").getByRole("link", { name: "Dark mode" })).toBeVisible();
  await noScript.close();
  // Every idea (the menu's last), lists the completed ones too, without the shipped line.
  await status.click();
  await menu.getByRole("menuitem", { name: /^Every idea/ }).click();
  await visitor.waitForURL(/[?&]status=all$/);
  await expect(main.getByRole("link", { name: "Export to CSV" })).toHaveCount(1);
  await expect(shipped).toHaveCount(0);
  // The default list asked for by name (or with a status it doesn't know) has the line too.
  await visitor.goto("/feedback/feature-requests?status=active");
  await expect(shipped.getByRole("link", { name: "Email notifications arrive twice" })).toBeVisible();
  // A status with no ideas on the board isn't in the menu (none Open once Dark mode is planned).
  await api("/posts/1", { status: "planned" }, "PATCH");
  await visitor.goto("/feedback/feature-requests");
  await status.click();
  await expect(menu.getByRole("menuitem")).toHaveText(["Not done yet1", "Planned1", "Completed2", "Every idea3"]);
  await visitor.keyboard.press("Escape");
  // Under a search the counts (the board's, not the search's) aren't said.
  await visitor.goto("/feedback/feature-requests?q=dark");
  await expect(status).toHaveAccessibleName("Status: Every idea");
  await status.click();
  await expect(menu.getByRole("menuitem")).toHaveText(["Not done yet", "Planned", "Completed", "Every idea"]);
});

for (const via of ["another page", "sort tabs", "the status menu"] as const) {
  test(`typing replaces the current board entry after visiting ${via}`, async ({ browser }, testInfo) => {
    const checkpoint = checkpoints(testInfo);
    const slug = `e2e-${randomUUID().slice(0, 8)}`;
    const team = await signUp(browser, APP_URL, "Tess Team");
    await createProject(team, "Acme", slug);
    const api = await apiFor(team, slug);
    await api("/posts", { board: "feature-requests", title: "Dark mode" });
    if (via === "the status menu") {
      await api("/posts", { board: "feature-requests", title: "Dark icons" });
      await api("/posts/2", { status: "completed" }, "PATCH");
    }
    const visitor = await newPerson(browser, portalUrl(slug));
    await visitor.clock.install();
    await visitor.goto("/roadmap");
    await visitor.goto("/feedback/feature-requests?q=dark");
    const main = visitor.getByRole("main");
    const box = main.getByRole("searchbox", { name: "Search ideas" });
    if (via === "sort tabs") {
      const tabs = main.getByRole("navigation", { name: "Sort" });
      await tabs.getByRole("link", { name: "Top" }).click();
      await visitor.waitForURL(/\?sort=top&q=dark$/);
      await tabs.getByRole("link", { name: "Trending" }).click();
    } else if (via === "the status menu") {
      const status = main.getByRole("button", { name: /^Status: / });
      await status.click();
      await visitor.getByRole("menuitem", { name: "Completed", exact: true }).click();
      await visitor.waitForURL(/\?q=dark&status=completed$/);
      await status.click();
      await visitor.getByRole("menuitem", { name: "Every idea", exact: true }).click();
    }
    await visitor.waitForURL(/\?q=dark$/);
    await box.fill("dark mode");
    await visitor.clock.runFor(400);
    await visitor.waitForURL(/\?q=dark\+mode$/);
    await box.fill("dark icons");
    await visitor.clock.runFor(400);
    await visitor.waitForURL(/\?q=dark\+icons$/);
    await checkpoint(visitor, `portal-board-replace-${via.replaceAll(" ", "-")}`);
    // Back cancels another waiting pause and goes straight to the page or tab before this entry.
    await box.fill("not searched");
    await visitor.goBack();
    if (via === "another page") {
      await expect(visitor).toHaveURL(/\/roadmap$/);
    } else {
      await expect(visitor).toHaveURL(via === "sort tabs" ? /\?sort=top&q=dark$/ : /\?q=dark&status=completed$/);
      await expect(box).toHaveValue("dark");
    }
    await visitor.clock.runFor(1000);
    await visitor.waitForLoadState("networkidle");
    await visitor.goForward();
    await expect(visitor).toHaveURL(/\?q=dark\+icons$/);
    await expect(box).toHaveValue("dark icons");
  });
}

test("Enter adds one board search entry", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.clock.install();
  await visitor.goto("/roadmap");
  await visitor.goto("/feedback/feature-requests?q=dark");
  const box = visitor.getByRole("searchbox", { name: "Search ideas" });
  await box.fill("dark mode");
  await box.press("Enter");
  await visitor.waitForURL(/\?q=dark\+mode$/);
  await visitor.clock.runFor(1000);
  await expect(box).toBeFocused();
  await checkpoint(visitor, "portal-board-enter");
  await visitor.goBack();
  await expect(visitor).toHaveURL(/\?q=dark$/);
  await expect(box).toHaveValue("dark");
  await visitor.goBack();
  await expect(visitor).toHaveURL(/\/roadmap$/);
});

for (const via of ["sort", "status"] as const) {
  test(`same-query Back and Forward through ${via} keep an unsent search draft`, async ({ browser }, testInfo) => {
    const checkpoint = checkpoints(testInfo);
    const slug = `e2e-${randomUUID().slice(0, 8)}`;
    const team = await signUp(browser, APP_URL, "Tess Team");
    await createProject(team, "Acme", slug);
    const api = await apiFor(team, slug);
    await api("/posts", { board: "feature-requests", title: "Dark mode" });
    if (via === "status") await api("/posts/1", { status: "completed" }, "PATCH");
    const visitor = await newPerson(browser, portalUrl(slug));
    await visitor.clock.install();
    await visitor.goto("/feedback/feature-requests?q=dark");
    const box = visitor.getByRole("searchbox", { name: "Search ideas" });
    if (via === "sort") {
      const tabs = visitor.getByRole("navigation", { name: "Sort" });
      await tabs.getByRole("link", { name: "Top" }).click();
      await visitor.waitForURL(/\?sort=top&q=dark$/);
      await tabs.getByRole("link", { name: "New", exact: true }).click();
      await visitor.waitForURL(/\?sort=new&q=dark$/);
    } else {
      const status = visitor.getByRole("button", { name: /^Status: / });
      await status.click();
      await visitor.getByRole("menuitem", { name: "Completed", exact: true }).click();
      await visitor.waitForURL(/\?q=dark&status=completed$/);
      await status.click();
      await visitor.getByRole("menuitem", { name: "Every idea", exact: true }).click();
      await visitor.waitForURL(/\?q=dark$/);
    }
    await box.fill("unsent words");
    await visitor.goBack();
    await expect(visitor).toHaveURL(via === "sort" ? /\?sort=top&q=dark$/ : /\?q=dark&status=completed$/);
    await visitor.clock.runFor(1000);
    await visitor.waitForLoadState("networkidle");
    await expect(visitor).toHaveURL(via === "sort" ? /\?sort=top&q=dark$/ : /\?q=dark&status=completed$/);
    await expect(box).toHaveValue("unsent words");
    await visitor.goForward();
    await expect(visitor).toHaveURL(via === "sort" ? /\?sort=new&q=dark$/ : /\?q=dark$/);
    await expect(box).toHaveValue("unsent words");
    await checkpoint(visitor, `portal-board-same-query-${via}`);
  });
}

for (const via of ["sort", "status"] as const) {
  test(`a ${via} link during pending typing restores the URL's search`, async ({ browser }, testInfo) => {
    const checkpoint = checkpoints(testInfo);
    const slug = `e2e-${randomUUID().slice(0, 8)}`;
    const team = await signUp(browser, APP_URL, "Tess Team");
    await createProject(team, "Acme", slug);
    const api = await apiFor(team, slug);
    await api("/posts", { board: "feature-requests", title: "Dark mode" });
    if (via === "status") {
      await api("/posts", { board: "feature-requests", title: "Dark icons" });
      await api("/posts/2", { status: "completed" }, "PATCH");
    }
    const visitor = await newPerson(browser, portalUrl(slug));
    const clockStart = Date.now();
    await visitor.clock.install({ time: clockStart });
    await visitor.goto("/feedback/feature-requests?q=dark");
    const box = visitor.getByRole("searchbox", { name: "Search ideas" });
    await expect(box).toHaveValue("dark");
    // install() still advances with real time. Only explicit ticks should expire typing here,
    // regardless of how long menu positioning or Playwright's actionability checks take.
    await visitor.clock.pauseAt(clockStart + 60_000);
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    await visitor.route((url) => url.searchParams.get("q") === "dark mode", async (route) => {
      await released;
      await route.continue().catch(() => {});
    });
    try {
      const requested = visitor.waitForRequest((request) => new URL(request.url()).searchParams.get("q") === "dark mode");
      await box.fill("dark mode");
      await visitor.clock.runFor(400);
      await requested;
      if (via === "sort") {
        await visitor.getByRole("navigation", { name: "Sort" }).getByRole("link", { name: "Top" }).click();
        await visitor.waitForURL(/\?sort=top&q=dark$/);
      } else {
        await visitor.getByRole("button", { name: /^Status: / }).click();
        // Position the menu without letting the 350ms typing pause expire.
        await visitor.clock.runFor(100);
        await visitor.getByRole("menuitem", { name: "Completed", exact: true }).click();
        await visitor.waitForURL(/\?q=dark&status=completed$/);
      }
      await expect(box).toHaveValue("dark");
      release();
      await visitor.clock.runFor(1000);
      await visitor.waitForLoadState("networkidle");
      await expect(visitor).toHaveURL(via === "sort" ? /\?sort=top&q=dark$/ : /\?q=dark&status=completed$/);
      await expect(box).toHaveValue("dark");
      // A link also restores q when typing has not reached its pause yet.
      await box.fill("not searched");
      if (via === "sort") {
        await visitor.getByRole("navigation", { name: "Sort" }).getByRole("link", { name: "New", exact: true }).click();
        await visitor.waitForURL(/\?sort=new&q=dark$/);
      } else {
        await visitor.getByRole("button", { name: /^Status: / }).click();
        // Position the menu without letting the 350ms typing pause expire.
        await visitor.clock.runFor(100);
        await visitor.getByRole("menuitem", { name: "Every idea", exact: true }).click();
        await visitor.waitForURL(/\?q=dark$/);
      }
      await visitor.clock.runFor(1000);
      await visitor.waitForLoadState("networkidle");
      await expect(visitor).toHaveURL(via === "sort" ? /\?sort=new&q=dark$/ : /\?q=dark$/);
      await expect(box).toHaveValue("dark");
      await checkpoint(visitor, `portal-board-pending-${via}-link`);
    } finally {
      release();
    }
  });
}

test("Ctrl-clicking a sort tab keeps this page's pending search", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.clock.install();
  await visitor.goto("/feedback/feature-requests?q=dark");
  const box = visitor.getByRole("searchbox", { name: "Search ideas" });
  await box.fill("dark mode");
  const opened = visitor.context().waitForEvent("page");
  await visitor.getByRole("navigation", { name: "Sort" }).getByRole("link", { name: "Top" }).click({ modifiers: ["Control"] });
  const otherTab = await opened;
  await otherTab.close();
  await visitor.clock.runFor(400);
  await visitor.waitForURL(/\?q=dark\+mode$/);
  await expect(box).toHaveValue("dark mode");
  await checkpoint(visitor, "portal-board-control-click");
});

test("a later typed search can overtake a pending search", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.clock.install();
  await visitor.goto("/roadmap");
  await visitor.goto("/feedback/feature-requests");
  const box = visitor.getByRole("searchbox", { name: "Search ideas" });
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await visitor.route((url) => url.searchParams.get("q") === "dark", async (route) => {
    await released;
    await route.continue().catch(() => {});
  });
  try {
    const requested = visitor.waitForRequest((request) => new URL(request.url()).searchParams.get("q") === "dark");
    await box.fill("dark");
    await visitor.clock.runFor(400);
    await requested;
    await box.fill("dark mode");
    await visitor.clock.runFor(400);
    // The first request stays held: a later pause never waits for it to finish.
    await visitor.waitForURL(/\?q=dark\+mode$/);
    await expect(box).toHaveValue("dark mode");
    await expect(visitor.getByRole("main").getByRole("status").filter({ hasText: /matches/ })).toHaveText('1 idea matches "dark mode"');
    release();
    await visitor.waitForLoadState("networkidle");
    await checkpoint(visitor, "portal-board-overtaken-search");
    await visitor.goBack();
    await expect(visitor).toHaveURL(/\/roadmap$/);
  } finally {
    release();
  }
});

test("a board's posts are rows, in Trending, Top or New order, and its search narrows them", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  // Each with its author's vote, Dark mode the oldest; Sync contacts has shipped.
  // Dark mode says more than a line's worth.
  for (const title of ["Dark mode", "Calendar sync", "Slack alerts", "Sync contacts"]) {
    await api("/posts", { board: "feature-requests", title, ...(title === "Dark mode" && { body: "Easier on the eyes at night, for everyone who works late. ".repeat(6) }) });
  }
  await api("/posts/4", { status: "completed" }, "PATCH");
  // Dark mode has the most votes (3), all from a month ago; Calendar sync two this week.
  await api("/posts/1/vote", { voted: true, author: { id: "e2e-user-1" } });
  await api("/posts/1/vote", { voted: true, author: { id: "e2e-user-2" } });
  await api("/posts/2/vote", { voted: true, author: { id: "e2e-user-1" } });
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  await db.query(
    `UPDATE vote SET "createdAt" = now() - interval '30 days' WHERE "postId" = (SELECT p.id FROM post p JOIN project ON project.id = p."projectId" WHERE project.slug = $1 AND p.number = 1)`,
    [slug],
  );
  await db.end();

  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.goto("/feedback/feature-requests");
  const main = visitor.getByRole("main");
  const titles = main.getByRole("listitem").getByRole("heading", { level: 2 });
  const tabs = main.getByRole("navigation", { name: "Sort" });
  // Trending first: this week's votes, then the most.
  await expect(tabs.getByRole("link", { name: "Trending" })).toHaveAttribute("aria-current", "page");
  await expect(titles).toHaveText(["Calendar sync", "Slack alerts", "Dark mode"]);

  // A row: the title, who posted it and when under it (Open, every new idea's status, isn't said), the vote button on the right.
  const row = main.getByRole("listitem").filter({ has: visitor.getByRole("link", { name: "Dark mode" }) });
  await expect(row.getByText("Open", { exact: true })).toHaveCount(0);
  const rowLayout = async () => {
    const posted = (await row.locator("time").boundingBox())!;
    const title = (await row.getByRole("link", { name: "Dark mode" }).boundingBox())!;
    const vote = (await row.getByRole("link", { name: /^Sign in to vote/ }).boundingBox())!;
    expect(title.y + title.height).toBeLessThanOrEqual(posted.y);
    expect(vote.x).toBeGreaterThanOrEqual(title.x + title.width);
  };
  await rowLayout();
  // One line of its text, cut short; the author's face is 16px.
  const text = row.getByText(/^Easier on the eyes/);
  await expect(text).toHaveCSS("text-overflow", "ellipsis");
  expect(await text.evaluate((p) => [p.clientHeight <= parseFloat(getComputedStyle(p).lineHeight) + 1, p.scrollWidth > p.clientWidth])).toEqual([true, true]);
  await expect(row.locator('[data-slot="avatar"]')).toHaveCSS("width", "16px");
  // The vote box is the widget's (compact), 42px wide.
  await expect(row.getByRole("link", { name: /^Sign in to vote/ })).toHaveCSS("width", "42px");
  await checkpoint(visitor, "portal-board-rows");
  // Under the list, how many are still to come, and a way to share one: it opens New idea's dialog.
  await expect(main.getByText("That's all 3 ideas still to come in Feature requests.")).toBeVisible();
  // The board's name in the sentence marked with its own language (a translation's, or as here the team's).
  await expect(main.getByText("That's all 3 ideas still to come in Feature requests.").locator("[lang=en]")).toHaveText("Feature requests");
  await main.getByRole("button", { name: "Share yours" }).click();
  await expect(visitor.getByRole("dialog", { name: "Share an idea" })).toBeVisible();
  await visitor.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(visitor.getByRole("dialog")).toHaveCount(0);

  // A tab reorders the list where it is: on a short window scrolled down to the tabs, the page doesn't jump to its top.
  await visitor.setViewportSize({ width: 1280, height: 500 });
  await tabs.evaluate((nav) => window.scrollTo(0, nav.getBoundingClientRect().top + window.scrollY - 100));
  const scrolled = await visitor.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(0);
  await tabs.getByRole("link", { name: "Top" }).click();
  await visitor.waitForURL(/\?sort=top$/);
  await expect(titles).toHaveText(["Dark mode", "Calendar sync", "Slack alerts"]);
  await expect.poll(() => visitor.evaluate(() => window.scrollY)).toBe(scrolled);
  await visitor.setViewportSize({ width: 1280, height: 720 });
  await tabs.getByRole("link", { name: "New" }).click();
  await visitor.waitForURL(/\?sort=new$/);
  await expect(titles).toHaveText(["Slack alerts", "Calendar sync", "Dark mode"]);

  // The search keeps the order and looks through every status, the shipped one too (it's no longer only in Recently shipped).
  await expect(main.getByRole("region", { name: "Recently shipped" })).toBeVisible();
  // An idea half written in New idea's box stays there through a search.
  await visitor.getByRole("button", { name: "New post" }).click();
  const idea = visitor.getByRole("dialog", { name: "Share an idea" }).getByLabel("Title");
  await idea.fill("Calendar in week view");
  await visitor.keyboard.press("Escape");
  await main.getByRole("searchbox", { name: "Search ideas" }).fill("sync");
  await main.getByRole("searchbox", { name: "Search ideas" }).press("Enter");
  await visitor.waitForURL(/\?sort=new&q=sync$/);
  await expect(titles).toHaveText(["Sync contacts", "Calendar sync"]);
  // The box keeps focus, to refine the search.
  await expect(main.getByRole("searchbox", { name: "Search ideas" })).toBeFocused();
  // What it found is read out (the page doesn't reload).
  await expect(main.getByRole("status").filter({ hasText: "ideas match" })).toHaveText('2 ideas match "sync"');
  await expect(main.getByRole("listitem").filter({ hasText: "Sync contacts" })).toContainText("Completed");
  // A shipped idea's count is as big as the vote box beside it.
  await expect(main.getByRole("listitem").filter({ hasText: "Sync contacts" }).getByText("1 vote", { exact: true }).locator("..")).toHaveCSS("width", "42px");
  await expect(main.getByRole("region", { name: "Recently shipped" })).toHaveCount(0);
  await visitor.getByRole("button", { name: "New post" }).click();
  await expect(idea).toHaveValue("Calendar in week view");
  await visitor.keyboard.press("Escape");
  // The tabs keep the search.
  await tabs.getByRole("link", { name: "Trending" }).click();
  await visitor.waitForURL(/\?q=sync$/);
  await expect(titles).toHaveText(["Calendar sync", "Sync contacts"]);
  await main.getByRole("searchbox", { name: "Search ideas" }).fill("nothing like it");
  await main.getByRole("searchbox", { name: "Search ideas" }).press("Enter");
  await expect(main.getByText("No ideas match", { exact: true })).toBeVisible();
  await expect(main.getByRole("status").filter({ hasText: "No ideas match" })).toHaveText('No ideas match "nothing like it"');
  // Not there: the header's button says so, and the empty list has the way to post it too; both open the box.
  await expect(main.locator("header").getByRole("button", { name: "Not here? Post it" })).toBeVisible();
  await checkpoint(visitor, "portal-board-search-no-match");
  await main.getByRole("button", { name: "Post it as a new idea" }).click();
  await expect(visitor.getByRole("dialog", { name: "Share an idea" })).toBeVisible();
  await visitor.keyboard.press("Escape");
  // Back shows the search in the address, not the last one typed.
  await visitor.goBack();
  await visitor.waitForURL(/\?q=sync$/);
  await expect(main.getByRole("searchbox", { name: "Search ideas" })).toHaveValue("sync");
  // Under a search's results, the way to post it if it isn't among them.
  await expect(main.locator("header").getByRole("button", { name: "New post" })).toBeVisible();
  await main.getByRole("button", { name: "Post it", exact: true }).click();
  await expect(visitor.getByRole("dialog", { name: "Share an idea" })).toBeVisible();
  await visitor.keyboard.press("Escape");
  // It searches as it's typed, once they pause: no Enter needed, and the box keeps focus. The page's clock is ours from here,
  // and stopped (an installed clock runs on by itself), so a pause is one we make, not a slow runner's.
  const clockStart = Date.now();
  await visitor.clock.install({ time: clockStart });
  await visitor.clock.pauseAt(clockStart + 60_000);
  await visitor.reload();
  const box = main.getByRole("searchbox", { name: "Search ideas" });
  const found = main.getByRole("status").filter({ hasText: /match/ });
  await box.fill("slack");
  await visitor.clock.runFor(1000);
  await visitor.waitForURL(/\?q=slack$/);
  await expect(titles).toHaveText(["Slack alerts"]);
  await expect(found).toHaveText('1 idea matches "slack"');
  await expect(box).toBeFocused();
  // Words typed while a search loads stay in the box when its results land (its request held until they're typed), and
  // once they pause it searches for them.
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const held = (url: URL) => url.searchParams.get("q") === "calendar";
  await visitor.route(held, async (route) => {
    await released;
    // Not one the page has dropped meanwhile (its router may ask again).
    await route.continue().catch(() => {});
  });
  await box.fill("calendar");
  await box.press("Enter");
  await box.pressSequentially(" sync");
  await expect(box).toHaveValue("calendar sync");
  release();
  await expect(found).toHaveText('1 idea matches "calendar"');
  await expect(box).toHaveValue("calendar sync");
  await visitor.clock.runFor(1000);
  await visitor.waitForURL(/\?q=calendar\+sync$/);
  await expect(found).toHaveText('1 idea matches "calendar sync"');
  await expect(titles).toHaveText(["Calendar sync"]);
  await expect(box).toHaveValue("calendar sync");
  await expect(box).toBeFocused();
  await visitor.unroute(held);
  await visitor.clock.resume();
  // A search within the ideas not done yet (an old address asking for them) has no Recently shipped beside it either.
  await visitor.goto("/feedback/feature-requests?status=active&q=calendar");
  await expect(titles).toHaveText(["Calendar sync"]);
  await expect(main.getByRole("region", { name: "Recently shipped" })).toHaveCount(0);
  // A sort it doesn't know opens on Trending, the default.
  await visitor.goto("/feedback/feature-requests?sort=votes");
  await expect(tabs.getByRole("link", { name: "Trending" })).toHaveAttribute("aria-current", "page");
  await expect(titles).toHaveText(["Calendar sync", "Slack alerts", "Dark mode"]);
  // A status asked for by address stays through a search and the tabs.
  await visitor.goto("/feedback/feature-requests?status=completed");
  await expect(titles).toHaveText(["Sync contacts"]);
  await main.getByRole("searchbox", { name: "Search ideas" }).fill("sync");
  await main.getByRole("searchbox", { name: "Search ideas" }).press("Enter");
  await visitor.waitForURL(/\?status=completed&q=sync$/);
  await expect(titles).toHaveText(["Sync contacts"]);
  await tabs.getByRole("link", { name: "Top" }).click();
  await visitor.waitForURL(/\?sort=top&q=sync&status=completed$/);
  await expect(titles).toHaveText(["Sync contacts"]);

  // On a phone too the vote button stays on the right, and nothing runs off the side; light and dark.
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await (await browser.newContext({ colorScheme, baseURL: portalUrl(slug) })).newPage();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/feedback/feature-requests");
      await expect(page.getByRole("main").getByRole("link", { name: "Dark mode" })).toBeVisible();
      if (width === 390) {
        // The search is a round button beside the title; its box is 16px (iOS zooms into a smaller one).
        await page.getByRole("button", { name: "Search", exact: true }).click();
        await expect(page.getByRole("searchbox", { name: "Search ideas" })).toHaveCSS("font-size", "16px");
        await checkpoint(page, `portal-board-phone-search-${colorScheme}`, { fullPage: false });
        await page.keyboard.press("Escape");
        await expect(page.getByRole("searchbox", { name: "Search ideas" })).toBeHidden();
      }
      const sized = page.getByRole("main").getByRole("listitem").filter({ has: page.getByRole("link", { name: "Dark mode" }) });
      const title = (await sized.getByRole("link", { name: "Dark mode" }).boundingBox())!;
      const vote = (await sized.getByRole("link", { name: /^Sign in to vote/ }).boundingBox())!;
      expect(vote.x).toBeGreaterThanOrEqual(title.x + title.width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await checkpoint(page, `portal-board-${width === 390 ? "phone" : "desktop"}-${colorScheme}`);
    }
  }
});

/**
 * A project with two boards, three ideas on Feature requests (Sync contacts shipped) and one on Bug reports; Ada has
 * posted Slack alerts and voted for Calendar sync, from its row.
 */
async function boardWithVotes(browser: Browser) {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  await db.query(
    `INSERT INTO board (id, "projectId", slug, name, "createdAt", "updatedAt") SELECT 'e2e-bugs-' || id, id, 'bugs', 'Bug reports', now(), now() FROM project WHERE slug = $1`,
    [slug],
  );
  await db.end();
  const api = await apiFor(team, slug);
  for (const title of ["Dark mode", "Calendar sync", "Sync contacts"]) {
    await api("/posts", { board: "feature-requests", title });
  }
  await api("/posts/3", { status: "completed" }, "PATCH");
  await api("/posts", { board: "bugs", title: "Crash on save" });

  const ada = await signUp(browser, portalUrl(slug), "Ada");
  await ada.setViewportSize({ width: 1280, height: 900 });
  await ada.goto("/feedback/feature-requests");
  await postFeedback(ada, "Slack alerts");
  const rowOf = (title: string) => ada.getByRole("main").getByRole("listitem").filter({ has: ada.getByRole("link", { name: title, exact: true }) });
  await rowOf("Calendar sync").getByRole("button", { name: "Upvote" }).click();
  // Saved once it's back (it's off while the vote is sent).
  await expect(rowOf("Calendar sync").getByRole("button", { name: "Remove vote" })).toBeEnabled();
  return { slug, ada, rowOf };
}

test("on wide screens a board has a sidebar: the boards with their counts and the latest shipped; Get updates is a bell in its card; your votes are filled in, and Mine lists yours", async ({
  browser,
}, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  // Ada posts an idea and votes for another, from its row: her vote is filled in, and stays so.
  const { slug, ada, rowOf } = await boardWithVotes(browser);
  // It sends from its own domain: where a provider is set, the changelog's "Get updates by email" shows only then (docs/plan.md EP5).
  await ownEmailDomain(slug);
  const main = ada.getByRole("main");
  await ada.reload();
  const voted = rowOf("Calendar sync").getByRole("button", { name: "Remove vote" });
  const notVoted = rowOf("Dark mode").getByRole("button", { name: "Upvote" });
  await expect(voted).toHaveAttribute("aria-pressed", "true");
  await expect(voted).toHaveText("2");
  await expect(notVoted).toHaveAttribute("aria-pressed", "false");
  const background = (button: typeof voted) => button.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(await background(voted)).not.toBe(await background(notVoted));

  // The sidebar, beside the list: the boards with their ideas not done yet (this one marked), the latest shipped.
  const sidebar = ada.getByRole("complementary", { name: "About this board" });
  const boards = sidebar.getByRole("navigation", { name: "Boards" });
  await expect(boards.getByRole("link")).toHaveCount(2);
  // Named by the board (in its own language), then its count. (Chrome puts a space before the comma: the count's a block of its own.)
  await expect(boards.getByRole("link").first()).toHaveAccessibleName(/^Feature requests ?, 3 open ideas$/);
  await expect(boards.getByRole("link").last()).toHaveAccessibleName(/^Bug reports ?, 1 open idea$/);
  await expect(boards.getByRole("link").first().locator("[aria-hidden]")).toHaveText("3");
  await expect(boards.getByRole("link", { name: "Feature requests" })).toHaveAttribute("aria-current", "page");
  await expect(boards.getByRole("link", { name: "Bug reports" })).not.toHaveAttribute("aria-current");
  // The header's row of boards is the sidebar's on wide screens: only one is shown.
  await expect(ada.getByRole("navigation", { name: "Boards" })).toHaveCount(1);
  const shipped = sidebar.getByRole("region", { name: "Recently shipped" });
  await expect(shipped.getByRole("link", { name: "Sync contacts" })).toBeVisible();
  await expect(main.getByRole("region", { name: "Recently shipped" })).toHaveCount(1);
  // It's in the page twice (under the list for phones), yet each id is once.
  const ids = await ada.evaluate(() => [...document.querySelectorAll("[id]")].map((element) => element.id));
  expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  // Get updates (a button in the board's card, a popover) says what reaches her: her address, confirmed on signing up.
  const updates = ada.getByRole("dialog", { name: "Get updates" });
  await expect(sidebar.getByRole("button", { name: "Get updates" })).toHaveCount(0);
  await main.getByRole("button", { name: "Get updates" }).click();
  await expect(updates).toContainText("Vote for an idea to get an email as it moves forward and when it ships.");
  await expect(updates.getByRole("button", { name: "Resend email" })).toHaveCount(0);
  await expect(updates.getByRole("link", { name: "Read the changelog" })).toHaveAttribute("href", "/changelog");
  await expect(updates.getByRole("link", { name: "RSS" })).toHaveAttribute("href", "/changelog/rss.xml");
  await checkpoint(ada, "portal-board-get-updates");
  await ada.keyboard.press("Escape");
  await expect(updates).toHaveCount(0);
  const list = (await rowOf("Dark mode").boundingBox())!;
  const side = (await sidebar.boundingBox())!;
  expect(side.x).toBeGreaterThanOrEqual(list.x + list.width);
  expect(side.y).toBeLessThan(list.y);

  // Mine: what she posted or voted for, newest first, whatever its status; in the address, kept by a search.
  const tabs = main.getByRole("navigation", { name: "Sort" });
  const titles = main.getByRole("listitem").getByRole("heading", { level: 2 });
  await tabs.getByRole("link", { name: "Mine" }).click();
  await ada.waitForURL(/\?sort=mine$/);
  await expect(tabs.getByRole("link", { name: "Mine" })).toHaveAttribute("aria-current", "page");
  await expect(titles).toHaveText(["Slack alerts", "Calendar sync"]);
  await main.getByRole("searchbox", { name: "Search ideas" }).fill("calendar");
  await main.getByRole("searchbox", { name: "Search ideas" }).press("Enter");
  await ada.waitForURL(/\?sort=mine&q=calendar$/);
  await expect(titles).toHaveText(["Calendar sync"]);
  // Another board: nothing of hers there.
  await boards.getByRole("link", { name: "Bug reports" }).click();
  await ada.waitForURL(/\/feedback\/bugs$/);
  await tabs.getByRole("link", { name: "Mine" }).click();
  await expect(main.getByText("Nothing of yours yet", { exact: true })).toBeVisible();

  // Signed out there's no Mine, and its address is the board's default list.
  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.goto("/feedback/feature-requests?sort=mine");
  const visitorTabs = visitor.getByRole("main").getByRole("navigation", { name: "Sort" });
  await expect(visitorTabs.getByRole("link")).toHaveText(["Trending", "Top", "New"]);
  await visitor.getByRole("main").getByRole("button", { name: "Get updates" }).click();
  const visitorUpdates = visitor.getByRole("dialog", { name: "Get updates" });
  await expect(visitorUpdates).toContainText("Vote for an idea to hear as it moves forward and when it ships.");
  // And the changelog by email, beside its page and feed.
  await expect(visitorUpdates.getByRole("textbox", { name: "Email" })).toBeVisible();
  await expect(visitorUpdates.getByRole("button", { name: "Subscribe" })).toBeVisible();
  await visitor.keyboard.press("Escape");
  await expect(visitorTabs.getByRole("link", { name: "Trending" })).toHaveAttribute("aria-current", "page");
  await expect(visitor.getByRole("main").getByRole("listitem").getByRole("heading", { level: 2 })).toHaveCount(3);
  // A search finds the shipped one too: its votes as text, no button to vote for what's done.
  await visitor.goto("/feedback/feature-requests?q=sync");
  const shippedRow = visitor.getByRole("main").getByRole("listitem").filter({ hasText: "Sync contacts" });
  await expect(shippedRow.getByRole("button")).toHaveCount(0);
  await expect(shippedRow.getByText(/^\d+ votes?$/)).toBeAttached();
  await expect(visitor.getByRole("main").getByRole("listitem").filter({ hasText: "Calendar sync" }).getByRole("link", { name: /^Sign in to vote/ })).toBeVisible();
});

test("a board on a phone has no sidebar, light and dark: the latest shipped and Get updates are under the list", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const { slug, ada } = await boardWithVotes(browser);

  // On a phone no sidebar: the board's pills are above, the latest shipped and Get updates under the list, and nothing runs off the side. Light and dark.
  const signedIn = await ada.context().storageState();
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await (await browser.newContext({ colorScheme, baseURL: portalUrl(slug), storageState: signedIn })).newPage();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/feedback/feature-requests");
      await expect(page.getByRole("main").getByRole("button", { name: "Remove vote" })).toHaveCount(2);
      await expect(page.getByRole("complementary", { name: "About this board" })).toHaveCount(width === 390 ? 0 : 1);
      if (width === 390) {
        // The board switcher starts the pill row: a menu pill named after the board; the title's row has search and +, named by the board's button.
        await expect(page.getByRole("button", { name: "Board: Feature requests" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Search", exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "New post" })).toBeVisible();
        await expect(page.getByRole("searchbox", { name: "Search ideas" })).toBeHidden();
      } else {
        await expect(page.getByRole("navigation", { name: "Boards" }).getByRole("link", { name: "Feature requests" })).toHaveAttribute("aria-current", "page");
        await expect(page.getByRole("button", { name: "Board: Feature requests" })).toBeHidden();
      }
      if (width === 390) {
        const phoneList = (await page.getByRole("main").getByRole("listitem").filter({ hasText: "Dark mode" }).boundingBox())!;
        const phoneShipped = (await page.getByRole("region", { name: "Recently shipped" }).boundingBox())!;
        expect(phoneShipped.y).toBeGreaterThan(phoneList.y);
        // Get updates too: the title's row has search and + only.
        const phoneUpdates = (await page.getByRole("main").getByRole("button", { name: "Get updates" }).boundingBox())!;
        expect(phoneUpdates.y).toBeGreaterThan(phoneShipped.y);
      }
      if (width === 390 && colorScheme === "light") {
        // Signed in, four sorts (Mine too): at 360 they wrap rather than run under the edge.
        await page.setViewportSize({ width: 360, height: 900 });
        const sorts = page.getByRole("navigation", { name: "Sort" }).getByRole("link");
        await expect(sorts).toHaveText(["Trending", "Top", "New", "Mine"]);
        for (const sort of await sorts.all()) {
          const box = (await sort.boundingBox())!;
          expect(box.x + box.width).toBeLessThanOrEqual(360 - 16);
        }
        await page.setViewportSize({ width, height: 900 });
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await checkpoint(page, `portal-board-sidebar-${width === 390 ? "phone" : "desktop"}-${colorScheme}`);
    }
  }
});

test("with more boards than a phone's width, one with a long name, the switcher pill names the board and lists them all", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const more = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await more.connect();
  await more.query(
    `INSERT INTO board (id, "projectId", slug, name, "createdAt", "updatedAt") SELECT 'e2e-bugs-' || id, id, 'bugs', 'Bug reports', now(), now() FROM project WHERE slug = $1`,
    [slug],
  );
  // Eight more boards, a second apart so their order is theirs, then Integrations last.
  await more.query(
    `INSERT INTO board (id, "projectId", slug, name, "createdAt", "updatedAt") SELECT 'e2e-more-' || n || '-' || id, id, 'more-' || n, 'More ideas ' || n, now() + n * interval '1 second', now() FROM project, generate_series(1, 8) n WHERE slug = $1`,
    [slug],
  );
  await more.query(
    `INSERT INTO board (id, "projectId", slug, name, "createdAt", "updatedAt") SELECT 'e2e-api-' || id, id, 'integrations', 'Integrations and the public API', now() + interval '1 minute', now() FROM project WHERE slug = $1`,
    [slug],
  );
  await more.end();
  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.setViewportSize({ width: 390, height: 844 });
  await visitor.goto("/feedback/integrations");
  const switcher = visitor.getByRole("button", { name: "Board: Integrations and the public API" });
  await expect(switcher).toBeVisible();
  expect(await visitor.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // Two rows, nothing off the side or scrolled away: the switcher (its long name cut short) and the status menu, then the sorts.
  for (const width of [390, 360]) {
    await visitor.setViewportSize({ width, height: 844 });
    expect(await visitor.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const statusPill = visitor.getByRole("button", { name: /^Status: / });
    const sorts = visitor.getByRole("navigation", { name: "Sort" }).getByRole("link");
    await expect(sorts).toHaveText(["Trending", "Top", "New"]);
    const boxes = await Promise.all([switcher, statusPill, ...(await sorts.all())].map(async (pill) => (await pill.boundingBox())!));
    for (const box of boxes) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    const [switcherBox, statusBox, trendingBox, , newBox] = boxes;
    expect(statusBox.y).toBe(switcherBox.y);
    expect(statusBox.x).toBeGreaterThan(switcherBox.x + switcherBox.width);
    expect(trendingBox.y).toBeGreaterThan(switcherBox.y + switcherBox.height);
    expect(newBox.y).toBe(trendingBox.y);
    await expect(switcher.locator("../..")).not.toHaveAttribute("data-more");
  }
  await visitor.setViewportSize({ width: 390, height: 844 });
  await checkpoint(visitor, "portal-board-row-phone", { fullPage: false });
  await switcher.click();
  const boardMenu = visitor.getByRole("menu");
  await expect(boardMenu.getByRole("menuitem")).toHaveCount(12);
  await expect(boardMenu.getByRole("menuitem").first()).toHaveText("All boards");
  await expect(boardMenu.getByRole("menuitem", { name: /^Integrations and the public API/ })).toHaveAttribute("aria-current", "page");
  // The board you're on carries the status menu's check; the others don't.
  await expect(boardMenu.getByRole("menuitem", { name: /^Integrations and the public API/ }).locator("svg.lucide-check")).toBeVisible();
  await expect(boardMenu.getByRole("menuitem", { name: /^More ideas 4/ }).locator("svg.lucide-check")).toBeHidden();
  await checkpoint(visitor, "portal-board-switcher-phone", { fullPage: false });
  await boardMenu.getByRole("menuitem", { name: /^More ideas 4/ }).click();
  await visitor.waitForURL(/\/feedback\/more-4$/);
  await expect(visitor.getByRole("button", { name: "Board: More ideas 4" })).toBeVisible();
});

test("the team's roadmap: a card dragged to another column changes its status; a move that emails asks first, saying who's emailed", async ({ browser }, testInfo) => {
  // A long journey: drags, and saves held while the keyboard moves on.
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  // Two planned ideas; Ada, from the app, voted for one.
  const ada = `e2e-ada-${slug}@example.com`;
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  await api("/posts", { board: "feature-requests", title: "Calendar sync" });
  await api("/posts/1/vote", { voted: true, author: { id: "user-ada", name: "Ada", email: ada } });
  for (const number of [1, 2]) {
    await api(`/posts/${number}`, { status: "planned" }, "PATCH");
  }
  // Tess looks after Dark mode, expected in December 2030.
  await api("/posts/1", { owner: team.email, eta: "2030-12" }, "PATCH");

  // From the sidebar, under Feedback: the current page there (not Feedback).
  await team.setViewportSize({ width: 1440, height: 900 });
  await team.goto(`/app/${slug}/feedback`);
  const sidebar = team.locator('[data-slot="sidebar"][data-state]');
  await expect(sidebar.getByRole("link")).toContainText(["Feedback", "Roadmap", "Changelog"]);
  await sidebar.getByRole("link", { name: "Roadmap" }).click();
  await team.waitForURL(`**/app/${slug}/feedback/roadmap`);
  await expect(sidebar.getByRole("link", { name: "Roadmap" })).toHaveAttribute("data-active");
  await expect(sidebar.getByRole("link", { name: /^Feedback/ })).not.toHaveAttribute("data-active");
  const column = (name: string) => team.getByRole("region", { name });
  const card = (title: string) => team.getByRole("listitem").filter({ hasText: title });
  await expect(column("Planned").getByRole("listitem")).toHaveCount(2);
  // The column says the status: its cards don't repeat it (a dot only by the column's name). Instead, the ETA and the owner.
  await expect(column("Planned").locator("[data-status-dot]")).toHaveCount(1);
  // Only Completed says how far back it goes, on its heading's line, so every column's cards start level.
  const since = (await column("Completed").getByText("Last 90 days").boundingBox())!;
  const heading = (await column("Completed").getByRole("heading").boundingBox())!;
  expect(since.y).toBeLessThan(heading.y + heading.height);
  await expect(column("Planned").getByRole("heading").locator("xpath=following-sibling::*")).toHaveCount(0);
  await expect(card("Dark mode")).toContainText("ETA Dec 2030");
  // The owner's face; their name on hover and to screen readers.
  await expect(card("Dark mode")).toContainText("Owner: Tess Team");
  await expect(card("Calendar sync")).not.toContainText("Owner");
  // The columns use the width, past the 4xl other pages keep to.
  const planned = (await column("Planned").boundingBox())!;
  const completed = (await column("Completed").boundingBox())!;
  expect(completed.x + completed.width - planned.x).toBeGreaterThan(1000);
  // At tablet and small laptop widths nothing in a card spills out of its line: the meta line and the owner wrap instead.
  for (const width of [768, 1024]) {
    await team.setViewportSize({ width, height: 768 });
    const spills = await card("Dark mode").evaluate((li) =>
      [...li.querySelectorAll("*")]
        .filter((element) => !element.classList.contains("sr-only") && element.getBoundingClientRect().right > element.parentElement!.getBoundingClientRect().right + 0.5)
        .map((element) => element.textContent),
    );
    expect(spills, `at ${width}px`).toEqual([]);
  }
  await checkpoint(team, "team-roadmap-laptop");
  await team.setViewportSize({ width: 1440, height: 900 });
  await checkpoint(team, "team-roadmap");
  await team.setViewportSize({ width: 390, height: 844 });
  await checkpoint(team, "team-roadmap-phone");
  await team.setViewportSize({ width: 1280, height: 720 });

  // Dragged to In progress: its status changes.
  const dragged = trpcRequest(team, "posts.update");
  await card("Calendar sync").dragTo(column("In progress"));
  await dragged;
  await expect(team.getByText("Calendar sync: In progress")).toBeVisible();
  await expect(column("In progress").getByRole("listitem")).toHaveCount(1);
  // Moved with the mouse, the focus stays where it was (only the keyboard's moves take it along, below).
  await expect(card("Calendar sync").getByRole("button", { name: "Status: In progress" })).not.toBeFocused();

  // Dragged forward to In progress with Ada's vote: asked first, saying who is emailed. Cancelled: back in Planned.
  await column("Planned").getByRole("listitem").filter({ hasText: "Dark mode" }).dragTo(column("In progress"));
  const progress = team.getByRole("alertdialog", { name: "Mark “Dark mode” in progress?" });
  await expect(progress).toContainText("This emails up to 1 person who asked for it that it's in progress.");
  await checkpoint(team, "team-roadmap-in-progress", { fullPage: false });
  await progress.getByRole("button", { name: "Cancel" }).click();
  await expect(team.getByRole("alertdialog")).toHaveCount(0);
  await expect(column("Planned").getByRole("listitem").filter({ hasText: "Dark mode" })).toBeVisible();
  // From its status menu too.
  await column("Planned").getByRole("listitem").filter({ hasText: "Dark mode" }).getByRole("button", { name: "Status: Planned" }).click();
  await team.getByRole("menuitemradio", { name: "In progress" }).click();
  await team.getByRole("alertdialog", { name: "Mark “Dark mode” in progress?" }).getByRole("button", { name: "Mark in progress" }).click();
  await expect(team.getByText("Dark mode: In progress")).toBeVisible();
  await latestEmailTo(ada, { subject: /^In progress: Dark mode/ });
  // Dragged back to Planned: that emails nobody, so it moves at once.
  await column("In progress").getByRole("listitem").filter({ hasText: "Dark mode" }).dragTo(column("Planned"));
  await expect(team.getByText("Dark mode: Planned")).toBeVisible();
  await expect(team.getByRole("alertdialog")).toHaveCount(0);
  await expect(column("Planned").getByRole("listitem").filter({ hasText: "Dark mode" })).toBeVisible();
  // Forward again: Ada heard it's in progress already, so In progress's own count is nobody and it doesn't ask (while
  // Completed's, below, still counts her).
  await column("Planned").getByRole("listitem").filter({ hasText: "Dark mode" }).dragTo(column("In progress"));
  await expect(column("In progress").getByRole("listitem").filter({ hasText: "Dark mode" })).toBeVisible();
  // Shown there at once, it can be moved again once that's saved.
  await expect(column("In progress").getByRole("listitem").filter({ hasText: "Dark mode" })).toHaveAttribute("draggable", "true");
  await expect(team.getByRole("alertdialog")).toHaveCount(0);
  await column("In progress").getByRole("listitem").filter({ hasText: "Dark mode" }).dragTo(column("Planned"));
  await expect(column("Planned").getByRole("listitem").filter({ hasText: "Dark mode" })).toBeVisible();
  await expect(column("Planned").getByRole("listitem").filter({ hasText: "Dark mode" })).toHaveAttribute("draggable", "true");

  // Dragged to Completed: asked first, saying who is emailed (Ada; the team never is).
  await column("Planned").getByRole("listitem").filter({ hasText: "Dark mode" }).dragTo(column("Completed"));
  const ask = team.getByRole("alertdialog", { name: "Mark “Dark mode” completed?" });
  await expect(ask).toContainText("This emails up to 1 person who asked for it that it shipped.");
  await checkpoint(team, "team-roadmap-complete", { fullPage: false });
  // Cancelled: nothing changes.
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(team.getByRole("alertdialog")).toHaveCount(0);
  await expect(column("Planned").getByRole("listitem")).toHaveCount(1);
  await column("Planned").getByRole("listitem").filter({ hasText: "Dark mode" }).dragTo(column("Completed"));
  // While the move is on its way, the button keeps focus (disabled, still focusable).
  const releaseCompleting = await holdActions(team);
  const markCompleted = team.getByRole("alertdialog").getByRole("button", { name: "Mark completed" });
  const completing = trpcRequest(team, "posts.update");
  await markCompleted.click();
  await completing;
  await expect(markCompleted).toHaveAttribute("aria-disabled", "true");
  await expect(markCompleted).toBeFocused();
  await releaseCompleting();
  await expect(team.getByText("Dark mode: Completed")).toBeVisible();
  await expect(column("Completed").getByRole("listitem")).toHaveCount(1);
  // Dragged and confirmed with the mouse: the focus isn't brought to the card.
  await expect(column("Completed").getByRole("button", { name: "Status: Completed" })).not.toBeFocused();

  // From a card's status menu (the keyboard's way, and a phone's), Completed asks first too.
  await card("Calendar sync").getByRole("button", { name: "Status: In progress" }).click();
  await team.getByRole("menuitemradio", { name: "Completed" }).click();
  await expect(team.getByRole("alertdialog", { name: "Mark “Calendar sync” completed?" })).toContainText("Nobody is emailed.");
  await team.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  await expect(column("In progress").getByRole("listitem")).toHaveCount(1);
  // Saves held until `release`d, to act while one runs.
  const holdSaves = async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await team.route("**/*", async (route) => {
      if (!isSave(route.request())) {
        return route.fallback();
      }
      const response = await route.fetch();
      await held;
      await route.fulfill({ response });
    });
    return async () => {
      release();
      await team.unrouteAll({ behavior: "wait" });
    };
  };
  // Any other status from the menu moves the card at once. Picked from the keyboard, the button keeps the focus while
  // it saves (its answer held here), disabled.
  const releaseMove = await holdSaves();
  const statusButton = card("Calendar sync").getByRole("button", { name: "Status: In progress" });
  await statusButton.focus();
  await team.keyboard.press("Enter");
  await team.getByRole("menuitemradio", { name: "Planned" }).focus();
  await team.keyboard.press("Enter");
  await expect(statusButton).toHaveAttribute("aria-disabled", "true");
  await expect(statusButton).toBeFocused();
  await releaseMove();
  // The focus follows the card to its new column, on its status button.
  await expect(column("Planned").getByRole("listitem").filter({ hasText: "Calendar sync" }).getByRole("button", { name: "Status: Planned" })).toBeFocused();
  await expect(column("In progress").getByRole("listitem")).toHaveCount(0);
  // Completed from the keyboard, after its question: the focus follows it there too.
  await team.keyboard.press("Enter");
  await team.getByRole("menuitemradio", { name: "Completed" }).focus();
  await team.keyboard.press("Enter");
  await team.getByRole("alertdialog").getByRole("button", { name: "Mark completed" }).focus();
  await team.keyboard.press("Enter");
  await expect(team.getByText("Calendar sync: Completed")).toBeVisible();
  await expect(column("Completed").getByRole("listitem").filter({ hasText: "Calendar sync" }).getByRole("button", { name: "Status: Completed" })).toBeFocused();
  // Moved on while it saves (to the Board filter): the focus stays where it went.
  let release = await holdSaves();
  await card("Dark mode").getByRole("button", { name: "Status: Completed" }).focus();
  await team.keyboard.press("Enter");
  await team.getByRole("menuitemradio", { name: "Planned" }).focus();
  await team.keyboard.press("Enter");
  await expect(card("Dark mode").getByRole("button", { name: "Status: Completed" })).toBeFocused();
  // Shift+Tab: past the cards before it, back to the Board filter.
  const boardFilter = team.getByRole("combobox", { name: "Board" });
  while (!(await boardFilter.evaluate((element) => element === document.activeElement))) {
    await team.keyboard.press("Shift+Tab");
  }
  await release();
  await expect(column("Planned").getByRole("listitem").filter({ hasText: "Dark mode" })).toBeVisible();
  await expect(boardFilter).toBeFocused();
  // Ada's vote taken back: Dark mode's moves below email nobody, so they don't ask.
  await api("/posts/1/vote", { voted: false, author: { id: "user-ada", name: "Ada", email: ada } });
  await team.reload();
  await team.getByRole("combobox", { name: "Board" }).waitFor();
  // Dragged, then a key pressed while it saves: still the mouse's move, the focus left alone.
  await team.getByRole("heading", { name: "In progress" }).click();
  release = await holdSaves();
  await column("Planned").getByRole("listitem").filter({ hasText: "Dark mode" }).dragTo(column("In progress"));
  await team.keyboard.press("Shift");
  await release();
  await expect(column("In progress").getByRole("listitem").filter({ hasText: "Dark mode" })).toBeVisible();
  await expect(column("In progress").getByRole("button", { name: "Status: In progress" })).not.toBeFocused();
  // Picked with the mouse, then keys pressed while it saves, on the card (whose status button has the focus back) and
  // elsewhere: still the mouse's move, the focus left alone too.
  release = await holdSaves();
  await column("In progress").getByRole("button", { name: "Status: In progress" }).click();
  await team.getByRole("menuitemradio", { name: "Planned" }).click();
  await expect(team.getByRole("menu")).toHaveCount(0);
  await team.keyboard.press("Shift");
  await team.getByRole("heading", { name: "Completed" }).click();
  await team.keyboard.press("Shift");
  await release();
  await expect(column("Planned").getByRole("listitem").filter({ hasText: "Dark mode" })).toBeVisible();
  await expect(column("Planned").getByRole("listitem").filter({ hasText: "Dark mode" }).getByRole("button", { name: "Status: Planned" })).not.toBeFocused();
  // Another card's Completed question open when a move lands: the focus stays in the question.
  release = await holdSaves();
  await column("Completed").getByRole("button", { name: "Status: Completed" }).focus();
  await team.keyboard.press("Enter");
  await team.getByRole("menuitemradio", { name: "Planned" }).focus();
  await team.keyboard.press("Enter");
  await expect(team.getByRole("menu")).toHaveCount(0);
  await column("Planned").getByRole("listitem").filter({ hasText: "Dark mode" }).getByRole("button", { name: "Status: Planned" }).focus();
  await team.keyboard.press("Enter");
  await team.getByRole("menuitemradio", { name: "Completed" }).focus();
  await team.keyboard.press("Enter");
  const question = team.getByRole("alertdialog", { name: "Mark “Dark mode” completed?" });
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await release();
  // Behind the question (hidden from role queries).
  await expect(team.locator('section[aria-label="Planned"] li').filter({ hasText: "Calendar sync" })).toBeVisible();
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(team.getByRole("alertdialog")).toHaveCount(0);
  // Picked with the mouse, nothing else: the focus isn't brought to the card.
  await column("Planned").getByRole("listitem").filter({ hasText: "Dark mode" }).getByRole("button", { name: "Status: Planned" }).click();
  await team.getByRole("menuitemradio", { name: "In progress" }).click();
  await expect(column("In progress").getByRole("listitem").filter({ hasText: "Dark mode" })).toBeVisible();
  await expect(column("In progress").getByRole("listitem").filter({ hasText: "Dark mode" }).getByRole("button", { name: "Status: In progress" })).not.toBeFocused();
  // Picked from the keyboard, then a click elsewhere (on no control) while it saves: the person went there, the focus stays.
  release = await holdSaves();
  await column("Planned").getByRole("listitem").filter({ hasText: "Calendar sync" }).getByRole("button", { name: "Status: Planned" }).focus();
  await team.keyboard.press("Enter");
  await team.getByRole("menuitemradio", { name: "In progress" }).focus();
  await team.keyboard.press("Enter");
  await expect(team.getByRole("menu")).toHaveCount(0);
  await team.getByRole("heading", { name: "Completed" }).click();
  await release();
  await expect(column("In progress").getByRole("listitem").filter({ hasText: "Calendar sync" })).toBeVisible();
  await expect(column("In progress").getByRole("listitem").filter({ hasText: "Calendar sync" }).getByRole("button", { name: "Status: In progress" })).not.toBeFocused();

  // A board at a time: a bug planned on another board leaves when Feature requests is picked.
  await team.goto(`/app/${slug}/settings/boards-tags`);
  await team.getByRole("button", { name: "New board" }).click();
  const newBoard = team.getByRole("dialog", { name: "New board" });
  await newBoard.getByLabel("Name").fill("Bugs");
  await newBoard.getByRole("button", { name: "Create board" }).click();
  await expect(team.getByRole("dialog")).toHaveCount(0);
  await api("/posts", { board: "bugs", title: "Crash on save" });
  await api("/posts/3", { status: "planned" }, "PATCH");
  await team.goto(`/app/${slug}/feedback/roadmap`);
  await expect(card("Crash on save")).toBeVisible();
  await team.getByRole("combobox", { name: "Board" }).click();
  await team.getByRole("option", { name: "Feature requests" }).click();
  await expect(team).toHaveURL(/\?board=feature-requests$/);
  await expect(card("Crash on save")).toHaveCount(0);
  await expect(card("Calendar sync")).toBeVisible();
});

test("Feedback's search field follows Clear search and browser history", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  await team.goto(`/app/${slug}/feedback`);
  const search = team.getByRole("searchbox", { name: "Search feedback" });
  await search.fill("dark");
  await search.press("Enter");
  await expect(team).toHaveURL(/\?q=dark$/);
  await expect(team.getByRole("navigation", { name: "Statuses" }).getByRole("link", { name: /^Needs triage/ })).toHaveAttribute("href", `/app/${slug}/feedback?q=dark`);
  await expect(search).toBeFocused();
  await search.fill("light");
  await search.press("Enter");
  await expect(team.getByText("No posts match your search", { exact: true })).toBeVisible();
  await expect(team.getByText(/^Try other words/)).toHaveCount(0);
  await expect(team.getByRole("status").filter({ hasText: "Search for" })).toHaveText("Search for “light” found no posts");
  // A draft edit after submitting must be cleared too, rather than submitted by the next Enter.
  await search.fill("lighter");
  await team.getByRole("link", { name: "Clear search", exact: true }).click();
  await expect(team).toHaveURL(`/app/${slug}/feedback`);
  await expect(search).toHaveValue("");
  await expect(team.getByRole("link", { name: "Dark mode", exact: true })).toBeVisible();
  await checkpoint(team, "team-feedback-search-cleared");

  await team.goBack();
  await expect(team).toHaveURL(/\?q=light$/);
  await expect(search).toHaveValue("light");
  await team.goBack();
  await expect(team).toHaveURL(/\?q=dark$/);
  await expect(search).toHaveValue("dark");
  await team.goForward();
  await expect(team).toHaveURL(/\?q=light$/);
  await expect(search).toHaveValue("light");
  await team.goForward();
  await expect(team).toHaveURL(`/app/${slug}/feedback`);
  await expect(search).toHaveValue("");
});

test("Feedback's search keeps what was typed before the page's scripts ran", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  // The page's scripts held until after typing (a slow phone, a busy machine): typed into the server's field.
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  // (Scripts only: its stylesheets are there too, and holding them would hold the page's first paint.)
  const scripts = (url: URL) => url.pathname.includes("/_next/static/chunks/") && url.pathname.endsWith(".js");
  await team.route(scripts, async (route) => {
    await released;
    await route.continue().catch(() => {});
  });
  await team.goto(`/app/${slug}/feedback`, { waitUntil: "commit" });
  const search = team.getByRole("searchbox", { name: "Search feedback" });
  await search.fill("dark");
  // J, from the page (not typed into the field), still before the scripts: kept, and it opens the first post once the
  // page has hydrated, so this also waits for that.
  await search.blur();
  await team.keyboard.press("j");
  await expect(team).toHaveURL(`/app/${slug}/feedback`);
  release();
  await expect(team).toHaveURL(/[?&]post=\d+/);
  // What was typed is still there, and Enter searches for it.
  await expect(search).toHaveValue("dark");
  await search.press("Enter");
  await expect(team).toHaveURL(/\?q=dark$/);
  await expect(team.getByRole("link", { name: "Dark mode", exact: true })).toBeVisible();
  await team.unroute(scripts);
});

test("Feedback's search keeps newer typing while its results load", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  for (const title of ["Dark mode", "Export to PDF"]) {
    await api("/posts", { board: "feature-requests", title });
  }
  await team.goto(`/app/${slug}/feedback`);
  const search = team.getByRole("searchbox", { name: "Search feedback" });
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const held = (url: URL) => url.pathname === `/app/${slug}/feedback` && url.searchParams.get("q") === "exp";
  await team.route(held, async (route) => {
    await released;
    await route.continue().catch(() => {});
  });
  try {
    await search.fill("exp");
    await search.press("Enter");
    // Type through the keyboard, without focusing the locator again: a different search, not only more of the same.
    await team.keyboard.press("ControlOrMeta+a");
    await team.keyboard.type("dark");
    await expect(search).toHaveValue("dark");
    await expect(team.getByRole("link", { name: "Dark mode", exact: true })).toBeVisible();
  } finally {
    release();
  }
  await expect(team).toHaveURL(/\?q=exp$/);
  await expect(team.getByRole("link", { name: "Dark mode", exact: true })).toHaveCount(0);
  await expect(team.getByRole("link", { name: "Export to PDF", exact: true })).toBeVisible();
  await expect(search).toHaveValue("dark");
  await expect(search).toBeFocused();
  // No new page to announce: a screen reader hears what the search found.
  await expect(team.getByRole("status").filter({ hasText: "Search for" })).toHaveText("Search for “exp” found 1 post");
  await checkpoint(team, "team-feedback-search-newer-draft");
  // History is different from our own results: it resets a focused draft too, even when that draft starts with q.
  await team.goBack();
  await expect(team).toHaveURL(`/app/${slug}/feedback`);
  await expect(search).toHaveValue("");
  await team.goForward();
  await expect(team).toHaveURL(/\?q=exp$/);
  await expect(search).toHaveValue("exp");
  await team.unroute(held);
});

test("Feedback announces each search even when the result count stays the same", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  for (const title of ["Dark mode", "Export to PDF"]) {
    await api("/posts", { board: "feature-requests", title });
  }
  await team.goto(`/app/${slug}/feedback`);
  const search = team.getByRole("searchbox", { name: "Search feedback" });
  const announcement = team.getByRole("status").filter({ hasText: /^Search / });
  await search.fill("dark");
  await search.press("Enter");
  await expect(team).toHaveURL(/\?q=dark$/);
  await expect(announcement).toContainText("1 post");
  const firstAnnouncement = await announcement.textContent();
  await search.fill("export");
  await search.press("Enter");
  await expect(team).toHaveURL(/\?q=export$/);
  await expect(team.getByRole("link", { name: "Export to PDF", exact: true })).toBeVisible();
  await expect(announcement).not.toHaveText(firstAnnouncement!);
  expect(firstAnnouncement).toBe("Search for “dark” found 1 post");
  await expect(announcement).toHaveText("Search for “export” found 1 post");
  await checkpoint(team, "team-feedback-search-announcement");
});

for (const action of ["Completed", "Merge"] as const) {
  test(`Feedback's ${action} confirmation stays closed after leaving the view`, async ({ browser }, testInfo) => {
    const checkpoint = checkpoints(testInfo);
    const slug = `e2e-${randomUUID().slice(0, 8)}`;
    const team = await signUp(browser, APP_URL, "Olive Owner");
    await createProject(team, "Acme", slug);
    const api = await apiFor(team, slug);
    for (const title of ["Dark mode", "Calendar sync"]) {
      await api("/posts", { board: "feature-requests", title });
    }
    await team.goto(`/app/${slug}/feedback`);
    await team.getByRole("navigation", { name: "Statuses" }).getByRole("link", { name: /^All/ }).click();
    await expect(team).toHaveURL(/\?status=all$/);
    await team.getByRole("checkbox", { name: "Select Dark mode", exact: true }).check();
    await team.getByRole("checkbox", { name: "Select Calendar sync", exact: true }).check();
    const bar = team.getByRole("toolbar", { name: "Selected posts" });
    if (action === "Completed") {
      await bar.getByRole("button", { name: "Set status", exact: true }).click();
      await team.getByRole("menuitem", { name: "Completed", exact: true }).click();
    } else {
      await bar.getByRole("button", { name: "Merge…", exact: true }).click();
    }
    await expect(team.getByRole("alertdialog", { name: action === "Completed" ? "Mark 2 posts as Completed?" : "Merge 2 posts into one?" })).toBeVisible();
    // Browser navigation can leave the view while a confirmation is still open.
    await team.goBack();
    await expect(team).toHaveURL(`/app/${slug}/feedback`);
    await expect(bar).toHaveCount(0);
    await expect(team.getByRole("alertdialog")).toHaveCount(0);
    await team.getByRole("checkbox", { name: "Select Dark mode", exact: true }).check();
    await expect(team.getByRole("alertdialog")).toHaveCount(0);
    // Merge is offered for two rows: picking another mustn't bring the old question back either.
    if (action === "Merge") {
      await team.getByRole("checkbox", { name: "Select Calendar sync", exact: true }).check();
      await expect(team.getByRole("alertdialog")).toHaveCount(0);
    }
    await expect(bar).toContainText(action === "Merge" ? "2 selected" : "1 selected");
    await checkpoint(team, `team-feedback-${action.toLowerCase()}-confirmation-reset`);
  });
}

test("Feedback's filters stay open and keep keyboard focus across choices", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/groups", { name: "Enterprise", conditions: [{ property: "plan", op: "is", value: "enterprise" }] });
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  await team.goto(`/app/${slug}/feedback`);

  await team.getByRole("button", { name: /^Filters/ }).focus();
  await team.keyboard.press("Enter");
  const dialog = team.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName("Filters");
  const board = dialog.getByRole("combobox", { name: "Board" });
  await expect(board).toBeFocused();
  await team.keyboard.press("Enter");
  await expect(team.getByRole("option", { name: "All boards", exact: true })).toBeFocused();
  await team.keyboard.press("ArrowDown");
  await expect(team.getByRole("option", { name: "Feature requests", exact: true })).toBeFocused();
  await team.keyboard.press("Enter");
  await expect(team).toHaveURL(/\?board=feature-requests$/);
  await expect(dialog).toBeVisible();
  await expect(board).toBeFocused();
  await team.keyboard.press("Tab");
  const voters = dialog.getByRole("combobox", { name: "Voters" });
  await expect(voters).toBeFocused();
  await expect(dialog).toHaveAccessibleName("Filters");
  await checkpoint(team, "team-feedback-filters-keyboard", { fullPage: false });

  await team.keyboard.press("Enter");
  await expect(team.getByRole("option", { name: "All voters", exact: true })).toBeFocused();
  await team.keyboard.press("ArrowDown");
  await expect(team.getByRole("option", { name: "Voted by Enterprise", exact: true })).toBeFocused();
  await team.keyboard.press("Enter");
  await expect(team).toHaveURL(/&group=enterprise$/);
  await expect(dialog).toBeVisible();
  await expect(voters).toBeFocused();
  await team.keyboard.press("Tab");
  const sort = dialog.getByRole("combobox", { name: "Sort" });
  await expect(sort).toBeFocused();
  await team.keyboard.press("Enter");
  await expect(team.getByRole("option", { name: "Most votes", exact: true })).toBeFocused();
  await team.keyboard.press("ArrowDown");
  await expect(team.getByRole("option", { name: "Newest", exact: true })).toBeFocused();
  await team.keyboard.press("Enter");
  await expect(team).toHaveURL(/&sort=new$/);
  await expect(dialog).toBeVisible();
  await expect(sort).toBeFocused();
  await team.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(team.getByRole("button", { name: /^Filters/ })).toBeFocused();
});

test("Feedback's split view: a row opens the post beside the list, to triage and reply; J and K step through, Esc closes", async ({ browser }, testInfo) => {
  // Desktop and phone triage, keyboard navigation and history restoration share one end-to-end journey.
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  for (const title of ["Dark mode", "Calendar sync", "Export to PDF"]) {
    await api("/posts", { board: "feature-requests", title, body: `Please add ${title.toLowerCase()}.` });
  }
  await team.setViewportSize({ width: 1920, height: 1080 });
  // All of them (a post triaged in the pane stays in the list).
  await team.goto(`/app/${slug}/feedback?status=all`);
  const pane = team.getByRole("region", { name: /^Post #/ });
  await expect(pane).toHaveCount(0);

  // The open row is highlighted out to the list's edges, the first and last rows into its corners: no box in a box.
  const card = team.getByRole("main").getByRole("list", { name: "Posts" }).filter({ has: team.getByRole("link", { name: "Calendar sync", exact: true }) });
  const rows = card.getByRole("listitem");
  await checkpoint(team, "team-feedback-left-edge-wide");
  const line = (index: number) => rows.nth(index).evaluate((li) => getComputedStyle(li).borderBottomColor);
  for (const [index, edge] of [[0, "top"], [2, "bottom"]] as const) {
    const row = rows.nth(index);
    const before = (await row.getByRole("link").boundingBox())!;
    await row.getByRole("link").click();
    await expect(row.getByRole("link")).toHaveAttribute("aria-current", "true");
    const r = (await row.boundingBox())!;
    const c = (await card.boundingBox())!;
    expect(r.x).toBeCloseTo(c.x, 0);
    expect(r.x + r.width).toBeCloseTo(c.x + c.width, 0);
    if (edge === "top") expect(r.y).toBeCloseTo(c.y, 0);
    else expect(r.y + r.height).toBeCloseTo(c.y + c.height, 0);
    // Its content stays where it was, and no divider crosses the highlight: neither its own line nor the one above it.
    const after = (await row.getByRole("link").boundingBox())!;
    expect(after.x).toBeCloseTo(before.x, 0);
    expect(after.y).toBeCloseTo(before.y, 0);
    expect(await line(index)).toBe("rgba(0, 0, 0, 0)");
    if (index > 0) expect(await line(index - 1)).toBe("rgba(0, 0, 0, 0)");
  }
  await checkpoint(team, "team-feedback-left-edge-wide-open");
  await team.setViewportSize({ width: 1440, height: 900 });
  // Beside the open post the status pills are one row in the list's narrower header, scrolled to All (the one open).
  const statuses = team.getByRole("navigation", { name: "Statuses" });
  await expect(statuses.getByRole("link", { name: /^All 3/ })).toHaveAttribute("aria-current", "page");
  await expectOneRowOfTabs(team, statuses);
  await checkpoint(team, "team-feedback-statuses-beside-post");
  // On a smaller laptop, where the list's column is too narrow for one row beside a post, the toolbar is two rows with
  // or without one open: the list doesn't move as a post opens.
  await team.setViewportSize({ width: 1200, height: 800 });
  await team.goto(`/app/${slug}/feedback?status=all`);
  const firstRow = rows.first().getByRole("link");
  const closedTop = (await firstRow.boundingBox())!.y;
  await firstRow.click();
  await expect(firstRow).toHaveAttribute("aria-current", "true");
  expect((await firstRow.boundingBox())!.y).toBeCloseTo(closedTop, 0);
  await team.setViewportSize({ width: 1440, height: 900 });

  // A row's title opens it beside the list, which stays.
  await team.getByRole("link", { name: "Calendar sync", exact: true }).click();
  await expect(pane.getByRole("heading", { name: "Calendar sync" })).toBeVisible();
  await expect(pane).toContainText("Please add calendar sync.");
  // Its text in the compact style (docs/design.md, Type scale): 14px on 22px lines in the reading grey.
  const text = pane.getByText("Please add calendar sync.");
  await expect(text).toHaveCSS("font-size", "14px");
  await expect(text).toHaveCSS("line-height", "22px");
  await expect(text).toHaveCSS("color", await team.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.className = "text-reading";
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }));
  await expect(team.getByRole("link", { name: "Dark mode", exact: true })).toBeVisible();
  await expect(team.getByRole("link", { name: "Calendar sync", exact: true })).toHaveAttribute("aria-current", "true");
  await checkpoint(team, "team-feedback-split");
  await team.emulateMedia({ colorScheme: "dark" });
  await expect(team.locator("html")).toHaveClass(/dark/);
  await checkpoint(team, "team-feedback-split-dark");
  await team.emulateMedia({ colorScheme: "light" });
  await expect(team.locator("html")).not.toHaveClass(/dark/);

  // Triaged there: its status, and a reply as the team.
  await pane.getByRole("combobox", { name: "Status" }).click();
  await team.getByRole("option", { name: "Planned" }).click();
  await expect(team.getByText("Status: Planned")).toBeVisible();
  await pane.getByRole("textbox", { name: "Comment" }).fill("On our list for next month.");
  await pane.getByRole("button", { name: "Comment" }).click();
  await expect(pane.getByRole("textbox", { name: "Comment" })).toHaveText("");

  // Scrolled down the pane (to its reply box) on a short laptop screen, the next post starts at its top. (Planned now,
  // Calendar sync is in All's last group, after the open ones: K steps to the one before it, J back.)
  await team.setViewportSize({ width: 1440, height: 420 });
  // (The post's pane scrolls by itself.)
  await pane.locator("..").evaluate((body) => body.scrollTo(0, body.scrollHeight));
  await expect(pane.getByRole("heading", { name: "Calendar sync" })).not.toBeInViewport();
  await team.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const titles = await team.getByRole("list", { name: "Posts" }).getByRole("link").allTextContents();
  const previous = titles[titles.indexOf("Calendar sync") - 1]!;
  await team.keyboard.press("k");
  await expect(pane.getByRole("heading", { name: previous, exact: true })).toBeInViewport();
  await pane.locator("..").evaluate((body) => body.scrollTo(0, body.scrollHeight));
  await team.keyboard.press("j");
  await expect(pane.getByRole("heading", { name: "Calendar sync" })).toBeInViewport();
  await team.setViewportSize({ width: 1440, height: 900 });

  // Writing a reply, its Internal note tab focused: Esc doesn't close the pane (the draft would be lost).
  await pane.getByRole("textbox", { name: "Comment" }).fill("Half a thought");
  await pane.getByRole("tab", { name: "Internal note" }).focus();
  await team.keyboard.press("Escape");
  // (Once anything Esc would have done has happened.)
  await team.waitForLoadState("networkidle");
  await expect(pane).toBeVisible();
  await expect(pane.getByRole("textbox", { name: "Comment" })).toHaveText("Half a thought");
  await pane.getByRole("textbox", { name: "Comment" }).fill("");
  await team.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  // J and K step through the list in the pane; Esc closes it.
  const order = await team.getByRole("main").getByRole("listitem").getByRole("link").allTextContents();
  const at = order.indexOf("Calendar sync");
  await team.locator("body").press("k");
  await expect(pane.getByRole("heading", { name: order[at - 1]!, exact: true })).toBeVisible();
  await team.locator("body").press("j");
  await expect(pane.getByRole("heading", { name: "Calendar sync" })).toBeVisible();
  await team.locator("body").press("Escape");
  await expect(pane).toHaveCount(0);

  // The post's own page, with the reply.
  await team.goto(`/app/${slug}/p/2`);
  await expect(team.getByText("On our list for next month.")).toBeVisible();

  // On Needs triage, the way it's used: set a post's status (it leaves the tab) and press J straight away, the
  // select still focused: the post after it, not the top of the list; Esc closes, from the select too.
  await team.goto(`/app/${slug}/feedback`);
  const triage = await team.getByRole("main").getByRole("listitem").getByRole("link").allTextContents();
  expect(triage).toHaveLength(2);
  await team.getByRole("link", { name: triage[0]!, exact: true }).click();
  await pane.getByRole("combobox", { name: "Status" }).click();
  await team.getByRole("option", { name: "Under review" }).click();
  await expect(team.getByRole("link", { name: triage[0]!, exact: true })).toHaveCount(0);
  // (Its select keeps focus after a pick in some browsers: J works from there too.)
  await pane.getByRole("combobox", { name: "Status" }).focus();
  await team.keyboard.press("j");
  await expect(pane.getByRole("heading", { name: triage[1]! })).toBeVisible();
  await pane.getByRole("combobox", { name: "Status" }).focus();
  await team.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);

  // On the last post, J has nowhere to go: a pane select that has focus doesn't take the J as an option (June, July).
  await team.goto(`/app/${slug}/feedback?status=all`);
  const listed = await team.getByRole("main").getByRole("listitem").getByRole("link").allTextContents();
  await team.getByRole("link", { name: listed.at(-1)!, exact: true }).click();
  const eta = pane.getByRole("combobox", { name: "ETA" });
  const before = await eta.textContent();
  await eta.focus();
  const saves: string[] = [];
  const save = (request: Request) => void (isSave(request) && saves.push(request.url()));
  team.on("request", save);
  await team.keyboard.press("j");
  // Saved as it's picked: nothing was sent, and what's saved is still what it was. (A save leaves on a timer set as it's
  // made, so one set after it, twice over, comes later: the reload can't cut it off unseen.)
  await team.evaluate(() => new Promise((done) => setTimeout(() => setTimeout(done))));
  await team.reload();
  expect(saves).toEqual([]);
  team.off("request", save);
  await expect(pane.getByRole("heading", { name: listed.at(-1)! })).toBeVisible();
  await expect(eta).toHaveText(before!);

  // Filtered so the open post isn't listed any more (another board), J opens the new list's first.
  await team.goto(`/app/${slug}/settings/boards-tags`);
  await team.getByRole("button", { name: "New board" }).click();
  await team.getByRole("dialog", { name: "New board" }).getByLabel("Name").fill("Bug reports");
  await team.getByRole("dialog", { name: "New board" }).getByRole("button", { name: "Create board" }).click();
  await expect(team.getByText("Board created")).toBeVisible();
  await api("/posts", { board: "bug-reports", title: "Crash on export" });
  // The others voted for, so it's last on the list: none listed after it once it's filtered out.
  for (const number of [1, 2, 3]) {
    await api(`/posts/${number}/vote`, { voted: true, author: { id: `user-${number}` } });
  }
  await team.goto(`/app/${slug}/feedback?status=all`);
  await team.getByRole("link", { name: "Crash on export", exact: true }).click();
  await expect(pane.getByRole("heading", { name: "Crash on export" })).toBeVisible();
  await team.getByRole("button", { name: /^Filters/ }).click();
  await team.getByRole("dialog").getByRole("combobox", { name: "Board" }).click();
  await team.getByRole("option", { name: "Feature requests" }).click();
  await expect(team.getByRole("dialog", { name: "Filters" })).toBeVisible();
  await team.keyboard.press("Escape");
  await expect(team.getByRole("dialog", { name: "Filters" })).toHaveCount(0);
  await expect(team.getByRole("link", { name: "Crash on export", exact: true })).toHaveCount(0);
  const filtered = await team.getByRole("main").getByRole("listitem").getByRole("link").allTextContents();
  // (Back on the page: a filter's own select, focused, keeps its letters.)
  await team.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await team.keyboard.press("j");
  await expect(pane.getByRole("heading", { name: filtered[0]! })).toBeVisible();

  // An address with a post number past any (a mistyped link) says there's no such post.
  await team.goto(`/app/${slug}/feedback?post=3000000000`);
  await expect(team.getByText("There's no post #3000000000 here.")).toBeVisible();

  // On a phone: the pane takes the list's place, and its arrow goes back to the list.
  await team.setViewportSize({ width: 390, height: 800 });
  await team.goto(`/app/${slug}/feedback?status=all`);
  await team.getByRole("link", { name: "Export to PDF", exact: true }).click();
  await expect(pane.getByRole("heading", { name: "Export to PDF" })).toBeVisible();
  await expect(team.getByRole("link", { name: "Dark mode", exact: true })).toBeHidden();
  await checkpoint(team, "team-feedback-split-phone");
  await pane.getByRole("link", { name: "Close" }).click();
  await expect(team.getByRole("link", { name: "Dark mode", exact: true })).toBeVisible();
  // Opened from far down a long list, the pane starts at its top, not where the list was scrolled.
  await Promise.all(Array.from({ length: 20 }, (_, i) => api("/posts", { board: "feature-requests", title: `Idea ${i + 1}` })));
  await team.setViewportSize({ width: 390, height: 360 });
  await team.goto(`/app/${slug}/feedback?status=all`);
  await team.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const last = (await team.getByRole("main").getByRole("listitem").getByRole("link").allTextContents()).at(-1)!;
  await team.getByRole("link", { name: last, exact: true }).click();
  await expect(pane.getByRole("heading", { name: last })).toBeInViewport();
  // Its first row (Close, Open full page) clear of the app's bar (3rem), not under it.
  // Measured until the pane's scroll and the bar settle: 8px below the bar.
  await expect
    .poll(async () => {
      const header = (await team.locator("header").first().boundingBox())!;
      return Math.round((await pane.getByRole("link", { name: "Close" }).boundingBox())!.y - (header.y + header.height));
    })
    .toBe(8);
  // Closed, the list is back where it was: at the row just triaged.
  await pane.getByRole("link", { name: "Close" }).click();
  await expect(team.getByRole("link", { name: last, exact: true })).toBeInViewport();

  // The list's place, exactly, whichever way the pane opened. (Each from a fresh page: nothing kept before.)
  const scrollY = () => team.evaluate(() => Math.round(window.scrollY));
  const scrolledTo = async (y: number) => {
    await team.evaluate((to) => window.scrollTo(0, to), y);
    await expect.poll(scrollY).toBe(y);
  };
  // Ready for keys: the page's effects have run, as the one opening the live stream shows (a quiet network doesn't).
  const openList = async () => {
    const live = team.waitForRequest("**/api/live?*");
    await team.goto(`/app/${slug}/feedback?status=all`);
    await live;
  };
  // J from part way down the list (it opens the first post), then Esc.
  await openList();
  await scrolledTo(400);
  await team.keyboard.press("j");
  await expect(pane).toBeVisible();
  await team.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);
  await expect.poll(scrollY).toBe(400);
  // J from the very top: back at the top.
  await openList();
  await scrolledTo(0);
  await team.keyboard.press("j");
  await expect(pane).toBeVisible();
  await team.keyboard.press("Escape");
  await expect.poll(scrollY).toBe(0);
  // Opened, Back, the list scrolled elsewhere, Forward (the pane again), closed: at that new place.
  await openList();
  await team.getByRole("link", { name: last, exact: true }).click();
  await expect(pane).toBeVisible();
  await team.goBack();
  await expect(pane).toHaveCount(0);
  await scrolledTo(300);
  await team.goForward();
  await expect(pane).toBeVisible();
  await pane.getByRole("link", { name: "Close" }).click();
  await expect.poll(scrollY).toBe(300);
});

test("Feedback's list keeps its place as a post opens and closes beside it, in a small laptop's window", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await Promise.all(Array.from({ length: 30 }, (_, i) => api("/posts", { board: "feature-requests", title: `Idea ${i + 1}` })));
  // 900px, the sidebar on its rail: the panes are the window's height, the list scrolling in its own.
  await team.setViewportSize({ width: 900, height: 700 });
  await team.goto(`/app/${slug}/feedback?status=all`);
  const sidebar = team.locator('[data-slot="sidebar-container"]');
  if ((await sidebar.boundingBox())!.width > 100) {
    await team.locator('[data-slot="sidebar-trigger"]:visible').click();
  }
  await expect.poll(async () => (await sidebar.boundingBox())!.width).toBeLessThan(100);
  expect(await team.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
  // A row far down the list, opened: the post beside the list, which stays where it was.
  const row = team.getByRole("main").getByRole("list", { name: "Posts" }).getByRole("listitem").nth(24).getByRole("link");
  await row.scrollIntoViewIfNeeded();
  await row.click();
  const pane = team.getByRole("region", { name: /^Post #/ });
  await expect(pane).toBeVisible();
  await expect(row).toBeInViewport();
  await checkpoint(team, "feedback-split-small-laptop", { fullPage: false });
  // Closed (Esc, then Close): still there.
  await team.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);
  await expect(row).toBeInViewport();
  await row.click();
  await pane.getByRole("link", { name: "Close" }).click();
  await expect(pane).toHaveCount(0);
  await expect(row).toBeInViewport();
});

test("on a laptop another view of the list starts at its top; a post opened and closed beside it keeps the list's place", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await Promise.all(Array.from({ length: 30 }, (_, i) => api("/posts", { board: "feature-requests", title: `Idea ${i + 1}` })));
  await team.setViewportSize({ width: 1280, height: 800 });
  await team.goto(`/app/${slug}/feedback?status=all`);
  const rows = team.getByRole("main").getByRole("list", { name: "Posts" }).getByRole("listitem");
  const last = rows.last().getByRole("link");
  // The list scrolls in its own pane, not the window.
  await last.scrollIntoViewIfNeeded();
  expect(await team.evaluate(() => window.scrollY)).toBe(0);
  await expect(rows.first()).not.toBeInViewport();
  // A post opened beside it and closed: the list where it was.
  await last.click();
  await expect(team.getByRole("region", { name: /^Post #/ })).toBeVisible();
  await expect(last).toBeInViewport();
  await team.getByRole("region", { name: /^Post #/ }).getByRole("link", { name: "Close" }).click();
  await expect(team.getByRole("region", { name: /^Post #/ })).toHaveCount(0);
  await expect(last).toBeInViewport();
  // Another view, from Feedback's menu: it starts at its top.
  await team.getByRole("navigation", { name: "Feedback" }).getByRole("link", { name: /^Feature requests/ }).click();
  await team.waitForURL(`**/app/${slug}/feedback?board=feature-requests&status=all`);
  await expect(rows.first()).toBeInViewport();
  await checkpoint(team, "feedback-view-from-top", { fullPage: false });
  // Back to All posts: where it was left, at its last row (Back puts a view back, it doesn't start it over).
  await team.goBack();
  await team.waitForURL(`**/app/${slug}/feedback?status=all`);
  await expect(last).toBeInViewport();
  await expect(rows.first()).not.toBeInViewport();
  // And from the status pills (All still scrolled to its end): Needs triage starts at its top.
  await team.getByRole("navigation", { name: "Statuses" }).getByRole("link", { name: /^Needs triage/ }).click();
  await team.waitForURL(`**/app/${slug}/feedback`);
  await expect(rows.first()).toBeInViewport();
  // Reloaded (no places kept from before), scrolled to its end, then Back: All posts has no saved place to go back
  // to, so it starts at its top, not at Needs triage's place.
  await team.reload();
  await last.scrollIntoViewIfNeeded();
  await expect(rows.first()).not.toBeInViewport();
  await team.goBack();
  await team.waitForURL(`**/app/${slug}/feedback?status=all`);
  await expect(rows.first()).toBeInViewport();
});

test("a post's page and the list at tablet and laptop widths: the header stays in view, the properties beside the post", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/posts", { board: "feature-requests", title: "Export reports to CSV", body: "Our team needs the full report.\n\n".repeat(40) });
  await Promise.all(Array.from({ length: 20 }, (_, i) => api("/posts", { board: "feature-requests", title: `Idea ${i + 1}` })));
  const sidebar = team.locator('[data-slot="sidebar-container"]');
  const onRail = async () => {
    if ((await sidebar.boundingBox())!.width > 100) {
      await team.locator('[data-slot="sidebar-trigger"]:visible').click();
    }
    await expect.poll(async () => (await sidebar.boundingBox())!.width).toBeLessThan(100);
  };
  const header = team.locator('[data-slot="pane-header"]').first();
  // A tablet (768px, the sidebar on its rail): the window scrolls the page; the pane's header stays at its top.
  await team.setViewportSize({ width: 768, height: 1024 });
  await team.goto(`/app/${slug}/p/1`);
  await onRail();
  // Its text in the compact style (docs/design.md, Type scale), as in Feedback's pane.
  await expect(team.getByText("Our team needs the full report.").first()).toHaveCSS("font-size", "14px");
  const reply = team.getByRole("textbox", { name: "Comment", exact: true });
  await reply.scrollIntoViewIfNeeded();
  expect(await team.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await expect(header.getByRole("link", { name: "All posts" })).toBeInViewport();
  await expect(header.getByRole("button", { name: "More actions" })).toBeInViewport();
  expect(Math.round((await header.boundingBox())!.y)).toBe(0);
  // The focused reply clears it.
  await reply.focus();
  await expect.poll(async () => (await reply.boundingBox())!.y).toBeGreaterThanOrEqual((await header.boundingBox())!.height);
  await checkpoint(team, "post-tablet-scrolled", { fullPage: false });
  // The list's header too: its pills, search and Filters.
  await team.goto(`/app/${slug}/feedback?status=all`);
  await team.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  expect(await team.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await expect(team.getByRole("button", { name: /^Filters/ })).toBeInViewport();
  await expect(team.getByRole("navigation", { name: "Statuses" })).toBeInViewport();
  // Another view from the stuck header's pills starts at the list's top (the window brought back, as it's what scrolls).
  await team.getByRole("navigation", { name: "Statuses" }).getByRole("link", { name: /^Needs triage/ }).click();
  await team.waitForURL(`**/app/${slug}/feedback`);
  await expect(team.getByRole("main").getByRole("list", { name: "Posts" }).getByRole("listitem").first()).toBeInViewport();
  // A short tablet window (768×600, the rail): the header scrolls away with the page, so the post and the list keep
  // the height, and the page reserves no room for it; a window made taller (only its height) makes it stick, and
  // shorter again lets it go.
  const html = team.locator("html");
  for (const path of ["/p/1", "/feedback?status=all"]) {
    await team.setViewportSize({ width: 768, height: 600 });
    await team.goto(`/app/${slug}${path}`);
    await onRail();
    await team.evaluate(() => window.scrollTo(0, 400));
    await expect(header).not.toHaveCSS("position", "sticky");
    await expect(html).toHaveCSS("scroll-padding-top", "0px");
    await team.setViewportSize({ width: 768, height: 1024 });
    await expect(header).toHaveCSS("position", "sticky");
    await expect.poll(() => html.evaluate((element) => parseFloat(getComputedStyle(element).scrollPaddingTop))).toBeGreaterThan(0);
    await team.setViewportSize({ width: 768, height: 600 });
    await expect(header).not.toHaveCSS("position", "sticky");
    await expect(html).toHaveCSS("scroll-padding-top", "0px");
  }
  // A laptop (1024px on the rail, and 1366px with the sidebar open): the post's properties beside it, open, not
  // folded to a line.
  for (const [width, open] of [
    [1024, false],
    [1366, true],
  ] as const) {
    await team.setViewportSize({ width, height: 800 });
    await team.goto(`/app/${slug}/p/1`);
    if (open) {
      if ((await sidebar.boundingBox())!.width < 100) await team.locator('[data-slot="sidebar-trigger"]:visible').click();
      await expect.poll(async () => (await sidebar.boundingBox())!.width).toBe(240);
    } else {
      await onRail();
    }
    const properties = team.getByRole("complementary", { name: "Properties" });
    await expect(properties.getByRole("combobox", { name: "Owner" })).toBeVisible();
    await expect(team.getByRole("button", { name: "Show properties" })).toBeHidden();
    const post = (await team.getByRole("region", { name: "Comments", exact: true }).boundingBox())!;
    expect((await properties.boundingBox())!.x).toBeGreaterThanOrEqual(post.x + post.width);
    await checkpoint(team, `post-laptop-${width}`, { fullPage: false });
  }
});

test("Feedback's rows picked: the bar at four widths, and Set status", async ({ browser }, testInfo) => {
  // The bar's layout at four widths, then a status set at once; the other actions are the next journey's.
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  for (const title of ["Dark mode", "Night theme", "Calendar sync", "Export to PDF"]) {
    await api("/posts", { board: "feature-requests", title });
  }
  // Night theme has a vote; Dark mode is planned, so All groups the statuses.
  await api("/posts/2/vote", { voted: true, author: { id: "user-1" } });
  await api("/posts/1", { status: "planned" }, "PATCH");

  await team.goto(`/app/${slug}/feedback?status=all`);
  // Exercise the narrow list beside the labelled sidebar: open it explicitly instead of relying on the page default.
  await team.locator('[data-slot="sidebar-trigger"]:visible').click();
  await expect.poll(async () => (await team.locator('[data-slot="sidebar-container"]').boundingBox())!.width).toBe(240);
  const bar = team.getByRole("toolbar", { name: "Selected posts" });
  const row = (title: string) => team.getByRole("main").getByRole("listitem").filter({ hasText: title });
  await expect(bar).toHaveCount(0);
  // All, mixing statuses, groups them: each group's fold names it and its count.
  await expect(team.getByRole("region", { name: "Planned" }).locator("summary")).toHaveAccessibleName("Planned 1");
  // Open's group is named as its pill.
  await expect(team.getByRole("region", { name: "Needs triage" }).locator("summary")).toHaveAccessibleName("Needs triage 3");
  // The team writes a post on their portal, from the header.
  const newPost = team.getByRole("link", { name: "New post (on your portal)" });
  await expect(newPost).toHaveAttribute("href", `${portalUrl(slug)}/feedback`);
  await expect(newPost).toHaveAttribute("target", "_blank");
  // A vote count says it's votes; each row has its status's menu.
  await expect(row("Night theme")).toContainText(/^\s*2\s*votes\s*Night theme/, { useInnerText: true });
  await expect(row("Night theme").getByRole("button", { name: "Status: Open" })).toBeVisible();
  const background = (title: string) => row(title).evaluate((li) => getComputedStyle(li).backgroundColor);
  // (By its address: under the bar for picked rows it's out of the accessibility tree, still there.)
  const fill = () => team.locator(`a[href="${portalUrl(slug)}/feedback"][target="_blank"]`).first().evaluate((link) => getComputedStyle(link).backgroundColor);
  const primary = await fill();
  const unpicked = await background("Calendar sync");
  // Where the list starts, on a phone and on a laptop.
  await team.setViewportSize({ width: 390, height: 844 });
  const phoneTop = (await row("Night theme").boundingBox())!.y;
  await team.setViewportSize({ width: 1280, height: 720 });
  // The sidebar switches back from its phone drawer after resize; measure once it takes its room again.
  await expect(team.locator('[data-slot="sidebar-container"]')).toBeVisible();
  const top = (await row("Night theme").boundingBox())!.y;

  // Two picked: tinted, the bar in the filters' place (the list stays where it was); their status set at once.
  await team.getByRole("checkbox", { name: "Select Calendar sync" }).check();
  await team.getByRole("checkbox", { name: "Select Export to PDF" }).check();
  await expect(bar).toContainText("2 selected");
  await expect(team.getByRole("button", { name: /^Filters/ })).toHaveCount(0);
  expect((await row("Night theme").boundingBox())!.y).toBe(top);
  expect(await background("Calendar sync")).not.toBe(unpicked);
  expect(await background("Dark mode")).toBe(unpicked);
  // On the tint, the meta line is darker than on a plain row (its contrast kept).
  const metaColor = (title: string) => row(title).locator("time").locator("..").evaluate((meta) => getComputedStyle(meta).color);
  expect(await metaColor("Calendar sync")).not.toBe(await metaColor("Dark mode"));
  await checkpoint(team, "team-feedback-bulk");
  // At a page width of 64rem and up, the bar replaces the header's first row; the status pills' row under it stays.
  await team.setViewportSize({ width: 1920, height: 1080 });
  await expect(team.getByRole("heading", { name: "All posts", level: 1 })).toBeHidden();
  await expect(team.getByRole("navigation", { name: "Statuses" })).toBeVisible();
  await expect(bar).toContainText("2 selected");
  await checkpoint(team, "team-feedback-bulk-wide");
  // On a phone too, the bar is one row the filters' height: the list stays where it was.
  await team.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await row("Night theme").boundingBox())!.y).toBe(phoneTop);
  // The count is whole, never cut to an ellipsis.
  const countWhole = () => bar.getByText(/^\d+ selected$/).evaluate((count) => count.scrollWidth <= count.clientWidth && count.getBoundingClientRect().width > 0);
  expect(await countWhole()).toBe(true);
  // It fits: no fade.
  await expect(bar.locator("[data-more]")).toHaveCount(0);
  await checkpoint(team, "team-feedback-bulk-phone");
  await team.setViewportSize({ width: 1280, height: 720 });
  // Open beside the list as well as picked: a stronger tint than the other picked row, still picked.
  await row("Calendar sync").getByRole("link", { name: "Calendar sync" }).click();
  await team.waitForURL(/post=3/);
  await expect.poll(() => background("Calendar sync")).not.toBe(await background("Export to PDF"));
  await expect(bar).toContainText("2 selected");
  // Its tint is for being picked as well: unticked (still open), it changes; ticked again, it's back.
  const openAndPicked = await background("Calendar sync");
  await team.getByRole("checkbox", { name: "Select Calendar sync" }).uncheck();
  await expect(bar).toContainText("1 selected");
  await expect.poll(() => background("Calendar sync")).not.toBe(openAndPicked);
  await team.getByRole("checkbox", { name: "Select Calendar sync" }).check();
  await expect(bar).toContainText("2 selected");
  await expect.poll(() => background("Calendar sync")).toBe(openAndPicked);
  // The open post has its own primary button: New post isn't one beside it (under the bar, still there).
  await expect.poll(fill).not.toBe(primary);
  // Beside the open post the list's column is narrower than the window suggests: the bar's words follow the
  // column, and it's still one row the filters' height.
  await team.setViewportSize({ width: 1180, height: 720 });
  const besideTop = (await row("Night theme").boundingBox())!.y;
  for (const title of ["Calendar sync", "Export to PDF"]) {
    await team.getByRole("checkbox", { name: `Select ${title}` }).uncheck();
  }
  await expect(bar).toHaveCount(0);
  expect((await row("Night theme").boundingBox())!.y).toBe(besideTop);
  for (const title of ["Calendar sync", "Export to PDF"]) {
    await team.getByRole("checkbox", { name: `Select ${title}` }).check();
  }
  await expect(bar).toContainText("2 selected");
  await checkpoint(team, "team-feedback-bulk-beside-post");
  // Beside the post on the smallest laptop that has both panes, the count is whole too.
  await team.setViewportSize({ width: 1008, height: 720 });
  expect(await countWhole()).toBe(true);
  // Narrower still (a 320px phone; the post closed, the picks kept): the count stays whole, the actions scroll.
  await team.getByRole("region", { name: /^Post #/ }).getByRole("link", { name: "Close" }).click();
  await team.waitForURL((url) => !url.searchParams.has("post"));
  await team.setViewportSize({ width: 320, height: 720 });
  await expect(bar).toContainText("2 selected");
  expect(await countWhole()).toBe(true);
  // The actions past the end are faded there, as the tabs are: a cue that the row scrolls.
  const actions = bar.locator("[data-more]");
  await expect(actions).toHaveAttribute("data-more", "end");
  expect(await actions.evaluate((row) => getComputedStyle(row).maskImage)).toContain("linear-gradient");
  // A mouse's wheel over them scrolls them sideways, as it does the tabs.
  expect(await actions.evaluate((row) => row.scrollLeft)).toBe(0);
  await actions.hover();
  await team.mouse.wheel(0, 200);
  await expect.poll(() => actions.evaluate((row) => row.scrollLeft)).toBeGreaterThan(0);
  // A button tabbed to under the fade (Merge…, from the start) is scrolled clear of it (2rem), as a tab is.
  await actions.evaluate((row) => (row.scrollLeft = 0));
  await bar.getByRole("button", { name: "Move to board" }).focus();
  await team.keyboard.press("Tab");
  const mergeButton = bar.getByRole("button", { name: "Merge…" });
  await expect(mergeButton).toBeFocused();
  await expect.poll(async () => (await mergeButton.boundingBox())!.x + (await mergeButton.boundingBox())!.width).toBeLessThanOrEqual((await actions.boundingBox())!.x + (await actions.boundingBox())!.width - 32 + 1);
  await checkpoint(team, "team-feedback-bulk-narrow-phone");
  await team.setViewportSize({ width: 1280, height: 720 });
  await expect.poll(fill).toBe(primary);
  await bar.getByRole("button", { name: "Set status" }).click();
  const planned = trpcRequest(team, "posts.update");
  await team.getByRole("menuitem", { name: "Planned" }).click();
  await planned;
  await expect(team.getByText("2 posts: Planned")).toBeVisible();
  await expect(bar).toHaveCount(0);
  for (const title of ["Calendar sync", "Export to PDF"]) {
    await expect(row(title).getByRole("button", { name: "Status: Planned" })).toBeVisible();
  }
});

test("Feedback's picked rows moved to a board and merged; Completed asks first", async ({ browser }, testInfo) => {
  // The second half of what was one 60-second journey: same budget, half the steps.
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  for (const title of ["Dark mode", "Night theme", "Calendar sync", "Export to PDF"]) {
    await api("/posts", { board: "feature-requests", title });
  }
  // Night theme has a vote: it's the one kept by default when merged with Dark mode. Dark mode is planned: merged, its page keeps that.
  await api("/posts/2/vote", { voted: true, author: { id: "user-1" } });
  for (const number of [1, 3, 4]) await api(`/posts/${number}`, { status: "planned" }, "PATCH");
  await team.goto(`/app/${slug}/settings/boards-tags`);
  await team.getByRole("button", { name: "New board" }).click();
  await team.getByRole("dialog", { name: "New board" }).getByLabel("Name").fill("Bug reports");
  await team.getByRole("dialog", { name: "New board" }).getByRole("button", { name: "Create board" }).click();
  await expect(team.getByText("Board created")).toBeVisible();
  await team.setViewportSize({ width: 1280, height: 720 });
  await team.goto(`/app/${slug}/feedback?status=all`);
  // With the labelled sidebar open (its Feedback menu is used at the end).
  await team.locator('[data-slot="sidebar-trigger"]:visible').click();
  await expect.poll(async () => (await team.locator('[data-slot="sidebar-container"]').boundingBox())!.width).toBe(240);
  const bar = team.getByRole("toolbar", { name: "Selected posts" });
  const row = (title: string) => team.getByRole("main").getByRole("listitem").filter({ hasText: title });

  // Completed emails their voters: asked first; cancelled, nothing changes.
  await team.getByRole("checkbox", { name: "Select Calendar sync" }).check();
  await bar.getByRole("button", { name: "Set status" }).click();
  await team.getByRole("menuitem", { name: "Completed" }).click();
  const ask = team.getByRole("alertdialog", { name: "Mark 1 post as Completed?" });
  // Who it emails (here, nobody: only the team has voted).
  await expect(ask).toContainText("Nobody is emailed.");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  await expect(row("Calendar sync").getByRole("button", { name: "Status: Planned" })).toBeVisible();

  // From a row's own status menu, Completed asks first too.
  await row("Export to PDF").getByRole("button", { name: "Status: Planned" }).click();
  await team.getByRole("menuitemradio", { name: "Completed" }).click();
  const one = team.getByRole("alertdialog", { name: "Mark “Export to PDF” completed?" });
  await expect(one).toContainText("Nobody is emailed.");
  await one.getByRole("button", { name: "Cancel" }).click();
  await expect(row("Export to PDF").getByRole("button", { name: "Status: Planned" })).toBeVisible();

  // Moved to another board.
  await bar.getByRole("button", { name: "Move to board" }).click();
  const moved = trpcRequest(team, "posts.update");
  await team.getByRole("menuitem", { name: "Bug reports" }).click();
  await moved;
  await expect(team.getByText("1 post moved to Bug reports")).toBeVisible();
  await expect(row("Calendar sync")).toContainText("Bug reports");

  // Two merged: the most voted for is kept, the other gone from the list.
  // The list's first rows sit under the toasts (top center), and a toast the pointer touches expands and stays while
  // hovered: rows picked while a toast may show are ticked from the keyboard, as a keyboard user does.
  const tick = async (title: string, checked: boolean) => {
    const box = team.getByRole("checkbox", { name: `Select ${title}` });
    // Disabled while a save refreshes the list (check() waited for that; a key press doesn't).
    await expect(box).toBeEnabled();
    await box.press("Space");
    await expect(box).toBeChecked({ checked });
  };
  await tick("Dark mode", true);
  await tick("Night theme", true);
  await bar.getByRole("button", { name: "Merge…" }).click();
  const merge = team.getByRole("alertdialog", { name: "Merge 2 posts into one?" });
  await expect(merge.getByRole("radio", { name: /Night theme/ })).toBeChecked();
  const merged = trpcRequest(team, "posts.merge");
  await merge.getByRole("button", { name: "Merge into #2" }).click();
  await merged;
  await expect(team.getByText("Merged into #2")).toBeVisible();
  await expect(team.getByRole("link", { name: "Dark mode", exact: true })).toHaveCount(0);
  await expect(team.getByRole("link", { name: "Night theme", exact: true })).toBeVisible();
  await expect(merge).toHaveCount(0);

  // Picked again after a confirmed one: no dialog opens by itself. Completed confirmed closes too.
  await tick("Export to PDF", true);
  await expect(team.getByRole("alertdialog")).toHaveCount(0);
  await bar.getByRole("button", { name: "Set status" }).click();
  await team.getByRole("menuitem", { name: "Completed" }).click();
  await team.getByRole("alertdialog").getByRole("button", { name: "Mark completed" }).click();
  await expect(team.getByText("1 post: Completed")).toBeVisible();
  await expect(team.getByRole("alertdialog")).toHaveCount(0);
  await tick("Night theme", true);
  await expect(team.getByRole("alertdialog")).toHaveCount(0);

  // Merge's choice of which to keep starts at the most voted for each time, not the last one picked.
  await tick("Calendar sync", true);
  await bar.getByRole("button", { name: "Merge…" }).click();
  const again = team.getByRole("alertdialog", { name: "Merge 2 posts into one?" });
  await again.getByRole("radio", { name: /Calendar sync/ }).check();
  await again.getByRole("button", { name: "Cancel" }).click();
  await bar.getByRole("button", { name: "Merge…" }).click();
  await expect(again.getByRole("radio", { name: /Night theme/ })).toBeChecked();
  await again.getByRole("button", { name: "Cancel" }).click();
  await tick("Calendar sync", false);

  // A box just ticked (focused) doesn't keep J: it opens the first post.
  await tick("Night theme", false);
  await tick("Night theme", true);
  await expect(team.getByRole("checkbox", { name: "Select Night theme" })).toBeFocused();
  await team.keyboard.press("j");
  await expect(team.getByRole("region", { name: /^Post #/ })).toBeVisible();
  await team.keyboard.press("Escape");

  // At 1280px with the labelled sidebar, the bar covers the pane header's first row (the status pills' row under it
  // stays) and still works while rows are picked, and changing the view clears the picks.
  await expect(bar).toContainText("1 selected");
  await expect(team.getByRole("navigation", { name: "Statuses" })).toBeVisible();
  await checkpoint(team, "team-feedback-bulk-statuses-laptop");
  await team.getByRole("navigation", { name: "Statuses" }).getByRole("link", { name: /^Planned/ }).focus();
  await team.keyboard.press("Enter");
  await team.waitForURL(/status=planned/);
  await expect(bar).toHaveCount(0);
  // A tab of one status doesn't say it on every row: a small button opens the menu.
  await expect(row("Calendar sync").getByRole("button", { name: "Status: Planned" })).toBeVisible();
  await expect(row("Calendar sync").getByText("Planned", { exact: true })).toHaveCount(0);
  await checkpoint(team, "team-feedback-one-status");
  // A picked post that leaves the list another way (its own status menu) isn't picked any more either.
  await tick("Calendar sync", true);
  await expect(bar).toContainText("1 selected");
  await row("Calendar sync").getByRole("button", { name: "Status: Planned" }).click();
  await team.getByRole("menuitemradio", { name: "Under review" }).click();
  await expect(row("Calendar sync")).toHaveCount(0);
  await expect(bar).toHaveCount(0);

  // The merged post's page keeps its status history (its comments moved, so no "0 comments" over it).
  await team.goto(`/app/${slug}/p/1`);
  // Named for what it shows: no comments, only its status history.
  await expect(team.getByRole("region", { name: "Status history" })).toContainText("Olive Owner moved it to Planned");
  await expect(team.getByText(/\d+ comments?$/)).toHaveCount(0);
});

test("Feedback's picked rows: one that can't be done (merged meanwhile) is said, and the rest still go", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  for (const title of ["Dark mode", "Night theme", "Dark theme"]) {
    await api("/posts", { board: "feature-requests", title });
  }
  // Dark theme (#3) has a vote: it's the one kept.
  await api("/posts/3/vote", { voted: true, author: { id: "user-1" } });
  // The live stream never opens: opening, it refreshes the page, which could land after the merge below.
  await team.route("**/api/live?*", () => {});
  await team.goto(`/app/${slug}/feedback?status=all`);
  for (const title of ["Dark mode", "Night theme", "Dark theme"]) {
    await team.getByRole("checkbox", { name: `Select ${title}` }).check();
  }
  // Meanwhile, elsewhere, Dark mode is merged into Dark theme (this page doesn't know yet).
  await api("/posts/1/merge", { into: 3 });
  await team.getByRole("toolbar", { name: "Selected posts" }).getByRole("button", { name: "Merge…" }).click();
  await team.getByRole("alertdialog").getByRole("button", { name: "Merge into #3" }).click();
  await expect(team.getByText("1 of 2 done. #1: This post was already merged")).toBeVisible();
  // The other went, and the list is fresh, none picked.
  await expect(team.getByRole("link", { name: "Night theme", exact: true })).toHaveCount(0);
  await expect(team.getByRole("toolbar", { name: "Selected posts" })).toHaveCount(0);
  // The bar gone, toasts go back to the top of the window, here and on every page after.
  expect(await team.evaluate(() => [document.documentElement.hasAttribute("data-selection-bar"), document.documentElement.style.getPropertyValue("--pane-header-bottom")])).toEqual([false, ""]);
});

test("Feedback's picked rows go by the list as it is now: Merge keeps the one with the most votes after they changed", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  for (const title of ["Dark mode", "Night theme", "Export to PDF"]) {
    await api("/posts", { board: "feature-requests", title });
  }
  await team.goto(`/app/${slug}/feedback?status=all`);
  await team.getByRole("checkbox", { name: "Select Dark mode" }).check();
  await team.getByRole("checkbox", { name: "Select Night theme" }).check();
  // Meanwhile Night theme gets votes; the list refreshes (another post's status set from its row).
  await api("/posts/2/vote", { voted: true, author: { id: "user-1" } });
  await api("/posts/2/vote", { voted: true, author: { id: "user-2" } });
  const other = team.getByRole("main").getByRole("listitem").filter({ hasText: "Export to PDF" });
  await other.getByRole("button", { name: /^Status: / }).click();
  await team.getByRole("menuitemradio", { name: "Planned" }).click();
  await expect(team.getByText("Status: Planned")).toBeVisible();
  // Its vote count, first in the row (not its number, #2): its author's and the two new ones.
  await expect(team.getByRole("main").getByRole("listitem").filter({ hasText: "Night theme" })).toContainText(/^\s*3 votes\s*Feature requests\s*Night theme/);
  // Clicked right after the status change, with its toast still up: the toast isn't over Merge (it was, and a pointer
  // resting on it kept it open).
  await team.getByRole("toolbar", { name: "Selected posts" }).getByRole("button", { name: "Merge…" }).click();
  await expect(team.getByRole("alertdialog").getByRole("radio", { name: /Night theme/ })).toBeChecked();
});

// A status change's toast (`text`) held by the pointer at its right end, which the bar's menus don't cover (covered, it
// would lose the pointer, and close after its 4 seconds): it stays up however long the checks take.
async function holdToast(team: Page, text: string) {
  const toast = team.locator("[data-sonner-toast]").filter({ hasText: text });
  const { width, height } = (await toast.boundingBox())!;
  await toast.hover({ position: { x: width - 12, y: height / 2 } });
  return toast;
}

// The toast below Feedback's pane header (its selection bar and the statuses' pills under it), still held (polled: it
// slides in from above).
async function clearOfHeader(team: Page, toast: Locator) {
  const bottom = async (locator: Locator) => ((box) => box.y + box.height)((await locator.boundingBox())!);
  const headerBottom = Math.max(await bottom(team.getByRole("toolbar", { name: "Selected posts" })), await bottom(team.getByRole("navigation", { name: "Statuses" })));
  await expect.poll(async () => (await toast.boundingBox())!.y).toBeGreaterThanOrEqual(headerBottom);
  expect(await toast.evaluate((el) => el.matches(":hover"))).toBe(true);
}

test("a status change's toast shows below Feedback's header and its selection bar on a laptop, not over them", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  for (const title of ["Dark mode", "Night theme", "Export to PDF"]) {
    await api("/posts", { board: "feature-requests", title });
  }
  // The live stream never opens (its changes are this tab's): opening, it refreshes the page.
  await team.route("**/api/live?*", () => {});
  await team.goto(`/app/${slug}/feedback?status=all`);
  await team.getByRole("checkbox", { name: "Select Dark mode" }).check();
  await team.getByRole("checkbox", { name: "Select Night theme" }).check();
  const other = team.getByRole("main").getByRole("listitem").filter({ hasText: "Export to PDF" });
  await other.getByRole("button", { name: /^Status: / }).click();
  await team.getByRole("menuitemradio", { name: "Planned" }).click();
  await clearOfHeader(team, await holdToast(team, "Status: Planned"));
});

test("a status change's toast shows below Feedback's header and its selection bar on a phone, after a scroll; the bar's menus draw over it", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  // Enough to scroll on a phone; the newest three at the top.
  for (const title of ["Idea 1", "Idea 2", "Idea 3", "Idea 4", "Night theme", "Dark mode", "Export to PDF"]) {
    await api("/posts", { board: "feature-requests", title });
  }
  const row = (title: string) => team.getByRole("main").getByRole("listitem").filter({ hasText: title });
  const statuses = team.getByRole("navigation", { name: "Statuses" });
  const bar = team.getByRole("toolbar", { name: "Selected posts" });

  // On a phone, rows picked with the page scrolled (the header higher up), then back at the top: the toast goes below
  // the header where it is now.
  await team.setViewportSize({ width: 390, height: 844 });
  // The live stream never opens (its changes are this tab's): opening, it refreshes the page, which could close a menu.
  await team.route("**/api/live?*", () => {});
  await team.goto(`/app/${slug}/feedback?status=all`);
  const atTop = (await statuses.boundingBox())!.y;
  await team.evaluate(() => window.scrollTo(0, 100));
  await expect.poll(async () => (await statuses.boundingBox())!.y).toBeLessThan(atTop);
  await team.getByRole("checkbox", { name: "Select Dark mode" }).check();
  await team.getByRole("checkbox", { name: "Select Night theme" }).check();
  expect(await team.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await team.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(async () => (await statuses.boundingBox())!.y).toBe(atTop);
  await row("Export to PDF").getByRole("button", { name: /^Status: / }).click();
  await team.getByRole("menuitemradio", { name: "Planned" }).click();
  await clearOfHeader(team, await holdToast(team, "Status: Planned"));
  // The list refreshed (before a menu opens, which the refresh would close).
  await expect(row("Export to PDF").getByRole("button", { name: "Status: Planned" })).toBeVisible();

  // The bar's own menus, opening where the toasts now are, draw over them (opened from the keyboard: the pointer stays).
  await bar.getByRole("button", { name: "Set status" }).press("Enter");
  const menu = team.getByRole("menu").filter({ has: team.getByRole("menuitem") });
  await expect.poll(() => menu.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
  // The toast still under the pointer, menu items over it, each on top where it's drawn.
  const menuOverToast = (menu: Element) => {
    const held = [...document.querySelectorAll("[data-sonner-toast]")].find((t) => t.textContent?.includes("Status: Planned"));
    if (!held) return "no toast";
    if (!held.matches(":hover")) return "the toast lost the pointer";
    const box = held.getBoundingClientRect();
    const items = [...menu.querySelectorAll("[role=menuitem]")];
    const over = (item: DOMRect) => item.left < box.right && item.right > box.left && item.top < box.bottom && item.bottom > box.top;
    if (!items.some((item) => over(item.getBoundingClientRect()))) return "no menu item over the toast";
    const under = items.filter((item) => {
      const itemBox = item.getBoundingClientRect();
      return !item.contains(document.elementFromPoint(itemBox.x + itemBox.width / 2, itemBox.y + itemBox.height / 2));
    });
    return under.length ? `under the toast: ${under.map((item) => item.textContent).join(", ")}` : "menu on top";
  };
  expect(await menu.evaluate(menuOverToast)).toBe("menu on top");
  await team.keyboard.press("Escape");
});

test("Feedback's picked row that leaves the list and comes back (its status set from the pane) isn't picked any more", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  for (const title of ["Dark mode", "Export to PDF"]) {
    await api("/posts", { board: "feature-requests", title });
  }
  await team.goto(`/app/${slug}/feedback`);
  await team.getByRole("link", { name: "Dark mode", exact: true }).click();
  const pane = team.getByRole("region", { name: /^Post #/ });
  await team.getByRole("checkbox", { name: "Select Dark mode" }).check();
  const bar = team.getByRole("toolbar", { name: "Selected posts" });
  await expect(bar).toContainText("1 selected");
  // Planned: it leaves Needs triage.
  await pane.getByRole("combobox", { name: "Status" }).click();
  await team.getByRole("option", { name: "Planned" }).click();
  await expect(team.getByRole("checkbox", { name: "Select Dark mode" })).toHaveCount(0);
  await expect(bar).toHaveCount(0);
  // Open again: back in the list, not picked.
  await pane.getByRole("combobox", { name: "Status" }).click();
  await team.getByRole("option", { name: "Open" }).click();
  await expect(team.getByRole("checkbox", { name: "Select Dark mode" })).not.toBeChecked();
  await expect(bar).toHaveCount(0);
});

test("Feedback's row boxes are off while a picked rows' action runs, and back once it's done", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  for (const title of ["Dark mode", "Night theme", "Export to PDF"]) {
    await api("/posts", { board: "feature-requests", title });
  }
  await team.goto(`/app/${slug}/feedback?status=all`);
  await team.getByRole("checkbox", { name: "Select Dark mode" }).check();
  await team.getByRole("checkbox", { name: "Select Night theme" }).check();
  // The action's requests held until the boxes are checked.
  let release = await holdActions(team);
  const setStatus = team.getByRole("toolbar", { name: "Selected posts" }).getByRole("button", { name: "Set status" });
  await setStatus.click();
  await team.getByRole("menuitem", { name: "Planned" }).click();
  for (const title of ["Dark mode", "Night theme", "Export to PDF"]) {
    await expect(team.getByRole("checkbox", { name: `Select ${title}` })).toBeDisabled();
  }
  // The menu's button keeps the keyboard's focus while it's off, not dropping it to the page.
  await expect(setStatus).toBeFocused();
  await release();
  await expect(team.getByText("2 posts: Planned")).toBeVisible();
  for (const title of ["Dark mode", "Night theme", "Export to PDF"]) {
    await expect(team.getByRole("checkbox", { name: `Select ${title}` })).toBeEnabled();
  }
  // Merge… too: back from its question, it keeps the focus while the merge runs.
  release = await holdActions(team);
  await team.getByRole("checkbox", { name: "Select Dark mode" }).check();
  await team.getByRole("checkbox", { name: "Select Night theme" }).check();
  const merge = team.getByRole("toolbar", { name: "Selected posts" }).getByRole("button", { name: "Merge…" });
  await merge.click();
  await team.getByRole("alertdialog").getByRole("button", { name: /^Merge into #/ }).click();
  await expect(team.getByRole("checkbox", { name: "Select Export to PDF" })).toBeDisabled();
  await expect(merge).toBeFocused();
  await release();
  await expect(team.getByText(/^Merged into #/)).toBeVisible();
  // The bar gone, the focus goes to the filters in its place (their button), not the page: after an action and after Clear.
  const board = team.getByRole("button", { name: /^Filters/ });
  await expect(board).toBeFocused();
  await team.getByRole("checkbox", { name: "Select Export to PDF" }).check();
  await team.getByRole("toolbar", { name: "Selected posts" }).getByRole("button", { name: "Clear" }).click();
  await expect(team.getByRole("toolbar", { name: "Selected posts" })).toHaveCount(0);
  await expect(board).toBeFocused();
  // Focus never in the bar (Safari doesn't focus a clicked box): unticking the last one leaves the focus, and the
  // page scrolled down the list, where they were.
  await team.setViewportSize({ width: 390, height: 500 });
  const box = team.getByRole("checkbox", { name: "Select Export to PDF" });
  await box.evaluate((input: HTMLInputElement) => input.click());
  await expect(team.getByRole("toolbar", { name: "Selected posts" })).toContainText("1 selected");
  await team.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const scrolled = await team.evaluate(() => Math.round(window.scrollY));
  expect(scrolled).toBeGreaterThan(0);
  await team.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await box.evaluate((input: HTMLInputElement) => input.click());
  await expect(team.getByRole("toolbar", { name: "Selected posts" })).toHaveCount(0);
  await expect(board).not.toBeFocused();
  expect(await team.evaluate(() => Math.round(window.scrollY))).toBe(scrolled);
  // Focus in the bar, then a click on the page's background (focus to nowhere): it's left the bar, so unticking
  // doesn't take it to the filters either.
  await box.evaluate((input: HTMLInputElement) => input.click());
  await team.getByRole("toolbar", { name: "Selected posts" }).getByRole("button", { name: "Clear" }).focus();
  await team.locator('[data-slot="pane-layout"]').click({ position: { x: 2, y: 2 } });
  await expect.poll(() => team.evaluate(() => document.activeElement?.tagName)).toBe("BODY");
  await box.evaluate((input: HTMLInputElement) => input.click());
  await expect(team.getByRole("toolbar", { name: "Selected posts" })).toHaveCount(0);
  await expect(board).not.toBeFocused();
});

test("Feedback's picked rows' bar takes the header's row on a phone, the status pills under it and the list where they were", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  await team.goto(`/app/${slug}/settings/boards-tags`);
  await team.getByRole("button", { name: "New board" }).click();
  const dialog = team.getByRole("dialog", { name: "New board" });
  await dialog.getByLabel("Name").fill("Integrations and partner requests");
  await dialog.getByLabel("URL").fill("integrations");
  await dialog.getByRole("button", { name: "Create board" }).click();
  await expect(team.getByText("Board created")).toBeVisible();
  const api = await apiFor(team, slug);
  for (const title of ["Dark mode", "Night theme"]) {
    await api("/posts", { board: "integrations", title });
  }
  // On a phone the filters are one button (its popover), beside the search: the bar takes that row's place, the
  // status pills' row under it kept.
  await team.setViewportSize({ width: 390, height: 844 });
  await team.goto(`/app/${slug}/feedback?status=all&board=integrations`);
  await expect(team.getByRole("button", { name: /^Filters/ })).toBeVisible();
  const first = team.getByRole("main").getByRole("listitem").filter({ hasText: "Dark mode" });
  const top = (await first.boundingBox())!.y;
  await team.getByRole("checkbox", { name: "Select Dark mode" }).check();
  const bar = team.getByRole("toolbar", { name: "Selected posts" });
  await expect(bar).toContainText("1 selected");
  expect((await first.boundingBox())!.y).toBe(top);
  const statuses = team.getByRole("navigation", { name: "Statuses" });
  await expect(statuses).toBeVisible();
  const tabsBox = (await statuses.boundingBox())!;
  const barBox = (await bar.boundingBox())!;
  expect(tabsBox.y - (barBox.y + barBox.height)).toBeGreaterThanOrEqual(0);
  expect(tabsBox.y - (barBox.y + barBox.height)).toBeLessThanOrEqual(24);
  await checkpoint(team, "team-feedback-bulk-wrapped-filters-phone");
  await statuses.getByRole("link", { name: /^Planned/ }).click();
  await team.waitForURL(/status=planned/);
  await expect(bar).toHaveCount(0);
  await expect(team.getByText("No posts match", { exact: true })).toBeVisible();
  await expect(team.getByText("Try another board or tab.", { exact: true })).toBeVisible();
});

test("Completed's question fits a phone, whatever the post's title (a long link)", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  const title = "https://example.com/integrations/salesforce/oauth-callback-fails-for-sandbox-orgs";
  await api("/posts", { board: "feature-requests", title });
  await team.setViewportSize({ width: 390, height: 800 });
  await team.goto(`/app/${slug}/feedback`);
  await team.getByRole("main").getByRole("listitem").getByRole("button", { name: /^Status: / }).click();
  await team.getByRole("menuitemradio", { name: "Completed" }).click();
  const heading = team.getByRole("alertdialog").getByRole("heading");
  await expect(heading).toContainText("oauth-callback");
  const box = (await heading.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await team.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  // The roadmap's own question, from a card's status menu, too.
  await api("/posts/1", { status: "planned" }, "PATCH");
  await team.goto(`/app/${slug}/feedback/roadmap`);
  await team.getByRole("region", { name: "Planned" }).getByRole("button", { name: "Status: Planned" }).click();
  await team.getByRole("menuitemradio", { name: "Completed" }).click();
  await expect(heading).toContainText("oauth-callback");
  const roadmapBox = (await heading.boundingBox())!;
  expect(roadmapBox.x + roadmapBox.width).toBeLessThanOrEqual(390);
  await team.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  // Moved off the roadmap (back to Open) from a phone, where one column shows at a time: that column still shows.
  await team.getByRole("region", { name: "Planned" }).getByRole("button", { name: "Status: Planned" }).click();
  await team.getByRole("menuitemradio", { name: "Open" }).click();
  await expect(team.getByText("Status: Open")).toBeVisible();
  await expect(team.getByRole("region", { name: "Planned" })).toBeVisible();
  await expect(team.getByRole("tab", { name: /^Planned/ })).toHaveAttribute("aria-selected", "true");
});

test("Completed, Planned and In progress for picked rows count only who they email: one past the status emails nobody", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  for (const [number, title] of [[1, "Dark mode"], [2, "Export to PDF"]] as const) {
    await api("/posts", { board: "feature-requests", title });
    await api(`/posts/${number}/vote`, { voted: true, author: { id: `user-${number}`, email: `e2e-${randomUUID()}@example.com` } });
  }
  await api("/posts/1", { status: "completed" }, "PATCH");
  // Someone votes for it after it shipped: counted for it, though completing it again emails nobody.
  await api("/posts/1/vote", { voted: true, author: { id: "user-late", email: `e2e-${randomUUID()}@example.com` } });
  await team.goto(`/app/${slug}/feedback?status=all`);
  await team.getByRole("checkbox", { name: "Select Dark mode" }).check();
  await team.getByRole("checkbox", { name: "Select Export to PDF" }).check();
  await team.getByRole("toolbar", { name: "Selected posts" }).getByRole("button", { name: "Set status" }).click();
  await team.getByRole("menuitem", { name: "Completed" }).click();
  await expect(team.getByRole("alertdialog").getByText("This emails up to 1 person who asked for them that it shipped, as when one post is completed.", { exact: true })).toBeVisible();
  await team.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  await expect(team.getByRole("alertdialog")).toHaveCount(0);

  // Planned emails too, asked first: only the open one's people (the completed one moving back emails nobody).
  await team.getByRole("toolbar", { name: "Selected posts" }).getByRole("button", { name: "Set status" }).click();
  await team.getByRole("menuitem", { name: "Planned" }).click();
  const ask = team.getByRole("alertdialog", { name: "Mark 2 posts as Planned?" });
  await expect(ask.getByText("This emails up to 1 person who asked for them that they're planned.", { exact: true })).toBeVisible();
  await checkpoint(team, "bulk planned asks first", { fullPage: false });
  await ask.getByRole("button", { name: "Mark planned" }).click();
  await expect(team.getByText("2 posts: Planned")).toBeVisible();

  // In progress, from Planned, asks too.
  await team.getByRole("checkbox", { name: "Select Export to PDF" }).check();
  await team.getByRole("toolbar", { name: "Selected posts" }).getByRole("button", { name: "Set status" }).click();
  await team.getByRole("menuitem", { name: "In progress" }).click();
  const started = team.getByRole("alertdialog", { name: "Mark 1 post as In progress?" });
  await expect(started.getByText("This emails up to 1 person who asked for them that they're in progress.", { exact: true })).toBeVisible();
  await started.getByRole("button", { name: "Mark in progress" }).click();
  await expect(team.getByText("1 post: In progress")).toBeVisible();
});

test("Feedback's pane asks before Completed too, saying how many it emails", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  await api("/posts/1/vote", { voted: true, author: { id: "user-1", email: `e2e-${randomUUID()}@example.com` } });
  await team.goto(`/app/${slug}/feedback?post=1`);
  const pane = team.getByRole("region", { name: /^Post #/ });
  await pane.getByRole("combobox", { name: "Status" }).click();
  await team.getByRole("option", { name: "Completed" }).click();
  const ask = team.getByRole("alertdialog", { name: "Mark “Dark mode” completed?" });
  await expect(ask.getByText("This emails up to 1 person who asked for it that it shipped.", { exact: true })).toBeVisible();
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  // What's saved, not only what's shown: still Open after a reload, once anything sent has gone.
  await team.waitForLoadState("networkidle");
  await team.reload();
  await expect(pane.getByRole("combobox", { name: "Status" })).toHaveText(/Open/);
});

test("a board on a phone: its pills in two rows, Tab in the order they show, and the page ends clear of the support launcher", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  for (const title of ["Dark mode", "Calendar sync", "Slack alerts", "Export events to CSV", "Time zone per event", "Recurring events"]) {
    await api("/posts", { board: "feature-requests", title });
  }
  // One board, signed in: no switcher, four sorts (Mine too) then the status menu; at 360 and 390 they wrap rather than run past the edge.
  const ada = await signUp(browser, portalUrl(slug), "Ada");
  for (const width of [360, 390]) {
    await ada.setViewportSize({ width, height: 844 });
    await ada.goto("/feedback/feature-requests");
    await expect(ada.getByRole("button", { name: /^Board: / })).toHaveCount(0);
    const sorts = ada.getByRole("navigation", { name: "Sort" }).getByRole("link");
    await expect(sorts).toHaveText(["Trending", "Top", "New", "Mine"]);
    for (const pill of [...(await sorts.all()), ada.getByRole("main").getByRole("button", { name: /^Status: / })]) {
      const box = (await pill.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(16);
      expect(box.x + box.width).toBeLessThanOrEqual(width - 16);
    }
    expect(await ada.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await checkpoint(ada, "portal-board-one-board-phone", { fullPage: false });
  // A second board, so the pills start with the board switcher.
  await team.goto(`/app/${slug}/settings/boards-tags`);
  await team.getByRole("button", { name: "New board" }).click();
  await team.getByRole("dialog", { name: "New board" }).getByLabel("Name").fill("Bug reports");
  await team.getByRole("dialog", { name: "New board" }).getByRole("button", { name: "Create board" }).click();
  await expect(team.getByText("Board created")).toBeVisible();

  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.setViewportSize({ width: 390, height: 844 });
  await visitor.goto("/feedback/feature-requests");
  const main = visitor.getByRole("main");
  const switcher = main.getByRole("button", { name: "Board: Feature requests" });
  const row = switcher.locator("xpath=../..");
  const status = main.getByRole("button", { name: /^Status: / });
  // Row 1 the switcher and the status menu, row 2 the sorts; nothing past the screen's 16px margin, nothing to scroll.
  const width = await visitor.evaluate(() => document.body.getBoundingClientRect().width);
  const trending = main.getByRole("link", { name: "Trending" });
  const switcherBox = (await switcher.boundingBox())!;
  const statusBox = (await status.boundingBox())!;
  expect(switcherBox.x).toBe(16);
  expect(statusBox.y).toBe(switcherBox.y);
  expect(statusBox.x + statusBox.width).toBeLessThanOrEqual(width - 16);
  expect((await trending.boundingBox())!.y).toBeGreaterThan(switcherBox.y + switcherBox.height);
  await expect(row).not.toHaveAttribute("data-more");
  expect(await visitor.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // Tab goes as the rows read: the switcher, the status menu, then the sorts.
  await switcher.focus();
  await visitor.keyboard.press("Tab");
  await expect(status).toBeFocused();
  await visitor.keyboard.press("Tab");
  await expect(trending).toBeFocused();
  await checkpoint(visitor, "portal-board-phone-pills", { fullPage: false });

  // Scrolled to the end of the page, the last idea's vote box is clear of the launcher.
  const launcher = visitor.locator('body > button[aria-controls="tuti-widget"]');
  await expect(launcher).toBeVisible();
  await visitor.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const vote = (await main.getByRole("listitem").last().getByRole("link", { name: /^Sign in to vote/ }).boundingBox())!;
  const button = (await launcher.boundingBox())!;
  expect(vote.y + vote.height <= button.y || vote.x + vote.width <= button.x).toBe(true);
  await checkpoint(visitor, "portal-board-phone-end", { fullPage: false });
});

test("a post's page on a phone keeps 16px on both sides: a long properties line doesn't widen it", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  // A long name and an ETA make the properties' folded line (status · owner · ETA) wider than a phone.
  const team = await signUp(browser, APP_URL, "Samantha Riverbank-Okonkwo");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/posts", { board: "feature-requests", title: "Google Calendar sync", body: "" });
  await api("/posts/1", { status: "in_progress", owner: team.email, eta: "2026-12" }, "PATCH");
  await api("/posts/1/comments", { body: "Thanks all! Two-way sync is in progress: we're testing with a few teams now." });
  for (const width of [390, 1280]) {
    await team.setViewportSize({ width, height: 844 });
    await team.goto(`/app/${slug}/p/1`);
    const comment = team.getByRole("button", { name: "Comment", exact: true });
    await expect(comment).toBeVisible();
    expect(await team.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // The pane's body scrolls up and down only.
    const body = team.locator('[data-slot="pane-body"]', { has: comment });
    expect(await body.evaluate((pane) => pane.scrollWidth <= pane.clientWidth)).toBe(true);
    if (width === 390) {
      const pane = (await body.boundingBox())!;
      const boxes = {
        properties: team.getByRole("complementary", { name: "Properties" }),
        reply: team.getByRole("region", { name: "Comments" }).getByRole("listitem").filter({ hasText: "Thanks all!" }),
        "reply box": team.getByRole("textbox", { name: "Comment" }),
        Comment: comment,
      };
      for (const [name, locator] of Object.entries(boxes)) {
        const box = (await locator.boundingBox())!;
        expect(box.x - pane.x, `${name} from the left`).toBeGreaterThanOrEqual(16);
        expect(pane.x + pane.width - (box.x + box.width), `${name} from the right`).toBeGreaterThanOrEqual(16);
      }
      await checkpoint(team, "post-phone-margins", { fullPage: false });
    }
  }
});
