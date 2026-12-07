import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";
import pg from "pg";

import { checkpoints } from "./checkpoint";
import { APP_URL, CLOUD_URL, cloudPortalUrl } from "./env";
import { expect, test } from "./fixtures";
import { apiFor, createProject, signUp, trpcRequest } from "./helpers";
import { nextModelReply } from "./model";

/**
 * Holds the Languages page's refresh after a save: `asked` once it's requested, `release()` lets it through. A dialog
 * that closes with the refresh (#1307) is still open meanwhile; one closed before it could be opened on what's stale.
 */
async function holdRefresh(page: Page, slug: string) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let seen!: () => void;
  const asked = new Promise<void>((resolve) => (seen = resolve));
  const languagesPage = (url: URL) => url.pathname === `/app/${slug}/settings/languages`;
  await page.route(languagesPage, async (route) => {
    if (route.request().headers()["rsc"]) {
      seen();
      await released;
    }
    await route.fallback();
  });
  return {
    asked,
    release: async () => {
      release();
      await page.unroute(languagesPage);
    },
  };
}

/** A request carrying languages.cost, by name in its (possibly batched) path. */
const isCost = (url: string) => new URL(url).pathname.split("/api/trpc/")[1]?.split(",").includes("languages.cost") ?? false;

test("an owner adds German in Settings → Languages, writes its instructions, makes it live, takes it offline and removes it", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  // Under Project, beside General.
  await owner.goto(`/app/${slug}/settings/general`);
  await owner.getByRole("link", { name: "Languages" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/languages`);
  const pane = owner.getByRole("region", { name: "Languages" });
  const defaultLanguage = pane.getByRole("combobox", { name: "Default language" });
  await expect(defaultLanguage).toContainText("English");
  await expect(defaultLanguage).toBeEnabled();
  // While it's the only one, the default changes (the page's refresh shows it chosen), and back.
  for (const [option, shown] of [["Deutsch (German)", "Deutsch"], ["English", "English"]] as const) {
    await defaultLanguage.click();
    await owner.getByRole("option", { name: option }).click();
    await expect(owner.getByText(`Default language: ${option}`)).toBeVisible();
    await expect(defaultLanguage).toContainText(shown);
    // With none picked, the team's language follows it, on the page's refresh.
    await expect(pane.getByRole("combobox", { name: "Team language" })).toContainText(shown);
  }
  await expect(pane.getByText("Only English so far", { exact: true })).toBeVisible();
  // No glossary to set up with one language.
  await expect(pane.getByRole("link", { name: /^Glossary/ })).toHaveCount(0);

  // Adding asks first: which language, the pages it takes on, offline until it's made live. Not before its cost is known,
  // or known not to be (held back here until the test lets it fail).
  let releaseCost = () => {};
  const costHeld = new Promise<void>((resolve) => (releaseCost = resolve));
  await owner.route("**/api/trpc/**", async (route) => {
    if (!isCost(route.request().url())) return route.continue();
    await costHeld;
    await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { message: "Down", code: -32603, data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } } }) });
  });
  await pane.getByRole("button", { name: "Add language" }).click();
  const add = owner.getByRole("dialog", { name: "Add a language" });
  await expect(add).toContainText("only your team sees it until you make it live");
  await expect(add).toContainText(/\d+ published pages?, shown in English until they're translated/);
  await expect(add.getByRole("button", { name: "Add language" })).toBeDisabled();
  await add.getByRole("combobox", { name: "Language" }).click();
  await owner.getByRole("option", { name: "Deutsch (German)" }).click();
  await expect(add.getByRole("button", { name: "Add Deutsch" })).toBeDisabled();
  // It fails: no cost, and the language can still be added.
  releaseCost();
  await expect(add.getByRole("button", { name: "Add Deutsch" })).toBeEnabled();
  await expect(add).not.toContainText("Cost");
  await owner.unrouteAll({ behavior: "wait" });
  await checkpoint(owner, "settings-languages-add", { fullPage: false });
  // It closes with the page's refresh, not before: closed first, it could be opened again still offering Deutsch.
  const addRefresh = await holdRefresh(owner, slug);
  const adding = trpcRequest(owner, "languages.add");
  await add.getByRole("button", { name: "Add Deutsch" }).click();
  await adding;
  await expect(owner.getByText("Added Deutsch")).toBeVisible();
  await addRefresh.asked;
  await expect(add).toHaveAttribute("data-open");
  await addRefresh.release();
  await expect(add).toBeHidden();

  const languages = pane.getByRole("list", { name: "Other languages" });
  const german = languages.getByRole("listitem").filter({ hasText: "Deutsch" });
  await expect(german).toContainText("German · Automatic");
  await expect(german).toContainText("Offline");
  // With another language the default is locked.
  await expect(defaultLanguage).toBeDisabled();
  await expect(pane.getByText("Remove the other languages first to change it.", { exact: false })).toBeVisible();

  // Instructions, and "Our product is available in Deutsch".
  const menu = german.getByRole("button", { name: "Actions for German" });
  await menu.click();
  await owner.getByRole("menuitem", { name: "Instructions…" }).click();
  const instructions = owner.getByRole("dialog", { name: "Translating into Deutsch" });
  await instructions.getByRole("textbox", { name: "Instructions" }).fill("Use du, not Sie.");
  const product = instructions.getByRole("switch", { name: "Our product is available in Deutsch" });
  await expect(product).toHaveAccessibleDescription("Off: button and screen names stay as written. On: they're translated. Glossary words apply either way.");
  await product.check();
  // It closes with the page's refresh, not before: closed first, it could be opened again on the instructions from
  // before the save (#1307).
  const savedRefresh = await holdRefresh(owner, slug);
  await instructions.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByText("Saved Deutsch's instructions")).toBeVisible();
  await savedRefresh.asked;
  await expect(instructions).toHaveAttribute("data-open");
  await savedRefresh.release();
  await expect(instructions).toBeHidden();
  // Opened again, it shows what was saved.
  await menu.click();
  await owner.getByRole("menuitem", { name: "Instructions…" }).click();
  await expect(instructions.getByRole("textbox", { name: "Instructions" })).toHaveValue("Use du, not Sie.");
  await instructions.getByRole("button", { name: "Cancel" }).click();
  await expect(instructions).toBeHidden();

  // New pages: Manual.
  await menu.click();
  await owner.getByRole("menuitemradio", { name: "Manual" }).click();
  await expect(german).toContainText("German · Manual");
  // Manual: Retranslate starts no page's first version, and says only what it does.
  // Its estimate held back, then failing: Retranslate waits for the count and cost before it can start the work.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await owner.route("**/api/trpc/**", async (route) => {
    if (!isCost(route.request().url())) return route.continue();
    await held;
    await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { message: "Down", code: -32603, data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } } }) });
  });
  await menu.click();
  await owner.getByRole("menuitem", { name: "Retranslate…" }).click();
  const retranslate = owner.getByRole("alertdialog", { name: "Retranslate Deutsch?" });
  await expect(retranslate.getByText("Pages kept up to date are translated anew.", { exact: true })).toBeVisible();
  await expect(retranslate).toContainText("Pages…");
  await expect(retranslate.getByRole("button", { name: "Retranslate" })).toBeDisabled();
  // It fails: said so, no cost, and Retranslate can still start it.
  release();
  await expect(retranslate).toContainText("PagesCouldn't count them");
  await expect(retranslate).not.toContainText("Cost");
  await expect(retranslate.getByRole("button", { name: "Retranslate" })).toBeEnabled();
  await retranslate.getByRole("button", { name: "Cancel" }).click();
  await expect(retranslate).toBeHidden();
  await owner.unrouteAll({ behavior: "wait" });
  // Opened again, it counts afresh: never the last opening's answer while the new one is on its way.
  let releaseAgain = () => {};
  const heldAgain = new Promise<void>((resolve) => (releaseAgain = resolve));
  await owner.route("**/api/trpc/**", async (route) => {
    if (isCost(route.request().url())) await heldAgain;
    await route.continue();
  });
  await menu.click();
  await owner.getByRole("menuitem", { name: "Retranslate…" }).click();
  await expect(retranslate).toContainText("Pages…");
  await expect(retranslate.getByRole("button", { name: "Retranslate" })).toBeDisabled();
  releaseAgain();
  await expect(retranslate).toContainText(/Pages\d/);
  await owner.unrouteAll({ behavior: "wait" });
  await retranslate.getByRole("button", { name: "Cancel" }).click();
  await expect(retranslate).toBeHidden();

  // Go live, then offline again.
  await menu.click();
  await owner.getByRole("menuitem", { name: "Go live" }).click();
  await expect(owner.getByText("Deutsch is live")).toBeVisible();
  await expect(german).toContainText("Live");
  // Still live after a reload, which also clears its toast, so the screenshots show the page.
  await owner.reload();
  await expect(german).toContainText("Live");
  // With another language, the glossary's row: its terms' count.
  await expect(pane.getByRole("heading", { name: "Translating" })).toBeVisible();
  const glossaryRow = pane.getByRole("link", { name: /^Glossary/ });
  await expect(glossaryRow).toHaveAttribute("href", `/app/${slug}/settings/languages/glossary`);
  await expect(glossaryRow).toContainText("No terms yet");
  await checkpoint(owner, "settings-languages");
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "settings-languages-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });
  await menu.click();
  await owner.getByRole("menuitem", { name: "Take offline" }).click();
  await expect(owner.getByText("Deutsch is offline")).toBeVisible();

  // Saved as set, after a reload.
  await owner.reload();
  await menu.click();
  await owner.getByRole("menuitem", { name: "Instructions…" }).click();
  await expect(instructions.getByRole("textbox", { name: "Instructions" })).toHaveValue("Use du, not Sie.");
  await expect(product).toBeChecked();
  await instructions.getByRole("button", { name: "Cancel" }).click();
  await expect(instructions).toBeHidden();

  // Removing asks first; then the default can change again.
  await menu.click();
  await owner.getByRole("menuitem", { name: "Remove" }).click();
  const remove = owner.getByRole("alertdialog", { name: "Remove Deutsch?" });
  await remove.getByRole("button", { name: "Remove Deutsch" }).click();
  await expect(owner.getByText("Removed Deutsch")).toBeVisible();
  await expect(remove).toBeHidden();
  await expect(languages).toBeHidden();
  // The row's ⋯ menu went with it: focus is on Add language, not lost.
  await expect(pane.getByRole("button", { name: "Add language" })).toBeFocused();
  await expect(defaultLanguage).toBeEnabled();
});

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

// On Tuti's cloud, which sells plans: Free has the default language alone.
test("on a plan with no room for another language, Add language and Go live offer the upgrade", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, CLOUD_URL, "Olive Owner");
  await createProject(owner, "Acme", slug, cloudPortalUrl);
  await owner.goto(`/app/${slug}/settings/languages`);
  const add = owner.getByRole("button", { name: "Add language" });
  await expect(add).toHaveAccessibleDescription(/^Projects on the Free plan have 1 language, the default included\. Upgrade to /);
  await add.click();
  const prompt = owner.getByRole("dialog", { name: /^Projects on the Free plan have 1 language/ });
  await expect(prompt.getByRole("link", { name: "See plans" })).toHaveAttribute("href", `/app/${slug}/settings/billing`);
  await checkpoint(owner, "settings-languages-add-upgrade", { fullPage: false });
  await prompt.getByRole("button", { name: "Not now" }).click();
  await expect(prompt).toBeHidden();

  // German kept from a bigger plan (after a downgrade): Go live offers the upgrade too, and it stays offline.
  await query(`INSERT INTO project_language ("projectId", code) SELECT id, 'de' FROM project WHERE slug = $1`, [slug]);
  await owner.reload();
  const german = owner.getByRole("list", { name: "Other languages" }).getByRole("listitem").filter({ hasText: "Deutsch" });
  await german.getByRole("button", { name: "Actions for German" }).click();
  const goLive = owner.getByRole("menuitem", { name: "Go live" });
  await expect(goLive).toHaveAccessibleDescription(/^Projects on the Free plan have 1 language, the default included\. Upgrade to .* to make more live\.$/);
  await goLive.click();
  const goLivePrompt = owner.getByRole("dialog", { name: /to make more live\.$/ });
  await expect(goLivePrompt).toBeVisible();
  await checkpoint(owner, "settings-languages-go-live-upgrade", { fullPage: false });
  await goLivePrompt.getByRole("button", { name: "Not now" }).click();
  await expect(goLivePrompt).toBeHidden();
  await expect(german).toContainText("Offline");
});

test("adding a language, Retranslate and the product switch say the pages they translate and what it costs; the row says what's translated", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  // One published entry, its title this journey's own (the model fake's reply is matched by it).
  const title = `Dark mode ${slug}`;
  await api("/changelog", { title, body: "Switch themes from your profile menu." });
  await api("/changelog/1/publish", {});
  await nextModelReply(JSON.stringify({ segments: { "1": `Dunkler Modus ${slug}`, "2": "Wechsle das Design im Profilmenü." } }), title);

  await owner.goto(`/app/${slug}/settings/languages`);
  const pane = owner.getByRole("region", { name: "Languages" });
  await pane.getByRole("button", { name: "Add language" }).click();
  const add = owner.getByRole("dialog", { name: "Add a language" });
  await expect(add).toContainText("1 published page, shown in English until they're translated");
  // At the translation model's prices, in credits on this server.
  await expect(add).toContainText(/CostAbout [\d.]+ credits?/);
  await add.getByRole("combobox", { name: "Language" }).click();
  await owner.getByRole("option", { name: "Deutsch (German)" }).click();
  await add.getByRole("button", { name: "Add Deutsch" }).click();
  await expect(add).toBeHidden();
  // Translated in the background: the row says so once it's done.
  const german = pane.getByRole("list", { name: "Other languages" }).getByRole("listitem").filter({ hasText: "Deutsch" });
  await expect(async () => {
    await owner.reload();
    await expect(german).toContainText("German · Automatic · 1 page translated", { timeout: 1000 });
  }).toPass();

  // Retranslate asks first: its pages and cost.
  const menu = german.getByRole("button", { name: "Actions for German" });
  await menu.click();
  await owner.getByRole("menuitem", { name: "Retranslate…" }).click();
  const retranslate = owner.getByRole("alertdialog", { name: "Retranslate Deutsch?" });
  await expect(retranslate).toContainText("Pages1 page");
  await expect(retranslate).toContainText(/CostAbout [\d.]+ credits?/);
  await checkpoint(owner, "settings-languages-retranslate", { fullPage: false });
  await nextModelReply(JSON.stringify({ segments: { "1": `Dunkler Modus ${slug}`, "2": "Wechsle das Design im Profilmenü." } }), title);
  await retranslate.getByRole("button", { name: "Retranslate" }).click();
  await expect(owner.getByText("Retranslating Deutsch")).toBeVisible();
  await expect(retranslate).toBeHidden();

  // The product switch too, once it's changed. Its estimate failing, it still asks, saying so; cancelled, nothing is saved.
  await owner.route("**/api/trpc/**", (route) =>
    isCost(route.request().url())
      ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { message: "Down", code: -32603, data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } } }) })
      : route.continue(),
  );
  await menu.click();
  await owner.getByRole("menuitem", { name: "Instructions…" }).click();
  const instructions = owner.getByRole("dialog", { name: "Translating into Deutsch" });
  await instructions.getByRole("switch", { name: "Our product is available in Deutsch" }).check();
  await instructions.getByRole("button", { name: "Save" }).click();
  const product = owner.getByRole("alertdialog", { name: "Retranslate Deutsch?" });
  await expect(product).toContainText("PagesCouldn't count them");
  await expect(product).not.toContainText("Cost");
  await product.getByRole("button", { name: "Cancel" }).click();
  await expect(product).toBeHidden();
  await instructions.getByRole("button", { name: "Cancel" }).click();
  await expect(instructions).toBeHidden();
  await owner.unrouteAll({ behavior: "wait" });
  // With its estimate: pages and cost.
  await menu.click();
  await owner.getByRole("menuitem", { name: "Instructions…" }).click();
  await instructions.getByRole("switch", { name: "Our product is available in Deutsch" }).check();
  await instructions.getByRole("button", { name: "Save" }).click();
  await expect(product).toContainText("Button and screen names get translated in pages kept up to date.");
  await expect(product).toContainText("Pages1 page");
  await expect(product).toContainText(/CostAbout [\d.]+ credits?/);
  await product.getByRole("button", { name: "Cancel" }).click();
  await expect(product).toBeHidden();
  await instructions.getByRole("button", { name: "Cancel" }).click();
  await expect(instructions).toBeHidden();
  await menu.click();
  await owner.getByRole("menuitem", { name: "Instructions…" }).click();
  const productSwitch = instructions.getByRole("switch", { name: "Our product is available in Deutsch" });
  await expect(productSwitch).not.toBeChecked();
  // A second tab, loaded while the switch is still off: it saves after the switch is turned on below.
  const stale = await owner.context().newPage();
  await stale.goto(owner.url());
  // Confirmed: saved, both dialogs closed, the entry translated again under it.
  await productSwitch.check();
  await instructions.getByRole("button", { name: "Save" }).click();
  await nextModelReply(JSON.stringify({ segments: { "1": `Dunkler Modus ${slug}`, "2": "Wechsle das Design im Profilmenü." } }), title);
  await product.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByText("Saved Deutsch's instructions")).toBeVisible();
  await expect(product).toBeHidden();
  await expect(instructions).toBeHidden();
  await menu.click();
  await owner.getByRole("menuitem", { name: "Instructions…" }).click();
  await expect(productSwitch).toBeChecked();
  await instructions.getByRole("button", { name: "Cancel" }).click();
  await expect(instructions).toBeHidden();
  // The stale tab saves only its instructions: the switch it never touched stays on.
  await stale.getByRole("button", { name: "Actions for German" }).click();
  await stale.getByRole("menuitem", { name: "Instructions…" }).click();
  const staleInstructions = stale.getByRole("dialog", { name: "Translating into Deutsch" });
  await expect(staleInstructions.getByRole("switch", { name: "Our product is available in Deutsch" })).not.toBeChecked();
  await staleInstructions.getByLabel("Instructions").fill("Use du, not Sie.");
  await staleInstructions.getByRole("button", { name: "Save" }).click();
  await expect(stale.getByText("Saved Deutsch's instructions")).toBeVisible();
  await stale.close();
  await owner.reload();
  await menu.click();
  await owner.getByRole("menuitem", { name: "Instructions…" }).click();
  await expect(instructions.getByLabel("Instructions")).toHaveValue("Use du, not Sie.");
  await expect(productSwitch).toBeChecked();
  await instructions.getByRole("button", { name: "Cancel" }).click();
  await expect(instructions).toBeHidden();

  await owner.setViewportSize({ width: 390, height: 844 });
  await checkpoint(owner, "settings-languages-entries-phone", { fullPage: false });
});

test("an owner edits the glossary: a term's word per language, one never translated, saved after saying which pages it updates; a card per term on phones", async ({ browser }, testInfo) => {
  // A long journey (the screen's every case, a reload, a phone): past the default on a loaded runner.
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  // German and French written by the team: nothing asks the model. A page using Board, with its German.
  await api("/languages", { languages: [{ code: "de", newPages: "manual" }, { code: "fr", newPages: "manual" }] }, "PATCH");
  await api("/glossary", { terms: [{ term: "Board", translations: { de: "Tafel" } }] }, "PATCH");
  const article = await api("/articles", { title: "Boards", body: "Make a Board for ideas." });
  await api(`/articles/${article.slug}/publish`, {});
  await query(
    `INSERT INTO article_translation (id, "articleId", "projectId", language, title, body, automatic, "publishedAt", "updatedAt")
     SELECT gen_random_uuid()::text, a.id, a."projectId", 'de', 'Tafeln', 'Eine Tafel für Ideen.', false, now(), now()
     FROM article a JOIN project p ON p.id = a."projectId" WHERE p.slug = $1 AND a.slug = $2`,
    [slug, article.slug],
  );

  await owner.setViewportSize({ width: 1280, height: 800 });
  // From Settings → Languages' Glossary row.
  await owner.goto(`/app/${slug}/settings/languages`);
  await expect(owner.getByRole("region", { name: "Languages" }).getByRole("link", { name: /^Glossary/ })).toContainText("1 term");
  await owner.getByRole("region", { name: "Languages" }).getByRole("link", { name: /^Glossary/ }).click();
  await owner.waitForURL(`**/app/${slug}/settings/languages/glossary`);
  const pane = owner.getByRole("region", { name: "Glossary" });
  await expect(pane.getByRole("link", { name: "Languages" })).toHaveAttribute("href", `/app/${slug}/settings/languages`);
  const terms = pane.getByRole("list", { name: "Terms" });
  await expect(terms.getByRole("textbox", { name: "Term", exact: true })).toHaveValue("Board");
  await expect(terms.getByRole("textbox", { name: "Board in Deutsch" })).toHaveValue("Tafel");
  await expect(terms.getByRole("textbox", { name: "Board in Français" })).toHaveAttribute("placeholder", "Model decides");
  await expect(pane.getByRole("button", { name: "Save changes" })).toBeDisabled();

  // Board's German changes; Acme is added, never translated.
  await terms.getByRole("textbox", { name: "Board in Deutsch" }).fill("Brett");
  await pane.getByRole("button", { name: "Add term" }).click();
  await expect(terms.getByRole("textbox", { name: "Term", exact: true }).last()).toBeFocused();
  await terms.getByRole("textbox", { name: "Term", exact: true }).last().fill("Acme");
  await terms.getByRole("switch", { name: "Never translated: Acme" }).check();
  // Never translated: no word per language for it.
  await expect(terms.getByRole("textbox", { name: "Acme in Deutsch" })).toHaveCount(0);
  await checkpoint(owner, "glossary", { fullPage: false });

  // A German page kept up to date that uses Board: saving would translate it again, so the dialog says about what that costs
  // (the model's prices, in credits on this server). Cancelled, and the page taken away again: nothing asks the model.
  const ideas = await api("/articles", { title: "Ideas", body: "Every Board takes ideas." });
  await api(`/articles/${ideas.slug}/publish`, {});
  const automaticVersion = (sql: string) => query(sql, [slug, ideas.slug]);
  await automaticVersion(
    `INSERT INTO article_translation (id, "articleId", "projectId", language, title, body, automatic, "publishedAt", "updatedAt")
     SELECT gen_random_uuid()::text, a.id, a."projectId", 'de', 'Ideen', 'Jede Tafel nimmt Ideen.', true, now(), now()
     FROM article a JOIN project p ON p.id = a."projectId" WHERE p.slug = $1 AND a.slug = $2`,
  );
  await pane.getByRole("button", { name: "Save changes" }).click();
  const costly = owner.getByRole("alertdialog", { name: "Save the glossary?" });
  await expect(costly).toContainText("Translated again1 page");
  await expect(costly).toContainText(/CostAbout [\d.]+ credits?Cancel/);
  await checkpoint(owner, "glossary-confirm-cost", { fullPage: false });
  await costly.getByRole("button", { name: "Cancel" }).click();
  await expect(costly).toBeHidden();
  await automaticVersion(`DELETE FROM article_translation t USING article a, project p WHERE t."articleId" = a.id AND p.id = a."projectId" AND p.slug = $1 AND a.slug = $2`);

  // Saving asks first: the German page using Board is the team's, so it gets its sections to update. What it asks about is
  // the terms as Save found them: an edit made while it works that out (its request held here) isn't saved with them.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let posts = 0;
  await owner.route("**/api/trpc/glossary.update**", async (route) => {
    if (route.request().method() === "POST" && posts++ === 0) await held;
    await route.continue();
  });
  await pane.getByRole("button", { name: "Save changes" }).click();
  await terms.getByRole("textbox", { name: "Board in Français" }).fill("Planche");
  release();
  const confirm = owner.getByRole("alertdialog", { name: "Save the glossary?" });
  await expect(confirm).toContainText("To update1 page your team writes");
  await checkpoint(owner, "glossary-confirm", { fullPage: false });
  await confirm.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByText("Saved the glossary")).toBeVisible();
  await expect(confirm).toBeHidden();
  await owner.unroute("**/api/trpc/glossary.update**");
  // Saved as Save found it: French's "Planche" (typed after) isn't, and is still there to save.
  const saved = (await api("/glossary", undefined, "GET")) as unknown as { terms: { term: string; translations: Record<string, string> }[] };
  expect(saved.terms.find(({ term }) => term === "Board")?.translations).toEqual({ de: "Brett" });
  await expect(pane.getByRole("button", { name: "Save changes" })).toBeEnabled();

  // A change no page uses (French's word for Board: no French page) saves without asking; Enter in a field saves, as Save changes does.
  await terms.getByRole("textbox", { name: "Board in Français" }).fill("Tableau");
  await terms.getByRole("textbox", { name: "Board in Français" }).press("Enter");
  await expect(pane.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await expect(owner.getByRole("alertdialog")).toHaveCount(0);

  // The same term twice is refused, and what's on screen stays.
  await pane.getByRole("button", { name: "Add term" }).click();
  await terms.getByRole("textbox", { name: "Term", exact: true }).last().fill("board");
  await pane.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("“board” is in the glossary twice")).toBeVisible();
  await expect(terms.getByRole("textbox", { name: "Term", exact: true }).last()).toHaveValue("board");
  // Removed: focus goes to the term before it, and there's nothing left to save.
  await terms.getByRole("button", { name: "Remove board", exact: true }).click();
  await expect(terms.getByRole("textbox", { name: "Term", exact: true }).last()).toBeFocused();
  await expect(terms.getByRole("textbox", { name: "Term", exact: true }).last()).toHaveValue("Acme");
  await expect(pane.getByRole("button", { name: "Save changes" })).toBeDisabled();

  // A row with a word but no term isn't dropped quietly: saving it says so.
  await pane.getByRole("button", { name: "Add term" }).click();
  await terms.getByRole("textbox", { name: "this term in Deutsch" }).fill("Tafel");
  await pane.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("Write the term first")).toBeVisible();
  await expect(terms.getByRole("textbox", { name: "Term", exact: true }).last()).toBeFocused();
  // Leaving with changes not saved asks first.
  await pane.getByRole("link", { name: "Languages" }).click();
  const leave = owner.getByRole("alertdialog", { name: "Leave without saving?" });
  await leave.getByRole("button", { name: "Keep editing" }).click();
  await expect(leave).toBeHidden();
  await terms.getByRole("button", { name: "Remove this term", exact: true }).click();
  await expect(pane.getByRole("button", { name: "Save changes" })).toBeDisabled();

  // A teammate saves meanwhile: Zeta added, Board's French changed. A save from the list shown here is refused, what was
  // typed kept and the teammate's changes merged in, marked; saved again, it goes on top of them, with both.
  const theirs = (await api("/glossary", undefined, "GET")) as unknown as { terms: { term: string; keep: boolean; translations: Record<string, string> }[] };
  const board = (list: typeof theirs.terms) => list.find(({ term }) => term === "Board")!;
  board(theirs.terms).translations.fr = "Planche";
  // German too, as the owner changes it here: theirs is shown under the owner's word, to choose from.
  board(theirs.terms).translations.de = "Pinnwand";
  await api("/glossary", { terms: [...theirs.terms, { term: "Zeta", translations: { fr: "Zêta" } }] }, "PATCH");
  await terms.getByRole("textbox", { name: "Board in Deutsch" }).fill("Planke");
  await pane.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("Changed meanwhile: check the marked terms, then save")).toBeVisible();
  await expect(terms.getByRole("textbox", { name: "Board in Deutsch" })).toHaveValue("Planke");
  await expect(terms.getByRole("textbox", { name: "Board in Deutsch" })).toHaveAccessibleDescription("Theirs: Pinnwand");
  await expect(terms.getByRole("textbox", { name: "Board in Français" })).toHaveValue("Planche");
  await expect(terms.getByRole("textbox", { name: "Zeta in Français" })).toHaveValue("Zêta");
  await expect(terms.getByRole("textbox", { name: "Term", exact: true }).last()).toHaveAccessibleDescription("Added meanwhile");
  await expect(terms.getByRole("listitem").filter({ has: owner.getByRole("textbox", { name: "Board in Deutsch" }) }).getByRole("textbox", { name: "Term", exact: true })).toHaveAccessibleDescription("Changed meanwhile");
  await checkpoint(owner, "glossary-meanwhile", { fullPage: false });
  await pane.getByRole("button", { name: "Save changes" }).click();
  await confirm.getByRole("button", { name: "Save" }).click();
  await expect(pane.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await expect(terms.getByText("Added meanwhile")).toHaveCount(0);
  await expect(terms.getByText("Theirs: Pinnwand")).toHaveCount(0);
  const both = (await api("/glossary", undefined, "GET")) as unknown as typeof theirs;
  expect(board(both.terms).translations).toEqual({ de: "Planke", fr: "Planche" });
  expect(both.terms.map(({ term }) => term)).toEqual(["Acme", "Board", "Zeta"]);
  // Back on Settings → Languages, its Glossary row counts the saved terms; forward again, the glossary is as saved, not
  // the page kept from before the saves (their refresh drops that).
  await owner.goBack();
  await expect(owner.getByRole("region", { name: "Languages" }).getByRole("link", { name: /^Glossary/ })).toContainText("3 terms");
  await owner.goForward();
  await expect(terms.getByRole("textbox", { name: "Board in Deutsch" })).toHaveValue("Planke");

  // Saved: there after a reload, and as a card per term on a phone.
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.reload();
  await expect(terms.getByRole("textbox", { name: "Board in Deutsch" })).toHaveValue("Planke");
  await expect(terms.getByRole("listitem").filter({ has: owner.getByRole("switch", { checked: true }) }).getByRole("textbox", { name: "Term", exact: true })).toHaveValue("Acme");
  await expect(terms.getByText("Deutsch", { exact: true }).first()).toBeVisible();
  await checkpoint(owner, "glossary-phone");
});
