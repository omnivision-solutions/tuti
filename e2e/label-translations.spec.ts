import { randomUUID } from "node:crypto";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL, portalUrl } from "./env";
import { expect, test } from "./fixtures";
import { apiFor, createProject, signUp } from "./helpers";
import { nextModelReply } from "./model";

/** Labels' translations (docs/plan.md, Languages, L13 and L15; ST11): a collection's name and description, a tab's and a board's on their own settings; the help center home's, the navigation's and the widget's on Languages, a list per language. */

test("a collection's settings show its name in each language: German kept up to date, French added by the team, then edited and kept up to date again; on a phone too", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  // In the description, so this journey's requests to the model are told apart from others running alongside.
  const token = randomUUID().slice(0, 8);
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/collections", { name: "Getting started", description: `The basics ${token}.` });

  // With the project's language alone, nothing to translate it into: no Translations.
  await owner.setViewportSize({ width: 1280, height: 800 });
  await owner.goto(`/app/${slug}/help-center/collections/getting-started/settings`);
  await expect(owner.getByRole("textbox", { name: "Name" })).toHaveValue("Getting started");
  await expect(owner.getByRole("heading", { name: "Translations" })).toHaveCount(0);
  await expect(owner.getByRole("list", { name: "Translations" })).toHaveCount(0);

  // German kept up to date (Automatic for new pages), French written by the team.
  await nextModelReply(JSON.stringify({ segments: { "0.n": "Erste Schritte", "0.d": `Die Grundlagen ${token}.` } }), token);
  await api("/languages", { languages: [{ code: "de" }, { code: "fr", newPages: "manual" }] }, "PATCH");
  const card = owner.getByRole("list", { name: "Translations" });
  const row = (code: string) => card.getByRole("listitem").filter({ has: owner.getByText(code, { exact: true }) });
  // German, translated in the background as it was added.
  await expect(async () => {
    await owner.reload();
    await expect(row("de")).toContainText("Erste Schritte", { timeout: 1000 });
  }).toPass();
  await expect(row("de")).toContainText(`Die Grundlagen ${token}.`);
  await expect(row("de")).toContainText("Automatic");
  await expect(row("fr")).toContainText("Not translated: readers see the English name");
  await checkpoint(owner, "collection-translations", { fullPage: false });

  // French, the team's own.
  await owner.getByRole("button", { name: "Add Français" }).click();
  const dialog = owner.getByRole("dialog", { name: "In Français" });
  await expect(dialog.getByRole("switch", { name: "Keep up to date" })).not.toBeChecked();
  await dialog.getByRole("textbox", { name: "Name" }).fill("Premiers pas");
  await dialog.getByRole("textbox", { name: "Description" }).fill("Les bases.");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByText("Saved the Français name")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(row("fr")).toContainText("Premiers pas");
  await expect(row("fr")).toContainText("Edited");

  // German edited: typing turns Keep up to date off, so it's the team's now.
  await owner.getByRole("button", { name: "Edit Deutsch" }).click();
  const german = owner.getByRole("dialog", { name: "In Deutsch" });
  const keep = german.getByRole("switch", { name: "Keep up to date" });
  await expect(keep).toBeChecked();
  await german.getByRole("textbox", { name: "Name" }).fill("Los geht's");
  await expect(keep).not.toBeChecked();
  await german.getByRole("button", { name: "Save" }).click();
  await expect(german).toBeHidden();
  await expect(row("de")).toContainText("Los geht's");
  await expect(row("de")).toContainText("Edited");

  // Kept up to date again: translated anew, readers seeing the English name meanwhile.
  await nextModelReply(JSON.stringify({ segments: { "0.n": "Erste Schritte", "0.d": `Die Grundlagen ${token}.` } }), token);
  await owner.getByRole("button", { name: "Edit Deutsch" }).click();
  await keep.check();
  await german.getByRole("button", { name: "Save" }).click();
  await expect(german).toBeHidden();
  await expect(async () => {
    await owner.reload();
    await expect(row("de")).toContainText("Erste Schritte", { timeout: 1000 });
  }).toPass();
  await expect(row("de")).toContainText("Automatic");

  // Sample content is never translated: its dialog offers no Keep up to date.
  await query(`UPDATE collection c SET sample = true FROM project p WHERE p.id = c."projectId" AND p.slug = $1 AND c.slug = 'getting-started'`, [slug]);
  await owner.reload();
  await owner.getByRole("button", { name: "Edit Deutsch" }).click();
  await expect(german.getByRole("textbox", { name: "Name" })).toBeVisible();
  await expect(german.getByRole("switch", { name: "Keep up to date" })).toHaveCount(0);
  await german.getByRole("button", { name: "Cancel" }).click();
  await expect(german).toBeHidden();

  // On a phone: the rows fit, the names wrap.
  await owner.setViewportSize({ width: 390, height: 844 });
  await row("fr").scrollIntoViewIfNeeded();
  await expect(row("de").getByText("Automatic").filter({ visible: true })).toBeInViewport();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "collection-translations-phone", { fullPage: false });
});

test("a tab's settings show its name in each language: German kept up to date, French added by the team (a name only); on a phone too", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  // In its name, so this journey's requests to the model are told apart from others running alongside.
  const token = randomUUID().slice(0, 8);
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/languages", { languages: [{ code: "de" }, { code: "fr", newPages: "manual" }] }, "PATCH");
  await nextModelReply(JSON.stringify({ segments: { "0.n": `Anleitungen ${token}` } }), token);
  const tab = (await api("/tabs", { name: `Guides ${token}` })) as { slug: string };

  await owner.setViewportSize({ width: 1280, height: 800 });
  await owner.goto(`/app/${slug}/help-center/tabs/${tab.slug}?view=settings`);
  const card = owner.getByRole("list", { name: "Translations" });
  const row = (code: string) => card.getByRole("listitem").filter({ has: owner.getByText(code, { exact: true }) });
  await expect(async () => {
    await owner.reload();
    await expect(row("de")).toContainText(`Anleitungen ${token}`, { timeout: 1000 });
  }).toPass();
  await expect(row("de")).toContainText("Automatic");
  await expect(row("fr")).toContainText("Not translated: readers see the English name");
  await checkpoint(owner, "tab-translations", { fullPage: false });

  // French, the team's own: a tab has a name only.
  await owner.getByRole("button", { name: "Add Français" }).click();
  const dialog = owner.getByRole("dialog", { name: "In Français" });
  await expect(dialog.getByRole("textbox", { name: "Description" })).toHaveCount(0);
  await dialog.getByRole("textbox", { name: "Name" }).fill("Guides pratiques");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(row("fr")).toContainText("Guides pratiques");
  await expect(row("fr")).toContainText("Edited");

  await owner.setViewportSize({ width: 390, height: 844 });
  await row("fr").scrollIntoViewIfNeeded();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "tab-translations-phone", { fullPage: false, toasts: false });
});

test("a board's settings show its name in each language, after its details: German kept up to date, French added by the team; on a phone too", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  // Its first board, Feature requests, translated into German as the language is added (global-setup's standing reply).
  await api("/languages", { languages: [{ code: "de" }, { code: "fr", newPages: "manual" }] }, "PATCH");

  await owner.setViewportSize({ width: 1280, height: 800 });
  await owner.goto(`/app/${slug}/settings/boards-tags`);
  const edit = owner.getByRole("dialog", { name: "Edit board" });
  const card = edit.getByRole("list", { name: "Translations" });
  const row = (code: string) => card.getByRole("listitem").filter({ has: owner.getByText(code, { exact: true }) });
  await expect(async () => {
    await owner.reload();
    await owner.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(row("de")).toContainText("Funktionswünsche", { timeout: 1000 });
  }).toPass();
  await expect(row("de")).toContainText("Automatic");
  await expect(row("fr")).toContainText("Not translated: readers see the English name");
  await card.scrollIntoViewIfNeeded();
  await checkpoint(owner, "board-translations", { fullPage: false });

  // French, the team's own: a name and a description, saved on its own (not the board's form).
  await row("fr").getByRole("button", { name: "Add Français" }).click();
  const dialog = owner.getByRole("dialog", { name: "In Français" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("Idées");
  await dialog.getByRole("textbox", { name: "Description" }).fill("Ce qu'il faut construire.");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByText("Saved the Français name")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(row("fr")).toContainText("Idées");
  await expect(row("fr")).toContainText("Ce qu'il faut construire.");
  await expect(row("fr")).toContainText("Edited");
  await expect(owner.getByText("Board updated")).toHaveCount(0);
  await expect(edit).toBeVisible();
  // The board's own Save, after its Translations, still saves its details (its button's words: nothing to translate again).
  await edit.getByRole("textbox", { name: "Button" }).fill("Request a feature");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.getByText("Board updated")).toBeVisible();
  await expect(edit).toBeHidden();
  await owner.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(edit.getByRole("textbox", { name: "Button" })).toHaveValue("Request a feature");

  // On a phone: the rows fit.
  await owner.setViewportSize({ width: 390, height: 844 });
  await row("fr").scrollIntoViewIfNeeded();
  await expect(row("de").getByText("Automatic").filter({ visible: true })).toBeInViewport();
  expect(await edit.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await checkpoint(owner, "board-translations-phone", { fullPage: false, toasts: false });

  // Only the team's: readers don't see it, so nothing translates it (no Keep up to date, as on a sample collection).
  await query(`UPDATE board b SET "postVisibility" = 'TEAM', translations = '{}' FROM project p WHERE p.id = b."projectId" AND p.slug = $1`, [slug]);
  await owner.reload();
  await owner.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(row("de")).toContainText("Not translated: readers see the English name");
  await row("de").getByRole("button", { name: "Add Deutsch" }).click();
  const german = owner.getByRole("dialog", { name: "In Deutsch" });
  await expect(german.getByRole("textbox", { name: "Name" })).toBeVisible();
  await expect(german.getByRole("switch", { name: "Keep up to date" })).toHaveCount(0);
  await german.getByRole("button", { name: "Cancel" }).click();
  await expect(german).toBeHidden();
});

test("Languages: a language opens its labels, the help center home's title and subtitle among them once the team writes one: German kept up to date, French the team's; readers see them at its address", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  // In its title, so this journey's requests to the model are told apart from others running alongside.
  const token = randomUUID().slice(0, 8);
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/languages", { languages: [{ code: "de", live: true }, { code: "fr", newPages: "manual" }] }, "PATCH");

  // A language's row on Languages opens its labels. The portal's own words (already in each language): nothing to translate.
  await owner.setViewportSize({ width: 1280, height: 800 });
  await owner.goto(`/app/${slug}/settings/languages`);
  await owner.getByRole("list", { name: "Other languages" }).getByRole("link", { name: /Deutsch/ }).click();
  await owner.waitForURL(`**/app/${slug}/settings/languages/de`);
  await expect(owner.getByRole("region", { name: "Deutsch" }).getByText("No labels of your own yet")).toBeVisible();
  await expect(owner.getByRole("list", { name: "Labels" })).toHaveCount(0);
  // Reached by a link, so hydrated: scrolled with focus on its way back, the header shrinks and the way back is an
  // arrow, the same link, still focused and named; the page's line is still there for screen readers.
  const deutsch = owner.getByRole("region", { name: "Deutsch" });
  const header = deutsch.locator('[data-slot="pane-header"]');
  const back = header.getByRole("link", { name: "Languages" });
  await back.focus();
  const body = deutsch.locator('[data-slot="pane-body"]');
  await body.evaluate((box) => {
    const room = document.createElement("div");
    room.dataset.testRoom = "";
    room.style.height = "1200px";
    box.append(room);
  });
  // Past halfway but not shrunk yet, the way back is already only its arrow: a click on the title beside it isn't one on
  // the faded label.
  const tall = (await header.boundingBox())!.height;
  // A third of the way, the faded way back moving down to the title: a click on the title's first letters is the title's.
  const heading = header.getByRole("heading", { level: 1 });
  await body.evaluate((box, y) => box.scrollTo(0, y), Math.round((tall - 57) * 0.35));
  await expect.poll(async () => (await header.boundingBox())!.height).toBeLessThan(tall - 8);
  const word = (await heading.boundingBox())!;
  expect(await heading.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), { x: word.x + 4, y: word.y + 4 })).toBe(true);
  await body.evaluate((box, y) => box.scrollTo(0, y), Math.round((tall - 57) * 0.75));
  await expect.poll(async () => (await header.boundingBox())!.height).toBeLessThan(tall - 20);
  await expect(header).not.toHaveAttribute("data-compact");
  expect((await back.boundingBox())!.width).toBeLessThanOrEqual(40);
  await body.evaluate((box) => box.scrollTo(0, 400));
  await expect(header).toHaveAttribute("data-compact", "true");
  // Shrunk, the arrow beside the title is the way back.
  const arrow = (await back.boundingBox())!;
  expect(await back.evaluate((link, { x, y }) => link.contains(document.elementFromPoint(x, y)), { x: arrow.x + arrow.width / 2, y: arrow.y + arrow.height / 2 })).toBe(true);
  await expect(back).toBeFocused();
  await expect(back).toBeInViewport();
  await expect(header).toContainText("Your labels in Deutsch.");
  await body.evaluate((box) => {
    box.querySelector("[data-test-room]")!.remove();
    box.scrollTo(0, 0);
  });
  await expect(header).not.toHaveAttribute("data-compact");
  // Not one of the project's other languages (the default, or one it hasn't added): not found.
  for (const code of ["en", "es"]) {
    await owner.goto(`/app/${slug}/settings/languages/${code}`);
    await expect(owner.getByRole("heading", { name: "This page could not be found." }), code).toBeVisible();
  }
  await owner.goto(`/app/${slug}/settings/languages/de`);

  // The team's title and subtitle: German translated in the background.
  await nextModelReply(JSON.stringify({ segments: { "0.n": `Hilfe ${token}`, "0.d": "Anleitungen und Antworten." } }), token);
  await api("/branding", { docsHome: { title: `Help ${token}`, subtitle: "Guides and answers." } }, "PATCH");
  const home = owner.getByRole("list", { name: "Labels" }).getByRole("listitem").filter({ hasText: "Help center home" });
  await expect(async () => {
    await owner.reload();
    await expect(home).toContainText(`Hilfe ${token} · Anleitungen und Antworten.`, { timeout: 1000 });
  }).toPass();
  await expect(home).toContainText("Automatic");
  await checkpoint(owner, "language-labels-docs-home", { fullPage: false });

  // French, the team's own: a title only.
  await owner.goto(`/app/${slug}/settings/languages/fr`);
  await expect(home).toContainText("Not translated: readers see the English title and subtitle");
  await home.getByRole("button", { name: "Add Help center home" }).click();
  const dialog = owner.getByRole("dialog", { name: "Help center home in Français" });
  await dialog.getByRole("textbox", { name: "Title", exact: true }).fill("Aide");
  await expect(dialog.getByRole("textbox", { name: "Subtitle" })).toHaveValue("");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByText("Saved the Français title")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(home).toContainText("Aide");
  await expect(home).toContainText("Edited");

  // Readers at German's address see its title and subtitle, marked as German; at the default address, the team's.
  const reader = await (await browser.newContext({ baseURL: portalUrl(slug) })).newPage();
  await reader.goto("/de/help");
  await expect(reader.getByRole("heading", { level: 1 })).toHaveText(`Hilfe ${token}`);
  await expect(reader.getByRole("heading", { level: 1 })).toHaveAttribute("lang", "de");
  await expect(reader.getByText("Anleitungen und Antworten.")).toBeVisible();
  await reader.goto("/help");
  await expect(reader.getByRole("heading", { level: 1 })).toHaveText(`Help ${token}`);
});

test("a language's labels on Languages: the navigation's links, German kept up to date, French the team's; readers see them at its address; on a phone too", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  // In a link's label, so this journey's requests to the model are told apart from others running alongside.
  const token = randomUUID().slice(0, 8);
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/languages", { languages: [{ code: "de", live: true }, { code: "fr", newPages: "manual" }] }, "PATCH");

  // Two links: German translated in the background.
  await owner.setViewportSize({ width: 1280, height: 800 });
  await nextModelReply(JSON.stringify({ segments: { "0.n": `Preise ${token}`, "1.n": "Status" } }), token);
  await api("/branding", { headerLinks: [{ label: `Pricing ${token}`, url: "https://example.com/pricing" }], footerLinks: [{ label: "Status", url: "https://status.example.com" }] }, "PATCH");
  await owner.goto(`/app/${slug}/settings/languages/de`);
  const navigation = owner.getByRole("list", { name: "Labels" }).getByRole("listitem").filter({ hasText: "Navigation" });
  await expect(async () => {
    await owner.reload();
    await expect(navigation).toContainText(`Preise ${token} · Status`, { timeout: 1000 });
  }).toPass();
  await expect(navigation).toContainText("Automatic");
  await checkpoint(owner, "language-labels", { fullPage: false });

  // French, the team's own: one label of two.
  await owner.goto(`/app/${slug}/settings/languages/fr`);
  await expect(navigation).toContainText("Not translated: readers see the English labels");
  await navigation.getByRole("button", { name: "Add Navigation" }).click();
  const dialog = owner.getByRole("dialog", { name: "Navigation in Français" });
  await dialog.getByRole("textbox", { name: `Pricing ${token}` }).fill("Tarifs");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByText("Saved the Français labels")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(navigation).toContainText("Tarifs");
  await expect(navigation).toContainText("1 of 2 as written");
  await expect(navigation).toContainText("Edited");

  // Readers at German's address see its labels, marked as German; at the default address, the team's.
  const reader = await (await browser.newContext({ baseURL: portalUrl(slug) })).newPage();
  await reader.goto("/de");
  await expect(reader.getByRole("link", { name: `Preise ${token}` })).toHaveAttribute("lang", "de");
  await reader.goto("/");
  await expect(reader.getByRole("link", { name: `Pricing ${token}` })).toBeVisible();

  // On a phone: the rows fit.
  await owner.setViewportSize({ width: 390, height: 844 });
  await navigation.scrollIntoViewIfNeeded();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "language-labels-phone", { fullPage: false });
  // With many links, the dialog scrolls inside the window: its Save can be reached.
  const many = Array.from({ length: 10 }, (_, i) => ({ label: `Link ${i + 1}`, url: `https://example.com/${i + 1}` }));
  // (German the team's own first, so the new links aren't sent to the model.)
  await api("/navigation/translations/de", { keepUpToDate: false, texts: {} }, "PATCH");
  await api("/branding", { headerLinks: many.slice(0, 5), footerLinks: many.slice(5) }, "PATCH");
  await owner.reload();
  await navigation.getByRole("button", { name: "Add Navigation" }).click();
  const long = owner.getByRole("dialog", { name: "Navigation in Français" });
  await long.getByRole("button", { name: "Save" }).scrollIntoViewIfNeeded();
  await expect(long.getByRole("button", { name: "Save" })).toBeInViewport();
  await long.getByRole("button", { name: "Cancel" }).click();

  // Navigation's own page has no translations of its own: it points to Languages.
  await owner.goto(`/app/${slug}/settings/navigation`);
  await owner.getByText("Translations are on").getByRole("link", { name: "Languages" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/languages`);
});

test("a language's labels on Languages: the widget panel's words, German kept up to date, French the team's; the panel at its address shows them", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  // In Home's heading, so this journey's requests to the model are told apart from others running alongside.
  const token = randomUUID().slice(0, 8);
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/languages", { languages: [{ code: "de", live: true }, { code: "fr", newPages: "manual" }] }, "PATCH");

  // Home's heading, greeting and a quick link: German translated in the background.
  await owner.setViewportSize({ width: 1280, height: 800 });
  await nextModelReply(JSON.stringify({ segments: { "0.n": `Hilfe ${token}`, "1.n": "Hallo!", "2.n": "Statusseite" } }), token);
  await api("/widget", { title: `Help ${token}`, greeting: "Hi!", links: [{ label: "Status", url: "https://status.example.com" }] }, "PATCH");
  await owner.goto(`/app/${slug}/settings/languages/de`);
  const widget = owner.getByRole("list", { name: "Labels" }).getByRole("listitem").filter({ hasText: "Widget" });
  await expect(async () => {
    await owner.reload();
    await expect(widget).toContainText(`Hilfe ${token} · Hallo! · Statusseite`, { timeout: 1000 });
  }).toPass();
  await expect(widget).toContainText("Automatic");
  await checkpoint(owner, "language-labels-widget", { fullPage: false });

  // French, the team's own: the heading only.
  await owner.goto(`/app/${slug}/settings/languages/fr`);
  await expect(widget).toContainText("Not translated: readers see the English words");
  await widget.getByRole("button", { name: "Add Widget" }).click();
  const dialog = owner.getByRole("dialog", { name: "Widget in Français" });
  await dialog.getByRole("textbox", { name: `Help ${token}` }).fill("Aide");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByText("Saved the Français words")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(widget).toContainText("Aide");
  await expect(widget).toContainText("2 of 3 as written");

  // The panel at German's address: its heading and link in German, marked as German; at the default address, the team's.
  const reader = await (await browser.newContext({ baseURL: portalUrl(slug) })).newPage();
  await reader.goto("/de/widget");
  await expect(reader.getByText(`Hilfe ${token}`)).toHaveAttribute("lang", "de");
  await expect(reader.getByText("Hallo!")).toHaveAttribute("lang", "de");
  await expect(reader.getByRole("link", { name: "Statusseite" }).getByText("Statusseite")).toHaveAttribute("lang", "de");
  await reader.goto("/widget");
  await expect(reader.getByText(`Help ${token}`)).toBeVisible();
});
