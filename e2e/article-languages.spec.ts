import { randomUUID } from "node:crypto";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL, portalUrl } from "./env";
import { apiFor, createProject, newPerson, signUp } from "./helpers";
import { nextModelReply } from "./model";

/**
 * An article in the reader's language (docs/plan.md, Languages, L8): its German version at its German address, and in
 * French, which it isn't translated into, the English with a line saying so. German and French are Manual for new pages
 * (nothing asks the model here); the German version is the team's, written through the API.
 */
test("a reader reads an article in German at its German address, and in French sees the English with a line saying so", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/languages", { languages: [{ code: "de", live: true, newPages: "manual" }, { code: "fr", live: true, newPages: "manual" }] }, "PATCH");
  // In a collection, before Refunds (English only).
  await api("/collections", { name: "Payments" });
  await api("/articles", { title: "Billing", body: "Pay by card.", collection: "payments" });
  await api("/articles/billing/publish", {});
  await api("/articles", { title: "Refunds", body: "Refunds take a week.", collection: "payments" });
  await api("/articles/refunds/publish", {});
  await api("/articles", { title: "Invoices", body: "Invoices come by email.", collection: "payments" });
  await api("/articles/invoices/publish", {});
  // The team's German, written and published.
  const blank = (await api("/articles/billing/languages/de", undefined, "GET")) as unknown as { version: string };
  const content = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Mit Karte zahlen." }] }] };
  await api("/articles/billing/languages/de/draft", { title: "Abrechnung", content, version: blank.version }, "PATCH");
  await api("/articles/billing/languages/de/publish", {});

  const reader = await newPerson(browser, portalUrl(slug));
  await reader.goto("/de/help/abrechnung");
  const title = reader.getByRole("heading", { name: "Abrechnung", level: 1 });
  await expect(title).toBeVisible();
  await expect(title).toHaveAttribute("lang", "de");
  await expect(reader.getByText("Mit Karte zahlen.")).toBeVisible();
  // Search engines get each language it's in at its own address, and no other.
  await expect(reader.locator('link[rel="canonical"]')).toHaveAttribute("href", `${portalUrl(slug)}/de/help/abrechnung`);
  await expect(reader.locator('link[rel="alternate"][hreflang="en"]')).toHaveAttribute("href", `${portalUrl(slug)}/help/billing`);
  await expect(reader.locator('link[rel="alternate"][hreflang="fr"]')).toHaveCount(0);
  // The sidebar lists it by its German title, marked as German, at its German address.
  const sidebar = reader.getByRole("navigation", { name: "Dokumentation", exact: true });
  const entry = sidebar.getByRole("link", { name: "Abrechnung" });
  await expect(entry).toHaveAttribute("href", /\/de\/help\/abrechnung$/);
  await expect(entry.locator("[lang=de]")).toHaveText("Abrechnung");
  await checkpoint(reader, "article-in-german");
  // Refunds, not in German, steps back to it by its German title and address.
  await reader.goto("/de/help/refunds");
  const previous = reader.locator('a[rel="prev"]');
  await expect(previous).toHaveAttribute("href", /\/de\/help\/abrechnung$/);
  await expect(previous.locator("[lang=de]")).toHaveText("Abrechnung");
  // Its collection's page lists it the same way (as does the sidebar beside it).
  await reader.goto("/de/help/payments");
  const listed = reader.getByRole("link", { name: "Abrechnung", exact: true });
  await expect(listed).toHaveCount(2);
  for (const link of await listed.all()) {
    await expect(link).toHaveAttribute("href", /\/de\/help\/abrechnung$/);
    await expect(link.locator("[lang=de]")).toHaveText("Abrechnung");
  }

  // Read once each, the three are the docs home's popular articles and the widget's suggested ones: Billing by its
  // German title, marked as German, at its German address.
  for (const article of ["abrechnung", "refunds", "invoices"]) {
    const counted = reader.waitForResponse((response) => response.url().includes("/api/trpc/readerDocs.view"));
    await reader.goto(`/de/help/${article}`);
    await counted;
  }
  await reader.goto("/de/help");
  const chip = reader.getByRole("list", { name: "Vorgeschlagene Artikel" }).getByRole("link", { name: "Abrechnung" });
  await expect(chip).toHaveAttribute("href", /\/de\/help\/abrechnung$/);
  await expect(chip).toHaveAttribute("lang", "de");
  const row = reader.getByRole("region", { name: "Beliebte Artikel" }).getByRole("link", { name: "Abrechnung" });
  await expect(row).toHaveAttribute("href", /\/de\/help\/abrechnung$/);
  await expect(row.locator("[lang=de]")).toHaveText("Abrechnung");
  await reader.goto("/de/widget");
  await expect(reader.getByRole("list", { name: "Vorgeschlagene Artikel" }).getByRole("link", { name: "Abrechnung" }).locator("[lang=de]")).toHaveText("Abrechnung");
  // The widget's Help center lists it the same way in its collection.
  await reader.goto("/de/widget?tab=docs&collection=payments");
  const listedInWidget = reader.getByRole("link", { name: "Abrechnung" });
  await expect(listedInWidget).toHaveAttribute("href", /article=abrechnung/);
  await expect(listedInWidget.locator("[lang=de]")).toHaveText("Abrechnung");

  // Search at the German address finds it by its English words and lists it as its German version; Refunds, not in German,
  // in English. The widget's search the same way.
  await reader.goto("/de/help?q=card");
  const results = reader.getByRole("list", { name: "Suchergebnisse" });
  const found = results.getByRole("link", { name: "Abrechnung" });
  await expect(found).toHaveAttribute("href", /\/de\/help\/abrechnung$/);
  await expect(found.locator("[lang=de]")).toHaveText("Abrechnung");
  await expect(results.locator("p[lang=de]")).toHaveText("Mit Karte zahlen.");
  await checkpoint(reader, "search-in-german");
  await reader.goto("/de/help?q=refunds");
  await expect(reader.getByRole("list", { name: "Suchergebnisse" }).getByRole("link", { name: "Refunds" }).locator("[lang=en]")).toHaveText("Refunds");
  await reader.goto("/de/widget?tab=docs&q=card");
  const foundInWidget = reader.getByRole("list", { name: "Suchergebnisse" }).getByRole("link", { name: "Abrechnung" });
  await expect(foundInWidget).toHaveAttribute("lang", "de");
  await expect(foundInWidget).toHaveAttribute("href", /article=abrechnung/);

  // Its English slug at the German address goes to its German one; in English, its English one.
  await reader.goto("/de/help/billing");
  await expect(reader).toHaveURL(`${portalUrl(slug)}/de/help/abrechnung`);

  // French: the English, its `lang` English, with a line in French saying so; canonical to the English.
  await reader.goto("/fr/help/billing");
  await expect(reader.getByRole("heading", { name: "Billing", level: 1 })).toHaveAttribute("lang", "en");
  const line = reader.getByText("Cette page n'est pas encore disponible en français");
  await expect(line).toBeVisible();
  await expect(line).toHaveAttribute("lang", "fr");
  // Its sidebar entry too: the English title, marked as English.
  await expect(reader.getByRole("navigation", { name: "Documentation", exact: true }).getByRole("link", { name: "Billing" }).locator("[lang=en]")).toHaveText("Billing");
  await expect(reader.locator('link[rel="canonical"]')).toHaveAttribute("href", `${portalUrl(slug)}/help/billing`);
  await checkpoint(reader, "article-not-in-french");

  // Phones too: the line wraps above the title.
  await reader.setViewportSize({ width: 390, height: 844 });
  await expect(line).toBeVisible();
  await checkpoint(reader, "article-not-in-french-phone");
});

/** Where the editor's frame sits: its toolbar, its language row, its text column and the title's field in it. */
async function frame(page: Page) {
  const box = async (locator: Locator) => {
    const { x, y, width, height } = (await locator.boundingBox())!;
    return { x, y, width, height };
  };
  return {
    toolbar: await box(page.locator("#article-toolbar")),
    row: await box(page.getByRole("group", { name: "Language" })),
    // Its place and width (its height is its text's).
    column: { ...(await box(page.locator(".docs-article-form"))), height: undefined },
    title: await box(page.getByRole("textbox", { name: "Title" })),
  };
}

/**
 * The team writes an article's German in its editor (docs/plan.md L11): the language picker in the row under the toolbar,
 * a draft, then published. Switching language changes the words only: the toolbar, the row and the text column stay where
 * they are, on a desktop and a phone; with one language there's no row.
 */
test("the team writes a published article's German from its editor's language picker, in the same frame as its English", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  const { slug: article } = await api("/articles", { title: "Getting paid", body: "Payouts go out every Monday." });
  await api(`/articles/${article}/publish`, {});

  // One language: no row, the toolbar sits on the text.
  await team.setViewportSize({ width: 1280, height: 800 });
  await team.goto(`${APP_URL}/app/${slug}/help-center/${article}`);
  await expect(team.getByRole("textbox", { name: "Title" })).toHaveValue("Getting paid");
  await expect(team.getByRole("group", { name: "Language" })).toHaveCount(0);
  await checkpoint(team, "team-article-one-language");

  // German written by the team (Manual): nothing goes to the model.
  await api("/languages", { languages: [{ code: "de", newPages: "manual" }] }, "PATCH");
  await team.reload();
  const row = team.getByRole("group", { name: "Language" });
  await expect(row).toContainText("Default language·Deutsch not written yet");
  const english = await frame(team);
  // The picker: English first (the default), Deutsch not written yet, then the languages' settings.
  await team.getByRole("button", { name: "Language: English" }).click();
  await expect(team.getByRole("menuitem", { name: /English/ })).toContainText("Default");
  await expect(team.getByRole("menuitem", { name: /Deutsch/ })).toContainText("Not written yet");
  await expect(team.getByRole("menuitem", { name: "Manage languages…" })).toHaveAttribute("href", `/app/${slug}/settings/languages`);
  await team.getByRole("menuitem", { name: /Deutsch/ }).click();
  await expect(team).toHaveURL(/\?language=de$/);
  await expect(row).toContainText("Not written yet: starts as English·Keep up to date");
  // It starts as the English text, to write over, in the same frame: the formatting tools there too.
  const title = team.getByRole("textbox", { name: "Title" });
  await expect(title).toHaveValue("Getting paid");
  await expect(team.locator("#article-toolbar").getByRole("toolbar", { name: "Formatting" })).toBeVisible();
  expect(await frame(team)).toEqual(english);
  await expect(team.getByRole("complementary", { name: "Version settings" })).toHaveCount(0);
  await title.fill("Bezahlt werden");
  await team.getByRole("textbox", { name: "Text" }).fill("Auszahlungen gehen jeden Montag raus.");
  await team.getByRole("button", { name: "Save draft" }).click();
  await expect(row).toContainText("Not published yet");
  await expect(row.getByRole("switch", { name: "Keep up to date" })).not.toBeChecked();
  // The top bar says where the German stands, as it does for the English: a draft, not on the help center yet.
  const badge = team.locator(".docs-editor-state [data-slot=badge]");
  const open = team.locator(".docs-editor-state").getByRole("link", { name: "Open on help center" });
  await expect(badge).toHaveText("Draft");
  await expect(open).toHaveCount(0);
  // More actions: back to English, and not on the help center yet.
  const more = team.getByRole("button", { name: "More actions" });
  await more.click();
  await expect(team.getByRole("menuitem", { name: "Edit in English" })).toHaveAttribute("href", `/app/${slug}/help-center/${article}`);
  await expect(team.getByRole("menuitem", { name: "View on help center" })).toHaveCount(0);
  await team.keyboard.press("Escape");

  await team.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(team.getByRole("region", { name: /Notifications/ }).getByText("Published", { exact: true })).toBeVisible();
  await expect(row).toContainText("Edited by hand·Keep up to date");
  await expect(badge).toHaveText("Published");
  await expect(open).toHaveAttribute("href", new RegExp(`/de/help/${article}$`));
  // Published: More actions opens it on the help center too.
  await more.click();
  await expect(team.getByRole("menuitem", { name: "View on help center" })).toHaveAttribute("href", new RegExp(`/de/help/${article}$`));
  await team.keyboard.press("Escape");
  await checkpoint(team, "team-article-version", { toasts: false });
  await team.getByRole("button", { name: "Language: Deutsch" }).click();
  await expect(team.getByRole("menuitem", { name: /Deutsch/ })).toContainText("Edited by hand");
  await checkpoint(team, "team-article-version-picker", { fullPage: false, toasts: false });
  await team.keyboard.press("Escape");
  // A later edit, saved: unpublished changes.
  await team.getByRole("textbox", { name: "Text" }).fill("Auszahlungen gehen jeden Montag raus. Ohne Gebühren.");
  await team.getByRole("button", { name: "Save draft" }).click();
  await expect(badge).toHaveText("Unpublished changes");

  // A long text keeps its place on a save: the saved text mounts the form afresh, and the view stays where it was.
  const text = team.getByRole("textbox", { name: "Text" });
  await text.click();
  await team.keyboard.press("ControlOrMeta+End");
  // Pasted, as forty paragraphs.
  await text.evaluate((element, html) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/html", html);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, Array.from({ length: 40 }, (_, line) => `<p>Absatz ${line + 1}.</p>`).join(""));
  await expect(text.getByText("Absatz 40.", { exact: true })).toBeAttached();
  // Saved, and the form the save's new read mounts in place (the one there now marked).
  const form = team.locator("form#changelog-version");
  const saved = async () => {
    await form.evaluate((element) => element.setAttribute("data-before-save", ""));
    await team.getByRole("button", { name: "Save draft" }).click();
    await expect(team.locator("form#changelog-version:not([data-before-save])")).toHaveCount(1);
  };
  await saved();
  const scroller = team.locator(".docs-editor-scroll");
  await text.getByText("Absatz 30.", { exact: true }).scrollIntoViewIfNeeded();
  await text.getByText("Absatz 30.", { exact: true }).click();
  await team.keyboard.press("End");
  await team.keyboard.type("!");
  const top = await scroller.evaluate((element) => element.scrollTop);
  expect(top).toBeGreaterThan(200);
  await saved();
  await expect(text.getByText("Absatz 30.!", { exact: true })).toBeVisible();
  expect(await scroller.evaluate((element) => element.scrollTop)).toBe(top);

  // On a phone: the same row under the toolbar, one line; Save draft and Publish in the top bar.
  await team.setViewportSize({ width: 390, height: 844 });
  await team.reload();
  await expect(title).toHaveValue("Bezahlt werden");
  await expect(row).toBeVisible();
  const german = await frame(team);
  expect(german.row.height).toBe(english.row.height);
  await checkpoint(team, "team-article-version-phone", { fullPage: false });
  // Back to English: its own editor, in the same frame.
  await team.getByRole("button", { name: "Language: Deutsch" }).click();
  await team.getByRole("menuitem", { name: /English/ }).click();
  await expect(team).not.toHaveURL(/language=/);
  await expect(title).toHaveValue("Getting paid");
  await expect(row).toContainText("Default language·Deutsch edited by hand");
  expect(await frame(team)).toEqual(german);
  await checkpoint(team, "team-article-english-phone", { fullPage: false });
});

/** A text of paragraphs and sections ([heading, text]). */
const textOf = (intro: string, ...parts: [string, string][]) => ({
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: intro }] },
    ...parts.flatMap(([heading, text]) => [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: heading }] },
      { type: "paragraph", content: [{ type: "text", text }] },
    ]),
  ],
});

/** Sections behind English (docs/plan.md L11): the language row says so, More actions shows what changed, Publish asks keep or take, Update from English. */
test("English changes a section of the team's German: the language row says so, More actions shows what changed, Publish asks to keep the edit, and Update from English translates it", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/languages", { languages: [{ code: "de", newPages: "manual" }] }, "PATCH");
  const { slug: article } = await api("/articles", { title: "Getting paid", content: textOf("Payouts go out every Monday.", ["Fees", "There are no fees."]) });
  await api(`/articles/${article}/publish`, {});
  // The team's German, written and published.
  const blank = (await api(`/articles/${article}/languages/de`, undefined, "GET")) as unknown as { version: string };
  await api(`/articles/${article}/languages/de/draft`, { title: "Bezahlt werden", content: textOf("Auszahlungen gehen jeden Montag raus.", ["Gebühren", "Es gibt keine Gebühren."]), version: blank.version }, "PATCH");
  await api(`/articles/${article}/languages/de/publish`, {});
  // English changes its Fees.
  await api(`/articles/${article}`, { content: textOf("Payouts go out every Monday.", ["Fees", "Fees are free for a year."]), publish: true }, "PATCH");

  await team.setViewportSize({ width: 1280, height: 800 });
  await team.goto(`${APP_URL}/app/${slug}/help-center/${article}?language=de`);
  const row = team.getByRole("group", { name: "Language" });
  await expect(row).toContainText("Edited by hand·Keep up to date·English changed in 1 section");
  // What changed in English, under More actions: Fees' English then and now.
  await team.getByRole("button", { name: "More actions" }).click();
  await team.getByRole("menuitem", { name: "What changed in English" }).click();
  const changes = team.getByRole("dialog", { name: "What changed in English" });
  await expect(changes.getByText("Fees", { exact: true })).toBeVisible();
  await expect(changes.getByText("Fees are free for a year.")).toBeVisible();
  await checkpoint(team, "team-article-version-changes");
  await team.keyboard.press("Escape");

  // A draft, then Publish: it asks about Fees; unticked, the team's edit is kept (and stays behind).
  await team.getByRole("textbox", { name: "Title" }).fill("Bezahlt werden, jede Woche");
  await team.getByRole("button", { name: "Save draft" }).click();
  await expect(team.getByRole("region", { name: /Notifications/ }).getByText("Saved", { exact: true })).toBeVisible();
  await team.getByRole("button", { name: "Publish", exact: true }).click();
  const asking = team.getByRole("alertdialog", { name: "English changed in 1 section" });
  const fees = asking.getByRole("checkbox", { name: "Fees" });
  await expect(fees).toBeChecked();
  await checkpoint(team, "team-article-version-publish-asks");
  await fees.uncheck();
  await asking.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(team.getByRole("region", { name: /Notifications/ }).getByText("Published", { exact: true })).toBeVisible();
  await expect(row).toContainText("English changed in 1 section");
  await expect(team.getByRole("textbox", { name: "Text" })).toContainText("Es gibt keine Gebühren.");

  // On a phone: the row stays one line, scrolling sideways to Update from English.
  await team.setViewportSize({ width: 390, height: 844 });
  await checkpoint(team, "team-article-version-behind-phone", { fullPage: false });

  // Update from English: Fees translated again.
  // Only that section is asked for: its heading and its paragraph.
  await nextModelReply(JSON.stringify({ segments: { 1: "Gebühren", 2: "Gebühren sind ein Jahr lang kostenlos." } }), "Fees are free for a year.");
  await row.getByRole("button", { name: "Update from English" }).click();
  await team.getByRole("alertdialog", { name: "Translate those sections again?" }).getByRole("button", { name: "Translate again" }).click();
  await expect(team.getByRole("region", { name: /Notifications/ }).getByText("Sections sent for translation")).toBeVisible();
  // Translated in the background: once the job has written it, the page read again shows it.
  await expect.poll(async () => JSON.stringify(await api(`/articles/${article}/languages/de`, undefined, "GET"))).toContain("Gebühren sind ein Jahr lang kostenlos.");
  await team.reload();
  await expect(team.getByRole("textbox", { name: "Text" })).toContainText("Gebühren sind ein Jahr lang kostenlos.");
  await expect(row).not.toContainText("English changed");
});
