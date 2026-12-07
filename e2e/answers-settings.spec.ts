import { randomUUID } from "node:crypto";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { CLOUD_URL, cloudPortalUrl } from "./env";
import { expect, test } from "./fixtures";
import { apiFor, createProject, signUp } from "./helpers";

// On Tuti's cloud. (Its level is on Tuti AI › General: tuti-ai-settings.spec.ts; Where it answers, workflows-settings.spec.ts.)
test("an owner opens Settings → Tuti AI → Answers by AI answers' old address: how it writes, what it knows and votes from chat, each card saved by the header's Save changes", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, CLOUD_URL, "Olive Owner");
  await createProject(owner, "Acme", slug, cloudPortalUrl);

  // AI answers' old address opens How it writes; the menu's Answers is the page, second in Tuti AI's group.
  await owner.goto(`/app/${slug}/settings/ai-answers`);
  await owner.waitForURL(`**/app/${slug}/settings/answers#writing`);
  const tutiAi = owner.getByRole("navigation", { name: "Settings" }).getByRole("group", { name: "Tuti AI", exact: true });
  await expect(tutiAi.getByRole("link")).toHaveText(["General", "Answers", "Code changes", "Screenshots"]);
  await expect(tutiAi.getByRole("link", { name: "Answers" })).toHaveAttribute("aria-current", "page");
  await expect(owner).toHaveTitle(/Answers · Tuti AI · Settings · Acme/);
  await expect(owner.getByText("Where Tuti AI answers, how it writes, and what it knows.")).toBeVisible();
  const pane = owner.getByRole("main").getByRole("region", { name: "Answers" });
  await expect(pane.getByRole("heading", { level: 2 })).toHaveText(["Where it answers", "How it writes", "Knowledge", "Votes from chat"]);

  // How it writes: a label each, and no AI model (its level is on Tuti AI › General).
  const length = owner.getByRole("radiogroup", { name: "Answer length" });
  await expect(length.locator("label")).toHaveText(["Short", "Medium", "Detailed"]);
  await expect(length.getByRole("radio", { name: "Medium" })).toBeChecked();
  await expect(owner.getByRole("radiogroup", { name: "AI model" })).toHaveCount(0);
  await expect(owner.getByLabel("Instructions")).toHaveAttribute("maxlength", "2202");
  await expect(owner.getByLabel("Off-limits topics")).toBeVisible();

  // Knowledge: the help center's articles and API references, then websites and files.
  const knowledge = owner.locator("#knowledge");
  const articles = knowledge.locator('[data-slot="setting-row"]').filter({ hasText: "Articles" });
  const references = knowledge.locator('[data-slot="setting-row"]').filter({ hasText: "API reference" });
  await expect(articles).toContainText("None published");
  await expect(references).toContainText("None published");
  await expect(articles.getByRole("link", { name: "Open articles" })).toHaveAttribute("href", `/app/${slug}/help-center`);
  await expect(knowledge.getByRole("heading", { name: "Websites and files 0 of 5" })).toBeVisible();
  // API references are listed in the help center's tree: Open goes there.
  await references.getByRole("link", { name: "Open API reference" }).click();
  await expect(owner).toHaveURL(`/app/${slug}/help-center`);
  await expect(owner.locator('[data-slot="docs-page-header"]')).toBeVisible();
  const api = await apiFor(owner, slug);
  const article = await api("/articles", { title: "Exporting", body: "Settings → Export downloads everything as CSV." });
  await api(`/articles/${article.slug}/publish`, {});
  // (Making the key opened MCP & API.)
  await owner.goto(`/app/${slug}/settings/answers`);
  await expect(articles).toContainText("1 published article");

  // Add votes from chat: on by default, with its one line (the journeys' AI has the Decisions API).
  const chatVotes = owner.getByRole("switch", { name: "Add votes from chat" });
  await expect(chatVotes).toBeChecked();
  await expect(chatVotes).toHaveAccessibleDescription("Offers a vote or a new post when someone asks for a feature.");

  // One Save, in the page's header (the cards have none of their own): enabled once something differs from what's saved.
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
  await checkpoint(owner, "team-settings-answers-desktop");
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "team-settings-answers-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });
  // Removing them again leaves nothing to save.
  for (const topic of ["refunds", "legal advice", "a competitor's pricing and roadmap"]) {
    await owner.getByRole("button", { name: `Remove ${topic}` }).click();
  }
  await expect(save).toBeDisabled();

  // Votes from chat turned off and saved alone, it's what the AI's turn reads; how it writes is as it was.
  await chatVotes.uncheck();
  await save.click();
  await expect(owner.getByText("Votes from chat saved")).toBeVisible();
  await expect(chatVotes).not.toBeChecked();
  expect(await query(`SELECT "chatVotes", "assistantLength" AS length FROM project WHERE slug = $1`, [slug])).toEqual([{ chatVotes: false, length: "MEDIUM" }]);

  // With the help center off, its articles and API references aren't what it answers from.
  await query(`UPDATE project SET "productsOff" = '{HELP_CENTER}' WHERE slug = $1`, [slug]);
  await owner.reload();
  await expect(articles).toContainText("Off with Help center");
  await expect(references).toContainText("Off with Help center");
  await expect(knowledge.getByRole("link")).toHaveCount(0);
});

// Websites and files the AI answers from (knowledge.*; knowledge.db.test.ts has their reads and limits).
test("an owner adds a website to Settings → Tuti AI → Answers' Knowledge, sees it read without reloading, adds a file, and removes the website", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, CLOUD_URL, "Olive Owner");
  await createProject(owner, "Acme", slug, cloudPortalUrl);
  await owner.goto(`/app/${slug}/settings/answers`);
  const sources = owner.locator("#knowledge");
  await expect(sources.getByRole("heading", { name: "Websites and files 0 of 5" })).toBeVisible();
  await expect(sources.getByText("No websites or files yet.")).toBeVisible();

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
  await expect(sources.getByRole("heading", { name: "Websites and files 1 of 5" })).toBeVisible();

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
  await expect(sources.getByRole("heading", { name: "Websites and files 2 of 5" })).toBeVisible();
  await owner.setViewportSize({ width: 1440, height: 900 });
  await checkpoint(owner, "team-settings-answers-knowledge-desktop");
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "team-settings-answers-knowledge-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });

  // At five, a file is refused before it's uploaded; a source whose read failed says why.
  await query(
    `INSERT INTO knowledge_source (id, "projectId", kind, name, state, error) SELECT gen_random_uuid()::text, id, 'FILE', f.name, f.state::"KnowledgeSourceState", f.error
     FROM project, (VALUES ('faq.txt', 'READY', NULL), ('prices.csv', 'READY', NULL), ('notes.md', 'FAILED', 'notes.md couldn''t be read. Try again.')) AS f(name, state, error) WHERE slug = $1`,
    [slug],
  );
  await owner.reload();
  await expect(sources.getByRole("heading", { name: "Websites and files 5 of 5" })).toBeVisible();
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
  await expect(sources.getByRole("heading", { name: "Websites and files 4 of 5" })).toBeVisible();
  await expect(row).toHaveCount(0);
  // Focus goes to the next row's ⋯, not to the page.
  await expect(sources.getByRole("button", { name: "Actions for opening-hours.md" })).toBeFocused();
  expect(await query(`SELECT count(*)::int AS n FROM knowledge_source s JOIN project p ON p.id = s."projectId" WHERE p.slug = $1 AND s.kind = 'WEBSITE'`, [slug])).toEqual([{ n: 0 }]);
});
