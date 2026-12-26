import { randomInt, randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL, portalUrl } from "./env";
import { connectGithub } from "./github";
import { apiFor, createProject, signUp } from "./helpers";
import { heldModelReply, modelRequests, nextModelReply, releaseModelReply } from "./model";

test("Verify checks an article against the repository: its history, and its fix approved on the article's review", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const id = randomUUID().slice(0, 8);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const article = `Your team ${id}`;
  const { slug: articleSlug } = await api("/articles", { title: article, body: "Each plan has 5 seats.\n\nPeople are admins or members." });
  await api(`/articles/${articleSlug}/publish`, {});
  // Its own repository: GitHub (the fake) is shared by every journey.
  const repo = `acme/verify-${id}`;
  await connectGithub(owner, slug, { repositories: [{ id: randomInt(1_000_000, 2_000_000_000), fullName: repo }] });
  const snapshot = await fetch(`${process.env.E2E_GITHUB_URL}/_fake/repository`, {
    method: "POST",
    body: JSON.stringify({ repo, commit: "c0ffee1234567", files: { "src/seats.ts": "export const SEATS_PER_PLAN = 10;", "docs/roles.md": "Roles: admin and member." } }),
  });
  expect(snapshot.ok).toBe(true);
  // The files it picks, then what it finds: seats out of date (fixed), roles still true.
  await nextModelReply(JSON.stringify({ files: ["src/seats.ts", "docs/roles.md"] }), article);
  await nextModelReply(
    JSON.stringify({
      statements: [
        { statement: "Every plan has 5 seats for the team", verdict: "outdated", evidence: ["src/seats.ts"], note: "SEATS_PER_PLAN is 10." },
        { statement: "Membership has two permission tiers", source: "People are admins or members.", verdict: "current", evidence: ["docs/roles.md"], note: "Roles are admin and member." },
      ],
      reason: "Plans have 10 seats now, not 5.",
      sections: { "1": "Each plan has 10 seats.\n\nPeople are admins or members." },
    }),
    article,
  );

  // Verify is an icon in the editor's top bar, beside History: a panel whose ⓘ says what it sends where.
  await owner.goto(`/app/${slug}/help-center/${articleSlug}`);
  await owner.getByRole("button", { name: "Verify", exact: true }).click();
  await owner.waitForURL(`**/app/${slug}/help-center/${articleSlug}?verify`);
  const panel = owner.getByRole("complementary", { name: "Article tools" });
  const info = panel.getByRole("button", { name: "How Verify works" });
  await info.click();
  await expect(owner.getByText(/The files it reads go to /)).toBeVisible();
  await info.click();
  await expect(owner.getByText(/The files it reads go to /)).toBeHidden();
  await checkpoint(owner, "verify-panel", { fullPage: false });
  await owner.emulateMedia({ colorScheme: "dark" });
  await checkpoint(owner, "verify-panel-dark", { fullPage: false });
  await owner.emulateMedia({ colorScheme: "light" });
  await panel.locator(".docs-tools-scroll").getByRole("button", { name: "Verify", exact: true }).click();
  const toast = owner.getByText("Verified: 1 out of date, its fix waits for you");
  await expect(toast).toBeVisible();

  // Its history: the commit, what it found (per statement, open; it folds away), and its fix waiting.
  const run = panel.getByRole("region", { name: /^Checked / });
  await expect(run).toContainText(`${repo}@c0ffee1`);
  await expect(run.getByText("Fix ready", { exact: true })).toBeVisible();
  await expect(run).toContainText("“5 seats” becomes “10 seats”");
  const current = run.locator(".docs-current-findings");
  await expect(current).toBeHidden();
  await expect(run.getByText("Still true (1)", { exact: true }).locator("svg")).toHaveCSS("rotate", "none");
  const outdated = run.getByRole("listitem").filter({ hasText: "Every plan has 5 seats for the team" });
  await expect(outdated.getByRole("link", { name: "Review", exact: true })).toBeVisible();
  await expect(run.locator("details").filter({ has: owner.getByText("Still true (1)", { exact: true }) }).last().getByRole("link", { name: "Review", exact: true })).toHaveCount(0);
  await expect(run.getByText("Every plan has 5 seats for the team", { exact: true })).toBeVisible();
  await run.getByText("What it found").click();
  await expect(run.getByText("Every plan has 5 seats for the team", { exact: true })).toBeHidden();
  await run.getByText("What it found").click();
  await expect(run.getByText("Every plan has 5 seats for the team", { exact: true })).toBeVisible();
  await expect(run.getByText("src/seats.ts")).toBeVisible();
  await run.getByRole("button", { name: "Jump to sentence" }).click();
  await expect(owner.getByText("Couldn't find this sentence in the text")).toBeVisible();
  await run.getByText("Still true (1)", { exact: true }).click();
  await run.locator(".docs-current-findings").getByRole("button", { name: "Jump to sentence" }).click();
  await expect(owner.getByRole("textbox", { name: "Article", exact: true })).toBeFocused();
  await expect.poll(() => owner.evaluate(() => window.getSelection()?.toString())).toBe("People are admins or members.");
  // A restored, flagged source paragraph still matches its paraphrased finding: marker text isn't article content.
  const firstParagraph = owner.getByRole("textbox", { name: "Article", exact: true }).locator("p").first();
  await firstParagraph.fill("Each plan has 5 seats.");
  await expect(firstParagraph.locator("[data-finding='1']")).toBeVisible();
  await outdated.getByRole("button", { name: "Jump to sentence" }).click();
  await expect(owner.getByRole("textbox", { name: "Article", exact: true })).toBeFocused();
  await expect.poll(() => owner.evaluate(() => window.getSelection()?.toString())).toContain("Each plan has 5 seats.");
  await firstParagraph.fill("Each plan has 10 seats.");
  // (Without the toast, so the panel's title shows.)
  await checkpoint(owner, "verify-history", { fullPage: false, toasts: false });
  // In dark, and on a phone.
  await owner.emulateMedia({ colorScheme: "dark" });
  await checkpoint(owner, "verify-history-dark", { fullPage: false, toasts: false });
  await owner.setViewportSize({ width: 390, height: 844 });
  // Narrowing the inset closes the card; a click explicitly opens its phone sheet.
  const verifyTool = owner.getByRole("toolbar", { name: "Article tools", exact: true }).getByRole("button", { name: "Verify", exact: true });
  await expect(verifyTool).toHaveAttribute("aria-expanded", "false");
  await verifyTool.click();
  await expect(owner.getByRole("dialog", { name: "Verify", exact: true })).toBeVisible();
  await checkpoint(owner, "verify-history-phone-dark", { fullPage: false, toasts: false });
  await owner.emulateMedia({ colorScheme: "light" });
  await checkpoint(owner, "verify-history-phone", { fullPage: false, toasts: false });
  await owner.getByRole("dialog", { name: "Verify", exact: true }).getByText("Still true (1)", { exact: true }).click();
  await owner.getByRole("dialog", { name: "Verify", exact: true }).locator(".docs-current-findings").getByRole("button", { name: "Jump to sentence" }).click();
  await expect(owner.getByRole("dialog", { name: "Verify", exact: true })).toBeHidden();
  await expect(owner.getByRole("textbox", { name: "Article", exact: true })).toBeFocused();
  await expect.poll(() => owner.evaluate(() => window.getSelection()?.toString())).toBe("People are admins or members.");
  await owner.setViewportSize({ width: 1280, height: 720 });
  await owner.getByRole("button", { name: "Verify", exact: true }).click();

  // Its fix on the article's review: a Verify chip, its part in its popover, approved like a pull request's edit.
  await run.getByRole("link", { name: "Review", exact: true }).click();
  await owner.waitForURL(`**/app/${slug}/code-changes/articles/**`);
  await owner.getByRole("list", { name: "Pull requests" }).getByRole("button", { name: /^Verify: checked c0ffee1/ }).click();
  const part = owner.getByRole("dialog").filter({ hasText: "Its history" });
  await expect(part).toContainText("Plans have 10 seats now, not 5.");
  await expect(part).toContainText("Waits for you");
  await expect(part.getByRole("link", { name: "Its history" })).toHaveAttribute("href", `/app/${slug}/help-center/${articleSlug}?verify`);
  await owner.keyboard.press("Escape");
  await expect(owner.getByRole("insertion").filter({ hasText: "Each plan has 10 seats." })).toBeVisible();
  await checkpoint(owner, "verify-review");
  await owner.emulateMedia({ colorScheme: "dark" });
  await checkpoint(owner, "verify-review-dark");
  await owner.setViewportSize({ width: 390, height: 844 });
  await checkpoint(owner, "verify-review-phone-dark");
  await owner.emulateMedia({ colorScheme: "light" });
  await checkpoint(owner, "verify-review-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });
  await owner.getByRole("button", { name: "Approve and publish" }).click();
  await expect(owner.locator("[data-sonner-toast]").getByText("Published", { exact: true })).toBeVisible();

  const portal = await owner.context().newPage();
  await portal.goto(`${portalUrl(slug)}/help/${articleSlug}`);
  await expect(portal.getByText("Each plan has 10 seats.")).toBeVisible();
});

test("a Verify run under way shows as checking in another tab's panel, and its result replaces it there without a reload", async ({ browser }) => {
  const id = randomUUID().slice(0, 8);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const article = `Plans ${id}`;
  const { slug: articleSlug } = await api("/articles", { title: article, body: "Each plan has 10 seats." });
  await api(`/articles/${articleSlug}/publish`, {});
  const repo = `acme/verify-poll-${id}`;
  await connectGithub(owner, slug, { repositories: [{ id: randomInt(1_000_000, 2_000_000_000), fullName: repo }] });
  const snapshot = await fetch(`${process.env.E2E_GITHUB_URL}/_fake/repository`, { method: "POST", body: JSON.stringify({ repo, commit: "f00dfeed12345", files: { "src/seats.ts": "export const SEATS_PER_PLAN = 10;" } }) });
  expect(snapshot.ok).toBe(true);
  // Its pick held until the test lets it go: the run stays under way meanwhile.
  await heldModelReply(JSON.stringify({ files: ["src/seats.ts"] }), article, `verify-poll-${id}`);
  await nextModelReply(JSON.stringify({ statements: [{ statement: "Each plan has 10 seats", verdict: "current", evidence: ["src/seats.ts"], note: "SEATS_PER_PLAN is 10." }], reason: "", sections: {} }), article);

  await owner.goto(`/app/${slug}/help-center/${articleSlug}?verify`);
  const panel = owner.getByRole("complementary", { name: "Article tools" });
  await panel.locator(".docs-tools-scroll").getByRole("button", { name: "Verify", exact: true }).click();
  // The run exists and is under way once its pick (held) reaches the model: only then is the other tab opened.
  await expect.poll(async () => (await modelRequests()).some((request) => JSON.stringify(request).includes(article))).toBe(true);
  // Another window, signed in as the same person, its panel open while the run goes: its clock the test's and paused (a
  // context's clock is all of its pages', so a window of its own: the first tab's keeps running), so its ask comes only
  // when the test moves it on.
  const other = await (await browser.newContext({ baseURL: APP_URL, storageState: await owner.context().storageState() })).newPage();
  await other.clock.install();
  await other.clock.pauseAt(new Date());
  await other.goto(`/app/${slug}/help-center/${articleSlug}?verify`);
  const otherPanel = other.getByRole("complementary", { name: "Article tools" });
  await expect(otherPanel.getByRole("region", { name: /^Checking… / })).toBeVisible();
  await releaseModelReply(`verify-poll-${id}`);
  // Done (the first tab's Verify answered), then the other tab's next ask (every 5 seconds, VERIFY_POLL_MS): it notices
  // it's over and reads the page again, what it found in place of "Checking…", no reload.
  await expect(owner.getByText("Verified: nothing out of date")).toBeVisible();
  // Its ask's timer exists once the page has hydrated (the text's editor is drawn only then): moved on only after that.
  await expect(other.getByRole("textbox", { name: "Article", exact: true })).toBeVisible();
  // (And a moment: tRPC sends the ask from a timer of its own.)
  await other.clock.runFor(5_100);
  await expect(otherPanel.getByRole("region", { name: /^Checked / })).toContainText(`${repo}@f00dfee`);
  await expect(otherPanel.getByRole("region", { name: /^Checking… / })).toHaveCount(0);
});

test("Verify all says what it will cost first, then shows its progress, opened again while it runs", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const id = randomUUID().slice(0, 8);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const [seats, billing] = [`Seats ${id}`, `Billing ${id}`];
  for (const title of [seats, billing]) {
    const { slug: articleSlug } = await api("/articles", { title, body: "Each plan has 5 seats." });
    await api(`/articles/${articleSlug}/publish`, {});
  }
  const repo = `acme/verify-all-${id}`;
  await connectGithub(owner, slug, { repositories: [{ id: randomInt(1_000_000, 2_000_000_000), fullName: repo }] });
  const snapshot = await fetch(`${process.env.E2E_GITHUB_URL}/_fake/repository`, {
    method: "POST",
    body: JSON.stringify({ repo, commit: "c0ffee1234567", files: { "src/seats.ts": "export const SEATS_PER_PLAN = 10;" } }),
  });
  expect(snapshot.ok).toBe(true);
  const pick = JSON.stringify({ files: ["src/seats.ts"] });
  const check = JSON.stringify({
    statements: [{ statement: "Each plan has 5 seats", verdict: "outdated", evidence: ["src/seats.ts"], note: "SEATS_PER_PLAN is 10." }],
    reason: "Plans have 10 seats now, not 5.",
    sections: { "1": "Each plan has 10 seats." },
  });
  // The first article is checked at once; the second waits in the AI's answer till the journey has seen the progress.
  await nextModelReply(pick, seats);
  await nextModelReply(check, seats);
  await heldModelReply(pick, billing, `verify-all-${id}`);
  await nextModelReply(JSON.stringify({ statements: [{ statement: "Each plan has 5 seats", verdict: "current", evidence: ["src/seats.ts"], note: "" }], reason: "", sections: {} }), billing);

  // Docs' "More actions": Verify all, saying what it will cost before anything runs.
  await owner.goto(`/app/${slug}/help-center`);
  await owner.getByRole("button", { name: "Verify all", exact: true }).click();
  const confirm = owner.getByRole("dialog", { name: "Verify all 2 published articles?" });
  await expect(confirm).toContainText("Articles verified at that commit and unchanged since are skipped.");
  // Credits are on (like Tuti's cloud): about 5 an article before the project has run any, of its 1,000 free.
  await expect(confirm).toContainText("It will cost up to about 10 credits: about 5 an article, what a typical article costs. You have 1,000.");
  await checkpoint(owner, "verify-all-confirm", { fullPage: false });
  await owner.emulateMedia({ colorScheme: "dark" });
  await checkpoint(owner, "verify-all-confirm-dark", { fullPage: false });
  await owner.setViewportSize({ width: 390, height: 844 });
  await checkpoint(owner, "verify-all-confirm-phone-dark", { fullPage: false });
  await owner.emulateMedia({ colorScheme: "light" });
  await checkpoint(owner, "verify-all-confirm-phone", { fullPage: false });
  await owner.setViewportSize({ width: 1280, height: 720 });
  await confirm.getByRole("button", { name: "Verify 2 articles" }).click();

  // Started, it shows how far it's got as it goes, keyboard focus on its Close (the button pressed is gone).
  const progress = owner.getByRole("dialog", { name: "Verifying all articles" });
  await expect(progress.locator('[data-slot="dialog-footer"]').getByRole("button", { name: "Close" })).toBeFocused();
  await expect(progress).toContainText("Checked 1 of 2 articles.");
  await expect(progress.getByRole("progressbar", { name: "Articles checked" })).toHaveAttribute("aria-valuenow", "1");
  await checkpoint(owner, "verify-all-progress", { fullPage: false });
  await owner.emulateMedia({ colorScheme: "dark" });
  await checkpoint(owner, "verify-all-progress-dark", { fullPage: false });
  await owner.setViewportSize({ width: 390, height: 844 });
  await checkpoint(owner, "verify-all-progress-phone-dark", { fullPage: false });
  await owner.emulateMedia({ colorScheme: "light" });
  await checkpoint(owner, "verify-all-progress-phone", { fullPage: false });
  await owner.setViewportSize({ width: 1280, height: 720 });

  // Opened again elsewhere while it runs: the one running, not a new start.
  const other = await owner.context().newPage();
  await other.goto(`/app/${slug}/help-center`);
  await other.getByRole("button", { name: "Verify all", exact: true }).click();
  await expect(other.getByRole("dialog", { name: "Verifying all articles" })).toContainText("Checked 1 of 2 articles.");
  await releaseModelReply(`verify-all-${id}`);

  // Done: what it found, and its fix to review in Autopilot.
  const done = owner.getByRole("dialog", { name: "Verified all articles" });
  await expect(done).toContainText("Checked 2 of 2 articles: 1 article out of date, its fix waits for you.");
  await checkpoint(owner, "verify-all-done", { fullPage: false });
  // The open one catches up as it checks again.
  await expect(other.getByRole("dialog", { name: "Verified all articles" })).toBeVisible();
  await done.getByRole("link", { name: "Review in Code changes" }).click();
  // The first to review opens beside the list: its fix.
  await owner.waitForURL(`**/app/${slug}/code-changes/articles/*`);
  await expect(owner.getByRole("heading", { name: seats, level: 1 })).toBeVisible();
});
