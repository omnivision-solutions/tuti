import { randomUUID } from "node:crypto";

import type { Route } from "@playwright/test";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL } from "./env";
import { apiFor, createProject, signUp } from "./helpers";

// docs/plan.md, ST39: an off product leaves the team's app, its sidebar section, ⌘K and Settings group with it, and its
// pages answer as not found; switched back on, it's all back.
test("an off product's sidebar section, ⌘K entries and Settings group go, and its pages are not found", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  // Inbox and Help center switched off in the database (Project.productsOff; General's switches: the next journey).
  const switchOff = (products: string[]) => query(`UPDATE project SET "productsOff" = $2::"Product"[] WHERE slug = $1`, [slug, products]);
  // A language, and a title of the team's on the help center home (German's the team's own first, so nothing asks the model).
  const api = await apiFor(team, slug);
  await api("/languages", { languages: [{ code: "de", newPages: "manual" }] }, "PATCH");
  await api("/docs-home/translations/de", { keepUpToDate: false, title: "Hilfe" }, "PATCH");
  await api("/branding", { docsHome: { title: "Help", subtitle: "" } }, "PATCH");
  await switchOff(["INBOX", "HELP_CENTER"]);

  await team.goto(`/app/${slug}/settings/general`);
  const sidebar = team.locator('[data-slot="sidebar"][data-state]');
  await expect(sidebar.getByRole("link", { name: "Feedback", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Changelog", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: /^Inbox/ })).toHaveCount(0);
  await expect(sidebar.getByRole("link", { name: "Docs", exact: true })).toHaveCount(0);
  // Settings: the other products' groups, not theirs; Tuti AI's Answers stays.
  const settings = team.getByRole("navigation", { name: "Settings" });
  await expect(settings.getByRole("group", { name: "Feedback" })).toBeVisible();
  await expect(settings.getByRole("group", { name: "Inbox" })).toHaveCount(0);
  await expect(settings.getByRole("group", { name: "Help center" })).toHaveCount(0);
  await expect(settings.getByRole("link", { name: "Answers", exact: true })).toBeVisible();
  await checkpoint(team, "products-off-sidebar-and-settings");
  await settings.evaluate((menu) => (menu.scrollTop = menu.scrollHeight));
  await checkpoint(team, "products-off-settings-menu-end");

  // ⌘K offers neither's pages nor actions.
  await sidebar.getByRole("button", { name: /^Search/ }).click();
  const menu = team.getByRole("dialog", { name: "Go to or do" });
  await expect(menu.getByRole("option", { name: "New changelog entry" })).toBeVisible();
  await expect(menu.getByRole("option", { name: "New article" })).toHaveCount(0);
  await expect(menu.getByRole("option", { name: "Inbox", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("option", { name: "Docs", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("option", { name: "Inbox › General" })).toHaveCount(0);
  await team.keyboard.press("Escape");

  // Their pages by address, in the app and in Settings: the app's 404.
  // Broken links too (its links are the help center's), so its "Add redirect" to Help center is never offered.
  for (const path of ["inbox", "docs", "reporting/broken-links", "settings/support", "settings/email", "settings/help-center"]) {
    await team.goto(`/app/${slug}/${path}`);
    await expect(team.getByRole("heading", { name: "This page could not be found." }), path).toBeVisible();
  }
  // Help center's Old addresses stay on Address (the portal still sends them on), and its old links open them there.
  await team.goto(`/app/${slug}/settings/address?redirect=/help/old#redirects`);
  await expect(team).toHaveURL(new RegExp(`/app/${slug}/settings/address\\?redirect=`));
  await expect(team.getByRole("heading", { level: 2, name: /^Old addresses 0 of/ })).toBeVisible();
  await expect(team.getByLabel("Old address", { exact: true })).toHaveValue("/help/old");
  await team.goto(`/app/${slug}/customize/redirects`);
  await team.waitForURL((url) => `${url.pathname}${url.hash}` === `/app/${slug}/settings/address#redirects`);
  // Languages stays, without the inbox's translation.
  await team.goto(`/app/${slug}/settings/languages`);
  await expect(team.getByRole("combobox", { name: "Default language" })).toBeVisible();
  await expect(team.getByRole("switch", { name: "Translate conversations" })).toHaveCount(0);
  // Tuti AI › Answers stays, without Where it answers (the widget's and email's, the inbox's).
  await team.goto(`/app/${slug}/settings/answers`);
  await expect(team.locator("#writing")).toBeVisible();
  await expect(team.locator("#where")).toHaveCount(0);
  // A language's labels, without the help center home's.
  await team.goto(`/app/${slug}/settings/languages/de`);
  await expect(team.getByRole("region", { name: "Deutsch" }).getByText("No labels of your own yet")).toBeVisible();

  // Feedback and Changelog off instead: Inbox and Docs are back, and theirs go (Roadmap and Boards with Feedback).
  await switchOff(["FEEDBACK", "CHANGELOG"]);
  await team.goto(`/app/${slug}/settings/general`);
  await expect(sidebar.getByRole("link", { name: /^Inbox/ })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Docs", exact: true })).toBeVisible();
  for (const name of ["Feedback", "Roadmap", "Changelog"]) {
    await expect(sidebar.getByRole("link", { name, exact: true }), name).toHaveCount(0);
  }
  await sidebar.getByRole("button", { name: /^Search/ }).click();
  await expect(menu.getByRole("option", { name: "New article" })).toBeVisible();
  for (const name of [/^New post/, /^New changelog entry/, /^Feedback$/, /^Roadmap$/, /^Boards$/, /^Changelog$/, /^Boards & tags$/]) {
    await expect(menu.getByRole("option", { name }), String(name)).toHaveCount(0);
  }
  await team.keyboard.press("Escape");

  // Switched back on, it's back.
  await switchOff([]);
  await team.goto(`/app/${slug}/settings/support`);
  await expect(sidebar.getByRole("link", { name: /^Inbox/ })).toBeVisible();
  await expect(settings.getByRole("group", { name: "Inbox" })).toBeVisible();
  await team.goto(`/app/${slug}/settings/languages`);
  await expect(team.getByRole("switch", { name: "Translate conversations" })).toBeVisible();
  // Old addresses are Help center's again, not Address's.
  await team.goto(`/app/${slug}/settings/address`);
  await expect(team.getByRole("heading", { level: 1, name: "Address" })).toBeVisible();
  await expect(team.getByRole("heading", { name: /^Old addresses/ })).toHaveCount(0);
  await team.goto(`/app/${slug}/settings/languages/de`);
  await expect(team.getByRole("list", { name: "Labels" }).getByRole("listitem").filter({ hasText: "Help center home" })).toBeVisible();
});

// docs/plan.md, ST8: Project › General's switches turn a product off and back on, saving as they change.
test("General's Products switch the changelog off, its sidebar section and Settings group go, and on again they're back", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  await team.goto(`/app/${slug}/settings/general`);
  const sidebar = team.locator('[data-slot="sidebar"][data-state]');
  const settings = team.getByRole("navigation", { name: "Settings" });
  const changelog = team.getByRole("switch", { name: "Changelog" });
  await expect(changelog).toBeChecked();
  await expect(sidebar.getByRole("link", { name: "Changelog", exact: true })).toBeVisible();

  await changelog.click();
  await expect(team.getByText("Changelog off")).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Changelog", exact: true })).toHaveCount(0);
  await expect(settings.getByRole("group", { name: "Changelog" })).toHaveCount(0);
  await expect(changelog).not.toBeChecked();
  await expect(changelog).toHaveAccessibleDescription("Off: hidden, and the API refuses its entries");
  // The others stay on.
  await expect(team.getByRole("switch", { name: "Feedback" })).toBeChecked();
  await checkpoint(team, "general-changelog-off");
  await team.setViewportSize({ width: 390, height: 844 });
  await checkpoint(team, "general-changelog-off-phone");
  await team.setViewportSize({ width: 1280, height: 720 });

  await changelog.click();
  await expect(team.getByText("Changelog on")).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Changelog", exact: true })).toBeVisible();
  await expect(settings.getByRole("group", { name: "Changelog" })).toBeVisible();
  // Still on after a reload: saved.
  await team.reload();
  await expect(changelog).toBeChecked();

  // While a save runs (held here), a second press changes nothing; refused, the switch goes back.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const update = (url: URL) => url.pathname.endsWith("/api/trpc/project.update");
  const refuse = async (route: Route) => {
    await held;
    await route.abort();
  };
  await team.route(update, refuse);
  await changelog.click();
  await expect(changelog).toHaveAttribute("aria-disabled", "true");
  await team.keyboard.press("Space");
  await expect(changelog).not.toBeChecked();
  release();
  await expect(changelog).toBeChecked();
  await expect(changelog).not.toHaveAttribute("aria-disabled");
  await team.unroute(update, refuse);

  // Off, the Inbox says it takes nothing in.
  const inbox = team.getByRole("switch", { name: "Inbox" });
  await inbox.click();
  await expect(team.getByText("Inbox off")).toBeVisible();
  await expect(inbox).toHaveAccessibleDescription("Off: hidden, and new emails and messages aren't received");
});
