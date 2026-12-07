import { randomUUID } from "node:crypto";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL } from "./env";
import { expect, test } from "./fixtures";
import { createProject, signUp, trpcRequest } from "./helpers";

test("an owner turns guests on and holds everyone outside the team's posts and comments in Settings → Feedback › General", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/feedback`);

  // It opens on Feedback's status and its setup steps, each not done yet a way to where it's done.
  await expect(owner.getByRole("region", { name: "Feedback status" })).toContainText("Feedback is on");
  const setUp = owner.locator("#set-up");
  await expect(setUp).toContainText(/0 of \d done/);
  await expect(setUp.getByRole("link", { name: "Get snippet" })).toHaveAttribute("href", `/app/${slug}/settings/widget`);
  await expect(setUp.getByRole("link", { name: "Set up" })).toHaveAttribute("href", `/app/${slug}/settings/access-sign-in#sso`);
  // Its title describes it: the button alone says only "Set up".
  await expect(setUp.getByRole("link", { name: "Set up" })).toHaveAccessibleDescription("Set up SSO");
  // Single sign-on set up: its step is done, counted, its button gone; the widget's still waits.
  await query(`UPDATE project SET "ssoSecret" = 'e2e-secret' WHERE slug = $1`, [slug]);
  await owner.reload();
  await expect(setUp).toContainText(/1 of \d done/);
  await expect(setUp.locator('[data-slot="setting-row"]').filter({ hasText: "Set up SSO" })).toContainText("Done");
  await expect(setUp.getByRole("link", { name: "Set up" })).toHaveCount(0);
  await expect(setUp.getByRole("link", { name: "Get snippet" })).toBeVisible();

  // Off by default, guests' posts held.
  const guests = owner.getByRole("switch", { name: "Guests can post and vote" });
  const hold = owner.getByRole("combobox", { name: "Hold for approval" });
  const comments = owner.getByRole("switch", { name: "Comments too" });
  await expect(guests).not.toBeChecked();
  await expect(hold).toContainText("Guests");

  let saved = trpcRequest(owner, "feedback.settings");
  await guests.click();
  await saved;
  saved = trpcRequest(owner, "feedback.settings");
  await hold.click();
  await owner.getByRole("option", { name: "Everyone outside the team" }).click();
  await saved;
  saved = trpcRequest(owner, "feedback.settings");
  await comments.click();
  await saved;
  await expect(owner.getByText("Comments are held too")).toBeVisible();

  // Saved: a reload reads them back.
  await owner.reload();
  await expect(guests).toBeChecked();
  await expect(hold).toContainText("Everyone outside the team");
  await expect(comments).toBeChecked();
  await checkpoint(owner, "guests-on", { toasts: false });

  // Off hides Comments too.
  saved = trpcRequest(owner, "feedback.settings");
  await hold.click();
  await owner.getByRole("option", { name: "Off" }).click();
  await saved;
  await expect(comments).toBeHidden();
});

test("on a phone, a private portal's guests switch is off and disabled, saying why", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await query(`UPDATE project SET "portalAccess" = 'PRIVATE' WHERE slug = $1`, [slug]);
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(`/app/${slug}/settings/feedback`);

  const guests = owner.getByRole("switch", { name: "Guests can post and vote" });
  await expect(guests).toBeDisabled();
  await expect(guests).not.toBeChecked();
  await expect(guests).toHaveAccessibleDescription("Your portal is private.");
  // Nothing wider than the phone: the status, the steps' buttons and the cards fit.
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await checkpoint(owner, "private-portal-phone");
});
