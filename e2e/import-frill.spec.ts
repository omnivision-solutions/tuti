import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";
import { FAKE_FRILL_KEY } from "@tuti/testkit";

import { checkpoints } from "./checkpoint";
import { APP_URL, portalUrl } from "./env";
import { createProject, signUp } from "./helpers";

test("in the first run the team comes from Frill: a bad key is refused, a good one brings its users, ideas (onto a Public board, as picked) and announcements across, bugs kept private", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await owner.goto("/app/new");
  await owner.getByLabel("Name").fill("Acme");
  await owner.getByLabel("URL").fill(slug);
  await owner.getByRole("button", { name: "Create project" }).click();

  // Where are you coming from: Frill, with its key and what it has to bring (no team, help center or inbox).
  await owner.waitForURL(`**/app/${slug}/setup`);
  await owner.getByRole("radio", { name: /^Frill/ }).check();
  await expect(owner.getByRole("link", { name: /^Get your API key.*opens in a new tab/ })).toHaveAttribute("href", "https://app.frill.co/settings/company");
  await expect(owner.getByText("In Frill, Settings → Company.", { exact: true })).toBeVisible();
  await owner.getByText("Choose what to import").click();
  await expect(owner.getByRole("checkbox", { name: /^Team/ })).toHaveCount(0);
  await expect(owner.getByRole("checkbox", { name: /^Help center/ })).toHaveCount(0);
  await expect(owner.getByRole("checkbox", { name: /^Inbox/ })).toHaveCount(0);
  for (const part of ["Contacts", "Feedback", "Changelog", "Profile pictures"]) {
    await expect(owner.getByRole("checkbox", { name: new RegExp(`^${part}`) })).toBeChecked();
  }
  // Each part in a few words, Frill's own: one board of ideas.
  const feedbackBrings = owner.locator('[data-slot="setting-row"]').filter({ has: owner.getByRole("checkbox", { name: /^Feedback/ }) }).locator('[data-slot="brings"]');
  await expect(feedbackBrings).toHaveText("Your ideas, votes and comments, in one board");
  // Frill can't say which ideas were private: asked, a Private board to begin with.
  const where = owner.getByRole("radiogroup", { name: "Ideas from Frill" });
  await expect(where.getByRole("radio", { name: "Private board" })).toBeChecked();
  await where.getByText("Public board").click();
  await expect(where.getByRole("radio", { name: "Public board" })).toBeChecked();
  await checkpoint(owner, "setup-frill");

  const key = owner.getByRole("textbox", { name: "API key" });
  await key.fill("not_a_real_key");
  await owner.getByRole("button", { name: "Import", exact: true }).click();
  await expect(owner.getByText("Frill didn't accept this API key. Check you copied all of it, or make a new one.")).toBeVisible();

  await key.fill(FAKE_FRILL_KEY);
  await owner.getByRole("button", { name: "Import", exact: true }).click();
  const status = owner.getByRole("status").filter({ hasText: "Frill" });
  await expect(status).toContainText(
    "Imported from Frill. 3 contacts, 1 board, 6 posts, 9 votes, 2 comments, 1 note, 2 images, 3 changelog entries, 1 image in the changelog, 1 profile picture brought across.",
    { timeout: 30_000 },
  );
  await expect(status).toContainText("1 post waiting for moderation");
  await checkpoint(owner, "setup-frill-imported");

  // On the portal: the idea with its details, image, date, votes and comment; never the note, nor the private ideas.
  const visitor = await browser.newPage({ baseURL: portalUrl(slug) });
  await visitor.goto("/feedback/feature-requests/dark-mode-1");
  const post = visitor.getByRole("article");
  await expect(post.getByRole("heading", { name: "Dark mode" })).toBeVisible();
  await expect(post.getByText("Night owls need it.")).toBeVisible();
  await expect(post.locator("figure img")).toHaveCount(1);
  await expect(post.locator('time[datetime="2024-01-10T08:00:00.000Z"]')).toBeVisible();
  await expect(visitor.getByRole("link", { name: "Upvote (3 votes), sign in to vote" })).toBeVisible();
  await expect(visitor.getByRole("region", { name: "Comments" }).getByText("Yes please!")).toBeVisible();
  await expect(visitor.getByText("Planning it for June.")).toHaveCount(0);
  await checkpoint(visitor, "portal-frill-post");
  await visitor.goto("/feedback/feature-requests");
  await expect(visitor.getByText("CSV export")).toBeVisible();
  await expect(visitor.getByText("Secret plan")).toHaveCount(0);
  await expect(visitor.getByText("Crash on login")).toHaveCount(0);

  // The changelog: published announcements at their dates, the draft not on the portal.
  await visitor.goto("/changelog");
  await expect(visitor.getByRole("heading", { name: "Dark mode is here" })).toBeVisible();
  await expect(visitor.getByRole("heading", { name: "Faster exports" })).toBeVisible();
  await expect(visitor.getByText("Single sign-on")).toHaveCount(0);
  await checkpoint(visitor, "portal-frill-changelog");

  // In the app: the team's note on the idea.
  await owner.goto(`/app/${slug}/p/1`);
  await expect(owner.getByText("Planning it for June.")).toBeVisible();
  await expect(owner.getByRole("region", { name: "Comments" }).getByRole("listitem").getByText("Internal note", { exact: true })).toBeVisible();
});

test("in Settings → Import & export from Frill, each part says what Frill has, a bad key is refused on the key's row, and ideas go onto the board picked: Private to begin with, Public once picked", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/import-export`);
  await owner.getByRole("radio", { name: "Frill", exact: true }).check();
  // What each part brings, behind its ⓘ, is Frill's: one board of ideas.
  const feedbackRow = owner.locator('[data-slot="setting-row"]').filter({ has: owner.getByRole("checkbox", { name: "Feedback", exact: true }) });
  await feedbackRow.getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText(/^Your ideas, with their statuses, votes, comments and images, in one board;/)).toBeVisible();
  await owner.keyboard.press("Escape");
  // Asked only while Feedback is picked.
  const where = owner.getByRole("radiogroup", { name: "Ideas from Frill" });
  await expect(where).toHaveCount(0);
  await owner.getByRole("checkbox", { name: "Feedback", exact: true }).check();
  await expect(where.getByRole("radio", { name: "Private board" })).toBeChecked();
  // On a phone the two boards fit the card: nothing runs off the side.
  const desktop = owner.viewportSize()!;
  await owner.setViewportSize({ width: 360, height: 800 });
  await expect(where).toBeVisible();
  expect(await owner.locator('[data-slot="pane-body"]').evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect((await where.boundingBox())!.x + (await where.boundingBox())!.width).toBeLessThanOrEqual(360);
  await owner.setViewportSize(desktop);
  // Why it's asked, and what each answer does, behind the ⓘ.
  const row = owner.locator('[data-slot="setting-row"]').filter({ has: where });
  await row.getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText(/Frill doesn't tell Tuti which ideas only some people could see, so a Public board could show private ones\. Private board: each idea is seen only by its author and your team\./)).toBeVisible();
  await owner.keyboard.press("Escape");
  await where.getByText("Public board").click();
  await expect(where.getByRole("radio", { name: "Public board" })).toBeChecked();
  // A key Frill refuses: said under the field, on its row, which is marked invalid; nothing started.
  const key = owner.getByRole("textbox", { name: "API key" });
  await key.fill("not_a_real_key");
  await owner.getByRole("button", { name: "Start import" }).click();
  const keyRow = owner.locator('[data-slot="setting-row"]').filter({ has: key });
  await expect(keyRow.getByRole("alert")).toHaveText("Frill didn't accept this API key. Check you copied all of it, or make a new one.");
  await expect(key).toHaveAttribute("aria-invalid", "true");
  await expect(where.getByRole("radio", { name: "Public board" })).toBeChecked();
  await key.fill(FAKE_FRILL_KEY);
  await owner.getByRole("button", { name: "Start import" }).click();
  await expect(owner.getByRole("status").filter({ hasText: "Frill" })).toContainText("Imported from Frill.", { timeout: 30_000 });

  // Public, as picked: a visitor sees the idea.
  const visitor = await browser.newPage({ baseURL: portalUrl(slug) });
  await visitor.goto("/feedback/feature-requests");
  await expect(visitor.getByText("CSV export")).toBeVisible();
});
