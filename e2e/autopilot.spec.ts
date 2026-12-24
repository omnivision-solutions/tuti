import { randomInt, randomUUID } from "node:crypto";

import { type Browser, expect, type Locator, type Page, type Request, type Route, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { spendCredits } from "./credits";
import { APP_URL, portalUrl } from "./env";
import { connectGithub, mergePullRequest } from "./github";
import { articlesIn, editStatuses, markUnsure, placeDraft, runAutopilot, joinTeam, scheduledDraft, setAnalysis, setPostUpdate, setPullRequestState } from "./autopilot";
import { latestEmailTo } from "./mail";
import { apiFor, callsTrpc, createProject, fillSignUp, holdActions, signUp, textLook } from "./helpers";
import { nextDecision, nextDocsAgentAnswer, nextModelReply } from "./model";
import { similar } from "./openai";

// One at a time: runAutopilot runs Autopilot's minute for every project, so a journey beside
// another here would publish what that one is still looking at.
test.describe.configure({ mode: "default" });


/**
 * With Tuti's chat launcher in the window's bottom-right corner (56px, 20px in), a bar held at the bottom of the screen
 * (the one with `button`) keeps its buttons out of that corner. The launcher only shows on Tuti's cloud: a stand-in for
 * what marks it (`launcher:` only looks for `data-app-widget` in the page), taken away after.
 */
async function expectClearOfLauncher(page: Page, button: Locator) {
  await page.evaluate(() => {
    const mark = document.createElement("style");
    mark.dataset.appWidget = "stand-in";
    document.body.append(mark);
  });
  const { width, height } = page.viewportSize()!;
  const corner = { left: width - 76, top: height - 76, right: width - 20, bottom: height - 20 };
  const buttons = await button.locator("xpath=ancestor::div[contains(concat(' ', @class, ' '), ' sticky ')][1]").getByRole("button").all();
  expect(buttons.length).toBeGreaterThan(0);
  for (const each of buttons) {
    const box = (await each.boundingBox())!;
    const apart = box.x + box.width <= corner.left || corner.right <= box.x || box.y + box.height <= corner.top || corner.bottom <= box.y;
    expect(apart, `${await each.textContent()} is under the launcher`).toBe(true);
  }
  await page.evaluate(() => document.querySelector('style[data-app-widget="stand-in"]')?.remove());
}

/** A merged pull request that completes a post and edits an article, both waiting for the team: nobody's opened Code changes yet. */
async function darkThemeToReview(browser: Browser) {
  const id = randomUUID().slice(0, 8);
  // Its own pull request numbers: GitHub (the fake) is shared by every journey.
  const number = randomInt(1_000, 1_000_000);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const title = `Dark mode ${id}`;
  await api("/posts", { board: "feature-requests", title, body: "The dashboard is too bright at night." });
  const article = `Change the theme ${id}`;
  // Three paragraphs: the edit changes the first and the last, two changes to step between.
  const before = "Pick Light in Settings.\n\nThemes apply at once.\n\nAsk us if it doesn't.";
  const after = "Pick Light, Dark or System in Settings.\n\nThemes apply at once.\n\nAsk us if the theme doesn't change.";
  const { slug: articleSlug } = await api("/articles", { title: article, body: before });
  await api(`/articles/${articleSlug}/publish`, {});
  const installationId = await connectGithub(owner, slug);

  // The pull request: users see it (the gate), its summary finds the post, which it resolves.
  const pr = `Add a dark theme ${id}`;
  const summary = `You can now switch to a dark theme in Settings (${id}).`;
  await similar(summary, title, 0.95);
  await nextDecision({ audience: { users: 0.95, internal: 0.03, dependencies: 0.01, repository_docs: 0.01 } }, pr);
  // The docs agent: 92% sure the article is wrong: under the bar (95%), so the edit waits for the team (and above the
  // request's 90%, so it's p1, the post p2).
  await nextDocsAgentAnswer(number, { summary, edits: [{ slug: articleSlug, probability: 0.92 }] });
  await nextDecision({ effect: { resolves: 0.9, moves_forward: 0.05, related: 0.04, unrelated: 0.01 } }, title);
  await nextModelReply(JSON.stringify({ why: "It ships the dark theme people asked for.", changelog: "Dark theme", proposals: { p2: { reason: "It adds the dark theme the post asks for." } } }), title);
  await nextModelReply(
    JSON.stringify({ reason: "It says Light is the only theme.", overview: "It names Dark and System beside Light.", sections: { "1": "Pick Light, **Dark** or System in Settings.\n\nThemes apply at once.\n\nAsk us if the theme doesn't change." } }),
    article,
  );
  await mergePullRequest(installationId, { number, title: pr, files: [{ filename: "src/theme.css", patch: "+.dark { --background: #111; }" }] });
  return { id, number, slug, owner, api, title, article, after, articleSlug, installationId, pr, summary, list: owner.getByRole("complementary", { name: "Changes" }) };
}

test("a merged pull request's updates to review: on Home, and in Code changes' list, which opens its first by itself, once; its tabs, its tree, and on a tablet a pane of its own", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const { slug, owner, title, article, pr, list } = await darkThemeToReview(browser);

  // Home's Next lane counts what it updates, named as To review lists them, with Review: the post and the article
  // wait for the team (not 95% sure, and completing a post asks first), so nothing goes out by itself. The changelog
  // line was written into the running draft by itself: it never waits.
  await owner.goto(`/app/${slug}`);
  const next = owner.getByRole("region", { name: "Next" });
  await expect(next.getByText("2 Tuti AI updates to review", { exact: true })).toBeVisible();
  await expect(next.getByText(`${title} · ${article}`, { exact: true })).toBeVisible();
  await expect(next.getByRole("link", { name: "Review", exact: true })).toHaveAttribute("href", `/app/${slug}/code-changes`);
  await expect(owner.getByText(/^Tuti AI will publish/)).toHaveCount(0);
  await checkpoint(owner, "home-catch-up");
  // From laptop width up, To review opens its first beside the list (Feedback's post), never an empty page. A tab
  // picked while it opens (its page held back till then) opens its own first instead: the pull request.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let opens = () => {};
  const openingFirst = new Promise<void>((resolve) => (opens = resolve));
  await owner.route("**/code-changes/feedback/**", async (route) => {
    // (A prefetch goes; the opening's own request is held.)
    if (route.request().headers()["next-router-prefetch"]) {
      await route.continue();
      return;
    }
    opens();
    await held;
    await route.continue();
  });
  await owner.getByRole("link", { name: "Code changes", exact: true }).click();
  await openingFirst;
  await list.getByRole("tab", { name: "Activity" }).click();
  release();
  await owner.waitForURL(`**/app/${slug}/code-changes/activity/*`);
  await expect(owner.getByRole("heading", { name: pr, level: 1 })).toBeVisible();
  await expect(list.getByRole("tab", { name: "Activity" })).toHaveAttribute("aria-selected", "true");
  await owner.unroute("**/code-changes/feedback/**");
  // Once: back to the list from inside Autopilot, it stays there, saying what a row opens. Opening by itself again
  // would ask for the post's page as the list shows (not a prefetch): none is asked for.
  await list.getByRole("tab", { name: /^To review/ }).click();
  await expect(owner.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  const reopened: string[] = [];
  const reopening = (request: Request) => {
    if (request.url().includes("/code-changes/feedback/") && request.headers()["rsc"] && !request.headers()["next-router-prefetch"]) {
      reopened.push(request.url());
    }
  };
  owner.on("request", reopening);
  await owner.getByRole("link", { name: "Code changes", exact: true }).first().click();
  await expect(owner.getByText("Pick a post or an article to review")).toBeVisible();
  // (Two frames: the list's effects have run, and with them any opening.)
  await owner.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  owner.off("request", reopening);
  expect(reopened).toEqual([]);
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/code-changes$`));
  // Sent here with a notice (a review with nothing left on it), it stays to say so.
  await owner.goto(`/app/${slug}/code-changes?gone=post`);
  await expect(owner.getByRole("status").filter({ hasText: "Nothing from Tuti AI is on that post any more." })).toBeFocused();
  await expect(owner.getByText("Pick a post or an article to review")).toBeVisible();
  // (Once the page has settled: an opening by itself would have fetched the post's review by now.)
  await owner.waitForLoadState("networkidle");
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/code-changes\\?gone=post$`));
  // An opening by itself that another page beat (the article picked before the post's page came) is over too: the
  // post reached from a pull request's page shows the post's tab. A tab with nothing in it opens nothing.
  let letGo = () => {};
  const heldAgain = new Promise<void>((resolve) => (letGo = resolve));
  let asked = () => {};
  const opening = new Promise<void>((resolve) => (asked = resolve));
  await owner.route("**/code-changes/feedback/**", async (route) => {
    // (A prefetch goes; the opening's own request is held.)
    if (route.request().headers()["next-router-prefetch"]) {
      await route.continue();
      return;
    }
    asked();
    await heldAgain;
    // (Its page was dropped for the article's: let go after the route is gone, it may be handled already.)
    await route.continue().catch(() => {});
  });
  await owner.goto(`/app/${slug}/code-changes`);
  // The opening under way (its page asked for, and held), the article is picked.
  await opening;
  await list.getByRole("link", { name: article }).click();
  await expect(owner.getByRole("heading", { name: article, level: 1 })).toBeVisible();
  letGo();
  await owner.unroute("**/code-changes/feedback/**");
  await list.getByRole("tab", { name: "Reviewed" }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/code-changes$`));
  await expect(list.getByText("Nothing reviewed yet")).toBeVisible();
  await expect(owner.getByRole("button", { name: /^Approve/ })).toHaveCount(0);
  await list.getByRole("tab", { name: "Activity" }).click();
  await expect(owner.getByRole("heading", { name: pr, level: 1 })).toBeVisible();
  await expect(list.getByRole("link", { name: pr })).toHaveAttribute("aria-current", "page");
  await owner.getByRole("region", { name: "Review changes" }).getByRole("link", { name: new RegExp(title) }).click();
  await expect(owner.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await expect(list.getByRole("tab", { name: "To review 2" })).toHaveAttribute("aria-selected", "true");
  // The tabs fit, whole, even where the list is taller than the window.
  await owner.setViewportSize({ width: 1280, height: 160 });
  const tabs = list.getByRole("tablist");
  expect(await tabs.evaluate((row) => row.scrollHeight - row.clientHeight)).toBe(0);
  await owner.setViewportSize({ width: 1280, height: 720 });
  // By what it updates, as a tree: Feedback → its board → the post it completes, then Help center → the article it
  // edits (in no collection: right under it). A row is the post's or article's title and its badge (no pull request
  // chips: those are on its page), and nothing to pick: each is reviewed on its page.
  const postRow = list.getByRole("region", { name: "Feedback" }).getByRole("list", { name: "Feature requests" }).getByRole("listitem").filter({ hasText: title });
  await expect(postRow).toContainText("Completing");
  await expect(postRow.getByRole("button", { name: /^PR #/ })).toHaveCount(0);
  const articleRow = list.getByRole("region", { name: "Help center" }).getByRole("listitem").filter({ hasText: article });
  await expect(articleRow).toContainText("Updated");
  const sections = list.getByRole("region");
  await expect(sections.nth(0)).toHaveAccessibleName("Feedback");
  await expect(sections.nth(1)).toHaveAccessibleName("Help center");
  await expect(list.getByRole("checkbox")).toHaveCount(0);
  await checkpoint(owner, "autopilot");

  // On a tablet the list is a pane of its own, the window's height: a long list scrolls inside it, under its header
  // (its title and views stay), never the page.
  await owner.setViewportSize({ width: 1000, height: 800 });
  await owner.goto(`/app/${slug}/code-changes`);
  await expect(list.getByRole("link", { name: title, exact: true })).toBeVisible();
  // Give this small fixture the scrolling room a longer list has.
  const scrolled = await list.getByRole("tabpanel").evaluate((panel) => {
    const room = document.createElement("div");
    room.dataset.scrollRoom = "";
    room.style.height = "200vh";
    panel.append(room);
    const body = panel.closest<HTMLElement>(".overflow-y-auto")!;
    body.scrollTop = 500;
    return body.scrollTop;
  });
  expect(scrolled).toBe(500);
  expect(await owner.evaluate(() => window.scrollY)).toBe(0);
  await expect(owner.getByRole("heading", { name: "Code changes", level: 1, exact: true })).toBeInViewport();
  await expect(list.getByRole("tab", { name: "Reviewed" })).toBeInViewport();
  await checkpoint(owner, "autopilot-tablet-list", { fullPage: false });
  await owner.locator("[data-scroll-room]").evaluate((element) => element.remove());
  await owner.evaluate(() => window.scrollTo(0, 0));
  await owner.setViewportSize({ width: 1280, height: 720 });
});

test("a merged pull request becomes a code change; the team completes the post it resolves and publishes the article edit", async ({ browser }, testInfo) => {
  // Two pull requests, three approvals and the post and article checked: longer than most.
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const { id, number, slug, owner, api, title, article, after, articleSlug, installationId, pr, summary, list } = await darkThemeToReview(browser);
  await owner.goto(`/app/${slug}/code-changes`);

  // The post's review has what's needed to decide: what its users asked, and that the same pull request's article
  // edit still waits.
  await list.getByRole("link", { name: title }).click();
  await expect(owner.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await expect(owner.getByRole("region", { name: "What they asked" })).toContainText("The dashboard is too bright at night.");
  const also = owner.locator("li", { hasText: `Also from PR #${number}:` });
  await expect(also).toContainText(`Also from PR #${number}: ${article}.`);
  await expect(also.getByRole("link", { name: article })).toHaveAttribute("href", new RegExp(`/code-changes/articles/`));
  await checkpoint(owner, "autopilot-post-context");

  // The article's review, beside the list (which marks it): its pull requests' chips (each one's part in its popover),
  // what changed (folded away), then the whole article as readers see it with the changes in it.
  await list.getByRole("link", { name: article }).click();
  await expect(owner.getByRole("heading", { name: article, level: 1 })).toBeVisible();
  await expect(list.getByRole("link", { name: article })).toHaveAttribute("aria-current", "page");
  await owner.getByRole("list", { name: "Pull requests" }).getByRole("button", { name: `PR #${number}: ${pr}` }).click();
  await expect(owner.getByRole("dialog").filter({ hasText: pr })).toContainText("Waits for you");
  // Not how sure Autopilot is: the app doesn't say.
  await expect(owner.getByRole("dialog").filter({ hasText: pr })).not.toContainText("sure");
  // Its popover names the post the same pull request completes, still waiting.
  await expect(owner.getByRole("dialog").filter({ hasText: pr })).toContainText(`Also from PR #${number}: ${title}`);
  await owner.keyboard.press("Escape");
  // What changed is folded away until opened.
  const whatChanged = owner.getByRole("group", { name: "What changed" });
  // What the new text says (the model's overview), not the pull request's reason (that's in its chip).
  await expect(whatChanged.getByText("It names Dark and System beside Light.")).toBeHidden();
  await whatChanged.getByText("What changed", { exact: true }).click();
  await expect(whatChanged.getByText("It names Dark and System beside Light.")).toBeVisible();
  await expect(whatChanged).not.toContainText("It says Light is the only theme.");
  const view = owner.getByRole("region", { name: "The article" });
  await expect(view.getByRole("tab", { name: "Changes" })).toHaveAttribute("aria-selected", "true");
  // Formatted as readers see it: the new paragraph's bold is bold; the old one is struck out; what didn't change is there too.
  await expect(view.getByRole("insertion").first().locator("strong")).toHaveText("Dark");
  await expect(view.getByRole("deletion").first()).toContainText("Pick Light in Settings.");
  await expect(view.getByText("Themes apply at once.")).toBeVisible();
  // Change targets clear the local Changes toolbar and its gap (5rem), beyond the document's page toolbar offset.
  await owner.evaluate(() => {
    const room = document.createElement("div");
    room.dataset.scrollRoom = "";
    room.style.height = "200vh";
    document.body.append(room);
  });
  const change = view.locator('[data-change="1"]');
  await change.evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
  await expect.soft.poll(() => change.evaluate((element) => Math.round(element.getBoundingClientRect().y - parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)))).toBe(80);
  await owner.locator("[data-scroll-room]").evaluate((element) => element.remove());
  // Stepping between the changes: the one stepped to is marked.
  await expect(view.getByText("Change 1 of 2")).toBeVisible();
  await view.getByRole("button", { name: "Next change" }).click();
  await expect(view.getByText("Change 2 of 2")).toBeVisible();
  await expect(view.locator('[data-change="1"]')).toHaveAttribute("data-current", "");
  await expect(view.getByRole("button", { name: "Next change" })).toBeDisabled();
  await checkpoint(owner, "autopilot-article");
  // The article alone: the new text, nothing struck out.
  await view.getByRole("tab", { name: "Article" }).click();
  await expect(view.getByRole("deletion")).toHaveCount(0);
  await expect(view.getByText("Ask us if the theme doesn't change.")).toBeVisible();
  await expect(view.getByText("Pick Light in Settings.")).toHaveCount(0);
  // In the help center's reading style: the published page's size and grey (compared there, once it's published).
  // The grey by its part in each palette (the app's and the portal's differ): textLook.
  const look = textLook;
  const previewLook = await look(view.getByText("Themes apply at once."));
  await checkpoint(owner, "autopilot-article-clean");
  await view.getByRole("tab", { name: "Changes" }).click();
  // In dark, and on a phone (the tabs and stepping on one row, Approve at the bottom of the screen).
  await owner.emulateMedia({ colorScheme: "dark" });
  await checkpoint(owner, "autopilot-article-dark");
  await view.getByRole("tab", { name: "Article" }).click();
  await checkpoint(owner, "autopilot-article-clean-dark");
  await owner.setViewportSize({ width: 390, height: 844 });
  await checkpoint(owner, "autopilot-article-clean-phone-dark", { fullPage: false });
  await owner.emulateMedia({ colorScheme: "light" });
  await view.getByRole("tab", { name: "Changes" }).click();
  await expect(owner.getByRole("button", { name: "Approve and publish" })).toBeInViewport();
  await checkpoint(owner, "autopilot-article-phone-changes", { fullPage: false });
  await expectClearOfLauncher(owner, owner.getByRole("button", { name: "Approve and publish" }));
  // Its bar stays put at the end of the scroll too (not lifted by the page's bottom padding), in a window short
  // enough that the page scrolls.
  await owner.setViewportSize({ width: 1280, height: 480 });
  const approveAt = async () => (await owner.getByRole("button", { name: "Approve and publish" }).boundingBox())!.y;
  const atTop = await approveAt();
  const toEnd = await owner.getByRole("button", { name: "Approve and publish" }).evaluate((button) => {
    let moved = 0;
    for (let at: Element | null = button; at; at = at.parentElement) {
      const before = at.scrollTop;
      at.scrollTop = at.scrollHeight;
      moved += at.scrollTop - before;
    }
    return moved;
  });
  expect(toEnd).toBeGreaterThan(0);
  expect(await approveAt()).toBe(atTop);
  await owner.setViewportSize({ width: 1280, height: 720 });
  // Edit before publishing: its changes in the article's editor, which leads back to the review.
  await owner.getByRole("link", { name: "Edit before publishing" }).click();
  const editor = owner.getByRole("textbox", { name: "Article" });
  await expect(editor).toContainText("Pick Light, Dark or System in Settings.");
  await editor.click();
  await owner.keyboard.press("ControlOrMeta+End");
  await owner.keyboard.type(" On every device.");
  await owner.getByRole("button", { name: /^(Save|Saved|Saving…)$/ }).filter({ visible: true }).click();
  await expect(owner.getByText("Saved", { exact: true }).first()).toBeVisible();
  // (Through its History panel and back, the way back stays.)
  await owner.getByRole("button", { name: "History", exact: true }).click();
  await expect(owner.getByRole("complementary", { name: "Article tools" })).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(owner.getByRole("complementary", { name: "Article tools" })).toBeHidden();
  await owner.getByRole("link", { name: "Review", exact: true }).click();
  await expect(owner.getByRole("heading", { name: article, level: 1 })).toBeVisible();
  await expect(view.getByRole("insertion").filter({ hasText: "On every device." })).toBeVisible();
  // Said as the team's (it's the reviewer's own here), not a teammate's.
  await expect(owner.getByText("Includes your team's unpublished edit")).toBeVisible();
  // Approved on its page: with the team's unpublished edit in it, which goes live too, it asks first.
  await owner.getByRole("button", { name: "Approve and publish" }).click();
  const publishing = owner.getByRole("alertdialog", { name: `Publish “${article}”?` });
  await expect(publishing).toContainText("Its changes include your team's unpublished edit, which goes live too.");
  await publishing.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(owner.locator("[data-sonner-toast]").getByText("Published", { exact: true })).toBeVisible();

  // Nothing of it waits now: the post opens by itself. Its review is what happens to the post (its status change and
  // who completing it emails), one Approve; why Autopilot suggests it is in its pull request's chip.
  await expect(owner.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await expect(list.getByRole("tab", { name: "To review 1" })).toHaveAttribute("aria-selected", "true");
  // Reviewed opens its own first row beside it (the article), never the post still waiting with its Approve; Activity
  // its pull request; To review the post again, with the comment typed on it before (not approved yet) still there.
  const typed = owner.getByRole("region", { name: "What happens to the post" }).getByRole("textbox", { name: "Comment on #1 (optional)" });
  await typed.fill("Typed before looking at Reviewed.");
  await list.getByRole("tab", { name: "Reviewed" }).click();
  await expect(owner.getByRole("heading", { name: article, level: 1 })).toBeVisible();
  await expect(list.getByRole("link", { name: article })).toHaveAttribute("aria-current", "page");
  await expect(owner.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  await checkpoint(owner, "autopilot-reviewed-opens-its-first", { fullPage: false });
  await list.getByRole("tab", { name: "Activity" }).click();
  await expect(owner.getByRole("heading", { name: pr, level: 1 })).toBeVisible();
  await expect(list.getByRole("link", { name: pr })).toHaveAttribute("aria-current", "page");
  await list.getByRole("tab", { name: "To review 1" }).click();
  await expect(owner.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await expect(typed).toHaveValue("Typed before looking at Reviewed.");
  // The latest pick wins: Activity picked, then To review again before Activity's page came (held), the post stays.
  let letActivityGo = () => {};
  const activityHeld = new Promise<void>((resolve) => (letActivityGo = resolve));
  let activityAsked = (_request: Request) => {};
  const activityAsking = new Promise<Request>((resolve) => (activityAsked = resolve));
  await owner.route("**/code-changes/activity/**", async (route) => {
    if (route.request().headers()["next-router-prefetch"]) {
      await route.continue();
      return;
    }
    activityAsked(route.request());
    await activityHeld;
    await route.continue().catch(() => {});
  });
  await list.getByRole("tab", { name: "Activity" }).click();
  const heldActivity = await activityAsking;
  await list.getByRole("tab", { name: "To review 1" }).click();
  // Let Activity's page come, and wait till all of it has (its streamed body, not just its headers), or it was dropped.
  // Had it won, its navigation commits once that body is in: given a few seconds for it (CPU-throttled sessions too),
  // the address never moves to Activity's page.
  const activityDone = Promise.race([
    heldActivity.response().then((response) => response?.finished()),
    owner.waitForEvent("requestfailed", (request) => request === heldActivity),
  ]);
  letActivityGo();
  await activityDone;
  await owner.unroute("**/code-changes/activity/**");
  const wentToActivity = await owner.waitForURL(/\/code-changes\/activity\//, { timeout: 3_000 }).then(
    () => true,
    () => false,
  );
  expect(wentToActivity).toBe(false);
  await expect(list.getByRole("link", { name: title })).toHaveAttribute("aria-current", "page");
  await expect(list.getByRole("tab", { name: "Activity" })).toHaveAttribute("aria-selected", "false");
  await expect(owner).toHaveURL(/\/code-changes\/feedback\//);
  await expect(owner.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await expect(list.getByRole("tab", { name: "To review 1" })).toHaveAttribute("aria-selected", "true");
  await expect(typed).toHaveValue("Typed before looking at Reviewed.");
  // And after a reload (kept in this tab).
  await owner.reload();
  await expect(typed).toHaveValue("Typed before looking at Reviewed.");
  const happens = owner.getByRole("region", { name: "What happens to the post" });
  await expect(happens).toContainText("Open → Completed");
  // Why it waits, in plain words: its only follower is the team's, so completing it emails nobody, and it's the setting
  // that holds it (with people to email: "Completing emails everyone on the post").
  await expect(happens).toContainText("Waits for you: Code changes' settings ask first for completing posts.");
  await expect(owner.getByText("It adds the dark theme the post asks for.")).toHaveCount(0);
  await expect(owner.getByRole("checkbox")).toHaveCount(0);
  const chip = owner.getByRole("list", { name: "Pull requests" }).getByRole("button", { name: `PR #${number}: ${pr}` });
  await chip.click();
  const popover = owner.getByRole("dialog").filter({ hasText: pr });
  await expect(popover).toContainText("Completes the post");
  await expect(popover).toContainText("It adds the dark theme the post asks for.");
  await owner.keyboard.press("Escape");
  await checkpoint(owner, "autopilot-post");
  await owner.emulateMedia({ colorScheme: "dark" });
  await checkpoint(owner, "autopilot-post-dark");
  await owner.setViewportSize({ width: 390, height: 844 });
  await checkpoint(owner, "autopilot-post-phone-dark");
  await owner.emulateMedia({ colorScheme: "light" });
  await checkpoint(owner, "autopilot-post-phone");
  await expectClearOfLauncher(owner, owner.getByRole("button", { name: "Approve", exact: true }));
  await owner.setViewportSize({ width: 1280, height: 720 });
  // The article is published now: nothing else from its pull request waits.
  await expect(owner.locator("li", { hasText: "Also from PR" })).toHaveCount(0);
  // Completing it can take a comment of the team's, which goes into the email and on the post.
  await happens.getByRole("textbox", { name: "Comment on #1 (optional)" }).fill("Dark is here: pick Dark in Settings.");
  await owner.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(owner.getByText("Approved", { exact: true })).toBeVisible();
  // What became of it is in its pull request's chip.
  await chip.click();
  await expect(popover).toContainText("Approved by Olive Owner");
  await owner.keyboard.press("Escape");
  // Nothing waits for the team now: it moves to Reviewed by itself, and stays open (there's no other to review).
  await expect(list.getByRole("tab", { name: "Reviewed" })).toHaveAttribute("aria-selected", "true");
  await expect(list.getByRole("link", { name: title })).toHaveAttribute("aria-current", "page");
  await expect(list.getByRole("region", { name: "Help center" }).getByRole("link", { name: article })).toBeVisible();
  // Each row says what became of it, in the past tense, who decided and when; the page says so too, with what went
  // out and Undo.
  // (The innermost: its board's row holds it too.)
  const reviewedPost = list.getByRole("listitem").filter({ has: owner.getByRole("link", { name: title }) }).last();
  await expect(reviewedPost).toContainText("Completed");
  await expect(reviewedPost).toContainText(/Approved by Olive · \d+[smhd]/);
  // Its time read aloud in words, the short form hidden from screen readers (as the Inbox's rows).
  const when = reviewedPost.locator("time");
  await expect(when.locator(".sr-only")).toHaveText(/^\d+ (seconds?|minutes?) ago$/);
  await expect(when.locator("[aria-hidden]")).toHaveText(/^\d+[sm]$/);
  const happened = owner.getByRole("region", { name: "What happened" });
  await expect(happened).toContainText(/^Completed · approved by Olive Owner, (just now|\d+ (seconds?|minutes?) ago)/);
  await expect(happened.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(happened.getByRole("link", { name: "Open the post" })).toHaveAttribute("href", `/app/${slug}/p/1`);
  await expect(list.getByRole("listitem").filter({ has: owner.getByRole("link", { name: article }) }).last()).toContainText(/Published.*Approved by Olive/);
  // A published article keeps what changed: its edit's text struck out and added, not the published text alone.
  await list.getByRole("link", { name: article }).click();
  await expect(happened).toContainText("Published · approved by Olive Owner");
  await expect(view.getByRole("deletion").filter({ hasText: "Pick Light in Settings." })).toBeVisible();
  await expect(view.getByRole("insertion").filter({ hasText: "Pick Light, Dark or System in Settings." })).toBeVisible();
  await checkpoint(owner, "autopilot-reviewed-article");
  await list.getByRole("link", { name: title }).click();
  await expect(happened).toContainText("Completed");
  // Had it gone out by itself and Autopilot couldn't tell whether it did: the page and the row say to check the post.
  await markUnsure(slug, "RESOLVES");
  await owner.reload();
  await expect(happened).toContainText("Couldn't tell whether it went out: check the post before doing it again.");
  await expect(reviewedPost).toContainText("Couldn't tell whether it went out: check it");
  // An empty tab opens nothing; Reviewed opens its first row (Feedback's post).
  await list.getByRole("tab", { name: "To review 0" }).click();
  await expect(list.getByText("Nothing to review")).toBeVisible();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/code-changes$`));
  await list.getByRole("tab", { name: "Reviewed" }).click();
  await expect(owner.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await expect(list.getByRole("link", { name: title })).toHaveAttribute("aria-current", "page");
  await checkpoint(owner, "autopilot-reviewed");
  const portalArticle = await owner.context().newPage();
  await portalArticle.goto(`${portalUrl(slug)}/help/${articleSlug}`);
  await expect(portalArticle.getByText("Pick Light, Dark or System in Settings.")).toBeVisible();
  expect(await look(portalArticle.getByText("Themes apply at once."))).toEqual(previewLook);
  await portalArticle.close();

  // The post is completed, linked to the pull request, with the way back to its activity in Autopilot.
  await owner.goto(`/app/${slug}/p/1`);
  await expect(owner.getByRole("combobox", { name: "Status" })).toContainText("Completed");
  await expect(owner.getByText("Dark is here: pick Dark in Settings.")).toBeVisible();
  await expect(owner.getByRole("link", { name: `acme/app#${number} · ${pr}` })).toBeVisible();
  await owner.getByRole("link", { name: "From Tuti AI" }).click();
  // Its activity: the pull request, what changed and (folded away) why, then what it touched, each opening its review.
  await expect(owner.getByRole("heading", { name: pr, level: 1 })).toBeVisible();
  await expect(list.getByRole("tab", { name: "Activity" })).toHaveAttribute("aria-selected", "true");
  await expect(owner.getByText(summary)).toBeVisible();
  await expect(owner.getByText("It ships the dark theme people asked for.")).toBeHidden();
  await owner.getByText("Why", { exact: true }).click();
  await expect(owner.getByText("It ships the dark theme people asked for.")).toBeVisible();
  const touched = owner.getByRole("region", { name: "Review changes" });
  await expect(touched.getByRole("region", { name: "Help center" }).getByRole("link", { name: new RegExp(article) })).toContainText("Approved");
  await expect(touched.getByRole("region", { name: "Help center" })).toContainText("No collection");
  const touchedPost = touched.getByRole("region", { name: "Feedback" }).getByRole("link", { name: new RegExp(title) });
  await expect(touchedPost).toContainText("Completing");
  await expect(touched).toContainText("Changelog: Next release");
  await checkpoint(owner, "autopilot-activity");
  // A change's old addresses (in emails and webhooks already sent, and bookmarks) land on its activity.
  const activityPage = new URL(owner.url()).pathname;
  for (const old of [activityPage.replace("/activity/", "/"), activityPage.replace("/code-changes/activity/", "/code-changes/")]) {
    await owner.goto(old);
    await owner.waitForURL(`**${activityPage}`);
  }
  await touchedPost.click();
  await expect(owner.getByRole("heading", { name: title, level: 1 })).toBeVisible();

  // A pull request users don't see: nothing to do, folded away in Activity, and "Analyse anyway" looks past the gate.
  const chore = `Refactor the theme store ${id}`;
  const choreSummary = `Nothing visible changed (${id}).`;
  await nextDecision({ audience: { users: 0.05, internal: 0.9, dependencies: 0.03, repository_docs: 0.02 } }, chore);
  // (And the docs agent finds nothing either.)
  await nextDocsAgentAnswer(number + 1, {});
  await mergePullRequest(installationId, { number: number + 1, title: chore });
  // Its old address (Code changes) lands on Autopilot.
  await owner.goto(`/app/${slug}/code-changes`);
  await owner.waitForURL(`**/app/${slug}/code-changes`);
  await list.getByRole("tab", { name: "Activity" }).click();
  // Beside the list, Activity's first row.
  await expect(owner.getByRole("heading", { name: pr, level: 1 })).toBeVisible();
  await owner.getByText("Nothing to do · 1", { exact: true }).click();
  const row = owner.getByRole("listitem").filter({ hasText: chore });
  await expect(row).toContainText("Only the team sees this: refactoring, tests, CI or tooling.");
  // Why it has nothing to do, in full beside its button (in three lines at most).
  const reasonText = row.getByText("Only the team sees this: refactoring, tests, CI or tooling.");
  await expect.poll(() => reasonText.evaluate((reason) => reason.scrollWidth <= reason.clientWidth && reason.scrollHeight <= reason.clientHeight)).toBe(true);
  await checkpoint(owner, "autopilot-nothing-to-do");
  // The post is completed now and the article is unaffected: only its changelog line is left, written by itself.
  await nextDocsAgentAnswer(number + 1, { summary: choreSummary });
  await nextModelReply(JSON.stringify({ why: "", changelog: "A tidier theme store", proposals: {} }), chore);
  await row.getByRole("button", { name: "Analyse anyway" }).click();
  await expect(owner.getByText("Analysed", { exact: true })).toBeVisible();
  await expect(owner.getByText("Nothing to do · 1", { exact: true })).toHaveCount(0);
  await expect(list.getByRole("tab", { name: "To review 0" })).toBeVisible();
  // Nothing to review, nothing open: the pane beside the list says what Autopilot is, never an empty panel.
  await owner.goto(`/app/${slug}/code-changes`);
  await expect(list.getByText("Nothing to review")).toBeVisible();
  await expect(owner.getByText("Updates from merged pull requests. Some wait for you; some go out by themselves.")).toBeVisible();
  await checkpoint(owner, "autopilot-nothing-open");

  // The changelog's draft has both lines Autopilot wrote, and not the pull requests' own titles.
  await owner.goto(`/app/${slug}/changelog/1`);
  // Its status, first in the sidebar: what the draft is doing.
  await expect(owner.getByText("Draft · collecting PRs", { exact: true })).toBeVisible();
  await expect(owner.getByText("Dark theme", { exact: true })).toBeVisible();
  await expect(owner.getByText("A tidier theme store")).toBeVisible();
  // Not its title in the text (the sidebar lists the draft's pull requests by title).
  await expect(owner.getByRole("textbox", { name: "What changed" })).not.toContainText(chore);
  // Still only Autopilot's lines, not release notes: Draft with AI is in the top bar (outlined: Publish is the one filled
  // button), and Publish asks first. (By the primary variant's class, not the colour: buttons fade between fills.)
  const primary = /(^|\s)bg-primary(\s|$)/;
  await expect(owner.getByRole("button", { name: "Draft with AI", exact: true })).not.toHaveClass(primary);
  await expect(owner.getByRole("button", { name: "Publish", exact: true })).toHaveClass(primary);
  await expect(owner.getByRole("button", { name: "Ask AI", exact: true })).toHaveCount(0);
  await checkpoint(owner, "changelog-autopilot-lines", { fullPage: false });
  await owner.getByRole("button", { name: "Publish", exact: true }).click();
  const asTheyAre = owner.getByRole("alertdialog", { name: "Publish “Next release”?" });
  await expect(asTheyAre).toContainText("Its text is still Tuti AI's lines, one per pull request.");
  await asTheyAre.getByRole("button", { name: "Cancel" }).click();
  // Edited by hand, it's written: Draft with AI is in the header's Ask AI.
  await owner.getByRole("textbox", { name: "What changed" }).getByText("Dark theme", { exact: true }).click();
  await owner.keyboard.press("End");
  await owner.keyboard.type(", in Settings");
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.getByText("Saved", { exact: true })).toBeVisible();
  await owner.reload();
  await expect(owner.getByRole("button", { name: "Publish", exact: true })).toHaveClass(primary);
  await expect(owner.getByRole("button", { name: "Draft with AI", exact: true })).toHaveCount(0);
  await expect(owner.getByRole("button", { name: "Ask AI", exact: true })).toBeVisible();
  await checkpoint(owner, "changelog-edited", { fullPage: false });

  // On a phone: the list first, right under the page's title; a page opens in its place, with the way back.
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(`/app/${slug}/code-changes`);
  const phoneList = owner.getByRole("complementary", { name: "Changes" });
  await phoneList.getByRole("tab", { name: "Reviewed" }).click();
  // Under Reviewed, how it's doing: how many of the updates it can count went out as it wrote them.
  await expect(phoneList.getByRole("region", { name: "How it's doing" })).toContainText("The one update it can count was kept as written.");
  const heading = (await owner.getByRole("heading", { name: "Code changes", level: 1 }).boundingBox())!;
  expect((await phoneList.boundingBox())!.y - (heading.y + heading.height)).toBeLessThan(80);
  await expect(phoneList.getByRole("link", { name: title })).toBeInViewport();
  await checkpoint(owner, "autopilot-list-phone", { fullPage: false });
  await phoneList.getByRole("link", { name: article }).click();
  // Its pane header's heading is for screen readers on phones; its way back and its title, large, are on the screen.
  await expect(owner.getByRole("heading", { name: article, level: 1 })).toBeAttached();
  await expect(owner.locator('[data-slot="pane-header"]').getByRole("link", { name: "Code changes", exact: true })).toBeInViewport();
  await expect(owner.locator("p[aria-hidden]", { hasText: article })).toBeInViewport();
  await expect(phoneList).toBeHidden();
  // The window scrolls under the app's bar (48px): focus and anchors land below it, and once the review's title has
  // gone up under it, the bar says it.
  await expect(owner.locator("html")).toHaveCSS("scroll-padding-top", "48px");
  await owner.locator("main").evaluate((main) => {
    const room = document.createElement("div");
    room.dataset.scrollRoom = "";
    room.style.height = "200vh";
    main.append(room);
  });
  await owner.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(owner.locator("header:has([data-slot=bar-path])")).toContainText(article);
  const firstChip = owner.getByRole("list", { name: "Pull requests" }).getByRole("button", { name: /^PR #/ }).first();
  await firstChip.focus();
  expect((await firstChip.boundingBox())!.y).toBeGreaterThanOrEqual(48);
  await owner.locator("[data-scroll-room]").evaluate((element) => element.remove());
  await owner.evaluate(() => window.scrollTo(0, 0));
  await checkpoint(owner, "autopilot-article-phone");
  await owner.goto(activityPage);
  await expect(owner.getByRole("heading", { name: pr, level: 1 })).toBeVisible();
  await checkpoint(owner, "autopilot-activity-phone");
  await owner.goto(`/app/${slug}/code-changes`);
  await phoneList.getByRole("tab", { name: "Reviewed" }).click();
  await phoneList.getByRole("link", { name: title }).click();
  await expect(owner.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await owner.getByRole("list", { name: "Pull requests" }).getByRole("button", { name: `PR #${number}: ${pr}` }).click();
  await expect(owner.getByRole("dialog").filter({ hasText: pr })).toBeVisible();
  await checkpoint(owner, "autopilot-post-phone", { fullPage: false });
  await owner.keyboard.press("Escape");
  await owner.getByRole("link", { name: "Code changes", exact: true }).click();
  await expect(phoneList.getByRole("tab", { name: "To review 0" })).toBeInViewport();
});

test("an analysis the AI provider didn't answer says when Tuti AI tries again, and after the last try that it gave up", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const id = randomUUID().slice(0, 8);
  const number = randomInt(1_000, 1_000_000);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const installationId = await connectGithub(owner, slug);
  const pr = `Tidy the theme store ${id}`;
  await nextDecision({ audience: { users: 0.05, internal: 0.9, dependencies: 0.03, repository_docs: 0.02 } }, pr);
  await nextDocsAgentAnswer(number, {});
  await mergePullRequest(installationId, { number, title: pr });
  // Its analysis failed, the provider not answering: tried again in an hour.
  const codeChange = await setPullRequestState(slug, number, "FAILED", "The AI provider didn't answer.", 60);
  await owner.goto(`/app/${slug}/code-changes/activity/${codeChange}`);
  // When, in the reader's own time (an hour from now may be tomorrow).
  await expect(owner.getByText(/^The analysis stopped\. The AI provider didn't answer\. Tuti AI tries again (today|tomorrow) at \d{1,2}:\d{2}\s?[ap]m\.$/)).toBeVisible();
  await expect(owner.getByRole("button", { name: "Analyse again" })).toBeVisible();
  await checkpoint(owner, "autopilot-retry-later");

  // Autopilot turned off: no retry is promised (the sweep drops it).
  await setAnalysis(slug, false);
  await owner.reload();
  await expect(owner.getByText("The analysis stopped. The AI provider didn't answer.", { exact: true })).toBeVisible();
  await setAnalysis(slug, true);

  // Out of credits, it waits for some (whenever it was due).
  await spendCredits(slug);
  await owner.reload();
  await expect(owner.getByText("The analysis stopped. The AI provider didn't answer. Tuti AI tries again once the project has credits.", { exact: true })).toBeVisible();

  await setPullRequestState(slug, number, "FAILED", "The AI provider didn't answer. Tuti AI tried again 3 times, then gave up.");
  await owner.reload();
  await expect(owner.getByText("The analysis stopped. The AI provider didn't answer. Tuti AI tried again 3 times, then gave up.", { exact: true })).toBeVisible();
  await expect(owner.getByText("Tuti AI tries again", { exact: false })).toHaveCount(0);
  await checkpoint(owner, "autopilot-gave-up");
});

test("a pull request that needs a new article: its draft shows formatted, as readers will see it", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const id = randomUUID().slice(0, 8);
  const number = randomInt(1_000, 1_000_000);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  // Billing, with two articles: where the first draft goes.
  const api = await apiFor(owner, slug);
  await api("/collections", { name: "Billing" });
  for (const title of ["Invoices", "Refunds"]) {
    await api("/articles", { title, body: `${title}.`, collection: "billing" });
  }
  const installationId = await connectGithub(owner, slug);

  const pr = `Add exports ${id}`;
  const summary = `You can now export your feedback as a CSV file (${id}).`;
  const draft = `Export your feedback ${id}`;
  await nextDecision({ audience: { users: 0.95, internal: 0.03, dependencies: 0.01, repository_docs: 0.01 } }, pr);
  await nextDocsAgentAnswer(number, { summary, newArticles: [{ title: draft, probability: 0.9 }] });
  await nextModelReply(
    JSON.stringify({ title: draft, reason: "Nothing explains exports yet.", notes: "## Export it\n\n1. Open **Settings**.\n2. Pick **Export**." }),
    draft,
  );
  await nextModelReply(JSON.stringify({ why: "", changelog: "Feedback exports", proposals: {} }), pr);
  await mergePullRequest(installationId, { number, title: pr });
  // Another one waiting: it opens by itself once this one is reviewed.
  const next = `Add imports ${id}`;
  const nextDraft = `Import feedback ${id}`;
  const nextSummary = `You can now import feedback from a CSV file (${id}).`;
  await nextDecision({ audience: { users: 0.95, internal: 0.03, dependencies: 0.01, repository_docs: 0.01 } }, next);
  await nextDocsAgentAnswer(number + 1, { summary: nextSummary, newArticles: [{ title: nextDraft, probability: 0.9 }] });
  await nextModelReply(
    JSON.stringify({ title: nextDraft, reason: "Nothing explains imports yet.", notes: "## Import it\n\nPick **Import**." }),
    nextDraft,
  );
  await nextModelReply(JSON.stringify({ why: "", changelog: "Feedback imports", proposals: {} }), next);
  await mergePullRequest(installationId, { number: number + 1, title: next });
  // And a third. Each is a new article in Help center, the oldest first.
  const last = `Add webhooks ${id}`;
  const lastDraft = `Feedback webhooks ${id}`;
  const lastSummary = `You can now get a webhook for new feedback (${id}).`;
  await nextDecision({ audience: { users: 0.95, internal: 0.03, dependencies: 0.01, repository_docs: 0.01 } }, last);
  await nextDocsAgentAnswer(number + 2, { summary: lastSummary, newArticles: [{ title: lastDraft, probability: 0.9 }] });
  await nextModelReply(
    JSON.stringify({ title: lastDraft, reason: "Nothing explains webhooks yet.", notes: "## Add one\n\nPick **Webhooks**." }),
    lastDraft,
  );
  await nextModelReply(JSON.stringify({ why: "", changelog: "Feedback webhooks", proposals: {} }), last);
  await mergePullRequest(installationId, { number: number + 2, title: last });

  await owner.goto(`/app/${slug}/code-changes`);
  const help = owner.getByRole("complementary", { name: "Changes" }).getByRole("region", { name: "Help center" });
  await expect(help.getByRole("listitem")).toHaveCount(3);
  // Where the analysis puts them: the first in Billing after Invoices, the next in a new collection; the last says nothing.
  await placeDraft(slug, draft, { collection: "Billing", after: "Invoices" });
  await placeDraft(slug, nextDraft, { newCollection: "Imports", icon: "upload" });
  await expect(help.getByRole("listitem").filter({ hasText: draft })).toContainText("New");
  await help.getByRole("link", { name: draft }).click();
  // Where it goes is the collection picker's to say, not a line under the title.
  await expect(owner.getByRole("combobox", { name: "Collection" })).toHaveText(/^In Billing, after “Invoices”/);
  await expect(owner.getByText(/^A new article/)).toHaveCount(0);
  // It opens on the draft as readers will see it; its Changes are all of it new: its heading, its list and its bold.
  const view = owner.getByRole("region", { name: "The article" });
  await expect(view.getByRole("tab", { name: "Article" })).toHaveAttribute("aria-selected", "true");
  await expect(view.getByRole("heading", { name: "Export it" })).toBeVisible();
  await view.getByRole("tab", { name: "Changes" }).click();
  await expect(view.getByRole("deletion")).toHaveCount(0);
  await expect(view.getByRole("insertion").getByRole("heading", { name: "Export it" })).toBeVisible();
  // What changed isn't its pull request's reason (that's in its chip): a draft is all new.
  await expect(owner.getByRole("group", { name: "What changed" })).toHaveCount(0);
  await expect(view.getByRole("insertion").getByRole("listitem")).toHaveText(["Open Settings.", "Pick Export."]);
  // Its steps numbered, as written.
  await expect(view.getByRole("insertion").locator("ol > li")).toHaveCount(2);
  await expect(view.getByRole("insertion").locator("strong")).toHaveText(["Settings", "Export"]);
  // All of it one change: nothing to step between.
  await expect(view.getByText(/of 1$/)).toHaveCount(0);
  await expect(view.getByRole("button", { name: "Next change" })).toHaveCount(0);
  await expect(view.locator('[data-change="0"]')).not.toHaveAttribute("data-current");
  await checkpoint(owner, "autopilot-new-article");
  const page = owner.url();
  // A pick is this draft's only: picked here, the next one opened from the list shows its own place, and back here,
  // this one's (nothing was approved).
  await owner.getByRole("combobox", { name: "Collection" }).click();
  await owner.getByRole("option", { name: "No collection" }).click();
  await expect(owner.getByRole("combobox", { name: "Collection" })).toHaveText(/^No collection/);
  await help.getByRole("link", { name: nextDraft }).click();
  await expect(owner.getByRole("heading", { name: nextDraft, level: 1 })).toBeVisible();
  await expect(owner.getByRole("combobox", { name: "Collection" })).toHaveText(/^In a new collection, Imports/);
  await help.getByRole("link", { name: draft }).click();
  await expect(owner.getByRole("heading", { name: draft, level: 1 })).toBeVisible();
  await expect(owner.getByRole("combobox", { name: "Collection" })).toHaveText(/^In Billing, after “Invoices”/);

  // On a phone: the list first, right under the page's title; a page opens in its place, with the way back.
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(`/app/${slug}/code-changes`);
  const phoneList = owner.getByRole("complementary", { name: "Changes" });
  const title = (await owner.getByRole("heading", { name: "Code changes", level: 1 }).boundingBox())!;
  expect((await phoneList.boundingBox())!.y - (title.y + title.height)).toBeLessThan(80);
  await expect(phoneList.getByRole("link", { name: draft })).toBeInViewport();
  await checkpoint(owner, "autopilot-list-phone", { fullPage: false });
  await phoneList.getByRole("link", { name: draft }).click();
  // Its pane header's heading is for screen readers on phones; its way back and its title, large, are on the screen.
  await expect(owner.getByRole("heading", { name: draft, level: 1 })).toBeAttached();
  await expect(owner.locator('[data-slot="pane-header"]').getByRole("link", { name: "Code changes", exact: true })).toBeInViewport();
  await expect(owner.locator("p[aria-hidden]", { hasText: draft })).toBeInViewport();
  await expect(phoneList).toBeHidden();
  // Approve stays at the bottom of the screen.
  await expect(owner.getByRole("button", { name: "Approve and publish" })).toBeInViewport();
  await checkpoint(owner, "autopilot-phone", { fullPage: false });
  await owner.getByRole("link", { name: "Code changes", exact: true }).click();
  await expect(phoneList.getByRole("link", { name: draft })).toBeInViewport();

  // Approved: nothing of it waits now, so the next one to review opens, and focus goes to its row in the list.
  await owner.setViewportSize({ width: 1280, height: 720 });
  await owner.goto(page);
  const changesList = owner.getByRole("complementary", { name: "Changes" });
  await owner.getByRole("button", { name: "More ways to approve" }).click();
  await checkpoint(owner, "autopilot-new-article-approve-menu", { fullPage: false });
  await owner.getByRole("menuitem", { name: "Approve as a draft" }).click();
  await expect(owner.getByText("Draft created")).toBeVisible();
  await expect(owner.getByRole("heading", { name: nextDraft })).toBeVisible();
  // Saved where it said.
  expect(await articlesIn(slug, "Billing")).toEqual(["Invoices", draft, "Refunds"]);
  await expect(changesList.getByRole("tab", { name: "To review 2" })).toHaveAttribute("aria-selected", "true");
  await expect(changesList.getByRole("link", { name: nextDraft })).toBeFocused();
  // The other one opened from the list, then on a phone (no list beside it): dismissing it opens the next again
  // (the same one as before, the list's first), and focus goes to its title.
  await changesList.getByRole("link", { name: lastDraft }).click();
  await expect(owner.getByRole("heading", { name: lastDraft })).toBeVisible();
  // Nowhere said: in no collection, as before.
  await expect(owner.getByRole("combobox", { name: "Collection" })).toHaveText(/^No collection/);
  await owner.setViewportSize({ width: 390, height: 844 });
  // (Not the toast's own "Dismiss".)
  await owner.getByRole("button", { name: "Dismiss", exact: true }).filter({ hasText: "Dismiss" }).click();
  await owner.getByRole("alertdialog", { name: "Dismiss this draft?" }).getByRole("button", { name: "Dismiss" }).click();
  await expect(owner.locator("[data-sonner-toast]").getByText("Dismissed", { exact: true })).toBeVisible();
  // On a phone its title is for screen readers (its pane header shows the way back): focus is on that way back, right
  // before it, on the screen.
  const back = owner.locator('[data-slot="pane-header"]').filter({ has: owner.getByRole("heading", { name: nextDraft, level: 1 }) }).getByRole("link", { name: "Code changes", exact: true });
  await expect(back).toBeFocused();
  await expect(back).toBeInViewport();
  await owner.setViewportSize({ width: 1280, height: 720 });
  // Then undone, from its pull request's chip: the draft is deleted, and its part says who undid it.
  await owner.goto(page);
  const chip = owner.getByRole("list", { name: "Pull requests" }).getByRole("button", { name: new RegExp(`^PR #${number}:`) });
  await chip.click();
  const part = owner.getByRole("dialog").filter({ hasText: "Open on GitHub" });
  await expect(part).toContainText("Approved by Olive Owner");
  // Undo asks first; cancelled, focus is back on its chip.
  await part.getByRole("button", { name: "Undo" }).click();
  await owner.getByRole("alertdialog", { name: `Undo PR #${number}'s draft?` }).getByRole("button", { name: "Cancel" }).click();
  await expect(chip).toBeFocused();
  await chip.click();
  await part.getByRole("button", { name: "Undo" }).click();
  const undo = owner.getByRole("alertdialog", { name: `Undo PR #${number}'s draft?` });
  await expect(undo).toContainText("The draft is deleted.");
  await checkpoint(owner, "autopilot-undo", { fullPage: false });
  await undo.getByRole("button", { name: "Undo" }).click();
  await expect(owner.locator("[data-sonner-toast]").getByText("Undone", { exact: true })).toBeVisible();
  await expect(owner.getByRole("list", { name: "Pull requests" })).toBeFocused();
  await chip.click();
  await expect(part).toContainText("Undone by Olive Owner");
  await owner.goto(`/app/${slug}/help-center`);
  await expect(owner.getByRole("link", { name: draft })).toHaveCount(0);

  // The last one, approved and published on its page into another collection than the new one it says: last in Billing,
  // and nothing's left to review.
  await owner.goto(`/app/${slug}/code-changes`);
  await changesList.getByRole("link", { name: nextDraft }).click();
  await expect(owner.getByRole("combobox", { name: "Collection" })).toHaveText(/^In a new collection, Imports/);
  await owner.getByRole("combobox", { name: "Collection" }).click();
  await expect(owner.getByRole("option")).toHaveText(["In a new collection, Imports", "No collection", "Billing"]);
  await checkpoint(owner, "autopilot-new-article-collection", { fullPage: false });
  await owner.getByRole("option", { name: "Billing" }).click();
  await expect(owner.getByRole("combobox", { name: "Collection" })).toHaveText(/^Billing/);
  await owner.getByRole("button", { name: "Approve and publish" }).click();
  await expect(owner.locator("[data-sonner-toast]").getByText("Published", { exact: true })).toBeVisible();
  // (It moves to Reviewed, which the list shows.)
  await expect(changesList.getByRole("tab", { name: "To review 0" })).toBeVisible();
  await changesList.getByRole("tab", { name: "Reviewed" }).click();
  await expect(changesList.getByRole("region", { name: "Help center" }).getByRole("link", { name: nextDraft })).toBeVisible();
  // (The first was undone.) No Imports collection was made.
  expect(await articlesIn(slug, "Billing")).toEqual(["Invoices", "Refunds", nextDraft]);
  expect(await articlesIn(slug, "Imports")).toEqual([]);
});

test("a new article's draft going out by itself says where it goes, with no picker (only Approve takes one)", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/collections", { name: "Billing" });
  await api("/articles", { title: "Invoices", body: "Invoices.", collection: "billing" });
  const id = await scheduledDraft(slug, "Export your data");
  await placeDraft(slug, "Export your data", { collection: "Billing", after: "Invoices" });
  await owner.goto(`/app/${slug}/code-changes/articles/${id}`);
  await expect(owner.getByRole("heading", { name: "Export your data", level: 1 })).toBeVisible();
  await expect(owner.getByText("A new article, in Billing, after “Invoices”")).toBeVisible();
  await expect(owner.getByRole("combobox", { name: "Collection" })).toHaveCount(0);
  await checkpoint(owner, "autopilot-scheduled-draft-place", { fullPage: false });
});

test("an article edit Autopilot is sure of goes out by itself once the hold passes; Home and the page say when", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const id = randomUUID().slice(0, 8);
  const number = randomInt(1_000, 1_000_000);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const article = `Change the theme ${id}`;
  const { slug: articleSlug } = await api("/articles", { title: article, body: "Pick Light in Settings." });
  await api(`/articles/${articleSlug}/publish`, {});
  const installationId = await connectGithub(owner, slug);
  // Article edits go out by themselves for a new project (Settings → Code changes).
  await owner.goto(`/app/${slug}/settings/code-changes`);
  await expect(owner.getByRole("switch", { name: "Publish article edits" })).toBeChecked();

  const pr = `Add a dark theme ${id}`;
  const summary = `You can now switch to a dark theme in Settings (${id}).`;
  await nextDecision({ audience: { users: 0.95, internal: 0.03, dependencies: 0.01, repository_docs: 0.01 } }, pr);
  await nextDocsAgentAnswer(number, { summary, edits: [{ slug: articleSlug, probability: 0.97 }] });
  // 97% sure: over the bar, so it goes out by itself after the hold.
  await nextModelReply(JSON.stringify({ reason: "It says Light is the only theme.", sections: { "1": "Pick Light, **Dark** or System in Settings." } }), article);
  await nextModelReply(JSON.stringify({ why: "", changelog: "Dark theme", proposals: {} }), pr);
  await mergePullRequest(installationId, { number, title: pr, files: [{ filename: "src/theme.css", patch: "+.dark { --background: #111; }" }] });

  // Its owner is emailed: what goes out by itself and when; Review opens the pull request's activity page.
  await runAutopilot(slug, { emailNow: true });
  const email = await latestEmailTo(owner.email, { subject: new RegExp(`· ${pr}$`) });
  expect(email.from).toContain("Tuti AI");
  expect(email.subject).toBe(`1 goes out in 24 hours · ${pr}`);
  expect(email.text).toMatch(new RegExp(`Out of date ${article}\\s+in 24 hours · \\d+% sure`));
  // The edit as lines: what it takes out, what it puts in.
  expect(email.text).toContain("− Pick Light in Settings.");
  expect(email.text).toContain("+ Pick Light, Dark or System in Settings.");
  // (The changelog line isn't in it: it's written into the running draft by itself, and reviewed there.)
  expect(email.text).not.toContain("Changelog line");
  // Publish now and Stop under what goes out; Review in Tuti opens the pull request's activity page.
  const review = email.text.split(/\s+/).find((word) => word.startsWith(`${APP_URL}/app/${slug}/code-changes/activity/`));
  const acts = email.text.split(/\s+/).filter((word) => word.includes("/act?token="));
  expect(acts).toHaveLength(2);
  await owner.goto(review!);
  await expect(owner.getByRole("heading", { name: pr, level: 1 })).toBeVisible();
  const touched = owner.getByRole("region", { name: "Review changes" }).getByRole("link", { name: new RegExp(article) });
  await expect(touched).toContainText(/Goes out tomorrow at \d/);
  // When it goes out is under the title, which keeps its width (no word cut short): on a phone, and beside the sidebar
  // and Autopilot's list at 1024px.
  for (const [width, height] of [[390, 844], [1024, 768]] as const) {
    await owner.setViewportSize({ width, height });
    const articleTitle = (await touched.getByText(article, { exact: true }).boundingBox())!;
    expect((await touched.getByText(/^Goes out tomorrow at \d/).boundingBox())!.y).toBeGreaterThanOrEqual(articleTitle.y + articleTitle.height - 1);
  }
  await checkpoint(owner, "autopilot-activity-scheduled-1024");
  await owner.setViewportSize({ width: 1280, height: 720 });
  await touched.click();
  await expect(owner.getByRole("heading", { name: article, level: 1 })).toBeVisible();
  const articleReview = owner.url();

  // Home has it in a lane of its own, labelled with when it goes out, with Stop and Publish now; the list and the page say when.
  await owner.goto(`/app/${slug}`);
  const going = owner.getByRole("region", { name: /^(In \d+ hours?|Tomorrow)$/ });
  await expect(going.getByRole("heading", { name: "Tuti AI will publish 1 update" })).toBeVisible();
  const catchUp = going.getByRole("listitem").filter({ hasText: article });
  await expect(catchUp.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(catchUp.getByRole("link", { name: article })).toHaveAttribute("href", new RegExp(`/code-changes/articles/`));
  // On a phone, Stop and Publish now go under the title, within the screen.
  await owner.setViewportSize({ width: 390, height: 844 });
  const articleTitle = (await catchUp.getByRole("link", { name: article }).boundingBox())!;
  const publish = (await catchUp.getByRole("button", { name: "Publish now" }).boundingBox())!;
  expect(publish.y).toBeGreaterThanOrEqual(articleTitle.y + articleTitle.height - 1);
  expect(publish.x + publish.width).toBeLessThanOrEqual(390);
  await checkpoint(owner, "home-scheduled-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });
  await owner.goto(articleReview);
  await expect(owner.getByRole("complementary", { name: "Changes" }).getByRole("listitem").filter({ hasText: article })).toContainText(/Goes out tomorrow at \d/);
  // The list and the page both say when; its chip's popover says it goes out by itself.
  await expect(owner.getByText(/^Goes out tomorrow at \d/)).toHaveCount(2);
  const chip = owner.getByRole("list", { name: "Pull requests" }).getByRole("button", { name: `PR #${number}: ${pr}` });
  await chip.click();
  const part = owner.getByRole("dialog").filter({ hasText: pr });
  await expect(part).toContainText("Goes out by itself");
  await owner.keyboard.press("Escape");
  // Publish now, Stop, and Dismiss beside them (it needn't wait to be taken out).
  await expect(owner.getByRole("button", { name: "Publish now" })).toBeVisible();
  await expect(owner.getByRole("button", { name: "Stop" })).toBeVisible();
  // (Not the email banner's own "Dismiss".)
  await expect(owner.getByRole("button", { name: "Dismiss", exact: true }).filter({ hasText: "Dismiss" })).toBeVisible();
  await checkpoint(owner, "autopilot-scheduled");

  // The hold passes (the minute, run by hand): checked again, it goes out, as Autopilot's own.
  // (It runs for every project, journeys running beside this one too: what it did here is checked below.)
  await runAutopilot(slug, { dueNow: true });
  await owner.reload();
  await chip.click();
  await expect(part).toContainText("Published by Tuti AI");
  const portalArticle = await owner.context().newPage();
  await portalArticle.goto(`${portalUrl(slug)}/help/${articleSlug}`);
  await expect(portalArticle.getByText("Pick Light, Dark or System in Settings.")).toBeVisible();
  await portalArticle.close();
});

test("updates going out by themselves: Dismiss beside Stop on an article's and a post's; stopped, each says who and when it would have gone out", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const id = randomUUID().slice(0, 8);
  const number = randomInt(1_000, 1_000_000);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const article = `Change the theme ${id}`;
  const { slug: articleSlug } = await api("/articles", { title: article, body: "Pick Light in Settings." });
  await api(`/articles/${articleSlug}/publish`, {});
  const installationId = await connectGithub(owner, slug);
  const users = { users: 0.95, internal: 0.03, dependencies: 0.01, repository_docs: 0.01 };
  // (Every post there is gets asked about: each pull request leaves the others as they are.)
  const leaves = { post: { effect: { resolves: 0.01, moves_forward: 0.01, related: 0.01, unrelated: 0.97 } } };

  // An article's edit, sure of it (97%): it goes out by itself after the hold.
  const pr = `Add a dark theme ${id}`;
  const summary = `You can now switch to a dark theme in Settings (${id}).`;
  await nextDecision({ audience: users }, pr);
  await nextDocsAgentAnswer(number, { summary, edits: [{ slug: articleSlug, probability: 0.97 }] });
  await nextModelReply(JSON.stringify({ reason: "It says Light is the only theme.", sections: { "1": "Pick Light, **Dark** or System in Settings." } }), article);
  await nextModelReply(JSON.stringify({ why: "", changelog: "Dark theme", proposals: {} }), pr);
  await mergePullRequest(installationId, { number, title: pr });
  // Two posts' progress updates, sure of them too: they go out by themselves as well.
  const posts = [`Recurring events ${id}`, `Week numbers ${id}`];
  for (const [i, title] of posts.entries()) {
    await api("/posts", { board: "feature-requests", title });
    // (Neither names the post: each decision is scripted by what its own request holds.)
    const next = `Calendar update ${i + 1} ${id}`;
    const nextSummary = `Calendar update ${i + 1} is out (${id}).`;
    await similar(nextSummary, title, 0.95);
    await nextDecision({ audience: users }, next);
    await nextDocsAgentAnswer(number + 1 + i, { summary: nextSummary });
    await nextDecision({ effect: { resolves: 0.01, moves_forward: 0.97, related: 0.01, unrelated: 0.01 } }, title);
    for (const other of posts.slice(0, i)) {
      await nextDecision(leaves.post, other);
    }
    await nextModelReply(JSON.stringify({ why: "", changelog: next, proposals: { p1: { reason: `${title} is out.`, comment: `${title} are out.` } } }), next);
    await mergePullRequest(installationId, { number: number + 1 + i, title: next });
  }
  // A customer asked for the second: going out by itself it emails nobody, but a teammate's Publish now emails them.
  await api("/posts/2/vote", { voted: true, author: { id: "e2e-ada", name: "Ada", email: `e2e-ada-${id}@example.com` } });
  await runAutopilot(slug);
  const list = owner.getByRole("complementary", { name: "Changes" });
  // (Its own row, not its board's, which holds it.)
  const rowOf = (title: string) => list.getByRole("listitem").filter({ hasText: title }).last();
  // (The bars' own Dismiss, not the email banner's.)
  const dismiss = () => owner.getByRole("button", { name: "Dismiss", exact: true }).filter({ hasText: "Dismiss" });

  // The article's: when it goes out, with Dismiss beside Stop and Publish now. Stopped, its bar says who stopped it and
  // when it would have gone out, beside Approve; its row says who.
  await owner.goto(`/app/${slug}/code-changes`);
  await list.getByRole("link", { name: article }).click();
  await expect(owner.getByRole("heading", { name: article, level: 1 })).toBeVisible();
  await expect(owner.getByRole("button", { name: "Publish now" })).toBeVisible();
  await expect(dismiss()).toBeVisible();
  await checkpoint(owner, "autopilot-scheduled-dismiss");
  await owner.getByRole("button", { name: "Stop" }).click();
  await expect(owner.getByRole("button", { name: "Approve and publish" })).toBeVisible();
  await expect(owner.getByText(/^Stopped by Olive Owner · would have gone out tomorrow at \d/)).toBeVisible();
  await expect(rowOf(article)).toContainText("Stopped by Olive Owner");
  await expect(rowOf(article)).not.toContainText("Goes out");

  // A post's, stopped: its card says so.
  await list.getByRole("link", { name: posts[0]! }).click();
  await expect(owner.getByRole("heading", { name: posts[0]!, level: 1 })).toBeVisible();
  await owner.getByRole("button", { name: "Stop" }).click();
  await expect(owner.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  const happens = owner.getByRole("region", { name: "What happens to the post" });
  await expect(happens.getByText(/^Stopped by Olive Owner · would have gone out tomorrow at \d/)).toBeVisible();
  await expect(rowOf(posts[0]!)).toContainText("Stopped by Olive Owner");
  await checkpoint(owner, "autopilot-stopped");
  // A comment typed while it waits, never sent, then it goes out by itself again (not from here): its own comment is
  // what shows, and goes, and the one typed is dropped.
  const update = happens.getByRole("textbox", { name: "Progress update on #1" });
  await update.fill("Typed here, never sent.");
  const kept = () => owner.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith("autopilot-comment:")).length);
  expect(await kept()).toBe(1);
  // It's this teammate's: another account signed in on the same tab doesn't see it; back, its typer does.
  const review = owner.url();
  await owner.context().clearCookies();
  await owner.goto("/app/auth/sign-up");
  const otherEmail = `e2e-${randomUUID()}@example.com`;
  await fillSignUp(owner, "Ada Admin", otherEmail);
  await owner.waitForURL((url) => url.pathname !== "/app/auth/sign-up");
  await joinTeam(slug, otherEmail);
  await owner.goto(review);
  await expect(owner.getByRole("heading", { name: posts[0]!, level: 1 })).toBeVisible();
  // (Once the page runs in the browser, where a draft would show: a chip's popover opens only then.)
  await owner.getByRole("list", { name: "Pull requests" }).getByRole("button", { name: /^PR #/ }).first().click();
  await expect(owner.getByRole("dialog")).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(update).toHaveValue(`${posts[0]!} are out.`);
  await owner.context().clearCookies();
  await owner.goto("/app/auth/sign-in");
  await owner.getByLabel("Email").fill(owner.email);
  await owner.getByLabel("Password").fill("correct horse battery staple");
  await owner.getByRole("button", { name: "Sign in", exact: true }).click();
  await owner.waitForURL((url) => url.pathname !== "/app/auth/sign-in");
  await owner.goto(review);
  await expect(update).toHaveValue("Typed here, never sent.");
  await setPostUpdate(slug, posts[0]!, "SCHEDULED");
  await owner.reload();
  await expect(owner.getByRole("button", { name: "Stop" })).toBeVisible();
  // (Dropped once the page runs in the browser, where a draft would show.)
  await expect.poll(kept).toBe(0);
  await expect(update).toHaveValue(`${posts[0]!} are out.`);
  // The same while the page stays open: waiting (as Autopilot left it, not stopped) with a comment typed, it's set to
  // go out by itself meanwhile, the same update (its version unchanged); an Approve refused for it refreshes the page
  // in place, which shows its own comment, not the one typed.
  await setPostUpdate(slug, posts[0]!, "PENDING");
  await owner.reload();
  await expect(owner.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  await update.fill("Typed, then it went out by itself.");
  await setPostUpdate(slug, posts[0]!, "SCHEDULED");
  await owner.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(owner.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(update).toHaveValue(`${posts[0]!} are out.`);
  await expect.poll(kept).toBe(0);

  // The other post's, dismissed from its bar (asking why, as Dismiss does): it's gone from To review.
  await list.getByRole("link", { name: posts[1]! }).click();
  await expect(owner.getByRole("heading", { name: posts[1]!, level: 1 })).toBeVisible();
  await expect(owner.getByRole("button", { name: "Stop" })).toBeVisible();
  // Its status change says no emails (by itself it sends none); Publish now asks first, naming whom it emails.
  await expect(happens).toContainText("Open → In progress");
  await expect(happens).not.toContainText("emails up to");
  await owner.getByRole("button", { name: "Publish now" }).click();
  const publishing = owner.getByRole("alertdialog", { name: "Publish it now?" });
  await expect(publishing).toContainText("Moving the post to In progress emails up to 1 person who asked for it. That can't be taken back.");
  await checkpoint(owner, "autopilot-scheduled-progress-publish", { fullPage: false });
  await publishing.getByRole("button", { name: "Cancel" }).click();
  await expect(publishing).toBeHidden();
  const why = owner.getByRole("dialog").filter({ has: owner.getByRole("textbox", { name: "Why not? (optional)" }) });
  // On a phone, its popover keeps its own width beside the bar's small Dismiss (once it has zoomed in).
  await owner.setViewportSize({ width: 390, height: 844 });
  await dismiss().click();
  await expect.poll(async () => (await why.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(280);
  await checkpoint(owner, "autopilot-scheduled-dismiss-phone", { fullPage: false });
  await owner.keyboard.press("Escape");
  await expect(why).toBeHidden();
  await owner.setViewportSize({ width: 1280, height: 720 });
  await dismiss().click();
  await why.getByRole("button", { name: "Dismiss" }).click();
  await expect(owner.locator("[data-sonner-toast]").getByText("Dismissed", { exact: true })).toBeVisible();
  await expect(list.getByRole("tab", { name: "To review 2" })).toBeVisible();
});

test("an article approved on its page, with the keyboard, when nothing else waits: focus stays on the page, on its pull requests", async ({ browser }) => {
  const id = randomUUID().slice(0, 8);
  const number = randomInt(1_000, 1_000_000);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const article = `Change the theme ${id}`;
  const { slug: articleSlug } = await api("/articles", { title: article, body: "Pick Light in Settings." });
  await api(`/articles/${articleSlug}/publish`, {});
  const installationId = await connectGithub(owner, slug);
  const pr = `Add a dark theme ${id}`;
  const summary = `You can now switch to a dark theme in Settings (${id}).`;
  await nextDecision({ audience: { users: 0.95, internal: 0.03, dependencies: 0.01, repository_docs: 0.01 } }, pr);
  await nextDocsAgentAnswer(number, { summary, edits: [{ slug: articleSlug, probability: 0.92 }] });
  // Under the bar: it waits for the team.
  await nextModelReply(JSON.stringify({ reason: "It says Light is the only theme.", sections: { "1": "Pick Light, **Dark** or System in Settings." } }), article);
  await nextModelReply(JSON.stringify({ why: "", changelog: "Dark theme", proposals: {} }), pr);
  await mergePullRequest(installationId, { number, title: pr });

  await owner.goto(`/app/${slug}/code-changes`);
  await owner.getByRole("complementary", { name: "Changes" }).getByRole("link", { name: article }).click();
  await expect(owner.getByRole("heading", { name: article, level: 1 })).toBeVisible();
  await owner.getByRole("button", { name: "Approve and publish" }).focus();
  // The page comes back slowly (as under load, a minute later here): focus still goes where it's asked.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await owner.route("**/*", async (route) => {
    const headers = route.request().headers();
    if (headers.rsc && !headers["next-action"] && !headers["next-router-prefetch"]) {
      await held;
    }
    await route.fallback();
  });
  await owner.keyboard.press("Enter");
  await expect(owner.locator("[data-sonner-toast]").getByText("Published", { exact: true })).toBeVisible();
  await owner.clock.setFixedTime(Date.now() + 60_000);
  release();
  // The bar and its button are gone: focus is on the pull requests' chip row, whose popovers say it went.
  await expect(owner.getByRole("button", { name: "Approve and publish" })).toHaveCount(0);
  await owner.unrouteAll({ behavior: "ignoreErrors" });
  const chips = owner.getByRole("list", { name: "Pull requests" });
  await expect(chips).toBeFocused();
  await owner.keyboard.press("Tab");
  await expect(chips.getByRole("button", { name: `PR #${number}: ${pr}` })).toBeFocused();
  await owner.keyboard.press("Enter");
  await expect(owner.getByRole("dialog").filter({ hasText: pr })).toContainText("Approved by Olive Owner");
  await owner.keyboard.press("Escape");

  // A teammate's edit published since: the Article view is the article as it is now, while Changes still show what
  // Autopilot's edit changed.
  await api(`/articles/${articleSlug}`, { body: "Pick Light, Dark or System in Settings.\n\nAsk us anything.", publish: true }, "PATCH");
  await owner.reload();
  const view = owner.getByRole("region", { name: "The article" });
  await expect(view.getByRole("deletion").filter({ hasText: "Pick Light in Settings." })).toBeVisible();
  await expect(view.getByText("Ask us anything.")).toHaveCount(0);
  await view.getByRole("tab", { name: "Article" }).click();
  await expect(view.getByText("Ask us anything.")).toBeVisible();

  // Had Autopilot published it by itself and couldn't tell whether it went: the page says to check, crediting nobody.
  await markUnsure(slug, "ARTICLE_EDIT");
  await owner.reload();
  const happened = owner.getByRole("region", { name: "What happened" });
  await expect(happened).toContainText("Couldn't tell whether it went out: check the article before doing it again.");
  await expect(happened).not.toContainText("approved by");
});

test("a pull request's edit to a draft: the review shows what it changes in the draft, and Approve keeps it there, still a draft", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const id = randomUUID().slice(0, 8);
  const number = randomInt(1_000, 1_000_000);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  // A draft the team is writing, never published.
  const draft = `Themes ${id}`;
  const { slug: draftSlug } = await api("/articles", { title: draft, body: "Pick Light in Settings.\n\nThemes apply at once." });
  const installationId = await connectGithub(owner, slug);
  const pr = `Add a dark theme ${id}`;
  await nextDecision({ audience: { users: 0.95, internal: 0.03, dependencies: 0.01, repository_docs: 0.01 } }, pr);
  await nextDocsAgentAnswer(number, { summary: `You can now switch to a dark theme in Settings (${id}).`, edits: [{ slug: draftSlug, probability: 0.92 }] });
  await nextModelReply(JSON.stringify({ reason: "It says Light is the only theme.", sections: { "1": "Pick Light or **Dark** in Settings.\n\nThemes apply at once." } }), draft);
  await nextModelReply(JSON.stringify({ why: "", changelog: "Dark theme", proposals: {} }), pr);
  await mergePullRequest(installationId, { number, title: pr });

  await owner.goto(`/app/${slug}/code-changes`);
  await owner.getByRole("complementary", { name: "Changes" }).getByRole("link", { name: draft }).click();
  await expect(owner.getByRole("heading", { name: draft, level: 1 })).toBeVisible();
  // What the edit changes in the draft, not all of the draft as new.
  const view = owner.getByRole("region", { name: "The article" });
  await expect(view.getByRole("deletion").filter({ hasText: "Pick Light in Settings." })).toBeVisible();
  await expect(view.getByRole("insertion").first().locator("strong")).toHaveText("Dark");
  await expect(owner.getByRole("button", { name: "Approve and publish" })).toHaveCount(0);
  await checkpoint(owner, "autopilot-draft-edit");
  await owner.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(owner.locator("[data-sonner-toast]").getByText("Approved", { exact: true })).toBeVisible();
  // Still a draft, with the edit in it.
  const saved = (await api(`/articles/${draftSlug}`, undefined, "GET")) as unknown as { status: string; body: string };
  expect(saved).toMatchObject({ status: "draft" });
  expect(saved.body).toContain("Pick Light or Dark in Settings.");
});

test("a draft holding a pull request's edit, deleted and restored from Recently deleted: it comes back as a draft with the edit still waiting", async ({ browser }) => {
  const id = randomUUID().slice(0, 8);
  const number = randomInt(1_000, 1_000_000);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const draft = `Themes ${id}`;
  const { slug: draftSlug } = await api("/articles", { title: draft, body: "Pick Light in Settings.\n\nThemes apply at once." });
  const installationId = await connectGithub(owner, slug);
  const pr = `Add a dark theme ${id}`;
  await nextDecision({ audience: { users: 0.95, internal: 0.03, dependencies: 0.01, repository_docs: 0.01 } }, pr);
  await nextDocsAgentAnswer(number, { summary: `You can now switch to a dark theme in Settings (${id}).`, edits: [{ slug: draftSlug, probability: 0.92 }] });
  await nextModelReply(JSON.stringify({ reason: "It says Light is the only theme.", sections: { "1": "Pick Light or **Dark** in Settings.\n\nThemes apply at once." } }), draft);
  await nextModelReply(JSON.stringify({ why: "", changelog: "Dark theme", proposals: {} }), pr);
  await mergePullRequest(installationId, { number, title: pr });
  await expect.poll(() => editStatuses(slug)).toEqual({ [number]: "PENDING" });

  // Deleted, then restored from Recently deleted: its newest version, which has the edit in it, so nothing is taken out.
  await api(`/articles/${draftSlug}`, undefined, "DELETE");
  await owner.goto(`/app/${slug}/help-center#recently-deleted`);
  const recentlyDeleted = owner.getByRole("region", { name: "Recently deleted" });
  await recentlyDeleted.getByRole("button", { name: `Restore “${draft}”` }).click();
  await expect(owner.locator("[data-sonner-toast]").getByText(`Restored “${draft}” as a draft`)).toBeVisible();
  await expect(owner.getByRole("region", { name: "Recently deleted" })).toHaveCount(0);
  // A draft again, the edit in it and still waiting for the team.
  const restored = (await api(`/articles/${draftSlug}`, undefined, "GET")) as unknown as { status: string; body: string };
  expect(restored).toMatchObject({ status: "draft" });
  expect(restored.body).toContain("Pick Light or Dark in Settings.");
  expect(await editStatuses(slug)).toEqual({ [number]: "PENDING" });
});

test("a draft holding a pull request's edit, published from Docs: the dialog says the edit goes live too; one landing while the page is open refuses it, and the page shows it", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const id = randomUUID().slice(0, 8);
  const first = randomInt(1_000, 500_000);
  const second = first + 500_000;
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const draft = `Themes ${id}`;
  const { slug: draftSlug } = await api("/articles", { title: draft, body: "Pick Light in Settings.\n\nThemes apply at once." });
  // A collection to move it into.
  await api("/collections", { name: "Appearance" });
  const installationId = await connectGithub(owner, slug);
  // A pull request's edit lands in the draft, waiting for the team.
  const edits = async (number: number, title: string, text: string) => {
    await nextDecision({ audience: { users: 0.95, internal: 0.03, dependencies: 0.01, repository_docs: 0.01 } }, title);
    await nextDocsAgentAnswer(number, { summary: `Themes changed (${id}).`, edits: [{ slug: draftSlug, probability: 0.92 }] });
    await nextModelReply(JSON.stringify({ reason: "Its themes are out of date.", sections: { "1": text } }), draft);
    await nextModelReply(JSON.stringify({ why: "", changelog: title, proposals: {} }), title);
    await mergePullRequest(installationId, { number, title });
  };
  await edits(first, `Add a dark theme ${id}`, "Pick Light or **Dark** in Settings.\n\nThemes apply at once.");

  await owner.goto(`/app/${slug}/help-center/${draftSlug}`);
  await owner.getByRole("button", { name: "Publish", exact: true }).click();
  const confirm = owner.getByRole("alertdialog", { name: `Publish “${draft}”?` });
  await expect(confirm).toContainText("It includes 1 edit Tuti AI suggested; it goes live too.");
  await checkpoint(owner, "docs-publish-draft-with-autopilot-edit");
  // Another pull request's edit lands while the page is open: publishing what it loaded is refused, and the page reloads
  // to show the draft as it is now.
  await edits(second, `Add a system theme ${id}`, "Pick Light, **Dark** or System in Settings.\n\nThemes apply at once.");
  await confirm.getByRole("button", { name: "Publish" }).click();
  await expect(owner.locator("[data-sonner-toast]").getByText("The article changed since. Reload the page to review it.")).toBeVisible();
  // (The dialog, if still open, hides the page from role queries.)
  await owner.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  const editor = owner.getByRole("textbox", { name: "Article" });
  await expect(editor).toContainText("Pick Light, Dark or System in Settings.");
  expect(((await api(`/articles/${draftSlug}`, undefined, "GET")) as unknown as { status: string }).status).toBe("draft");
  // The teammate's own change, saved: Publish goes on from the version their save left, not the one the page loaded.
  await editor.click();
  await owner.keyboard.press("ControlOrMeta+End");
  await owner.keyboard.type(" On every device.");
  // Not saved yet: Publish asks for a save first (the editor may not show the newest text, and the typing would be lost).
  await owner.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(owner.locator("[data-sonner-toast]").getByText("Save your changes first", { exact: true })).toBeVisible();
  await expect(confirm).toHaveCount(0);
  await owner.getByRole("button", { name: /^(Save|Saved|Saving…)$/ }).filter({ visible: true }).click();
  await expect(owner.getByText("Saved", { exact: true }).first()).toBeVisible();
  await owner.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(confirm).toContainText("It includes 2 edits Tuti AI suggested; they go live too.");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  // Then an earlier version restored, on the same page: the one the second edit left, before the save. It keeps the
  // second edit and takes out the first (the second rewrote its part), said first.
  await owner.getByRole("button", { name: "History", exact: true }).click();
  const history = owner.getByRole("complementary", { name: "Article tools" });
  await history.getByRole("link", { name: /^Saved / }).nth(1).click();
  await owner.getByRole("button", { name: "Restore this version" }).click();
  const restoring = owner.getByRole("alertdialog", { name: "Restore this version?" });
  await restoring.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(restoring).toContainText(`PR #${first}'s edit`);
  await restoring.getByRole("button", { name: "Restore and dismiss" }).click();
  await expect(owner.getByText("Version restored")).toBeVisible();
  // And moved into another collection, in its Settings (a new version too).
  await owner.getByRole("button", { name: "Settings" }).click();
  const settings = owner.getByRole("region", { name: "Article settings" });
  await settings.getByRole("combobox", { name: "Collection" }).click();
  await owner.getByRole("option", { name: "Appearance" }).click();
  await settings.getByRole("button", { name: "Save changes" }).click();
  await expect(settings).toBeHidden();
  // None of the team's own changes (the save, the restore, the move) refuse Publish: only an edit of Autopilot's the
  // page didn't show does. It says what the page has now: the one edit still waiting, which goes live with it.
  await owner.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(confirm).toContainText("It includes 1 edit Tuti AI suggested; it goes live too.");
  await confirm.getByRole("button", { name: "Publish" }).click();
  await expect(owner.locator("[data-sonner-toast]").getByText("Published", { exact: true })).toBeVisible();
  const published = (await api(`/articles/${draftSlug}`, undefined, "GET")) as unknown as { status: string; body: string };
  expect(published.status).toBe("published");
  expect(published.body).toContain("Pick Light, Dark or System in Settings.");
  expect(published.body).not.toContain("On every device.");
  expect(await editStatuses(slug)).toEqual({ [first]: "DISMISSED", [second]: "APPLIED" });
});

test("an editor open as Autopilot's edit lands: saving the same paragraph is refused, the teammate's text kept with the newest beside it; saved again, theirs goes on top", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const id = randomUUID().slice(0, 8);
  const number = randomInt(1_000, 1_000_000);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const article = `Change the theme ${id}`;
  const { slug: articleSlug } = await api("/articles", { title: article, body: "Pick Light in Settings." });
  await api(`/articles/${articleSlug}/publish`, {});
  const installationId = await connectGithub(owner, slug);

  // The teammate opens the editor and rewrites the paragraph…
  await owner.goto(`/app/${slug}/help-center/${articleSlug}`);
  const editor = owner.getByRole("textbox", { name: "Article" });
  await expect(editor).toContainText("Pick Light in Settings.");
  await editor.click();
  await owner.keyboard.press("ControlOrMeta+a");
  await owner.keyboard.type("Pick a theme from the menu in the corner.");

  // …while a pull request's edit to the same paragraph lands in the article's unpublished changes.
  const pr = `Add a dark theme ${id}`;
  const summary = `You can now switch to a dark theme in Settings (${id}).`;
  await nextDecision({ audience: { users: 0.95, internal: 0.03, dependencies: 0.01, repository_docs: 0.01 } }, pr);
  await nextDocsAgentAnswer(number, { summary, edits: [{ slug: articleSlug, probability: 0.92 }] });
  await nextModelReply(JSON.stringify({ reason: "It says Light is the only theme.", sections: { "1": "Pick Light, **Dark** or System in Settings." } }), article);
  await nextModelReply(JSON.stringify({ why: "", changelog: "Dark theme", proposals: {} }), pr);
  await mergePullRequest(installationId, { number, title: pr });

  // The page shows the article as now saved (opening its History re-renders it): their unsaved text stays, and the
  // editor says it was saved since.
  await owner.getByRole("button", { name: "History", exact: true }).click();
  await expect(owner.getByRole("complementary", { name: "Article tools" })).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(owner.getByRole("complementary", { name: "Article tools" })).toBeHidden();
  await expect(editor).toContainText("Pick a theme from the menu in the corner.");
  await expect(owner.getByText("It was saved since you opened it. Your text is kept")).toBeVisible();
  // …then saves: refused, their text still there, the newest shown beside it.
  await owner.getByRole("button", { name: /^(Save|Saved|Saving…)$/ }).filter({ visible: true }).click();
  await expect(owner.getByText("Tuti AI changed the same part of the article since you opened it. Your text is kept")).toBeVisible();
  await expect(editor).toContainText("Pick a theme from the menu in the corner.");
  const newest = owner.getByRole("region", { name: "The newest version, with Tuti AI's edit" });
  await expect(newest).toContainText("Pick Light, Dark or System in Settings.");
  // Its text scrolls in a box the keyboard reaches.
  const box = newest.getByRole("region", { name: "Its text" });
  // In the compact style (docs/design.md, Type scale).
  await expect(box.getByText("Pick Light, Dark or System in Settings.")).toHaveCSS("font-size", "14px");
  await box.focus();
  await expect(box).toBeFocused();
  await checkpoint(owner, "autopilot-editor-refused");

  // Merged by hand, saved again: it goes on top of the newest.
  await editor.click();
  await owner.keyboard.press("ControlOrMeta+End");
  await owner.keyboard.type(" Dark is there too.");
  await owner.getByRole("button", { name: /^(Save|Saved|Saving…)$/ }).filter({ visible: true }).click();
  await expect(owner.getByText("Saved", { exact: true }).first()).toBeVisible();
  await expect(editor).toContainText("Pick a theme from the menu in the corner. Dark is there too.");
  await expect(newest).toHaveCount(0);
});

test("restoring an earlier version while a pull request's edit waits: it says first which edit it takes out, then dismisses it", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const id = randomUUID().slice(0, 8);
  const number = randomInt(1_000, 1_000_000);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const article = `Change the theme ${id}`;
  const { slug: articleSlug } = await api("/articles", { title: article, body: "Pick Light in Settings." });
  await api(`/articles/${articleSlug}/publish`, {});
  const installationId = await connectGithub(owner, slug);
  const pr = `Add a dark theme ${id}`;
  const summary = `You can now switch to a dark theme in Settings (${id}).`;
  await nextDecision({ audience: { users: 0.95, internal: 0.03, dependencies: 0.01, repository_docs: 0.01 } }, pr);
  await nextDocsAgentAnswer(number, { summary, edits: [{ slug: articleSlug, probability: 0.92 }] });
  await nextModelReply(JSON.stringify({ reason: "It says Light is the only theme.", sections: { "1": "Pick Light, **Dark** or System in Settings." } }), article);
  await nextModelReply(JSON.stringify({ why: "", changelog: "Dark theme", proposals: {} }), pr);
  await mergePullRequest(installationId, { number, title: pr });

  // The version before the edit, from the article's history.
  await owner.goto(`/app/${slug}/help-center/${articleSlug}?history`);
  const history = owner.getByRole("complementary", { name: "Article tools" });
  const versions = history.getByRole("link", { name: /^Saved / });
  await expect(versions).toHaveCount(2);
  await versions.nth(1).click();
  await owner.getByRole("button", { name: "Restore this version" }).click();
  const restoring = owner.getByRole("alertdialog", { name: "Restore this version?" });
  await restoring.getByRole("button", { name: "Restore", exact: true }).click();
  // It takes out the pull request's edit: said first, by name.
  await expect(restoring).toContainText(`Restoring this version takes out PR #${number}'s edit, which waits in the unpublished changes: it's dismissed if you restore it`);
  await checkpoint(owner, "autopilot-restore-takes-out", { fullPage: false });
  await restoring.getByRole("button", { name: "Restore and dismiss" }).click();
  await expect(owner.getByText("Version restored")).toBeVisible();
  await expect(owner.getByRole("textbox", { name: "Article" })).toContainText("Pick Light in Settings.");

  // Autopilot's review says it was dismissed, and why.
  await owner.goto(`/app/${slug}/code-changes`);
  await owner.getByRole("complementary", { name: "Changes" }).getByRole("tab", { name: "Reviewed" }).click();
  await owner.getByRole("complementary", { name: "Changes" }).getByRole("link", { name: article }).click();
  await owner.getByRole("list", { name: "Pull requests" }).getByRole("button", { name: new RegExp(`^PR #${number}:`) }).click();
  await expect(owner.getByRole("dialog").filter({ hasText: "Open on GitHub" })).toContainText("Dismissed by Olive Owner: Taken out by restoring an earlier version");
});

test("on Account's notifications, a member picks when they hear of code changes, reached from Code changes' options and its emails; a choice that isn't saved goes back", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  // A member: Settings → Code changes isn't theirs to open, and they can be sent these emails.
  const member = await signUp(browser, APP_URL, "Max Member");
  await joinTeam(slug, member.email, "MEMBER");
  // Code changes' options link to it: there before any code change has come, and by keyboard.
  await member.goto(`/app/${slug}/code-changes`);
  await expect(member.getByText("No code changes yet")).toBeVisible();
  // How it's doing, under Reviewed, is the owners' and admins' (as on Code changes' settings, where it was): not a member's.
  const reviewedTab = (page: typeof member) => page.getByRole("complementary", { name: "Changes" }).getByRole("tab", { name: "Reviewed" });
  await reviewedTab(member).click();
  await expect(member.getByText("Nothing reviewed yet")).toBeVisible();
  await expect(member.getByRole("region", { name: "How it's doing" })).toHaveCount(0);
  await owner.goto(`/app/${slug}/code-changes`);
  await reviewedTab(owner).click();
  const howItsDoing = owner.getByRole("region", { name: "How it's doing" });
  await expect(howItsDoing).toContainText("Nothing has gone out yet.");
  await checkpoint(owner, "code-changes-how-its-doing", { fullPage: false });
  // What "kept as written" means is behind its ⓘ.
  await howItsDoing.getByRole("button", { name: "More about how it's doing" }).click();
  await expect(owner.getByText("Kept as written: not edited before approving, nor undone since. New articles, and drafts finished in the editor, aren't counted.")).toBeVisible();
  await owner.keyboard.press("Escape");
  // An admin sees it too (a teammate of their own: the member's role stays, for what follows).
  const admin = await signUp(browser, APP_URL, "Ada Admin");
  await joinTeam(slug, admin.email, "ADMIN");
  await admin.goto(`/app/${slug}/code-changes`);
  await reviewedTab(admin).click();
  await expect(admin.getByRole("region", { name: "How it's doing" })).toContainText("Nothing has gone out yet.");
  const options = member.getByRole("button", { name: "Code changes options" });
  await options.focus();
  await member.keyboard.press("Enter");
  await expect(member.getByRole("menuitem", { name: "Notification settings" })).toBeVisible();
  await checkpoint(member, "code-changes-options", { fullPage: false });
  await member.keyboard.press("Enter");
  await expect(member).toHaveURL(`${APP_URL}/app/account#code-changes`);
  const emails = member.getByRole("radiogroup", { name: "Emails" });
  const asTheyHappen = member.getByRole("radio", { name: /^As they happen/ });
  const off = member.getByRole("radio", { name: /^Off/ });
  // On the choice as it is, focused, so the keyboard goes on from it.
  await expect(asTheyHappen).toBeChecked();
  await expect(asTheyHappen).toBeFocused();
  await expect(emails).toBeInViewport();
  // Their notifications in one place: each project's new conversations, Code changes' emails, and their phone's.
  const acme = member.getByRole("switch", { name: "Acme", exact: true });
  await expect(acme).toBeChecked();
  const showText = member.getByRole("switch", { name: "Show message text" });
  await expect(showText).toBeChecked();
  await showText.click();
  await expect(member.getByText("Saved", { exact: true }).first()).toBeVisible();
  await member.reload();
  await expect(showText).not.toBeChecked();
  // An option is picked by its label (the radio itself is out of sight).
  const option = (name: string) => emails.locator("label").filter({ hasText: name });
  await option("Off").click();
  await expect(off).toBeChecked();
  await expect(member.getByText("Saved", { exact: true }).first()).toBeVisible();
  await checkpoint(member, "account-notifications");
  await member.reload();
  await expect(off).toBeChecked();
  // While a pick is being saved the options stay focusable, and another pick is saved after it: the last one stays.
  let arrived!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => (arrived = resolve));
  const held = new Promise<void>((resolve) => (release = resolve));
  const holdEmailsSave = async (route: Route) => {
    if (callsTrpc(route.request(), "account.setAutopilotEmails")) {
      arrived();
      await held;
    }
    await route.fallback();
  };
  await member.route("**/api/trpc/**", holdEmailsSave);
  await option("As they happen").click();
  await reached;
  const saving = emails.locator("..");
  await expect(saving).toHaveAttribute("aria-busy", "true");
  const digest = member.getByRole("radio", { name: "Daily digest" });
  await option("Daily digest").click();
  await expect(digest).toBeFocused();
  await expect(digest).toBeChecked();
  release();
  await expect(saving).not.toHaveAttribute("aria-busy", "true");
  await member.unroute("**/api/trpc/**", holdEmailsSave);
  // The emails' "Choose when you hear from it" (`?emails`) lands here too.
  await member.goto(`/app/${slug}/code-changes?emails`);
  await expect(member).toHaveURL(`${APP_URL}/app/account#code-changes`);
  await expect(digest).toBeChecked();
  await expect(member.getByText(/^Daily at 8 am \(/)).toBeVisible();
  // What each choice means is behind the row's ⓘ.
  await member.locator("#code-changes").getByRole("button", { name: "More about this setting" }).click();
  await expect(member.getByText("If you own a project, you still hear what goes out by itself.")).toBeVisible();
  await member.keyboard.press("Escape");
  await expect(member.getByText("If you own a project, you still hear what goes out by itself.")).toBeHidden();
  // On a phone nothing runs off the side, and the choice is under its label.
  await member.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => member.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  const label = (await member.locator("#autopilot-emails").boundingBox())!;
  expect((await emails.boundingBox())!.y).toBeGreaterThanOrEqual(label.y + label.height);
  await checkpoint(member, "account-notifications-phone");
  await member.goto(`/app/${slug}/code-changes`);
  await options.click();
  await expect(member.getByRole("menuitem", { name: "Notification settings" })).toBeVisible();
  await checkpoint(member, "code-changes-options-phone", { fullPage: false });
  // Followed on a phone, the choice is focused.
  await member.getByRole("menuitem", { name: "Notification settings" }).click();
  await expect(member).toHaveURL(`${APP_URL}/app/account#code-changes`);
  await expect(digest).toBeFocused();
  // From the Inbox's options on a short phone screen, the project's row is brought to the middle: the browser's own
  // scroll stops with its switch at the sticky bar's edge, the top of its row under the bar.
  await member.setViewportSize({ width: 390, height: 500 });
  await member.goto(`/app/${slug}/inbox`);
  await member.getByRole("button", { name: "Inbox options" }).click();
  await member.getByRole("menuitem", { name: "Notification settings" }).click();
  await expect(member).toHaveURL(`${APP_URL}/app/account#new-conversations-${slug}`);
  await expect(acme).toBeFocused();
  const rowTopInSight = () =>
    acme.evaluate((input) => {
      const row = input.closest("[data-slot=setting-row]")!;
      const box = row.getBoundingClientRect();
      return document.elementFromPoint(box.x + 16, box.y + 4)?.closest("[data-slot=setting-row]") === row;
    });
  await expect.poll(rowTopInSight).toBe(true);
  await member.setViewportSize({ width: 1280, height: 720 });
  // A malformed address after the # isn't a setting to go to: the page is there all the same, and works. Opened from
  // another page, so it loads (from Account itself it would only scroll).
  await member.goto(`/app/${slug}/inbox`);
  await member.goto("/app/account#%");
  await showText.click();
  await expect(member.getByText("Saved", { exact: true }).first()).toBeVisible();
  await expect(showText).toBeChecked();
  await expect(member.getByRole("heading", { level: 1, name: "Account settings" })).toBeVisible();
  await member.goto("/app/account");
  // Signed out meanwhile (another tab, say): not saved, so it shows what is. Clicked, not check(): it goes back
  // as soon as the save fails, and check() would call that a click that didn't take.
  await member.context().clearCookies();
  await option("As they happen").click();
  await expect(member.getByText("Sign in to do this")).toBeVisible();
  await expect(digest).toBeChecked();
  // So does a switch: off while its save is on its way, back on once it's refused.
  let refuse!: () => void;
  const refused = new Promise<void>((resolve) => (refuse = resolve));
  const holdSwitchSave = async (route: Route) => {
    if (callsTrpc(route.request(), "inbox.newConversationEmails")) {
      await refused;
    }
    await route.fallback();
  };
  await member.route("**/api/trpc/**", holdSwitchSave);
  await acme.click();
  await expect(acme).not.toBeChecked();
  refuse();
  await expect(acme).toBeChecked();
});

test("the email's Approve, clicked signed out: sign in, and it's done; the post is in progress and the article's new version on the portal", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const id = randomUUID().slice(0, 8);
  const number = randomInt(1_000, 1_000_000);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const title = `Dark mode ${id}`;
  await api("/posts", { board: "feature-requests", title });
  const article = `Change the theme ${id}`;
  const { slug: articleSlug } = await api("/articles", { title: article, body: "Pick Light in Settings." });
  await api(`/articles/${articleSlug}/publish`, {});
  const installationId = await connectGithub(owner, slug);

  // Under the bar (95%): the progress update and the article's edit both wait for the team.
  const pr = `Add a dark theme ${id}`;
  const summary = `You can now switch to a dark theme in Settings (${id}).`;
  await similar(summary, title, 0.95);
  await nextDecision({ audience: { users: 0.95, internal: 0.03, dependencies: 0.01, repository_docs: 0.01 } }, pr);
  await nextDocsAgentAnswer(number, { summary, edits: [{ slug: articleSlug, probability: 0.92 }] });
  await nextDecision({ effect: { resolves: 0.05, moves_forward: 0.9, related: 0.04, unrelated: 0.01 } }, title);
  await nextModelReply(
    JSON.stringify({ why: "", changelog: "Dark theme", proposals: { p2: { reason: "Dark mode is part of it.", comment: "Dark mode is on its way: the theme is in Settings now." } } }),
    title,
  );
  await nextModelReply(JSON.stringify({ reason: "It says Light is the only theme.", sections: { "1": "Pick Light, **Dark** or System in Settings." } }), article);
  await mergePullRequest(installationId, { number, title: pr, files: [{ filename: "src/theme.css", patch: "+.dark { --background: #111; }" }] });

  // The email: what needs her, each with Approve.
  await runAutopilot(slug, { emailNow: true });
  const email = await latestEmailTo(owner.email, { subject: new RegExp(`· ${pr}$`) });
  expect(email.subject).toBe(`2 need you · ${pr}`);
  const approves = email.text.split(/\s+/).filter((word) => word.startsWith(`${APP_URL}/app/${slug}/code-changes/`) && word.includes("/act?token="));
  expect(approves).toHaveLength(2);
  const inbox = await (await browser.newContext()).newPage();
  await inbox.setContent(email.html);
  await expect(inbox.getByRole("link", { name: "Approve" })).toHaveCount(2);
  await checkpoint(inbox, "autopilot-email");

  // Clicked on another device, signed out: sign in first, then it's done. (At Autopilot's old address, as in an email
  // sent before the rename: it keeps the button's token through the sign-in.)
  const elsewhere = await (await browser.newContext()).newPage();
  await elsewhere.goto(approves[0]!.replace("/code-changes/", "/autopilot/"));
  await elsewhere.waitForURL("**/sign-in?next=*");
  await elsewhere.getByLabel("Email").fill(owner.email);
  await elsewhere.getByLabel("Password").fill("correct horse battery staple");
  await elsewhere.getByRole("button", { name: "Sign in", exact: true }).click();
  // The progress update first: requests come before articles.
  await expect(elsewhere.getByText(`Approved: Progress update: ${title}. Undo it from its pull request's chip.`)).toBeVisible();
  await checkpoint(elsewhere, "autopilot-email-approved");
  // Signed in now, the next one acts at once; clicked again, it says it's done and does nothing.
  await elsewhere.goto(approves[1]!);
  await expect(elsewhere.getByText(`Approved: Out of date: ${article}. Undo it from its pull request's chip.`)).toBeVisible();
  await elsewhere.goto(approves[1]!);
  await expect(elsewhere.getByText(`Done already: Out of date: ${article} was approved by Olive Owner`, { exact: false })).toBeVisible();

  // The post is in progress with the update, and the portal has the article's new version.
  await elsewhere.goto(`/app/${slug}/p/1`);
  await expect(elsewhere.getByRole("combobox", { name: "Status" })).toContainText("In progress");
  await expect(elsewhere.getByText("Dark mode is on its way: the theme is in Settings now.")).toBeVisible();
  await elsewhere.goto(`${portalUrl(slug)}/help/${articleSlug}`);
  await expect(elsewhere.getByText("Pick Light, Dark or System in Settings.")).toBeVisible();
});

test("pull requests' progress updates on one post are one update: its status change and one comment, each one's part in its chip, approved once, undone whole, dismissed whole", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const id = randomUUID().slice(0, 8);
  const number = randomInt(1_000, 1_000_000);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const title = `Recurring events ${id}`;
  await api("/posts", { board: "feature-requests", title });
  // A customer asked for it too: approving the move to In progress emails them.
  await api("/posts/1/vote", { voted: true, author: { id: "e2e-ada", name: "Ada", email: `e2e-ada-${id}@example.com` } });
  const installationId = await connectGithub(owner, slug);

  // Each pull request moves the post forward, under the bar (95%): they wait for the team, as one update.
  const parts = [
    { number, pr: `Weekly repeats ${id}`, comment: "Weekly repeats are out: pick Repeat on any event." },
    { number: number + 1, pr: `Monthly repeats ${id}`, comment: "Monthly repeats are out too. Yearly ones are next." },
  ];
  const land = async (part: { number: number; pr: string; comment: string }) => {
    const summary = `You can now repeat events (${part.pr}).`;
    await similar(summary, title, 0.95);
    await nextDecision({ audience: { users: 0.95, internal: 0.03, dependencies: 0.01, repository_docs: 0.01 } }, part.pr);
    await nextDocsAgentAnswer(part.number, { summary });
    await nextDecision({ effect: { resolves: 0.05, moves_forward: 0.9, related: 0.04, unrelated: 0.01 } }, title);
    await nextModelReply(JSON.stringify({ why: "", changelog: part.pr, proposals: { p1: { reason: `${part.pr} is part of it.`, comment: part.comment } } }), part.pr);
    await mergePullRequest(installationId, { number: part.number, title: part.pr, files: [{ filename: "src/repeat.ts", patch: "+export const repeat = true;" }] });
  };
  for (const part of parts) {
    await land(part);
  }

  // The post's review: both pull requests' chips, and what happens to the post: its status change and one comment, the
  // newest pull request's (written to replace the one before). No list of updates to pick from.
  await owner.goto(`/app/${slug}/code-changes`);
  const list = owner.getByRole("complementary", { name: "Changes" });
  await expect(list.getByRole("tab", { name: "To review 1" })).toBeVisible();
  await list.getByRole("link", { name: title }).click();
  await expect(owner.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  const chips = owner.getByRole("list", { name: "Pull requests" });
  await expect(chips.getByRole("button", { name: /^PR #/ })).toHaveCount(2);
  const happens = owner.getByRole("region", { name: "What happens to the post" });
  await expect(happens).toContainText("Open → In progress · emails up to 1 person");
  const box = happens.getByRole("textbox", { name: "Progress update on #1" });
  await expect(box).toHaveValue(parts[1]!.comment);
  await expect(owner.getByRole("checkbox")).toHaveCount(0);
  await expect(owner.getByRole("navigation", { name: "Updates" })).toHaveCount(0);
  // Each pull request's part is in its chip. Opened from the keyboard, focus is on the popover itself (no ring on a
  // button nobody picked), named for its pull request; Tab goes on to its first link.
  const secondChip = chips.getByRole("button", { name: `PR #${number + 1}: ${parts[1]!.pr}` });
  await secondChip.focus();
  await owner.keyboard.press("Enter");
  const secondPart = owner.getByRole("dialog", { name: `PR #${number + 1}: ${parts[1]!.pr}` });
  await expect(secondPart).toBeFocused();
  await expect(secondPart).toContainText(`${parts[1]!.pr} is part of it.`);
  await owner.keyboard.press("Tab");
  await expect(secondPart.getByRole("link", { name: "Open on GitHub" })).toBeFocused();
  await owner.keyboard.press("Escape");

  // Its post reaches the team's setting (its author and Ada: 2): the next part waits for its followers, and the card
  // says how many on its status line.
  await owner.goto(`/app/${slug}/settings/code-changes`);
  const reach = owner.getByRole("spinbutton", { name: "A post has at least", exact: true });
  await reach.fill("2");
  await reach.press("Enter");
  await expect(owner.getByText("Code changes' settings saved")).toBeVisible();
  await owner.goBack();

  // A third pull request's part lands (its comment is the one now); the comment edited, then that part dismissed from
  // its chip: the comment is the second's again, not the words edited while the third was in it.
  const third = { number: number + 2, pr: `Yearly repeats ${id}`, comment: "Yearly repeats are out." };
  await land(third);
  await owner.reload();
  await expect(chips.getByRole("button", { name: /^PR #/ })).toHaveCount(3);
  await expect(box).toHaveValue(third.comment);
  await expect(happens.locator("p").first()).toHaveText("Open → In progress · emails up to 1 person · 2 followers");
  await checkpoint(owner, "post-update-three-prs");
  await owner.emulateMedia({ colorScheme: "dark" });
  await checkpoint(owner, "post-update-three-prs-dark");
  await owner.setViewportSize({ width: 390, height: 844 });
  await checkpoint(owner, "post-update-three-prs-phone-dark");
  await owner.emulateMedia({ colorScheme: "light" });
  await checkpoint(owner, "post-update-three-prs-phone");
  // A chip's popover keeps clear of the screen's edges.
  await chips.getByRole("button", { name: `PR #${third.number}: ${third.pr}` }).click();
  // Measured once it has zoomed in (a transform: a box mid-animation is smaller).
  const settled = (dialog: Locator) => dialog.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));
  const chipPopover = owner.getByRole("dialog").filter({ hasText: third.pr });
  await settled(chipPopover);
  const popover = (await chipPopover.boundingBox())!;
  expect(popover.x).toBeGreaterThanOrEqual(16);
  expect(popover.x + popover.width).toBeLessThanOrEqual(390 - 16);
  await owner.keyboard.press("Escape");
  // Dismiss's opens in its place, as wide as it, over neither of the bar's buttons.
  const dismissButton = owner.getByRole("button", { name: "Dismiss", exact: true }).and(owner.locator("[aria-haspopup]"));
  await dismissButton.click();
  const reason = owner.getByRole("dialog").filter({ has: owner.getByRole("textbox", { name: "Why not? (optional)" }) });
  await settled(reason);
  const [button, opened] = [(await dismissButton.boundingBox())!, (await reason.boundingBox())!];
  expect(opened.width).toBeGreaterThanOrEqual(button.width - 1);
  expect(opened.y + opened.height).toBeLessThanOrEqual(button.y + 1);
  await checkpoint(owner, "post-dismiss-phone", { fullPage: false });
  await owner.keyboard.press("Escape");
  await owner.setViewportSize({ width: 1280, height: 720 });
  await box.fill("Edited while the yearly part was in it.");
  await chips.getByRole("button", { name: `PR #${third.number}: ${third.pr}` }).click();
  await owner.getByRole("dialog").filter({ hasText: third.pr }).getByRole("button", { name: "Dismiss" }).click();
  await expect(owner.locator("[data-sonner-toast]").getByText("Dismissed", { exact: true })).toBeVisible();
  await expect(box).toHaveValue(parts[1]!.comment);

  // Approved once: one comment, both pull requests linked, both parts done (each chip says so; the third's, Dismissed).
  // It goes at once (the card says whom moving it emails).
  // While it's on its way, the button keeps focus (disabled, still focusable).
  const releaseApproval = await holdActions(owner);
  await owner.getByRole("button", { name: "Approve", exact: true }).click();
  const approvingNow = owner.getByRole("button", { name: "Approving…" });
  await expect(approvingNow).toHaveAttribute("aria-disabled", "true");
  await expect(approvingNow).toBeFocused();
  await releaseApproval();
  await expect(owner.getByText("Approved", { exact: true })).toBeVisible();
  const happened = owner.getByRole("region", { name: "What happened" });
  await expect(happened).toContainText("In progress · approved by Olive Owner");
  await expect(happened).toContainText(`The team's comment: “${parts[1]!.comment}”`);
  const first = chips.getByRole("button", { name: `PR #${number}: ${parts[0]!.pr}` });
  await first.click();
  await expect(owner.getByRole("dialog").filter({ hasText: parts[0]!.pr })).toContainText("Approved by Olive Owner");
  await owner.keyboard.press("Escape");
  await owner.goto(`/app/${slug}/p/1`);
  await expect(owner.getByRole("combobox", { name: "Status" })).toContainText("In progress");
  await expect(owner.getByText(parts[1]!.comment)).toHaveCount(1);
  for (const part of parts) {
    await expect(owner.getByRole("link", { name: new RegExp(`#${part.number} · ${part.pr}`) })).toBeVisible();
  }

  // Undo, on the page, says first it puts back all of it, for both pull requests. Cancelled, focus goes back to Undo.
  await owner.goBack();
  await happened.getByRole("button", { name: "Undo" }).click();
  await owner.getByRole("alertdialog", { name: /^Undo PR #\d+'s update\?$/ }).getByRole("button", { name: "Cancel" }).click();
  await expect(happened.getByRole("button", { name: "Undo" })).toBeFocused();
  await happened.getByRole("button", { name: "Undo" }).click();
  const undo = owner.getByRole("alertdialog", { name: /^Undo PR #\d+'s update\?$/ });
  await expect(undo).toContainText("It went out as one update with 1 other pull request's part: all of it is undone.");
  await checkpoint(owner, "post-update-undo", { fullPage: false });
  await undo.getByRole("button", { name: "Undo" }).click();
  // (Its toast says Undone, as the page does.)
  await expect(happened).toContainText("Undone · by Olive Owner");
  await expect(happened.getByRole("button", { name: "Undo" })).toHaveCount(0);
  // Its button gone with the refresh, focus is on the pull requests' chip row (as after a chip's Undo), not lost.
  await expect(chips).toBeFocused();
  await owner.goto(`/app/${slug}/p/1`);
  await expect(owner.getByRole("combobox", { name: "Status" })).toContainText("Open");
  await expect(owner.getByText(parts[1]!.comment)).toHaveCount(0);

  // Two more pull requests' parts, dismissed whole from the bar (with why): every part, each chip saying so.
  const more = [
    { number: number + 3, pr: `Daily repeats ${id}`, comment: "Daily repeats are out." },
    { number: number + 4, pr: `Custom repeats ${id}`, comment: "Custom repeats are out." },
  ];
  for (const part of more) {
    await land(part);
  }
  await owner.goto(`/app/${slug}/code-changes`);
  await list.getByRole("link", { name: title }).click();
  await expect(happens.getByRole("textbox", { name: "Progress update on #1" })).toHaveValue(more[1]!.comment);
  // The bar's (a toast's close button is named Dismiss too).
  await owner.getByRole("button", { name: "Dismiss", exact: true }).and(owner.locator("[aria-haspopup]")).click();
  const why = owner.getByRole("dialog").filter({ has: owner.getByRole("textbox", { name: "Why not? (optional)" }) });
  await why.getByRole("textbox", { name: "Why not? (optional)" }).fill("Not this time");
  // Its confirm is an outline button: beside Approve, the one green button stays going ahead.
  await checkpoint(owner, "autopilot-post-dismiss", { fullPage: false });
  await why.getByRole("button", { name: "Dismiss" }).click();
  await expect(happened).toContainText("Dismissed · by Olive Owner");
  await expect(happened).toContainText("Why: Not this time");
  await expect(happened).toContainText("The post is Open.");
  await expect(list.getByRole("listitem").filter({ has: owner.getByRole("link", { name: title }) }).last()).toContainText(/Dismissed.*Dismissed by Olive/);
  await checkpoint(owner, "post-update-dismissed");
  for (const part of more) {
    await chips.getByRole("button", { name: `PR #${part.number}: ${part.pr}` }).click();
    await expect(owner.getByRole("dialog").filter({ hasText: part.pr })).toContainText("Dismissed by Olive Owner: Not this time");
    await owner.keyboard.press("Escape");
  }
});
