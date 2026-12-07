import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL } from "./env";
import { createProject, signUp } from "./helpers";

test("Settings → Import & export's Export: a build's state updates without a reload, a failed one says why and tries again, and a ready one downloads", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const [{ id: projectId }] = await query(`SELECT id FROM project WHERE slug = $1`, [slug]);

  // An export still building, set up through the database: one built inline is over before the page could show it.
  const exportId = randomUUID();
  await query(`INSERT INTO project_export (id, "projectId", state) VALUES ($1, $2, 'RUNNING')`, [exportId, projectId]);
  await owner.goto(`/app/${slug}/settings/import-export`);
  const card = owner.locator("#export");
  // Each state is heard as it changes (the page's status) and shown in the card's last row.
  const status = owner.getByRole("status").filter({ hasText: /Building|Ready|Expired|Try again/ });
  await expect(card.getByText("Building… we'll email you a link.")).toBeVisible();
  await expect(status).toHaveText("Building… we'll email you a link.");
  await expect(card.getByRole("button", { name: "Export" })).toBeDisabled();
  await checkpoint(owner, "building");

  // It fails while the page is open: the page reads it again on its own (every 3 seconds while it builds), and says why.
  await query(`UPDATE project_export SET state = 'FAILED', error = 'Storage refused the file. Try again.' WHERE id = $1`, [exportId]);
  await expect(card.getByText("Storage refused the file. Try again.")).toBeVisible({ timeout: 10_000 });
  await expect(status).toHaveText("Storage refused the file. Try again.");
  await checkpoint(owner, "failed");

  // A start that doesn't get through says so, and can be tried again.
  await owner.route("**/api/trpc/exports.start**", (route) => route.abort(), { times: 1 });
  await card.getByRole("button", { name: "Try again" }).click();
  await expect(card.getByRole("alert")).toHaveText("Something went wrong. Try again.");
  await expect(card.getByRole("button", { name: "Try again" })).toBeEnabled();

  // Trying again builds a new one, which ends ready to download for 7 days (a date in the viewer's time zone).
  await card.getByRole("button", { name: "Try again" }).click();
  await expect(card.getByText(/^Ready until \d{1,2} [A-Z][a-z]+$/)).toBeVisible({ timeout: 10_000 });
  await checkpoint(owner, "ready");
  const download = owner.waitForEvent("download");
  await card.getByRole("link", { name: "Download" }).click();
  expect((await download).suggestedFilename()).toMatch(new RegExp(`^${slug}-export-\\d{4}-\\d{2}-\\d{2}\\.zip$`));

  await owner.setViewportSize({ width: 390, height: 844 });
  await checkpoint(owner, "ready on a phone");

  // Past its 7 days it says so, with nothing to download.
  await query(`UPDATE project_export SET "expiresAt" = now() - interval '1 day' WHERE "projectId" = $1 AND state = 'READY'`, [projectId]);
  await owner.reload();
  await expect(card.getByText(/^Expired on \d{1,2} [A-Z][a-z]+$/)).toBeVisible();
  await expect(card.getByRole("link", { name: "Download" })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Export" })).toBeEnabled();
});
