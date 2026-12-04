import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL, portalUrl } from "./env";
import { createProject, postFeedback, signUp } from "./helpers";

test("the team approves a post held for approval and rejects another from Feedback's Awaiting approval", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  // Everyone outside the team held (Settings → Feedback's setting isn't on this screen).
  await query(`UPDATE project SET moderation = 'EVERYONE_OUTSIDE_TEAM' WHERE slug = $1`, [slug]);

  const ada = await signUp(browser, portalUrl(slug), "Ada");
  await ada.goto("/feedback/feature-requests");
  await postFeedback(ada, "Dark mode");
  await postFeedback(ada, "Buy cheap watches");
  await postFeedback(ada, "Old news");

  // The pill counts them, first; they're listed there alone, with Approve and Reject in place of the status.
  await team.goto(`/app/${slug}/feedback`);
  // Needs triage lists none of them, and says nothing's to triage.
  await expect(team.getByText("Nothing to triage")).toBeVisible();
  const statuses = team.getByRole("navigation", { name: "Statuses" });
  await expect(statuses.getByRole("link", { name: /^Awaiting approval/ })).toContainText("3");
  await statuses.getByRole("link", { name: /^Awaiting approval/ }).click();
  await team.waitForURL(/show=held/);
  const posts = team.getByRole("list", { name: "Posts" });
  await expect(posts.getByRole("listitem")).toHaveCount(3);
  // The menu marks no view: All posts doesn't hold them.
  await expect(team.getByRole("link", { name: /^All posts/ })).not.toHaveAttribute("aria-current");
  await checkpoint(team, "awaiting-approval");
  await team.setViewportSize({ width: 390, height: 844 });
  await checkpoint(team, "awaiting-approval-phone");
  await team.setViewportSize({ width: 1280, height: 720 });

  // Approved meanwhile (by a teammate, say): Reject is refused, and the list shows it gone.
  await query(`UPDATE post SET "heldAt" = NULL WHERE title = 'Old news' AND "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
  await team.getByRole("button", { name: "Reject Old news" }).click();
  await team.getByRole("alertdialog", { name: "Reject “Old news”?" }).getByRole("button", { name: "Reject post" }).click();
  await expect(team.getByText("This post isn't waiting for approval")).toBeVisible();
  await expect(team.getByRole("alertdialog")).toHaveCount(0);
  await expect(posts.getByRole("link", { name: "Old news" })).toHaveCount(0);

  await team.getByRole("button", { name: "Approve Dark mode" }).click();
  await expect(team.getByText("Post approved")).toBeVisible();
  await expect(posts.getByRole("link", { name: "Dark mode" })).toHaveCount(0);
  // Focus goes on to the next held post's Approve, not back to the page's top.
  await expect(team.getByRole("button", { name: "Approve Buy cheap watches" })).toBeFocused();

  // Reject asks first; Cancel keeps it.
  await team.getByRole("button", { name: "Reject Buy cheap watches" }).click();
  const dialog = team.getByRole("alertdialog", { name: "Reject “Buy cheap watches”?" });
  await checkpoint(team, "reject-asks", { fullPage: false });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(posts.getByRole("link", { name: "Buy cheap watches" })).toBeVisible();
  await team.getByRole("button", { name: "Reject Buy cheap watches" }).click();
  await dialog.getByRole("button", { name: "Reject post" }).click();
  await expect(team.getByText("Post rejected")).toBeVisible();
  await expect(team.getByText("Nothing awaiting approval")).toBeVisible();
  // None left: focus on the tab's pill.
  await expect(statuses.getByRole("link", { name: /^Awaiting approval/ })).toBeFocused();

  // The approved one is published: in Needs triage, and on the portal for others; the rejected one is gone.
  await team.goto(`/app/${slug}/feedback`);
  await expect(statuses.getByRole("link", { name: /^Awaiting approval/ })).toHaveCount(0);
  await expect(posts.getByRole("link", { name: "Dark mode" })).toBeVisible();
  await expect(posts.getByRole("link", { name: "Buy cheap watches" })).toHaveCount(0);
  const bo = await signUp(browser, portalUrl(slug), "Bo");
  await bo.goto("/feedback/feature-requests");
  await expect(bo.getByRole("link", { name: "Dark mode" })).toBeVisible();
  await expect(bo.getByRole("link", { name: "Buy cheap watches" })).toHaveCount(0);
});
