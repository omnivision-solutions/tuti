import { randomUUID } from "node:crypto";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { CLOUD_URL, cloudPortalUrl } from "./env";
import { expect, test } from "./fixtures";
import { createProject, signUp } from "./helpers";

// On Tuti's cloud, which sells plans: levels are on Pro. (changelog-settings.spec.ts has Custom and the rest of the setting;
// autopilot-settings.spec.ts a level saved on Pro, and docs.spec.ts this page's Best and its models.)
test("an owner opens Settings → AI answers: its AI model and settings; on Free, Best opens the upgrade prompt and nothing changes", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, CLOUD_URL, "Olive Owner");
  await createProject(owner, "Acme", slug, cloudPortalUrl);
  const levels = async () => (await query(`SELECT "aiLevels" AS levels FROM project WHERE slug = $1`, [slug]))[0].levels;

  // Free: the page starts with the AI model, on Balanced, naming the model of each of its two roles (behind its ⓘ).
  await owner.goto(`/app/${slug}/settings/ai-answers`);
  const aiModel = owner.getByRole("radiogroup", { name: "AI model" });
  const level = (name: string) => aiModel.getByRole("radio", { name, exact: true });
  await expect(aiModel.getByRole("radio")).toHaveText(["Affordable", "Balanced", "Best", "Custom"]);
  await expect(level("Balanced")).toBeChecked();
  await expect(aiModel).toHaveAccessibleDescription("Answers Claude Haiku 5.5 · Summaries Claude Haiku 5.5");
  // Then the page's own settings, a label each.
  const length = owner.getByRole("radiogroup", { name: "Answer length" });
  await expect(length.locator("label")).toHaveText(["Short", "Medium", "Detailed"]);
  await expect(length.getByRole("radio", { name: "Medium" })).toBeChecked();
  await expect(owner.getByLabel("Instructions")).toHaveAttribute("maxlength", "2202");
  // Where answers come from is behind the ⓘ beside Instructions.
  await owner.getByText("Instructions", { exact: true }).locator("..").getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText("Answers come only from your published articles and API reference.")).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(owner.getByLabel("Off-limits topics")).toBeVisible();
  // Add votes from chat: off until the widget shows its card, with its one line (the journeys' AI has the Decisions API).
  const chatVotes = owner.getByRole("switch", { name: "Add votes from chat" });
  await expect(chatVotes).not.toBeChecked();
  await expect(chatVotes).toHaveAccessibleDescription("Offers a vote or a new post when someone asks for a feature.");
  // One Save, in the page's header (the form has none of its own): enabled once something differs from what's saved.
  const save = owner.getByRole("button", { name: "Save changes" });
  await expect(owner.getByRole("button", { name: /^Save/ })).toHaveCount(1);
  await expect(save).toBeDisabled();
  // On a phone the page fits its width, chips included.
  for (const topic of ["refunds", "legal advice", "a competitor's pricing and roadmap"]) {
    await owner.getByLabel("Off-limits topics").fill(topic);
    await owner.getByLabel("Off-limits topics").press("Enter");
  }
  await expect(save).toBeEnabled();
  await owner.setViewportSize({ width: 1440, height: 900 });
  await checkpoint(owner, "team-settings-ai-answers-desktop");
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "team-settings-ai-answers-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });
  // Removing them again leaves nothing to save.
  for (const topic of ["refunds", "legal advice", "a competitor's pricing and roadmap"]) {
    await owner.getByRole("button", { name: `Remove ${topic}` }).click();
  }
  await expect(save).toBeDisabled();

  // Turned on and saved, it's what the AI's turn reads.
  await chatVotes.check();
  await save.click();
  await expect(owner.getByText("AI answers saved")).toBeVisible();
  await expect(chatVotes).toBeChecked();
  expect((await query(`SELECT "chatVotes" FROM project WHERE slug = $1`, [slug]))[0].chatVotes).toBe(true);

  // A level the plan lacks opens the upgrade prompt, and the level stays as it was.
  await expect(level("Best")).toHaveAccessibleDescription("Choosing an AI level needs the Pro plan.");
  await level("Best").click();
  const prompt = owner.getByRole("dialog", { name: "Choosing an AI level needs the Pro plan." });
  await expect(prompt.getByRole("link", { name: "See plans" })).toHaveAttribute("href", `/app/${slug}/settings/billing`);
  await checkpoint(owner, "team-settings-ai-answers-upgrade", { fullPage: false });
  await prompt.getByRole("button", { name: "Not now" }).click();
  await expect(prompt).toBeHidden();
  await expect(level("Balanced")).toBeChecked();
  expect(await levels()).toEqual({});
});
