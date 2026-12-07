import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL, portalUrl } from "./env";
import { createProject, newPerson, signUp } from "./helpers";

/** Switched off as Settings will (docs/plan.md ST8), in its database meanwhile. */
const switchOff = (slug: string, ...products: string[]) => query(`UPDATE project SET "productsOff" = $1::"Product"[] WHERE slug = $2`, [products, slug]);

test("an off product leaves the portal: no tab for it, its pages missing, back as it was once it's on", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);

  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.setViewportSize({ width: 1280, height: 800 });
  await visitor.goto("/roadmap");
  const tabs = visitor.getByRole("navigation", { name: "Portal" });
  await expect(tabs.getByRole("link", { name: "Changelog" })).toBeVisible();

  // The changelog off: its tab goes, the others stay.
  await switchOff(slug, "CHANGELOG");
  await visitor.reload();
  await expect(tabs.getByRole("link", { name: "Roadmap" })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Changelog" })).toHaveCount(0);
  await checkpoint(visitor, "changelog-off-no-tab", { fullPage: false });
  // On a phone, the menu's parts: none of it either.
  const phoneMenu = async () => {
    await visitor.setViewportSize({ width: 390, height: 844 });
    await visitor.getByRole("banner").getByRole("button", { name: "Menu" }).click();
    return visitor.getByRole("dialog", { name: "Menu" }).getByRole("navigation", { name: "Portal" });
  };
  const closePhoneMenu = async () => {
    await visitor.keyboard.press("Escape");
    await expect(visitor.getByRole("dialog", { name: "Menu" })).toBeHidden();
    await visitor.setViewportSize({ width: 1280, height: 800 });
  };
  const offMenu = await phoneMenu();
  await expect(offMenu.getByRole("link", { name: "Roadmap" })).toBeVisible();
  await expect(offMenu.getByRole("link", { name: "Changelog" })).toHaveCount(0);
  await closePhoneMenu();

  // Its pages are missing, as an address with no page is, and the page not found offers only what's on.
  expect((await visitor.goto("/changelog"))!.status()).toBe(404);
  await expect(visitor.getByRole("heading", { name: "Page not found" })).toBeVisible();
  const elsewhere = visitor.getByRole("navigation", { name: "Elsewhere" });
  await expect(elsewhere.getByRole("link", { name: "Roadmap" })).toBeVisible();
  await expect(elsewhere.getByRole("link", { name: "Changelog" })).toHaveCount(0);
  await checkpoint(visitor, "changelog-off-page-missing", { fullPage: false });

  // Back on: its page and tab are there again.
  await switchOff(slug);
  expect((await visitor.goto("/changelog"))!.status()).toBe(200);
  await expect(tabs.getByRole("link", { name: "Changelog" })).toBeVisible();
  await expect((await phoneMenu()).getByRole("link", { name: "Changelog" })).toBeVisible();
  await closePhoneMenu();

  // Help center off: the page not found at /help has no header search (nor Ask AI with it), as /help has while it's on.
  const docsSearch = visitor.locator("header [role=search]");
  await visitor.goto("/help");
  await expect(docsSearch).toHaveCount(1);
  // One footer there, DocsLayout's, even with the team's Custom code styling the footer.
  await query(`UPDATE project SET "customCss" = '.portal-footer { display: flex; }' WHERE slug = $1`, [slug]);
  await visitor.reload();
  await expect(visitor.getByRole("contentinfo")).toHaveCount(1);
  await query(`UPDATE project SET "customCss" = '' WHERE slug = $1`, [slug]);
  await switchOff(slug, "HELP_CENTER");
  expect((await visitor.goto("/help"))!.status()).toBe(404);
  await expect(visitor.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(docsSearch).toHaveCount(0);
  // Its footer (with "Powered by tuti"), as on any page not found.
  await expect(visitor.getByRole("contentinfo")).toBeVisible();
});
