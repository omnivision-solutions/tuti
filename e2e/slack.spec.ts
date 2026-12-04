import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL } from "./env";
import { createProject, signUp } from "./helpers";

test("an admin adds Slack to a project from Settings → Integrations, and removes it", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  // Slack (the fake) is installed next by this browser, on a workspace of this journey's own.
  const installed = await fetch(`${process.env.E2E_SLACK_URL}/_fake/next-install`, {
    method: "POST",
    body: JSON.stringify({ forwardedFor: owner.ip, team: { id: `T-${randomUUID()}`, name: "Acme Corp" }, user: { id: "U-OLIVE" } }),
  });
  expect(installed.ok).toBe(true);

  await owner.goto(`/app/${slug}/settings/integrations`);
  await expect(owner.getByRole("heading", { name: "Slack", exact: true })).toBeVisible();
  await checkpoint(owner, "slack-not-connected");
  // Slack's authorize page sends the browser straight back with a code, as Slack does once the person allows it.
  await owner.getByRole("link", { name: "Add to Slack" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/integrations?slack=connected`);
  await expect(owner.getByRole("heading", { name: "Slack · Acme Corp" })).toBeVisible();
  await checkpoint(owner, "slack-connected");
  // On a phone the workspace and Remove fit beside each other, and nothing reaches past the screen.
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => owner.locator('[data-slot="pane-body"]').last().evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  await checkpoint(owner, "slack-connected-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });

  // Remove asks first.
  await owner.getByRole("button", { name: "Remove" }).click();
  const dialog = owner.getByRole("alertdialog", { name: "Remove Slack?" });
  await expect(dialog.getByText("Tuti's access to Acme Corp is deleted, and another project can add it.")).toBeVisible();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(owner.getByText("Slack removed")).toBeVisible();
  // Focus moves to Add to Slack, which took Remove's place.
  await expect(owner.getByRole("link", { name: "Add to Slack" })).toBeFocused();
  await expect(owner.getByRole("heading", { name: "Slack · Acme Corp" })).toHaveCount(0);

  // Added again, then removed behind this page's back (another admin, elsewhere): its Remove is refused, and the card
  // turns, with focus on Add to Slack.
  await fetch(`${process.env.E2E_SLACK_URL}/_fake/next-install`, {
    method: "POST",
    body: JSON.stringify({ forwardedFor: owner.ip, team: { id: `T-${randomUUID()}`, name: "Acme Corp" }, user: { id: "U-OLIVE" } }),
  });
  await owner.getByRole("link", { name: "Add to Slack" }).click();
  await expect(owner.getByRole("heading", { name: "Slack · Acme Corp" })).toBeVisible();
  const elsewhere = await owner.evaluate(
    (project) => fetch("/api/trpc/slack.remove", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ json: { project } }) }).then((r) => r.status),
    slug,
  );
  expect(elsewhere).toBe(200);
  await owner.getByRole("button", { name: "Remove" }).click();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(owner.getByText("Slack isn't connected")).toBeVisible();
  await expect(owner.getByRole("link", { name: "Add to Slack" })).toBeFocused();
});
