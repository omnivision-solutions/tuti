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
  await expect(owner.getByText("Answers come only from your published articles, API reference, and the websites and files in Sources.")).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(owner.getByLabel("Off-limits topics")).toBeVisible();
  // Add votes from chat: on by default, with its one line (the journeys' AI has the Decisions API).
  const chatVotes = owner.getByRole("switch", { name: "Add votes from chat" });
  await expect(chatVotes).toBeChecked();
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

  // Turned off and saved, it's what the AI's turn reads.
  await chatVotes.uncheck();
  await save.click();
  await expect(owner.getByText("AI answers saved")).toBeVisible();
  await expect(chatVotes).not.toBeChecked();
  expect((await query(`SELECT "chatVotes" FROM project WHERE slug = $1`, [slug]))[0].chatVotes).toBe(false);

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

// Websites and files the AI answers from (knowledge.*; knowledge.db.test.ts has their reads and limits).
test("an owner adds a website to Settings → AI answers' Sources, sees it read without reloading, adds a file, and removes the website", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, CLOUD_URL, "Olive Owner");
  await createProject(owner, "Acme", slug, cloudPortalUrl);
  await owner.goto(`/app/${slug}/settings/ai-answers`);
  const sources = owner.locator("#sources");
  await expect(sources.getByRole("heading", { name: "Sources 0 of 5" })).toBeVisible();
  await expect(sources.getByText("No sources yet.")).toBeVisible();

  // A help site (the help center fake): read in the background (a few seconds at the crawl's pace), the row showing its
  // pages once it's done, without a reload.
  const site = process.env.E2E_HELP_CENTER_URL!;
  const name = `${new URL(site).host}/docs`;
  await sources.getByRole("textbox", { name: "Website address" }).fill(site);
  await sources.getByRole("button", { name: "Add website" }).click();
  const row = sources.getByRole("listitem").filter({ hasText: name });
  await expect(row).toBeVisible();
  await expect(sources.getByRole("textbox", { name: "Website address" })).toHaveValue("");
  await expect(row).toContainText("6 pages · Read just now", { timeout: 30_000 });
  // Said once for the card, not by every row.
  await expect(sources.getByRole("status")).toHaveText(`${name}: 6 pages · Read just now`);
  await expect(sources.getByRole("heading", { name: "Sources 1 of 5" })).toBeVisible();

  // Added twice: refused, said under the field.
  await sources.getByRole("textbox", { name: "Website address" }).fill(site);
  await sources.getByRole("button", { name: "Add website" }).click();
  await expect(sources.getByText("That's a source already")).toBeVisible();
  // The action cleared the read's announcement, so a read ending in the same words is still read out.
  await expect(sources.getByRole("status")).toHaveText("");

  // Read again just after a read that worked: refused, in a toast.
  await row.getByRole("button", { name: `Actions for ${name}` }).click();
  await owner.getByRole("menuitem", { name: "Read again" }).click();
  await expect(owner.getByText("It was just read. Try again in a few minutes.")).toBeVisible();

  // A file (of the types both uploads and reads take), uploaded and read: no pages, only when.
  await expect(sources.getByLabel("Add file")).toHaveAttribute("accept", ".txt,.md,.csv");
  await sources.getByLabel("Add file").setInputFiles({ name: "opening-hours.md", mimeType: "text/markdown", buffer: Buffer.from("# Opening hours\n\nWe're open on weekdays, 9 to 5.") });
  await expect(sources.getByRole("listitem").filter({ hasText: "opening-hours.md" })).toContainText("Read just now", { timeout: 30_000 });
  await expect(sources.getByRole("heading", { name: "Sources 2 of 5" })).toBeVisible();
  await owner.setViewportSize({ width: 1440, height: 900 });
  await checkpoint(owner, "team-settings-ai-answers-sources-desktop");
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "team-settings-ai-answers-sources-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });

  // At five, a file is refused before it's uploaded; a source whose read failed says why.
  await query(
    `INSERT INTO knowledge_source (id, "projectId", kind, name, state, error) SELECT gen_random_uuid()::text, id, 'FILE', f.name, f.state::"KnowledgeSourceState", f.error
     FROM project, (VALUES ('faq.txt', 'READY', NULL), ('prices.csv', 'READY', NULL), ('notes.md', 'FAILED', 'notes.md couldn''t be read. Try again.')) AS f(name, state, error) WHERE slug = $1`,
    [slug],
  );
  await owner.reload();
  await expect(sources.getByRole("heading", { name: "Sources 5 of 5" })).toBeVisible();
  await expect(sources.getByRole("listitem").filter({ hasText: "notes.md" })).toContainText("notes.md couldn't be read. Try again.");
  await sources.getByLabel("Add file").setInputFiles({ name: "more.md", mimeType: "text/markdown", buffer: Buffer.from("More.") });
  await expect(sources.getByLabel("Add file")).toHaveAccessibleDescription("A project can have up to 5 sources. Remove one first.");
  await expect(sources.getByRole("textbox", { name: "Website address" })).not.toHaveAttribute("aria-invalid");

  // Remove asks first.
  await row.getByRole("button", { name: `Actions for ${name}` }).click();
  await owner.getByRole("menuitem", { name: "Remove" }).click();
  const dialog = owner.getByRole("alertdialog", { name: `Remove ${name}?` });
  await dialog.getByRole("button", { name: "Remove source" }).click();
  await expect(owner.getByText("Source removed")).toBeVisible();
  await expect(sources.getByRole("heading", { name: "Sources 4 of 5" })).toBeVisible();
  await expect(row).toHaveCount(0);
  // Focus goes to the next row's ⋯, not to the page.
  await expect(sources.getByRole("button", { name: "Actions for opening-hours.md" })).toBeFocused();
  expect(await query(`SELECT count(*)::int AS n FROM knowledge_source s JOIN project p ON p.id = s."projectId" WHERE p.slug = $1 AND s.kind = 'WEBSITE'`, [slug])).toEqual([{ n: 0 }]);
});
