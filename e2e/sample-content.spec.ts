import { randomUUID } from "node:crypto";

import type { Browser } from "@playwright/test";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL, portalUrl } from "./env";
import { apiFor, createProject, signUp } from "./helpers";

// Four journeys, each with its own project and sample content: as one, it ran within seconds of its 30 on a slow shard.

/** A project with sample content from Home's "Add sample content" (the setup's is the first journey's), then the team's own post: #4. */
async function sampleProject(browser: Browser) {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.getByRole("button", { name: "Add sample content" }).click();
  await expect(owner.getByText("Sample content added")).toBeVisible();
  // Nothing of its own yet: "Set up your project" is the page's one main button; setup's next step stays an outline.
  await expect(owner.getByRole("region", { name: "Home" }).locator(".bg-primary").and(owner.locator("a, button"))).toHaveText(["Set up your project"]);
  const api = await apiFor(owner, slug);
  await api("/posts", { board: "feature-requests", title: "Single sign-on" });
  return { owner, slug, api };
}

test("sample content from the setup, left out of Home's numbers, removed from Home in one go", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;

  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await owner.goto("/app/new");
  await owner.getByLabel("Name").fill("Acme");
  await owner.getByLabel("URL").fill(slug);
  await owner.getByRole("button", { name: "Create project" }).click();

  // Starting fresh; what will you use: all four, with sample content for them.
  await owner.waitForURL(`**/app/${slug}/setup`);
  await owner.getByRole("button", { name: "Continue" }).click();
  await owner.waitForURL(`**/app/${slug}/setup?step=use`);
  for (const name of ["Inbox", "Feedback", "Changelog", "Help center"]) {
    await expect(owner.getByRole("checkbox", { name: new RegExp(`^${name}`) })).toBeChecked();
  }
  await owner.getByRole("checkbox", { name: /^Add sample content/ }).check();
  await checkpoint(owner, "setup-sample-content");
  await owner.getByRole("button", { name: "Continue" }).click();
  await owner.waitForURL(`**/app/${slug}/setup?step=brand`);
  // The portal beside the next question is opened again: it has the samples.
  await expect(owner.frameLocator('iframe[title="Portal preview"]').getByRole("link", { name: /Export reports to CSV/ })).toBeVisible();
  await owner.getByRole("link", { name: "Skip setup" }).click();
  await owner.waitForURL(`**/app/${slug}`);

  // The team's own post, which removing leaves alone.
  const api = await apiFor(owner, slug);
  await api("/posts", { board: "feature-requests", title: "Single sign-on" });
  // The setup added sample docs, an update and a conversation too: what the removal checks below find gone.
  const listed = async (path: string) => JSON.stringify(await api(path, undefined, "GET"));
  expect(await listed("/collections")).toContain('"Getting started"');
  expect(await listed("/changelog")).toContain("Welcome to our changelog");
  expect(await listed("/conversations")).toContain("Can I export my data?");

  // Home: the sample content to remove, and numbers that leave it out: none of the sample conversation.
  await owner.goto(`/app/${slug}`);
  await expect(owner.getByText(/^Here to try things with, labelled Sample/)).toBeVisible();
  await expect(owner.getByRole("region", { name: "Last 30 days" }).getByRole("group", { name: "Conversations" })).toContainText(/^Conversations\s*0/);
  await checkpoint(owner, "home-sample-content");

  // Removed in one go, once Home has asked (it can't be undone); the team's own post stays.
  await owner.getByRole("button", { name: "Remove sample content" }).click();
  const dialog = owner.getByRole("alertdialog", { name: "Remove the sample content?" });
  await expect(dialog).toContainText("Your own posts, articles and updates stay.");
  await checkpoint(owner, "home-remove-sample-asks");
  await dialog.getByRole("button", { name: "Remove sample content" }).click();
  await expect(owner.getByText("Sample content removed")).toBeVisible();
  // The project has a post of its own: under way, so sample content isn't offered again.
  await expect(owner.getByRole("button", { name: "Add sample content" })).toHaveCount(0);
  await expect(owner.getByRole("button", { name: "Remove sample content" })).toHaveCount(0);
  await checkpoint(owner, "home-sample-removed");
  await owner.goto(`/app/${slug}/feedback?status=all`);
  await expect(owner.getByRole("link", { name: "Single sign-on" })).toBeVisible();
  await expect(owner.getByRole("link", { name: "Dark mode" })).toHaveCount(0);
  await owner.goto(`/app/${slug}/help-center`);
  await expect(owner.getByRole("list", { name: "Articles in Getting started" })).toHaveCount(0);
  await owner.goto(`/app/${slug}/changelog`);
  await expect(owner.getByText("Welcome to our changelog")).toHaveCount(0);
  await owner.goto(`/app/${slug}/inbox`);
  await expect(owner.getByText("Can I export my data?")).toHaveCount(0);
  await checkpoint(owner, "inbox-sample-removed");
});

test("sample posts are labelled Sample in Feedback, complete without emailing, and merge only with each other", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const { owner, slug, api } = await sampleProject(browser);

  const row = (text: string) => owner.getByRole("listitem").filter({ hasText: text });
  await owner.goto(`/app/${slug}/feedback?status=all`);
  for (const title of ["Dark mode", "Export reports to CSV", "Slack notifications"]) {
    await expect(row(title).getByText("Sample", { exact: true })).toBeVisible();
  }
  await expect(row("Single sign-on").getByText("Sample", { exact: true })).toHaveCount(0);
  await checkpoint(owner, "feedback-sample");
  // Completing a sample post emails nobody, and its dialog says so.
  await row("Export reports to CSV").getByRole("button", { name: "Status: Open" }).click();
  await owner.getByRole("menuitemradio", { name: "Completed" }).click();
  const complete = owner.getByRole("alertdialog", { name: "Mark “Export reports to CSV” completed?" });
  await expect(complete).toContainText("Nobody is emailed.");
  await checkpoint(owner, "feedback-sample-complete");
  await complete.getByRole("button", { name: "Cancel" }).click();
  await expect(owner.getByRole("alertdialog")).toHaveCount(0);
  // Sample posts merge with sample ones only: picked with the team's post, there's no Merge; with another sample one, there is.
  await owner.getByRole("checkbox", { name: "Select Dark mode" }).check();
  await owner.getByRole("checkbox", { name: "Select Single sign-on" }).check();
  await expect(owner.getByRole("button", { name: "Merge…" })).toHaveCount(0);
  await owner.getByRole("checkbox", { name: "Select Single sign-on" }).uncheck();
  await owner.getByRole("checkbox", { name: "Select Slack notifications" }).check();
  await expect(owner.getByRole("button", { name: "Merge…" })).toBeVisible();
  await owner.getByRole("button", { name: "Clear" }).click();
  // And a sample post's "Merge into…" lists only the other sample posts, even the team's post most like it ("Darker mode").
  await api("/posts", { board: "feature-requests", title: "Darker mode" });
  await owner.goto(`/app/${slug}/p/1`);
  await owner.getByRole("button", { name: "Merge into…" }).click();
  const mergeInto = owner.getByRole("dialog");
  await expect(mergeInto.getByRole("button", { name: /Export reports to CSV/ })).toBeVisible();
  await expect(mergeInto.getByRole("button", { name: /Single sign-on/ })).toHaveCount(0);
  await expect(mergeInto.getByRole("button", { name: /Darker mode/ })).toHaveCount(0);
  await checkpoint(owner, "sample-merge-into");
  await owner.keyboard.press("Escape");
  await expect(owner.getByRole("dialog")).toHaveCount(0);
});

test("sample articles, updates and conversations are labelled Sample in Docs, the Changelog and the Inbox; a sample update is never announced", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const { owner, slug, api } = await sampleProject(browser);
  const row = (text: string) => owner.getByRole("listitem").filter({ hasText: text });

  await owner.goto(`/app/${slug}/help-center`);
  const collection = owner.getByRole("list", { name: "Articles in Getting started" });
  await expect(collection.getByText("Sample", { exact: true })).toHaveCount(2);
  await expect(collection.getByRole("link", { name: /Create your account/ })).toBeVisible();
  await expect(collection.getByRole("link", { name: /Invite your team/ })).toBeVisible();
  await checkpoint(owner, "docs-sample");
  await owner.goto(`/app/${slug}/changelog`);
  await expect(row("Welcome to our changelog").getByText("Sample", { exact: true })).toBeVisible();
  await checkpoint(owner, "changelog-sample");
  // Published again, a sample update is never announced, and the dialog says so.
  await owner.getByRole("link", { name: "Welcome to our changelog" }).click();
  // Its editor says it's sample content too, beside when it was published.
  await owner.waitForURL(/\/changelog\/\d+$/);
  await expect(owner.locator("p", { hasText: /^Sample Published / }).getByText("Sample", { exact: true })).toBeVisible();
  await owner.getByRole("button", { name: "Unpublish" }).click();
  await expect(owner.getByText("Unpublished", { exact: true })).toBeVisible();
  await owner.getByRole("button", { name: "Publish", exact: true }).click();
  const publish = owner.getByRole("alertdialog", { name: "Publish “Welcome to our changelog”?" });
  await expect(publish).toContainText("Sample updates are published without announcing.");
  await expect(publish.getByRole("button", { name: "Publish and announce" })).toHaveCount(0);
  await checkpoint(owner, "changelog-sample-publish");
  await publish.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(owner.getByText("Published without announcing", { exact: true })).toBeVisible();
  // The team's own update completing their own post, which nobody but the team asked for: Completed, nobody emailed,
  // and the dialog promises no email. (It couldn't take a sample post: those only go with the sample update.)
  const update = (await api("/changelog", { title: "Dark mode is here", body: "Try it in Settings.", posts: [4] })) as unknown as { number: number };
  await owner.goto(`/app/${slug}/changelog/${update.number}`);
  await owner.getByRole("button", { name: "Publish", exact: true }).click();
  const publishOwn = owner.getByRole("alertdialog", { name: "Publish “Dark mode is here”?" });
  await expect(publishOwn).toContainText("It goes on your portal and in your widget, completes 1 post.");
  await expect(publishOwn).not.toContainText("email");
  await checkpoint(owner, "changelog-sample-post-publish");
  await publishOwn.getByRole("button", { name: "Cancel" }).click();
  await owner.goto(`/app/${slug}/inbox`);
  await expect(row("Can I export my data?").getByText("Sample", { exact: true })).toBeVisible();
  await checkpoint(owner, "inbox-sample");
});

test("sample content is labelled Sample on the portal and in the widget, and a sample post promises no email", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const { owner, slug, api } = await sampleProject(browser);
  const row = (text: string) => owner.getByRole("listitem").filter({ hasText: text });

  // On the portal too.
  await owner.goto(`${portalUrl(slug)}/feedback/feature-requests`);
  await expect(row("Dark mode").getByText("Sample", { exact: true })).toBeVisible();
  await checkpoint(owner, "portal-sample");
  // A sample post's page promises no shipped email: no Subscribe, no "You'll hear as it moves forward and when it ships." Seen signed out (the
  // portal's host has its own session cookies, so the team's app session isn't there), who'd otherwise get Subscribe.
  await row("Dark mode").getByRole("link", { name: "Dark mode" }).click();
  await expect(owner.getByRole("heading", { name: "Dark mode", level: 1 })).toBeVisible();
  await expect(owner.getByRole("link", { name: "Sign in" }).first()).toBeVisible();
  await expect(owner.getByRole("link", { name: "Subscribe" })).toHaveCount(0);
  await expect(owner.getByRole("button", { name: "Subscribe" })).toHaveCount(0);
  await expect(owner.getByText("You'll hear as it moves forward and when it ships.")).toHaveCount(0);
  await checkpoint(owner, "portal-sample-post");
  // The portal's docs: the sample collection's card and page say Sample too.
  await owner.goto(`${portalUrl(slug)}/help`);
  const card = owner.getByRole("list", { name: "Collections" }).getByRole("listitem").filter({ hasText: "Getting started" });
  await expect(card.getByText("Sample", { exact: true })).toBeVisible();
  await card.getByRole("link").click();
  await owner.waitForURL("**/help/getting-started");
  await expect(owner.getByRole("heading", { name: "Getting started", level: 1 })).toBeVisible();
  await expect(owner.getByText("Sample", { exact: true })).toBeVisible();
  await checkpoint(owner, "portal-docs-sample-collection");
  // The widget's Updates: the sample update's card says Sample beside its date; once the team's own is the latest, its
  // card doesn't.
  await owner.goto(`${portalUrl(slug)}/widget?tab=whats-new`);
  const sampleCard = owner.getByRole("article", { name: "Welcome to our changelog" });
  await expect(sampleCard.getByText("Sample", { exact: true })).toBeVisible();
  await checkpoint(owner, "widget-whats-new-sample");
  const { number } = await api("/changelog", { title: "CSV export is here", body: "Download any list." });
  await api(`/changelog/${number}/publish`, { announce: false });
  await owner.reload();
  await expect(owner.getByRole("article", { name: "CSV export is here" }).getByText("Sample", { exact: true })).toHaveCount(0);
  // The widget's Home: a sample post among Trending's says Sample too.
  await owner.goto(`${portalUrl(slug)}/widget`);
  await expect(owner.getByRole("region", { name: "Trending" }).getByRole("listitem").filter({ hasText: "Dark mode" }).getByText("Sample", { exact: true })).toBeVisible();
  // The widget's Feedback: a sample post opened in the panel says Sample beside its status.
  await owner.goto(`${portalUrl(slug)}/widget?tab=feedback`);
  await owner.getByRole("region", { name: "Ideas" }).getByRole("link", { name: "Dark mode" }).click();
  await expect(owner.getByRole("article", { name: "Dark mode" }).getByText("Sample", { exact: true })).toBeVisible();
  await checkpoint(owner, "widget-post-sample");
});
