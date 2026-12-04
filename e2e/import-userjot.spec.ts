import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";
import { FAKE_USERJOT_KEY } from "@tuti/testkit";

import { checkpoints } from "./checkpoint";
import { APP_URL, portalUrl } from "./env";
import { createProject, signUp } from "./helpers";

test("in Settings → Import from UserJot, a bad token is refused on its row, and a good one brings the team as invitations, the users with their traits, their companies, the changelog and the inbox", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Pat Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/import`);
  await owner.getByRole("radio", { name: "UserJot", exact: true }).check();
  await expect(owner.getByRole("link", { name: /^Get your API key.*opens in a new tab/ })).toHaveAttribute("href", "https://feedback.userjot.com/help/articles/rest-api");
  // Only what this import brings so far.
  for (const part of ["Feedback", "Help center"]) {
    await expect(owner.getByRole("checkbox", { name: part, exact: true })).toHaveCount(0);
  }
  for (const part of ["Team", "Contacts", "Changelog", "Inbox", "Profile pictures"]) {
    await owner.getByRole("checkbox", { name: part, exact: true }).check();
  }
  await checkpoint(owner, "settings-userjot");
  await owner.setViewportSize({ width: 390, height: 844 });
  await checkpoint(owner, "settings-userjot-phone");
  await owner.setViewportSize({ width: 1280, height: 800 });

  const key = owner.getByRole("textbox", { name: "API key" });
  await key.fill("uj_live_wrong");
  await owner.getByRole("button", { name: "Start import" }).click();
  const keyRow = owner.locator('[data-slot="setting-row"]').filter({ has: key });
  await expect(keyRow.getByRole("alert")).toHaveText("UserJot didn't accept this API key. Check you copied all of it, or make a new one.");

  await key.fill(FAKE_USERJOT_KEY);
  await owner.getByRole("button", { name: "Start import" }).click();
  const status = owner.getByRole("status").filter({ hasText: "UserJot" });
  await expect(status).toContainText("Imported from UserJot. 2 invitations, 4 contacts, 2 companies, 3 changelog entries, 2 images in the changelog, 3 conversations, 1 attachment, 1 profile picture brought across. Left out: 1 conversation marked as spam; 1 attachment that couldn't be fetched.", { timeout: 30_000 });
  await checkpoint(owner, "settings-userjot-imported");

  // The customer, by their id in the team's app, with their traits.
  await owner.goto(`/app/${slug}/users`);
  await owner.getByRole("link", { name: /Mira Fenwick/ }).first().click();
  await expect(owner.getByText("app-user-42")).toBeVisible();
  await expect(owner.getByText("pro", { exact: true })).toBeVisible();
  await checkpoint(owner, "app-userjot-user");

  // The changelog: the published entry at its date; the scheduled one and the draft not on the portal.
  const visitor = await browser.newPage({ baseURL: portalUrl(slug) });
  await visitor.goto("/changelog");
  await expect(visitor.getByRole("heading", { name: "Dark mode is here" })).toBeVisible();
  await expect(visitor.getByText("Faster sync")).toHaveCount(0);
  await expect(visitor.getByText("Login fix")).toHaveCount(0);
  await checkpoint(visitor, "portal-userjot-changelog");

  // The inbox: Mira's conversation with the AI agent's reply as the AI's, the team's note and reply; spam left out.
  await owner.goto(`/app/${slug}/inbox`);
  // Spam stays out (the status line counted it).
  await owner.getByRole("link", { name: /^Closed/ }).click();
  await expect(owner.getByRole("link", { name: /Your trial/ })).toBeVisible();
  await expect(owner.getByText("Cheap watches")).toHaveCount(0);
  // Snoozed there till 2099, so snoozed here.
  await owner.getByRole("link", { name: /^Snoozed/ }).click();
  await owner.getByRole("link", { name: /Exporting/ }).first().click();
  await expect(owner.getByText("Yes: Settings → Export.", { exact: true })).toBeVisible();
  await expect(owner.getByText("Mira is on the Pro plan.", { exact: true })).toBeVisible();
  await expect(owner.getByText("It's under Settings → Export, as CSV.", { exact: true })).toBeVisible();
  await checkpoint(owner, "app-userjot-inbox");
  await owner.setViewportSize({ width: 390, height: 844 });
  await checkpoint(owner, "app-userjot-inbox-phone");
});
