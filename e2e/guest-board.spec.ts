import { randomUUID } from "node:crypto";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL, portalUrl } from "./env";
import { expect, test } from "./fixtures";
import { apiFor, callsTrpc, createProject, newPerson, signUp, trpcRequest } from "./helpers";

test("a guest votes and posts on the portal's board, asked for a name and email once, and sees their held post waiting for approval", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await (await apiFor(owner, slug))("/posts", { board: "feature-requests", title: "Dark mode" });
  // Settings → Feedback's switch is guest-settings.spec.ts's; guests' posts are held, as by default.
  await query(`UPDATE project SET "guestsOn" = true WHERE slug = $1`, [slug]);

  // The first vote asks for a name and email, both optional.
  const guest = await newPerson(browser, portalUrl(slug));
  await guest.goto("/feedback/feature-requests");
  const darkMode = guest.getByRole("listitem").filter({ hasText: "Dark mode" });
  await darkMode.getByRole("button", { name: "Upvote (1 vote)" }).click();
  const asking = guest.getByRole("dialog", { name: "Vote as a guest" });
  await asking.getByLabel("Name (optional)").fill("Sam Guest");
  await checkpoint(guest, "vote-as-guest", { fullPage: false });
  const voted = trpcRequest(guest, "votes.set");
  await asking.getByRole("button", { name: "Upvote" }).click();
  await voted;
  await expect(darkMode.getByRole("button", { name: "Remove vote (2 votes)" })).toBeVisible();

  // Known now: posting asks nothing more. Their post is held, and says so to them.
  await guest.getByRole("button", { name: "New post" }).click();
  const box = guest.getByRole("dialog", { name: "Share an idea" });
  await box.getByLabel("Title").fill("Offline mode");
  await expect(box.getByLabel("Name (optional)")).toBeHidden();
  await box.getByRole("button", { name: "Submit post" }).click();
  await expect(guest.getByText("Sent for approval")).toBeVisible();
  const offline = guest.getByRole("listitem").filter({ hasText: "Offline mode" });
  await expect(offline.getByText("Waiting for approval")).toBeVisible();
  await expect(offline).toContainText("Sam Guest");
  await checkpoint(guest, "held-post", { toasts: false });
  await guest.setViewportSize({ width: 390, height: 844 });
  await checkpoint(guest, "held-post-phone", { toasts: false });

  // Nobody else sees it. A new guest on a phone posts with the name and email fields in the form.
  const other = await newPerson(browser, portalUrl(slug));
  await other.setViewportSize({ width: 390, height: 844 });
  await other.goto("/feedback/feature-requests");
  await expect(other.getByRole("link", { name: "Dark mode" })).toBeVisible();
  await expect(other.getByRole("link", { name: "Offline mode" })).toBeHidden();
  await other.getByRole("button", { name: "New post" }).click();
  const form = other.getByRole("dialog", { name: "Share an idea" });
  await form.getByLabel("Title").fill("Export to CSV");
  await form.getByLabel("Name (optional)").fill("Riley");
  await form.getByLabel("Email (optional)").fill("e2e-riley@example.com");
  await checkpoint(other, "post-as-guest-phone", { fullPage: false });
  await form.getByRole("button", { name: "Submit post" }).click();
  const exported = other.getByRole("listitem").filter({ hasText: "Export to CSV" });
  await expect(exported.getByText("Waiting for approval")).toBeVisible();
  await expect(exported).toContainText("Riley");
});

test("a guest comments and votes on a post's page, asked for a name and email once, and sees their held comment waiting for approval", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await (await apiFor(owner, slug))("/posts", { board: "feature-requests", title: "Dark mode" });
  // Guests' comments held too (Settings → Feedback's "Comments too").
  await query(`UPDATE project SET "guestsOn" = true, "moderateComments" = true WHERE slug = $1`, [slug]);

  // The first comment asks for a name and email, both optional, under the box.
  const guest = await newPerson(browser, portalUrl(slug));
  await guest.goto("/feedback/feature-requests/dark-mode-1");
  await guest.getByRole("textbox", { name: "Comment" }).fill("Me too, please");
  // Images too, as anyone signed in.
  await expect(guest.getByRole("toolbar", { name: "Formatting" }).getByRole("button", { name: "Image" })).toBeVisible();
  await guest.getByLabel("Name (optional)").fill("Sam Guest");
  // An address the server would refuse is refused on the field, before sending.
  const email = guest.getByLabel("Email (optional)");
  await email.fill("e2e-sam@localhost");
  await guest.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(email).toHaveJSProperty("validationMessage", "Enter a valid email");
  await email.fill("e2e-sam@example.com");
  await checkpoint(guest, "comment-as-guest");
  await guest.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(guest.getByText("Sent for approval")).toBeVisible();
  const comment = guest.getByRole("listitem").filter({ hasText: "Me too, please" });
  await expect(comment.getByText("Waiting for approval")).toBeVisible();
  await expect(comment).toContainText("Sam Guest");
  // Known now: neither the box nor the vote asks again.
  await expect(guest.getByLabel("Name (optional)")).toBeHidden();
  const voted = trpcRequest(guest, "votes.set");
  await guest.getByRole("button", { name: "Upvote (1 vote)" }).click();
  await voted;
  // Enabled again once the page's refresh lands.
  await expect(guest.getByRole("button", { name: "Upvoted (2 votes)" })).toBeEnabled();
  await expect(guest.getByRole("dialog")).toBeHidden();
  await checkpoint(guest, "held-comment", { toasts: false });
  await guest.setViewportSize({ width: 390, height: 844 });
  await checkpoint(guest, "held-comment-phone", { toasts: false });

  // Nobody else sees it; a new guest on a phone gets the box with the two fields.
  const other = await newPerson(browser, portalUrl(slug));
  await other.setViewportSize({ width: 390, height: 844 });
  await other.goto("/feedback/feature-requests/dark-mode-1");
  await expect(other.getByRole("button", { name: "Upvote (2 votes)" })).toBeVisible();
  await expect(other.getByText("Me too, please")).toBeHidden();
  await expect(other.getByLabel("Name (optional)")).toBeVisible();
  await checkpoint(other, "comment-box-phone");
});

test("a guest votes on the portal's roadmap, asked for a name and email once", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  await api("/posts", { board: "feature-requests", title: "Offline mode" });
  await query(`UPDATE post SET status = 'PLANNED' WHERE "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
  await query(`UPDATE project SET "guestsOn" = true WHERE slug = $1`, [slug]);

  // On a phone: the first vote asks for a name and email, both optional; the next asks nothing.
  const guest = await newPerson(browser, portalUrl(slug));
  await guest.setViewportSize({ width: 390, height: 844 });
  await guest.goto("/roadmap");
  const darkMode = guest.getByRole("listitem").filter({ hasText: "Dark mode" });
  await darkMode.getByRole("button", { name: "Upvote (1 vote)" }).click();
  const asking = guest.getByRole("dialog", { name: "Vote as a guest" });
  await asking.getByLabel("Name (optional)").fill("Sam Guest");
  await checkpoint(guest, "roadmap-vote-as-guest-phone", { fullPage: false });
  // Saved before the page is opened again.
  const voted = guest.waitForResponse((response) => callsTrpc(response.request(), "votes.set") && response.ok());
  await asking.getByRole("button", { name: "Upvote" }).click();
  await voted;
  await expect(darkMode.getByRole("button", { name: "Remove vote (2 votes)" })).toBeVisible();
  // Another visit: they're known, and their vote is theirs.
  await guest.reload();
  await expect(darkMode.getByRole("button", { name: "Remove vote (2 votes)" })).toBeVisible();
  const offline = guest.getByRole("listitem").filter({ hasText: "Offline mode" });
  const again = guest.waitForResponse((response) => callsTrpc(response.request(), "votes.set") && response.ok());
  await offline.getByRole("button", { name: "Upvote (1 vote)" }).click();
  await again;
  await expect(offline.getByRole("button", { name: "Remove vote (2 votes)" })).toBeEnabled();
  await expect(asking).toBeHidden();
  await checkpoint(guest, "roadmap-voted-phone");
  await guest.setViewportSize({ width: 1280, height: 800 });
  await checkpoint(guest, "roadmap-voted");
});
