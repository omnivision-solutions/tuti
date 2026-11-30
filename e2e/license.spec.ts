import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { CLOUD_URL, STRIPE_PORTAL_LOGIN_URL, TRIAL_URL } from "./env";

test("someone buying a licence sees which installation and project it's for, and buys it with Stripe", async ({ page }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const installation = `e2e-installation-${randomUUID().slice(0, 8)}`;
  const project = `e2e-project-${randomUUID().slice(0, 8)}`;
  // Where "Get a licence" in Branding → Powered by tuti goes, on tuti.so (the cloud's server here: its billing file prices it).
  await page.goto(`${CLOUD_URL}/app/license?installation=${installation}&project=${project}`);
  await expect(page.getByRole("heading", { name: 'Remove "Powered by tuti"' })).toBeVisible();
  await expect(page.getByRole("definition").filter({ hasText: installation })).toBeVisible();
  await expect(page.getByRole("definition").filter({ hasText: project })).toBeVisible();
  await expect(page.getByRole("button", { name: "Buy for $588 a year" })).toBeVisible();
  // Buying is under tuti.so's terms (the marketing site's pages, on the same domain).
  await expect(page.getByText("By buying, you agree to the Terms of Service and Privacy Policy.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
  await checkpoint(page, "license-page");

  // A second tab, open from before it's bought.
  const stale = await page.context().newPage();
  await stale.goto(`${CLOUD_URL}/app/license?installation=${installation}&project=${project}`);
  // Stripe's page (the fake), then back, licensed: the installation's next check gets its key.
  await page.getByRole("button", { name: "Buy for $49 a month" }).click();
  await page.getByRole("button", { name: "Subscribe" }).click();
  await page.waitForURL(/\/license\?.*paid=1/);
  await expect(page.getByRole("status")).toContainText("This project is licensed.");
  // Cancelled in Stripe's customer portal, from the billing file's link.
  await expect(page.getByRole("status")).toContainText("To cancel it, change the card or get invoices, manage your billing with the email you paid with.");
  await expect(page.getByRole("status").getByRole("link", { name: "manage your billing" })).toHaveAttribute("href", STRIPE_PORTAL_LOGIN_URL);
  // A billing file without the link (the trial server's, on the same database): the page says to email instead.
  const trial = await page.context().newPage();
  await trial.goto(`${TRIAL_URL}/app/license?installation=${installation}&project=${project}`);
  await expect(trial.getByRole("status")).toContainText("To cancel it, change the card or get invoices, email hello@tuti.so.");
  await trial.close();
  await expect(page.getByRole("button", { name: "Buy for $49 a month" })).toBeHidden();
  await checkpoint(page, "license-page-licensed");
  // The tab from before: Buy isn't sold twice, and the page shows it's licensed.
  await stale.getByRole("button", { name: "Buy for $49 a month" }).click();
  await expect(stale.getByRole("status")).toContainText("This project is licensed.");
  await expect(stale.getByRole("button", { name: "Buy for $49 a month" })).toBeHidden();
  await stale.close();

  // Without the ids, it says where to start.
  await page.goto(`${CLOUD_URL}/app/license?installation=${installation}`);
  await expect(page.getByText("Open this page from your Tuti")).toBeVisible();
});
