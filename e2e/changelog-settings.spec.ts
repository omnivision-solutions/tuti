import { randomUUID } from "node:crypto";

import pg from "pg";

import { checkpoints } from "./checkpoint";
import { APP_URL } from "./env";
import { expect, type Page, test } from "./fixtures";
import { apiFor, createProject, png, signUp, trpcRequest } from "./helpers";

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

/**
 * Makes `page` hear what's saved now, the way a teammate's change reaches it: a conversation started through the API is
 * an inbox change, which refreshes the project's pages (LiveRefresh); once the open conversations' count before the
 * title says it, that refresh is in.
 */
function hearing(page: Page, api: Awaited<ReturnType<typeof apiFor>>) {
  let heard = 0;
  return async () => {
    heard += 1;
    await api("/conversations", { email: "e2e-asker@example.com", subject: "Hello", body: `Message ${heard}` });
    await expect(page).toHaveTitle(new RegExp(`^\\(${heard}\\) `));
  };
}

test("an admin picks the changelog's style examples: published entries from a searchable dialog, shown as chips, up to 3, saved by the page's Save changes", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);

  // Nothing published yet: the row says what it needs, with nothing to pick.
  await team.goto(`/app/${slug}/settings/changelog`);
  await expect(team.getByText("Publish an entry to use it as an example.")).toBeVisible();
  const pick = team.getByRole("button", { name: "Pick a style example" });
  await expect(pick).toHaveCount(0);

  // Four published entries (the fourth made is the newest, so the first listed), one a draft.
  const api = await apiFor(team, slug);
  const titles = ["Faster month view", "Agenda view", "Calendar sharing links for teams and guests", "Search by attendee"];
  for (const [index, title] of titles.entries()) {
    await api("/changelog", { title, body: "What changed." });
    await api(`/changelog/${index + 1}/publish`, { announce: false });
  }
  await api("/changelog", { title: "Still a draft", body: "Not out yet." });
  await team.goto(`/app/${slug}/settings/changelog`);
  const save = team.getByRole("button", { name: "Save changes" });
  const row = team.locator('[data-slot="setting-row"]').filter({ hasText: "Style examples" });
  const chips = team.getByRole("list", { name: "Style examples" }).getByRole("listitem");
  await expect(save).toBeDisabled();
  await expect(row.getByText("0/3")).toBeVisible();
  await expect(row.getByText("Entries that read the way you like.")).toBeVisible();
  // With none picked, AI drafts follow the latest entries: said behind the row's ⓘ.
  await row.getByRole("button", { name: "More about this setting" }).click();
  await expect(team.getByText("With none picked, AI follows your three latest published entries.")).toBeVisible();
  await checkpoint(team, "team-settings-changelog-no-examples");
  await team.keyboard.press("Escape");

  // The dialog lists the published entries, newest first; its search narrows them by title.
  await pick.click();
  const dialog = team.getByRole("dialog", { name: "Pick a style example" });
  const search = dialog.getByRole("textbox", { name: "Search published entries" });
  await expect(dialog.getByRole("listitem")).toHaveText([...titles].reverse());
  await search.fill("zzz");
  await expect(dialog.getByRole("listitem")).toHaveText(["No matching entries."]);
  await search.fill("VIEW");
  await expect(dialog.getByRole("listitem")).toHaveText(["Agenda view", "Faster month view"]);
  // Searching is not a change to save, and opened again the search starts empty.
  await team.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(save).toBeDisabled();
  await pick.click();
  await expect(search).toHaveValue("");
  await expect(dialog.getByRole("listitem")).toHaveCount(4);
  // Picking one closes the dialog and adds its chip; focus is back on Pick. A second press as it closes picks nothing.
  await dialog.getByRole("list").evaluate((list) => {
    const press = (title: string) => [...list.querySelectorAll("button")].find((button) => button.textContent === title)!.click();
    press("Faster month view");
    press("Agenda view");
  });
  await expect(dialog).toBeHidden();
  await expect(chips).toHaveText(["Faster month view"]);
  await expect(row.getByText("1/3")).toBeVisible();
  // One picked: AI follows it, so the row no longer speaks of the latest ones.
  await expect(row.getByRole("button", { name: "More about this setting" })).toHaveCount(0);
  await expect(save).toBeEnabled();
  await expect(pick).toBeFocused();
  // The one picked is no longer offered.
  await pick.click();
  await expect(dialog.getByRole("listitem")).toHaveText(["Search by attendee", "Calendar sharing links for teams and guests", "Agenda view"]);
  await dialog.getByRole("button", { name: "Search by attendee" }).click();
  // Chips are in the changelog's order, not the order picked.
  await expect(chips).toHaveText(["Search by attendee", "Faster month view"]);
  await team.setViewportSize({ width: 1440, height: 900 });
  await checkpoint(team, "team-settings-changelog-examples-desktop");
  await team.setViewportSize({ width: 1280, height: 720 });
  await pick.click();
  await dialog.getByRole("button", { name: "Calendar sharing links for teams and guests" }).click();
  // Three is the most: Pick is off.
  await expect(row.getByText("3/3")).toBeVisible();
  await expect(pick).toBeDisabled();

  // On a phone the chips go under the label at the card's width, and nothing runs off the side.
  await team.setViewportSize({ width: 390, height: 844 });
  const [label, list] = await Promise.all([row.getByText("Entries that read the way you like.").boundingBox(), chips.first().boundingBox()]);
  expect(list!.y).toBeGreaterThanOrEqual(label!.y + label!.height);
  expect(await team.locator('[data-slot="pane-body"]').evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  expect(await team.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  // A long title wraps in its chip, in full.
  await team.setViewportSize({ width: 320, height: 740 });
  const long = chips.filter({ hasText: "Calendar sharing links" });
  await expect(long).toHaveText("Calendar sharing links for teams and guests");
  expect(await long.locator("span").evaluate((title) => title.scrollWidth - title.clientWidth)).toBeLessThanOrEqual(0);
  expect((await long.boundingBox())!.height).toBeGreaterThan((await chips.first().boundingBox())!.height);
  expect(await team.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await team.setViewportSize({ width: 390, height: 844 });
  await checkpoint(team, "team-settings-changelog-examples-phone");
  // The dialog fits the phone too.
  await team.getByRole("button", { name: "Remove Search by attendee" }).click();
  await expect(pick).toBeFocused();
  await pick.click();
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await checkpoint(team, "team-settings-changelog-examples-pick-phone", { fullPage: false });
  await team.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await team.setViewportSize({ width: 1280, height: 720 });

  // Screenshots are the team's to add: a draft can mark where one goes. Off until they ask; what it means is behind its ⓘ.
  const screenshots = team.getByRole("switch", { name: "Mark where screenshots go" });
  await expect(screenshots).not.toBeChecked();
  const marking = team.locator('[data-slot="setting-row"]').filter({ hasText: "Mark where screenshots go" });
  await expect(marking.getByText("A draft leaves a line where a picture belongs, to replace before publishing.")).toBeVisible();
  await marking.getByRole("button", { name: "More about this setting" }).click();
  await expect(team.getByText(/^AI can't take screenshots\. With this on, a draft has a line like \[Screenshot: the new theme menu\]/)).toBeVisible();
  await team.keyboard.press("Escape");
  await screenshots.check();
  await checkpoint(team, "team-settings-changelog-screenshots");

  // Saved from the header, through tRPC (changelogStyle.update), and there after a reload.
  const styleSaved = trpcRequest(team, "changelogStyle.update");
  await save.click();
  await styleSaved;
  await expect(team.getByText("Changelog saved")).toBeVisible();
  await team.reload();
  await expect(chips).toHaveText(["Calendar sharing links for teams and guests", "Faster month view"]);
  await expect(screenshots).toBeChecked();
  await expect(save).toBeDisabled();
  // Its row's line is what a screen reader reads with it.
  await expect(screenshots).toHaveAccessibleDescription("A draft leaves a line where a picture belongs, to replace before publishing.");
  // Turned off again, it's a change to save; on again, none.
  await screenshots.uncheck();
  await expect(save).toBeEnabled();
  await screenshots.check();
  await expect(save).toBeDisabled();
  // Saved off (the form then has no field for it), it's off after a reload; then on again, as the rest of this expects.
  await screenshots.uncheck();
  await save.click();
  await expect(team.getByText("Changelog saved")).toBeVisible();
  await team.reload();
  await expect(screenshots).not.toBeChecked();
  await screenshots.check();
  await save.click();
  await expect(team.getByText("Changelog saved")).toBeVisible();
  await team.reload();
  await expect(screenshots).toBeChecked();
  // A chip removed is a change to save; the same one picked again is none.
  await team.getByRole("button", { name: "Remove Faster month view" }).click();
  await expect(chips).toHaveText(["Calendar sharing links for teams and guests"]);
  await expect(save).toBeEnabled();
  await pick.click();
  await dialog.getByRole("button", { name: "Faster month view" }).click();
  await expect(save).toBeDisabled();

  // Leaving with a change not saved asks first.
  await team.getByLabel("Instructions").fill("Short and plain.");
  await team.getByRole("navigation", { name: "Settings" }).getByRole("group", { name: "Project", exact: true }).getByRole("link", { name: "General" }).click();
  const leave = team.getByRole("alertdialog", { name: "Leave without saving?" });
  await leave.getByRole("button", { name: "Keep editing" }).click();
  await expect(team.getByLabel("Instructions")).toHaveValue("Short and plain.");

  // A pick not saved yet whose entry is unpublished meanwhile stops counting once the page hears of it: its chip goes,
  // and there's room to pick another.
  const hearAgain = hearing(team, api);
  await pick.click();
  await dialog.getByRole("button", { name: "Agenda view" }).click();
  await expect(row.getByText("3/3")).toBeVisible();
  await expect(pick).toBeDisabled();
  await api("/changelog/2/unpublish", {});
  await hearAgain();
  await expect(chips).toHaveText(["Calendar sharing links for teams and guests", "Faster month view"]);
  await expect(row.getByText("2/3")).toBeVisible();
  await expect(pick).toBeEnabled();
  // Another picked in its place, the one that dropped out is gone for good: published again, it doesn't come back as
  // a fourth.
  await pick.click();
  await dialog.getByRole("button", { name: "Search by attendee" }).click();
  await expect(row.getByText("3/3")).toBeVisible();
  await api("/changelog/2/publish", { announce: false });
  // Once the page hears what's published now, the three picked are still the three chips.
  await hearAgain();
  await expect(chips).toHaveCount(3);
  await expect(row.getByText("3/3")).toBeVisible();
  await team.getByRole("button", { name: "Remove Search by attendee" }).click();
  // Once the page hears it's published again, it's one to pick, not a chip.
  await pick.click();
  await expect(dialog.getByRole("button", { name: "Agenda view" })).toBeVisible();
  await team.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(chips).toHaveText(["Calendar sharing links for teams and guests", "Faster month view"]);
  await expect(row.getByText("2/3")).toBeVisible();
  // A chip removed while a pick has dropped out forgets that pick too: published again, it doesn't come back.
  await pick.click();
  await dialog.getByRole("button", { name: "Agenda view" }).click();
  await expect(row.getByText("3/3")).toBeVisible();
  await api("/changelog/2/unpublish", {});
  await hearAgain();
  await expect(chips).toHaveText(["Calendar sharing links for teams and guests", "Faster month view"]);
  await team.getByRole("button", { name: "Remove Faster month view" }).click();
  await expect(chips).toHaveText(["Calendar sharing links for teams and guests"]);
  await api("/changelog/2/publish", { announce: false });
  await hearAgain();
  await expect(chips).toHaveText(["Calendar sharing links for teams and guests"]);
  await pick.click();
  await dialog.getByRole("button", { name: "Faster month view" }).click();
  await expect(chips).toHaveText(["Calendar sharing links for teams and guests", "Faster month view"]);
  // What was typed is still there.
  await expect(team.getByLabel("Instructions")).toHaveValue("Short and plain.");
  // A saved example unpublished goes the same way, and what's typed and not saved stays.
  await api("/changelog/1/unpublish", {});
  await hearAgain();
  await expect(chips).toHaveText(["Calendar sharing links for teams and guests"]);
  await expect(row.getByText("1/3")).toBeVisible();
  await expect(team.getByLabel("Instructions")).toHaveValue("Short and plain.");
  await expect(save).toBeEnabled();
  // Saved, the page has nothing more to save.
  await save.click();
  await expect(team.getByText("Changelog saved")).toBeVisible();
  await expect(save).toBeDisabled();
  await team.reload();
  await expect(team.getByLabel("Instructions")).toHaveValue("Short and plain.");
  await expect(chips).toHaveText(["Calendar sharing links for teams and guests"]);
});

test("an admin picks the cover drawn first from the designs drawn with the portal's branding: Your background uploads one and is picked, saved by Save changes", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const saved = async () => (await query(`SELECT "changelogCoverDesign" AS design, "changelogCoverBackgroundId" AS background FROM project WHERE slug = $1`, [slug]))[0];
  await team.goto(`/app/${slug}/settings/changelog`);
  const save = team.getByRole("button", { name: "Save changes" });
  const cover = team.getByRole("group", { name: "Cover picked first" });
  const design = (name: string) => cover.getByRole("radio", { name, exact: true });

  // The Changelog's status, then its titled cards: the announcement popup is here, not on Widget.
  await expect(team.getByRole("region", { name: "Changelog status" })).toContainText("Changelog is on");
  await expect(team.getByRole("region", { name: "Changelog" }).getByRole("heading", { level: 2 })).toHaveText(["Drafting with AI", "Cover", "Announcements"]);
  // Cards in the page's own form sit 40px apart with no line between them, as cards straight in the column do.
  const parting = await team.locator("section", { has: team.getByRole("heading", { level: 2, name: "Cover", exact: true }) }).last().evaluate((card) => {
    const above = card.previousElementSibling!.getBoundingClientRect().bottom;
    const style = getComputedStyle(card);
    return { gap: Math.round(card.getBoundingClientRect().top + parseFloat(style.paddingTop) - above), line: style.borderTopWidth };
  });
  expect(parting).toEqual({ gap: 40, line: "0px" });
  // Automatic until the team picks; each design a picture drawn for this project; Your background is an upload till there's one.
  await expect(cover.locator("label")).toHaveText(["Automatic", "Title", "Screenshot", "Sections", "Pattern"]);
  await expect(design("Automatic")).toBeChecked();
  // What it's for and what Automatic picks: behind the Cover card's ⓘ.
  const rules = "Picked first when you publish an entry without a cover, or make one. Automatic is Screenshot when the entry has a large enough image, else Title.";
  await expect(team.getByText(rules)).toHaveCount(0);
  await team.getByRole("heading", { name: "Cover", exact: true }).locator("..").getByRole("button", { name: "More about this setting" }).click();
  await expect(team.getByText(rules)).toBeVisible();
  await team.keyboard.press("Escape");
  for (const each of ["title", "screenshot", "sections", "pattern"]) {
    const picture = cover.locator(`img[src="/app/${slug}/settings/changelog/cover/${each}"]`);
    await expect(picture).toHaveJSProperty("complete", true);
    expect(await picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(800);
  }
  await cover.getByText("Pattern", { exact: true }).click();
  await expect(design("Pattern")).toBeChecked();
  await expect(save).toBeEnabled();
  await cover.getByText("Automatic", { exact: true }).click();
  await expect(save).toBeDisabled();

  // Uploaded (the S3 fake, processed inline), it's offered, drawn, and picked. Focus elsewhere meanwhile stays there.
  const upload = () => team.getByLabel("Cover background", { exact: true }).setInputFiles({ name: "background.png", mimeType: "image/png", buffer: png(1600, 840) });
  await team.getByLabel("Instructions").focus();
  await upload();
  await expect(design("Your background")).toBeChecked();
  await expect(team.getByLabel("Instructions")).toBeFocused();
  // From Upload, gone once it's done, focus goes to the picture it made.
  await cover.getByRole("button", { name: "Remove cover background" }).click();
  await expect(cover.getByRole("button", { name: "Upload Your background" })).toBeFocused();
  await upload();
  await expect(design("Your background")).toBeChecked();
  await expect(design("Your background")).toBeFocused();
  await expect(cover.getByRole("button", { name: "Upload Your background" })).toHaveCount(0);
  const drawn = cover.locator(`img[src^="/app/${slug}/settings/changelog/cover/background?background="]`);
  await expect(drawn).toHaveJSProperty("complete", true);
  expect(await drawn.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(800);
  await checkpoint(team, "team-settings-changelog-cover");

  await save.click();
  await expect(team.getByText("Changelog saved")).toBeVisible();
  await expect(save).toBeDisabled();
  expect(await saved()).toEqual({ design: "background", background: expect.any(String) });
  await team.reload();
  await expect(design("Your background")).toBeChecked();
  await expect(save).toBeDisabled();

  // Removed, the background takes its design with it: Automatic again, saved as both.
  await cover.getByRole("button", { name: "Remove cover background" }).click();
  await expect(design("Your background")).toHaveCount(0);
  await expect(cover.getByRole("button", { name: "Upload Your background" })).toBeFocused();
  await expect(design("Automatic")).toBeChecked();
  await save.click();
  await expect(team.getByText("Changelog saved")).toBeVisible();
  expect(await saved()).toEqual({ design: "", background: null });
});

test("what a teammate saves in another tab is what Save changes compares with, once this tab hears of it: fields not edited here follow it, what's typed here stays", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  for (const [index, title] of ["Faster month view", "Agenda view"].entries()) {
    await api("/changelog", { title, body: "What changed." });
    await api(`/changelog/${index + 1}/publish`, { announce: false });
  }
  const instructions = (page: Page) => page.getByLabel("Instructions");
  const chips = (page: Page) => page.getByRole("list", { name: "Style examples" }).getByRole("listitem");
  const save = (page: Page) => page.getByRole("button", { name: "Save changes" });
  const pickExample = async (page: Page, title: string) => {
    await page.getByRole("button", { name: "Pick a style example" }).click();
    await page.getByRole("dialog", { name: "Pick a style example" }).getByRole("button", { name: title }).click();
  };
  const hearAgain = hearing(team, api);
  // Instructions stored with Windows line breaks (as the API may save them) are no change to save: the field holds \n.
  // (Stored before the teammate's tab opens: the refresh its live stream makes once open brings what it already shows,
  // never this, which would fill its untouched field halfway through their typing.)
  await query(`UPDATE project SET "changelogTone" = $1 WHERE slug = $2`, ["Short.\r\nPlain.", slug]);
  // A teammate's tab, open from before, long ready by the time they type.
  const other = await team.context().newPage();
  await other.goto(`/app/${slug}/settings/changelog`);
  await expect(other.getByRole("button", { name: "Pick a style example" })).toBeVisible();

  await team.goto(`/app/${slug}/settings/changelog`);
  await expect(instructions(team)).toHaveValue("Short.\nPlain.");
  await expect(save(team)).toBeDisabled();
  // Edited and typed back, it's still what's saved, and follows a teammate's save like a field never touched.
  await instructions(team).fill("Short.");
  await expect(save(team)).toBeEnabled();
  await instructions(team).fill("Short.\nPlain.");
  await expect(save(team)).toBeDisabled();

  // Saved in another tab while this one has nothing edited: this one shows it, with nothing to save.
  const screenshots = (page: Page) => page.getByRole("switch", { name: "Mark where screenshots go" });
  await instructions(other).fill("From the other tab.");
  await pickExample(other, "Agenda view");
  await screenshots(other).check();
  await save(other).click();
  await expect(other.getByText("Changelog saved")).toBeVisible();
  await hearAgain();
  await expect(instructions(team)).toHaveValue("From the other tab.");
  await expect(chips(team)).toHaveText(["Agenda view"]);
  await expect(screenshots(team)).toBeChecked();
  await expect(save(team)).toBeDisabled();

  // Typed here, then an example picked there: the instructions typed stay, the examples follow, and Save sends both.
  await instructions(team).fill("Typed here.");
  await expect(save(team)).toBeEnabled();
  // The switch changed here and not saved stays as it's set here, too.
  await screenshots(team).uncheck();
  await pickExample(other, "Faster month view");
  // Saved there before this tab hears again.
  const savedThere = trpcRequest(other, "changelogStyle.update");
  await save(other).click();
  await (await savedThere).response();
  await hearAgain();
  await expect(instructions(team)).toHaveValue("Typed here.");
  await expect(chips(team)).toHaveText(["Agenda view", "Faster month view"]);
  await expect(screenshots(team)).not.toBeChecked();
  await expect(save(team)).toBeEnabled();
  // Set back to what's saved, it's no change.
  await screenshots(team).check();
  // Typed back to what's saved, there's nothing to save.
  await instructions(team).fill("From the other tab.");
  await expect(save(team)).toBeDisabled();
  await instructions(team).fill("Typed here.");
  await save(team).click();
  await expect(team.getByText("Changelog saved")).toBeVisible();
  await expect(save(team)).toBeDisabled();
  // Saved here, this tab's own save is what's saved: what was saved before, typed back, is a change that stays.
  await instructions(team).fill("From the other tab.");
  await expect(save(team)).toBeEnabled();
  await hearAgain();
  await expect(instructions(team)).toHaveValue("From the other tab.");
  await expect(save(team)).toBeEnabled();
  await instructions(team).fill("Typed here.");
  await expect(save(team)).toBeDisabled();
  await other.reload();
  await expect(instructions(other)).toHaveValue("Typed here.");
  await expect(chips(other)).toHaveText(["Agenda view", "Faster month view"]);

  // After a save here (which marks the field as edited), what a teammate saves next still comes in.
  await instructions(other).fill("Saved there last.");
  await expect(save(other)).toBeEnabled();
  await save(other).click();
  await expect(other.getByText("Changelog saved")).toBeVisible();
  await hearAgain();
  await expect(instructions(team)).toHaveValue("Saved there last.");
  await expect(save(team)).toBeDisabled();

  // Examples changed here and not saved stay when a teammate saves others.
  await team.getByRole("button", { name: "Remove Faster month view" }).click();
  await expect(save(team)).toBeEnabled();
  await other.reload();
  await other.getByRole("button", { name: "Remove Agenda view" }).click();
  await expect(save(other)).toBeEnabled();
  await save(other).click();
  await expect(other.getByText("Changelog saved")).toBeVisible();
  await hearAgain();
  await expect(chips(team)).toHaveText(["Agenda view"]);
  await expect(save(team)).toBeEnabled();
});

test("what's typed and switched on Settings → Changelog before the page's scripts load stays a change to save; the chips' buttons are off till then", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/changelog", { title: "Agenda view", body: "What changed." });
  await api("/changelog/1/publish", { announce: false });
  const save = team.getByRole("button", { name: "Save changes" });
  await team.goto(`/app/${slug}/settings/changelog`);
  await team.getByRole("button", { name: "Pick a style example" }).click();
  await team.getByRole("dialog", { name: "Pick a style example" }).getByRole("button", { name: "Agenda view" }).click();
  await save.click();
  await expect(team.getByText("Changelog saved")).toBeVisible();

  let load!: () => void;
  const loaded = new Promise<void>((resolve) => (load = resolve));
  await team.route("**/_next/static/chunks/**/*.js", async (route) => {
    await loaded;
    await route.fallback();
  });
  await team.goto(`/app/${slug}/settings/changelog`, { waitUntil: "commit" });
  await team.getByLabel("Instructions").fill("Typed early.");
  await team.getByRole("switch", { name: "Mark where screenshots go" }).click();
  await team.getByRole("group", { name: "Cover picked first" }).getByText("Pattern", { exact: true }).click();
  // A tap on it would do nothing yet: it shows that.
  await expect(team.getByRole("button", { name: "Remove Agenda view" })).toBeDisabled();
  await expect(team.getByRole("button", { name: "Pick a style example" })).toBeDisabled();
  load();
  await expect(save).toBeEnabled();
  await team.getByRole("button", { name: "Remove Agenda view" }).click();
  await expect(team.getByLabel("Instructions")).toHaveValue("Typed early.");
  await expect(team.getByRole("switch", { name: "Mark where screenshots go" })).toBeChecked();
  await expect(team.getByRole("radio", { name: "Pattern" })).toBeChecked();
  await expect(team.getByRole("list", { name: "Style examples" }).getByRole("listitem")).toHaveCount(0);
  await expect(team.getByRole("button", { name: "Pick a style example" })).toBeEnabled();
  await save.click();
  await expect(team.getByText("Changelog saved")).toBeVisible();
  expect((await query(`SELECT "changelogTone" AS tone, "changelogExampleIds" AS examples, "changelogScreenshotMarkers" AS markers, "changelogCoverDesign" AS design FROM project WHERE slug = $1`, [slug]))[0]).toEqual({
    tone: "Typed early.",
    examples: [],
    markers: true,
    design: "pattern",
  });
});
