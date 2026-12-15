import { randomUUID } from "node:crypto";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL, CLOUD_URL, cloudPortalUrl } from "./env";
import { expect, test } from "./fixtures";
import { createProject, signUp } from "./helpers";

/** Every group of roles on one level, as Tuti AI › General saves it. */
const every = (level: string) => ({ answers: level, support: level, changelog: level, code_changes: level, translation: level });

test("an owner sets Tuti AI's one level on Tuti AI › General; Custom shows each group's own; what's sent and this month's usage are there too", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const levels = async () => (await query(`SELECT "aiLevels" AS levels FROM project WHERE slug = $1`, [slug]))[0].levels;

  // Settings → AI models' old address opens the level, first in Tuti AI's group.
  await owner.goto(`/app/${slug}/settings/ai-models`);
  await owner.waitForURL(`**/app/${slug}/settings/tuti-ai#level`);
  const menu = owner.getByRole("navigation", { name: "Settings" });
  await expect(menu.getByRole("group", { name: "Tuti AI", exact: true }).getByRole("link").first()).toHaveText("General");
  await expect(menu.getByRole("group", { name: "Tuti AI", exact: true }).getByRole("link", { name: "General" })).toHaveAttribute("aria-current", "page");
  await expect(owner.getByRole("heading", { name: "General", level: 1 })).toBeVisible();
  await expect(owner).toHaveTitle(/General · Tuti AI · Settings/);
  await expect(owner.getByText("How capable Tuti AI is, what it sends, and what it used.")).toBeVisible();

  // One level for everything, saved as it's chosen (from the keyboard too, keeping focus); no group's own until Custom.
  const level = (group: string, name: string) => owner.getByRole("radiogroup", { name: group, exact: true }).getByRole("radio", { name, exact: true });
  await expect(owner.getByRole("radiogroup", { name: "AI level" }).getByRole("radio")).toHaveText(["Affordable", "Balanced", "Best", "Custom"]);
  await expect(level("AI level", "Balanced")).toBeChecked();
  await expect(owner.getByRole("radiogroup", { name: "AI level" })).toHaveAccessibleDescription("For everything Tuti AI does.");
  await expect(owner.getByRole("radiogroup", { name: "Answers" })).toHaveCount(0);
  await level("AI level", "Affordable").focus();
  await owner.keyboard.press("Enter");
  await expect(owner.getByText("AI level saved")).toBeVisible();
  await expect(level("AI level", "Affordable")).toBeChecked();
  await expect(level("AI level", "Affordable")).toBeFocused();
  expect(await levels()).toEqual(every("affordable"));

  // Custom saves nothing: it shows each group, on the level it runs on, to set one by one.
  await level("AI level", "Custom").click();
  await expect(level("AI level", "Custom")).toBeChecked();
  for (const group of ["Answers", "Inbox", "Changelog", "Code changes", "Translation"]) {
    await expect(level(group, "Affordable")).toBeChecked();
  }
  expect(await levels()).toEqual(every("affordable"));
  // A group's level saves for it alone, and the one level is Custom from then on.
  await level("Changelog", "Custom").click();
  await expect(owner.getByText("AI model saved")).toBeVisible();
  expect(await levels()).toEqual({ ...every("affordable"), changelog: "custom" });
  // A model typed for its role saves on Enter; one the endpoint doesn't list is refused under its box.
  const drafts = owner.getByRole("combobox", { name: "Drafts" });
  await drafts.fill("acme/tiny");
  await drafts.press("Enter");
  await expect(owner.getByRole("radiogroup", { name: "Changelog", exact: true })).toHaveAccessibleDescription("Drafts Tiny");
  await drafts.fill("acme/imaginary");
  await drafts.press("Enter");
  await expect(owner.getByText("There's no model “acme/imaginary”")).toBeVisible();
  await owner.reload();
  await expect(level("AI level", "Custom")).toBeChecked();
  await expect(drafts).toHaveValue("acme/tiny");
  await owner.setViewportSize({ width: 1440, height: 900 });
  await checkpoint(owner, "team-settings-tuti-ai-custom");
  // On a phone the groups fit the card, nothing wider than the window.
  await owner.setViewportSize({ width: 390, height: 844 });
  const card = (await owner.locator("#level").boundingBox())!;
  const last = (await level("Translation", "Custom").boundingBox())!;
  expect(last.x + last.width).toBeLessThanOrEqual(card.x + card.width);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "team-settings-tuti-ai-custom-phone");
  await owner.setViewportSize({ width: 1440, height: 900 });

  // A level puts every group back on it, and the groups go.
  await level("AI level", "Balanced").click();
  await expect(owner.getByText("AI level saved")).toBeVisible();
  await expect(level("AI level", "Balanced")).toBeChecked();
  await expect(owner.getByRole("radiogroup", { name: "Answers" })).toHaveCount(0);
  expect(await levels()).toEqual(every("balanced"));

  // Opened on groups that differ, Custom stays open while a group's level makes them match: the rows and focus stay.
  await query(`UPDATE project SET "aiLevels" = $2 WHERE slug = $1`, [slug, JSON.stringify({ ...every("balanced"), answers: "best" })]);
  await owner.reload();
  await expect(level("AI level", "Custom")).toBeChecked();
  await level("Answers", "Balanced").focus();
  await owner.keyboard.press("Enter");
  await expect(owner.getByText("AI model saved")).toBeVisible();
  await expect(level("Answers", "Balanced")).toBeChecked();
  expect(await levels()).toEqual(every("balanced"));
  // Once the page has the save (its line names Balanced's models), the rows and focus are still there.
  await expect(owner.getByRole("radiogroup", { name: "Answers", exact: true })).toHaveAccessibleDescription("Answers Claude Haiku 5.5 · Summaries Claude Haiku 5.5");
  await expect(level("Answers", "Balanced")).toBeFocused();
  await expect(level("Inbox", "Balanced")).toBeVisible();
  await expect(level("AI level", "Custom")).toBeChecked();
  // Choosing a level closes it.
  await level("AI level", "Balanced").click();
  await expect(owner.getByRole("radiogroup", { name: "Answers" })).toHaveCount(0);

  // What's sent to the AI provider, said here once; and this month's use, every month's on Billing.
  const sent = owner.locator("#sent");
  await expect(sent.getByRole("heading", { name: "What's sent" })).toBeVisible();
  await expect(sent).toContainText("what each job needs");
  await expect(sent).toContainText("Answers, drafts and summaries: the conversation (with the images people attach in the widget), and the articles and knowledge they come from. Drafts and the Inbox's answers also send what your app tells Tuti about the person, when they're signed in or write from their verified address.");
  await expect(sent).toContainText("Spam and duplicates: new messages and posts.");
  const usage = owner.locator("#usage");
  await expect(usage).toContainText("No usage yet.");
  await expect(usage.getByRole("link", { name: "Every month" })).toHaveAttribute("href", `/app/${slug}/settings/billing#usage`);
  await checkpoint(owner, "team-settings-tuti-ai");
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "team-settings-tuti-ai-phone");
});

// On Tuti's cloud, which sells plans: levels are on Pro (the one level's Custom too, which opens the groups' levels),
// picking models on Business.
test("on Free, a level or Custom opens the upgrade prompt and nothing changes; a level kept from a plan that had it says so; on Pro a level saves, and Custom opens the groups, one saving its own level", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, CLOUD_URL, "Olive Owner");
  await createProject(owner, "Acme", slug, cloudPortalUrl);
  const levels = async () => (await query(`SELECT "aiLevels" AS levels FROM project WHERE slug = $1`, [slug]))[0].levels;

  await owner.goto(`/app/${slug}/settings/tuti-ai`);
  const level = (name: string) => owner.getByRole("radiogroup", { name: "AI level" }).getByRole("radio", { name, exact: true });
  await expect(level("Balanced")).toBeChecked();
  // To a screen reader a level the plan lacks says which plan it needs.
  await expect(level("Best")).toHaveAccessibleDescription("Choosing an AI level needs the Pro plan.");
  await expect(level("Custom")).toHaveAccessibleDescription("Choosing an AI level needs the Pro plan.");
  await expect(level("Balanced")).toHaveAccessibleDescription("");
  await level("Best").click();
  const prompt = owner.getByRole("dialog", { name: "Choosing an AI level needs the Pro plan." });
  await expect(prompt.getByRole("link", { name: "See plans" })).toHaveAttribute("href", `/app/${slug}/settings/billing`);
  await checkpoint(owner, "team-settings-tuti-ai-upgrade", { fullPage: false });
  await prompt.getByRole("button", { name: "Not now" }).click();
  await expect(prompt).toBeHidden();
  await expect(level("Balanced")).toBeChecked();
  await level("Custom").click();
  await prompt.getByRole("button", { name: "Not now" }).click();
  await expect(prompt).toBeHidden();
  await expect(owner.getByRole("radiogroup", { name: "Answers" })).toHaveCount(0);
  expect(await levels()).toEqual({});

  // A level saved on a plan that had it, kept and not used on Free: Balanced is the one shown, and a line says why.
  await query(`UPDATE project SET "aiLevels" = $2 WHERE slug = $1`, [slug, JSON.stringify(every("best"))]);
  await owner.reload();
  await expect(level("Balanced")).toBeChecked();
  await expect(owner.getByText("Best isn't available on this plan.")).toBeVisible();

  // Pro has levels: Best is in use, and another level saves.
  await query(`UPDATE project SET "planKey" = 'pro' WHERE slug = $1`, [slug]);
  await owner.reload();
  await expect(level("Best")).toBeChecked();
  await level("Affordable").click();
  await expect(owner.getByText("AI level saved")).toBeVisible();
  await expect(level("Affordable")).toBeChecked();
  expect(await levels()).toEqual(every("affordable"));
  // Custom opens the groups: one group's level saves for it alone; picking its own models still needs Business.
  await level("Custom").click();
  const changelog = (name: string) => owner.getByRole("radiogroup", { name: "Changelog", exact: true }).getByRole("radio", { name, exact: true });
  await expect(changelog("Custom")).toHaveAccessibleDescription("Picking your own AI models needs the Business plan.");
  // Once the page has the level just saved (each group's own comes from it), one group's level is a change to save.
  await expect(changelog("Affordable")).toBeChecked();
  await changelog("Best").click();
  await expect(owner.getByText("AI model saved")).toBeVisible();
  await expect(changelog("Best")).toBeChecked();
  expect(await levels()).toEqual({ ...every("affordable"), changelog: "best" });
  await changelog("Custom").click();
  const customPrompt = owner.getByRole("dialog", { name: "Picking your own AI models needs the Business plan." });
  await customPrompt.getByRole("button", { name: "Not now" }).click();
  await expect(customPrompt).toBeHidden();
  await expect(changelog("Best")).toBeChecked();
  expect(await levels()).toEqual({ ...every("affordable"), changelog: "best" });
});
