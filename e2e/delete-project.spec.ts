import { randomUUID } from "node:crypto";

import type { Route } from "@playwright/test";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL } from "./env";
import { createProject, signUp } from "./helpers";

test("Settings → General's Delete project: owners only, the name typed out, Delete waiting on the export's download or skipping it, then the project is gone", async ({
  browser,
}, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const general = `/app/${slug}/settings/general`;

  // An admin opens General but has no Delete project: it's owners' alone.
  await query(`UPDATE team_member SET role = 'ADMIN' WHERE "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
  await owner.goto(general);
  await expect(owner.getByRole("heading", { name: "General" })).toBeVisible();
  await expect(owner.locator("#delete")).toHaveCount(0);
  await query(`UPDATE team_member SET role = 'OWNER' WHERE "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);

  await owner.reload();
  await checkpoint(owner, "owner's General");
  const trigger = owner.locator("#delete").getByRole("button", { name: "Delete" });
  await trigger.click();
  const dialog = owner.getByRole("alertdialog");
  await expect(dialog).toHaveAccessibleName("Delete Acme?");
  const remove = dialog.getByRole("button", { name: "Delete project" });
  const name = dialog.getByRole("textbox");
  await expect(name).toHaveAccessibleName("Type Acme to confirm");

  // The name alone isn't enough: the export comes first, or skipping it.
  await name.fill("Acme");
  await expect(remove).toBeDisabled();
  const skip = dialog.getByRole("checkbox", { name: "Delete without an export" });
  await skip.check();
  await expect(remove).toBeEnabled();
  await skip.uncheck();
  await expect(remove).toBeDisabled();
  // A disabled Delete stays focusable, so keyboard and screen reader users find it.
  await remove.focus();
  await expect(remove).toBeFocused();

  // Closed and opened again, what was typed stays; focus goes back to Delete.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(name).toHaveValue("Acme");

  // Export: one already building (a teammate's, set up through the database) is the one it shows. The dialog's reads are
  // held from the start (Export itself is a mutation, not held), and let through only when the step says, so none in
  // flight sees a state the step isn't about.
  const exports = async () =>
    query(`SELECT id, state FROM project_export WHERE "projectId" = (SELECT id FROM project WHERE slug = $1) ORDER BY "createdAt" DESC`, [slug]);
  let holding = true;
  const held: Route[] = [];
  await owner.route("**/api/trpc/exports.get**", (route) => void (holding ? held.push(route) : route.continue()));
  const letReadsThrough = async () => {
    holding = false;
    await Promise.all(held.splice(0).map((route) => route.continue()));
  };
  const older = randomUUID();
  await query(`INSERT INTO project_export (id, "projectId", state) SELECT $1, id, 'RUNNING' FROM project WHERE slug = $2`, [older, slug]);
  await dialog.getByRole("button", { name: "Export" }).click();
  await expect(dialog.getByRole("status")).toHaveText("Building…");

  // It stops: the dialog says so, as an error, and offers to try again, which starts a new export.
  await query(`UPDATE project_export SET state = 'FAILED' WHERE id = $1`, [older]);
  await letReadsThrough();
  await expect(dialog.getByRole("status")).toHaveText("The export stopped. Try again.", { timeout: 10_000 });
  await expect(dialog.getByRole("status")).toHaveClass(/text-destructive/);
  holding = true;
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.getByRole("status")).toHaveText("Building…");
  await expect.poll(async () => (await exports()).length).toBe(2);
  const [{ id: retried }] = await exports();
  await expect.poll(async () => (await exports()).find((row) => row.id === retried)?.state, { timeout: 10_000 }).toBe("READY");

  // Meanwhile the teammate exports again on Import & export: the dialog follows that newer one to Ready, and its download
  // lets Delete through.
  const teammate = await owner.context().newPage();
  await teammate.goto(`/app/${slug}/settings/import-export`);
  await teammate.locator("#export").getByRole("button", { name: "Export" }).click();
  await expect.poll(async () => (await exports()).filter((row) => row.state === "READY").length, { timeout: 10_000 }).toBe(2);
  await teammate.close();
  const [{ id: newer }] = await exports();
  await letReadsThrough();
  await owner.unroute("**/api/trpc/exports.get**");
  await expect(dialog.getByRole("status")).toHaveText("Ready", { timeout: 10_000 });
  await expect(dialog.getByRole("link", { name: "Download" })).toHaveAttribute("href", `/app/${slug}/exports/${newer}`);
  // Focus moves from Export to the Download in its place.
  await expect(dialog.getByRole("link", { name: "Download" })).toBeFocused();
  await expect(remove).toBeDisabled();
  await checkpoint(owner, "ready");
  await owner.setViewportSize({ width: 390, height: 844 });
  await checkpoint(owner, "ready on a phone");
  const download = owner.waitForEvent("download");
  await dialog.getByRole("link", { name: "Download" }).click();
  expect((await download).suggestedFilename()).toMatch(/\.zip$/);
  await expect(dialog.getByRole("status")).toHaveText("Downloaded");
  await expect(skip).toHaveCount(0);

  // Renamed by a teammate meanwhile: the old name is refused, and the new one comes in to type; until it's typed,
  // Delete is off again.
  await query(`UPDATE project SET name = 'Acme Co' WHERE slug = $1`, [slug]);
  await remove.click();
  await expect(dialog.getByText("Type the project's name as it is")).toBeVisible();
  await expect(name).toHaveAccessibleName("Type Acme Co to confirm");
  await expect(remove).toBeDisabled();
  await name.fill("Acme Co");
  await expect(dialog.getByText("Type the project's name as it is")).toHaveCount(0);
  await owner.setViewportSize({ width: 1280, height: 720 });
  await remove.click();

  // Deleted: the owner, with no other project, lands on the first run's, and the project is gone.
  await expect(owner.getByText("Acme Co deleted")).toBeVisible();
  await expect(owner.getByText("Create your first project")).toBeVisible();
  // The sidebar's project switcher no longer offers it.
  await expect(owner.locator('[data-sidebar="header"]').getByRole("button", { name: /Acme/ })).toHaveCount(0);
  await expect.poll(() => query(`SELECT id FROM project WHERE slug = $1`, [slug])).toEqual([]);
  await checkpoint(owner, "deleted");
});
