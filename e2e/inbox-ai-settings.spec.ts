import { randomUUID } from "node:crypto";

import pg from "pg";

import { checkpoints } from "./checkpoint";
import { APP_URL, CLOUD_URL, cloudPortalUrl } from "./env";
import { expect, test } from "./fixtures";
import { apiFor, createProject, holdActions, signUp, trpcRequest } from "./helpers";
import { nextModelReply } from "./model";
import { similar } from "./openai";

/** A query on the journeys' database. */
async function query(sql: string, values: unknown[]) {
  const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(sql, values)).rows;
  } finally {
    await client.end();
  }
}

test("an owner sets the Inbox's AI model and instructions for drafts, and Draft with AI fills a reply", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  // A published article close to what a user asks (both this journey's own: the fakes are shared).
  const question = `How do I export invoices for ${slug}?`;
  const body = `Billing → Invoices → Export downloads them for ${slug}.`;
  await similar(question, `Exporting invoices\n\n${body}`, 0.8);
  const api = await apiFor(owner, slug);
  const article = await api("/articles", { title: "Exporting invoices", body });
  await api(`/articles/${article.slug}/publish`, {});
  await api("/conversations", { email: "e2e-asker@example.com", subject: "Invoices", body: question });

  // Instructions for drafts alone, from before drafts followed AI answers' (no screen adds them now): shown until emptied.
  await query(`UPDATE project SET "supportDraftInstructions" = $2 WHERE slug = $1`, [slug, `End by asking whether that helped ${slug}. Sign off as the Acme team.`]);

  // Settings → Inbox → AI replies, from the menu.
  await owner.goto(`/app/${slug}/settings/ai-answers`);
  const menu = owner.locator(`a[href^="/app/${slug}/settings/"]`);
  await menu.and(owner.locator('[href$="/settings/inbox-ai"]')).click();
  await owner.waitForURL(`**/app/${slug}/settings/inbox-ai`);
  await expect(owner.getByRole("heading", { name: "AI replies", level: 1 })).toBeVisible();
  await expect(owner).toHaveTitle(/AI replies · Settings · Acme/);

  // The AI model: one level for both roles, saved as it's chosen.
  const aiModel = owner.getByRole("radiogroup", { name: "AI model" });
  await expect(aiModel.getByRole("radio", { name: "Balanced", exact: true })).toBeChecked();
  await expect(aiModel).toHaveAccessibleDescription(/^Drafts .+ · Summaries .+$/);
  await aiModel.getByRole("radio", { name: "Best", exact: true }).click();
  await expect(owner.getByText("AI model saved")).toBeVisible();
  await expect(aiModel.getByRole("radio", { name: "Best", exact: true })).toBeChecked();
  expect((await query(`SELECT "aiLevels" AS levels FROM project WHERE slug = $1`, [slug]))[0].levels).toEqual({ support: "best" });

  // Translation's model is picked beside its switch, on Settings → Inbox and email (inbox-translation.spec.ts), not here.
  await expect(owner.getByRole("radiogroup", { name: "Translation model" })).toHaveCount(0);

  // The page's title stands alone: no line on what it's for beside it or above the cards.
  await owner.setViewportSize({ width: 1440, height: 900 });
  await expect(owner.getByText("AI drafts, summaries and translation in the Inbox")).toHaveCount(0);
  const paneBody = owner.locator('[data-slot="pane-body"]').last();

  // Instructions for drafts, shortened, saved by the page's one Save, in its header: nothing to save until they differ.
  const instructions = owner.getByRole("textbox", { name: "Instructions for drafts" });
  const save = owner.getByRole("button", { name: "Save changes" });
  await expect(owner.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expect(instructions).toHaveValue(`End by asking whether that helped ${slug}. Sign off as the Acme team.`);
  await expect(instructions).toHaveAccessibleDescription("Only in drafts. Shorten or empty them; new instructions go in AI answers.");
  await expect(save).toBeDisabled();
  await instructions.fill(`  End by asking whether that helped ${slug}.\n`);
  await expect(save).toBeEnabled();
  // Leaving with them not saved asks first.
  await owner.getByRole("link", { name: "AI answers", exact: true }).click();
  await expect(owner.getByRole("alertdialog", { name: "Leave without saving?" })).toBeVisible();
  await owner.getByRole("button", { name: "Keep editing" }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/settings/inbox-ai$`));
  // Saved from the keyboard: while it saves the box can't be edited, and focus stays on Save, then and after.
  // Through tRPC (support.update), not a server action.
  const releaseSave = await holdActions(owner);
  const saved = trpcRequest(owner, "support.update");
  await save.focus();
  await owner.keyboard.press("Enter");
  await saved;
  const saving = owner.getByRole("button", { name: "Saving…" });
  await expect(saving).toBeFocused();
  await expect(instructions).toHaveAttribute("readonly", "");
  await releaseSave();
  await expect(owner.getByText("Instructions saved")).toBeVisible();
  await expect(save).toBeFocused();
  // The box shows them as saved (trimmed), and there's nothing left to save.
  await expect(instructions).toHaveValue(`End by asking whether that helped ${slug}.`);
  await expect(save).toBeDisabled();
  await checkpoint(owner, "team-settings-inbox-ai");
  await owner.reload();
  await expect(instructions).toHaveValue(`End by asking whether that helped ${slug}.`);
  // On a phone nothing is wider than the window.
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await paneBody.evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "team-settings-inbox-ai-phone");
  await owner.setViewportSize({ width: 1440, height: 900 });
  // Emptied, the box goes: drafts follow AI answers' instructions alone.
  await instructions.fill("");
  await save.click();
  await expect(owner.getByText("Instructions saved")).toBeVisible();
  await expect(instructions).toHaveCount(0);

  // Draft with AI fills the reply box, its sources under it. (What the model is asked, the team's instructions in it:
  // support-ai.db.)
  await nextModelReply(JSON.stringify({ answer: "Billing → Invoices → Export downloads them. Did that help?", sources: ["s1"] }), question);
  await owner.goto(`/app/${slug}/inbox/1`);
  const drafting = trpcRequest(owner, "conversations.suggestReply");
  await owner.getByRole("button", { name: "Draft with AI" }).click();
  await drafting;
  await expect(owner.getByRole("textbox", { name: "Reply" })).toHaveValue(/^Billing → Invoices → Export downloads them\. Did that help\?\n\n- Exporting invoices: /);
});

// On Tuti's cloud, which sells plans: levels are on Pro.
test("on a plan without AI levels, choosing the Inbox's level opens the upgrade prompt and nothing changes; on Pro it saves", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, CLOUD_URL, "Olive Owner");
  await createProject(owner, "Acme", slug, cloudPortalUrl);
  const levels = async () => (await query(`SELECT "aiLevels" AS levels FROM project WHERE slug = $1`, [slug]))[0].levels;

  await owner.goto(`/app/${slug}/settings/inbox-ai`);
  const aiModel = owner.getByRole("radiogroup", { name: "AI model" });
  const level = (name: string) => aiModel.getByRole("radio", { name, exact: true });
  await expect(aiModel.getByRole("radio")).toHaveText(["Affordable", "Balanced", "Best", "Custom"]);
  await expect(level("Balanced")).toBeChecked();
  await expect(level("Best")).toHaveAccessibleDescription("Choosing an AI level needs the Pro plan.");
  await level("Best").click();
  const prompt = owner.getByRole("dialog", { name: "Choosing an AI level needs the Pro plan." });
  await expect(prompt.getByRole("link", { name: "See plans" })).toHaveAttribute("href", `/app/${slug}/settings/billing`);
  await checkpoint(owner, "team-settings-inbox-ai-upgrade", { fullPage: false });
  await prompt.getByRole("button", { name: "Not now" }).click();
  await expect(prompt).toBeHidden();
  await expect(level("Balanced")).toBeChecked();
  expect(await levels()).toEqual({});

  await query(`UPDATE project SET "planKey" = 'pro' WHERE slug = $1`, [slug]);
  await owner.reload();
  await level("Best").click();
  await expect(owner.getByText("AI model saved")).toBeVisible();
  await expect(level("Best")).toBeChecked();
  expect(await levels()).toEqual({ support: "best" });
});
