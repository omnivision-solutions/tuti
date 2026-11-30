import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL, portalUrl } from "./env";
import { createProject, signUp } from "./helpers";

test("someone with a Tuti account continues on a portal with it", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  // Ivy is signed in on tuti.so; on Acme's portal she continues with that account.
  const ivy = await signUp(browser, APP_URL, "Ivy");
  await ivy.goto(`${portalUrl(slug)}/sign-in`);
  await checkpoint(ivy, "portal-sign-in");
  await ivy.getByRole("link", { name: "Sign in with Tuti" }).click();
  await expect(ivy.getByText("Continue to Acme")).toBeVisible();
  await expect(ivy.getByText(`Signed in as ${ivy.email}`)).toBeVisible();
  await checkpoint(ivy, "continue-as");
  // "Use another account" shows the sign-in form, though she's signed in.
  await ivy.getByRole("link", { name: "Use another account" }).click();
  await ivy.waitForURL(`${APP_URL}/app/auth/sign-in?**`);
  await expect(ivy.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await ivy.goBack();
  await ivy.getByRole("button", { name: "Continue as Ivy" }).click();
  await ivy.waitForURL(`${portalUrl(slug)}/feedback/feature-requests`);
  await expect(ivy.getByRole("button", { name: "New post" })).toBeVisible();
  await expect(ivy.getByRole("link", { name: "Sign in" })).toHaveCount(0);
  await checkpoint(ivy, "portal-signed-in-as-account");
});
