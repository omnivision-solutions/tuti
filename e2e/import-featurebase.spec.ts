import { randomUUID } from "node:crypto";

import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { FAKE_FEATUREBASE_GERMAN_KEY, FAKE_FEATUREBASE_KEY, FAKE_FEATUREBASE_LIMITED_KEY, FAKE_FEATUREBASE_SLOW_KEY } from "@tuti/testkit";

import { checkpoints } from "./checkpoint";
import { APP_URL, CLOUD_URL, cloudPortalUrl, portalUrl } from "./env";
import { createProject, moreView, newPerson, signUp } from "./helpers";

/** The first run brings everything Featurebase has: "Choose what to import" opened, and only its people left ticked (team, contacts, profile pictures). */
async function onlyThePeople(owner: Page) {
  await owner.getByText("Choose what to import").click();
  for (const part of ["Feedback", "Changelog", "Help center", "Inbox"]) {
    await owner.getByRole("checkbox", { name: new RegExp(`^${part}`) }).uncheck();
  }
}

test("in the first run the team comes from Featurebase: a bad key is refused, a good one brings its contacts across as Users while setup goes on, and its team as invitations to send", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;

  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await owner.goto("/app/new");
  await owner.getByLabel("Name").fill("Acme");
  await owner.getByLabel("URL").fill(slug);
  await owner.getByRole("button", { name: "Create project" }).click();

  // Where are you coming from: Featurebase, with a key and what to bring.
  await owner.waitForURL(`**/app/${slug}/setup`);
  await expect(owner.getByRole("img", { name: "Step 1 of 3" })).toBeVisible();
  await owner.getByRole("radio", { name: /^Featurebase/ }).check();
  await onlyThePeople(owner);
  // Where the key is made, beside its field, in a new tab.
  const keysLink = owner.getByRole("link", { name: /^Get your API key.*opens in a new tab/ });
  await expect(keysLink).toHaveAttribute("href", "https://auth.featurebase.app/login?redirect=/settings/api");
  await expect(keysLink).toHaveAttribute("target", "_blank");
  // Their team, as invitations to review and send, and Contacts, ticked to begin with.
  await expect(owner.getByRole("checkbox", { name: /^Team/ })).toBeChecked();
  await expect(owner.getByRole("checkbox", { name: /^Contacts/ })).toBeChecked();
  // Profile pictures too: copied last, so nothing waits for them.
  await expect(owner.getByRole("checkbox", { name: /^Profile pictures/ })).toBeChecked();
  await checkpoint(owner, "setup-featurebase");

  // A key Featurebase refuses: said under the field, nothing started.
  const key = owner.getByRole("textbox", { name: "API key" });
  await expect(key).toHaveAttribute("type", "password");
  await key.fill("sk_not_a_real_key");
  await owner.getByRole("button", { name: "Import", exact: true }).click();
  await expect(owner.getByText("Featurebase didn't accept this API key. Check you copied all of it, or make a new one.")).toBeVisible();
  await checkpoint(owner, "setup-featurebase-bad-key");

  // A good one (Featurebase holding its pages until the journey lets them go, so the import is running when the page looks): it starts,
  // and its progress shows here until it's done.
  await key.fill(FAKE_FEATUREBASE_SLOW_KEY);
  // Started through tRPC (imports.start), not a server action.
  const started = owner.waitForRequest((request) => new URL(request.url()).pathname.endsWith("/api/trpc/imports.start"));
  await owner.getByRole("button", { name: "Import", exact: true }).click();
  await started;
  const status = owner.getByRole("status").filter({ hasText: "Featurebase" });
  const continueLink = owner.getByRole("link", { name: "Continue" });
  // Started, focus is on Continue, the way on; screen readers hear only that it's importing, not each page's count.
  await expect(status).toHaveText("Importing from Featurebase");
  await expect(continueLink).toBeFocused();
  // The key isn't left in the page, nor the picker: only the progress shows while it runs, as one runs at a time.
  await expect(key).toHaveCount(0);
  const picker = owner.getByRole("radiogroup", { name: "Where are you coming from?" });
  await expect(picker).toHaveCount(0);
  // Each part says where it is, in the order they run: the team done, contacts under way.
  const parts = owner.getByRole("list", { name: "What's brought across" });
  const part = (name: string) => parts.getByRole("listitem").filter({ has: owner.getByText(name, { exact: true }) });
  await expect(owner.getByText("Part 2 of 3.", { exact: false })).toBeVisible();
  await expect(part("Team")).toContainText("2 invitations ready to send.");
  // Said once, with their link: no count of its own besides.
  await expect(part("Team")).not.toContainText(/2 invitations(?! ready)/);
  await expect(part("Team")).toContainText("Done");
  await expect(part("Contacts")).toContainText("Starting…");
  await expect(part("Contacts")).toContainText("In progress");
  await expect(part("Profile pictures")).toContainText("Your users' profile pictures");
  await expect(part("Profile pictures")).toContainText("Next");
  await checkpoint(owner, "setup-featurebase-importing");
  // Featurebase answers now; done, Continue still has focus (one Continue, kept as the import ends), and the summary is said.
  await fetch(`${process.env.E2E_FEATUREBASE_URL}/_fake/release`, { method: "POST" });
  await expect(status).toHaveText("Imported from Featurebase. 2 invitations, 3 contacts, 1 profile picture brought across.", { timeout: 15_000 });
  await expect(continueLink).toBeFocused();
  // Over, the picker is back, the source it came from picked, to import again.
  await expect(picker.getByRole("radio", { name: /^Featurebase/ })).toBeChecked();
  // Above the progress, it doesn't push the way on out of view.
  await expect(continueLink).toBeInViewport();
  // Nothing was emailed: the invitations wait for the team to send them.
  await expect(owner.getByText("2 invitations ready to send.")).toBeVisible();
  await checkpoint(owner, "setup-featurebase-imported");

  // Setup goes on.
  await owner.getByRole("link", { name: "Continue" }).click();
  await owner.waitForURL(`**/app/${slug}/setup?step=use`);
  await expect(owner.getByRole("img", { name: "Step 2 of 3" })).toBeVisible();
  // Its own content coming across: no sample content offered.
  await expect(owner.getByRole("checkbox", { name: /^Feedback/ })).toBeChecked();
  await expect(owner.getByRole("checkbox", { name: /^Add sample content/ })).toHaveCount(0);
  await owner.getByRole("link", { name: "Skip setup" }).click();

  // Home says what came across, and the contacts are the project's users, with their company.
  await owner.waitForURL(`**/app/${slug}`);
  await expect(owner.getByText("Imported from Featurebase", { exact: true })).toBeVisible();
  await expect(owner.getByText("Team, Contacts, and Profile pictures brought across.", { exact: true })).toBeVisible();
  // Its card is a line; View details opens each part's progress, as the setup step shows it.
  await owner.getByRole("button", { name: "View details" }).click();
  const details = owner.getByRole("dialog", { name: "Imported from Featurebase" });
  await expect(details.getByRole("listitem").filter({ hasText: "Team" })).toContainText("2 invitations ready to send.");
  await expect(details.getByRole("listitem").filter({ hasText: "Team" })).not.toContainText(/2 invitations(?! ready)/);
  await expect(details.getByRole("listitem").filter({ hasText: "Contacts" })).toContainText("3 contacts");
  await expect(details.getByRole("link", { name: "See users" })).toBeVisible();
  // Each row says it's done to screen readers too, beside its link.
  await expect(details.getByRole("listitem").filter({ hasText: "Contacts" })).toContainText("Done");
  await checkpoint(owner, "home-import-details");
  await owner.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  // Screen readers hear it in one status: the title and, once it's over, the summary.
  await expect(owner.getByRole("status").filter({ hasText: "Featurebase" })).toHaveText("Imported from Featurebase. 2 invitations, 3 contacts, 1 profile picture brought across.");
  await checkpoint(owner, "home-imported");

  // The team's invitations, not sent yet, in Team & roles: one is sent, and waits there as any invite does.
  await owner.getByRole("link", { name: "Send them in Team & roles" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/team`);
  const unsent = owner.getByRole("list", { name: "Invitations not sent yet" });
  await expect(unsent.getByRole("listitem")).toHaveCount(2);
  await expect(unsent.getByText("e2e-featurebase-former@example.com · Member")).toBeVisible();
  await expect(unsent.getByText(/^Imported \d{1,2} [A-Z][a-z]{2,3} by Olive Owner$/)).toHaveCount(2);
  await checkpoint(owner, "team-invitations-not-sent");
  // By keyboard: from Send all, Tab reaches the first row's Send (named for its address); Enter sends it, and focus goes on
  // to the next row's Send.
  const sends = unsent.getByRole("button", { name: /^Send the invite to / });
  const [first, next] = await Promise.all([sends.nth(0).getAttribute("aria-label"), sends.nth(1).getAttribute("aria-label")]);
  const sentTo = first!.replace("Send the invite to ", "");
  await owner.getByRole("button", { name: "Send all 2" }).focus();
  await owner.keyboard.press("Tab");
  await expect(owner.getByRole("button", { name: first! })).toBeFocused();
  await owner.keyboard.press("Enter");
  await expect(owner.getByText("Invite sent")).toBeVisible();
  await expect(unsent.getByRole("listitem")).toHaveCount(1);
  await expect(owner.getByRole("button", { name: next! })).toBeFocused();
  await expect(unsent.getByRole("button", { name: `Remove the invite to ${next!.replace("Send the invite to ", "")}` })).toBeVisible();
  const pending = owner.getByRole("list", { name: "Pending invites" }).getByRole("listitem").filter({ hasText: `${sentTo} · Member` });
  // Its date day first, as everywhere: "expires 24 Nov".
  await expect(pending).toContainText(/Created by Olive Owner · expires \d{1,2} [A-Z][a-z]{2,3}/);
  await expect(pending.getByRole("button", { name: "Revoke" })).toBeVisible();
  await checkpoint(owner, "team-invitation-sent");

  // Remove asks first, naming the address; the last row gone (and the card with it), focus goes to the pending invites.
  const left = next!.replace("Send the invite to ", "");
  await unsent.getByRole("button", { name: `Remove the invite to ${left}` }).focus();
  await owner.keyboard.press("Enter");
  const dialog = owner.getByRole("alertdialog");
  await expect(dialog.getByRole("heading")).toHaveText(`Remove the invite for ${left}?`);
  await checkpoint(owner, "team-invitation-remove");
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(owner.getByText("Invite removed")).toBeVisible();
  await expect(unsent).toHaveCount(0);
  await expect(owner.locator("#pending-invites")).toBeFocused();

  // None wait now: Home says nothing of them.
  await owner.goto(`/app/${slug}`);
  await expect(owner.getByText("Imported from Featurebase", { exact: true })).toBeVisible();
  await expect(owner.getByText(/ready to send/)).toHaveCount(0);
  await owner.getByRole("button", { name: "View details" }).click();
  await owner.getByRole("dialog").getByRole("link", { name: "See users" }).click();
  await owner.waitForURL(`**/app/${slug}/users`);
  const rows = owner.getByRole("main").getByRole("table").locator("tbody").getByRole("row");
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: "Mira Fenwick" })).toContainText("Fenwick Labs");
  await expect(rows.filter({ hasText: "Tobias Quill" })).toBeVisible();
  await expect(rows.filter({ hasText: "Juno Park" })).toBeVisible();
  await checkpoint(owner, "users-imported");
});

test("after setup, Settings → Import brings what's in Featurebase across any time; importing again brings nothing twice", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  await owner.goto(`/app/${slug}/settings/general`);
  await owner.getByRole("link", { name: "Import", exact: true }).click();
  await owner.waitForURL(`**/app/${slug}/settings/import`);
  // Only the tools to import from: starting fresh is the first run's.
  await expect(owner.getByRole("radio", { name: /^Featurebase/ })).toBeChecked();
  await expect(owner.getByRole("radio", { name: /^Starting fresh/ })).toHaveCount(0);
  // The tools are a grid of logos, four a row: what each brings is its tooltip, and the checklist below.
  const tile = (name: string) => owner.getByRole("radio", { name, exact: true });
  await expect(owner.locator("label").filter({ has: tile("Featurebase") })).toHaveAttribute("title", "Bring your team, users, feedback, help center and inbox across with an API key.");
  await expect(owner.getByText("Bring your team, users, feedback, help center and inbox across with an API key.")).toHaveCount(0);
  const top = async (name: string) => (await tile(name).boundingBox())!.y;
  expect(await top("Canny")).toBe(await top("Featurebase"));
  // The key's row: where it's made, with the rest of its help behind the ⓘ.
  const keyRow = owner.locator('[data-slot="setting-row"]').filter({ hasText: "API key" });
  await expect(keyRow).toContainText("In Featurebase, Settings → API.");
  await expect(keyRow.getByRole("link", { name: /^Get your API key.*Featurebase, opens in a new tab/ })).toHaveAttribute("href", "https://auth.featurebase.app/login?redirect=/settings/api");
  await expect(owner.getByText("It's kept only while the import runs.")).toHaveCount(0);
  await keyRow.getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText("It's kept only while the import runs.")).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(owner.getByText("It's kept only while the import runs.")).toHaveCount(0);
  // Importing again brings only what's new: behind the From card's ⓘ, not beside the page's title.
  const again = "Run it again any time: only what's new comes across.";
  await expect(owner.getByText(again)).toHaveCount(0);
  await owner.getByRole("heading", { name: "From", exact: true }).locator("..").getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText(again)).toBeVisible();
  await owner.keyboard.press("Escape");
  // What to bring: a checklist, a few words on each beside its name and all it brings behind its ⓘ.
  const teamRow = owner.locator('[data-slot="setting-row"]').filter({ has: owner.getByRole("checkbox", { name: "Team", exact: true }) });
  const teamLabel = owner.locator('label[for="bring-team"]');
  const teamBrings = teamRow.locator('[data-slot="brings"]');
  await expect(teamBrings).toHaveText("Your team, as invitations to send");
  expect((await teamBrings.boundingBox())!.x).toBeGreaterThan((await teamLabel.boundingBox())!.x + (await teamLabel.boundingBox())!.width);
  await expect(owner.getByText(/They join as members/)).toHaveCount(0);
  await teamRow.getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText("Your Featurebase team, as invitations you review and send. They join as members; owners can change roles in Team & roles.")).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(owner.getByText(/They join as members/)).toHaveCount(0);
  // Select all ticks every part; the ones not wanted come off again.
  const bring = owner.getByRole("checkbox");
  await expect(bring).toHaveCount(7);
  await expect(bring.and(owner.locator(":checked"))).toHaveCount(3);
  await owner.getByRole("button", { name: "Select all" }).click();
  await expect(bring.and(owner.locator(":checked"))).toHaveCount(7);
  for (const part of ["Feedback", "Changelog", "Help center", "Inbox"]) {
    await owner.getByRole("checkbox", { name: part, exact: true }).uncheck();
  }
  await expect(bring.and(owner.locator(":checked"))).toHaveCount(3);
  const desktop = owner.viewportSize()!;
  await owner.setViewportSize({ width: 1440, height: 1000 });
  await checkpoint(owner, "settings-import");

  // On a phone the tools go two a row (not seven squeezed), a part's few words go under its name, and nothing runs
  // off the side.
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await top("Ferndesk")) > (await top("Featurebase"))).toBe(true);
  expect(await top("Intercom")).toBe(await top("Featurebase"));
  expect((await tile("Featurebase").boundingBox())!.width).toBeGreaterThan(140);
  expect((await teamBrings.boundingBox())!.y).toBeGreaterThanOrEqual((await teamLabel.boundingBox())!.y + (await teamLabel.boundingBox())!.height);
  expect(await owner.locator('[data-slot="pane-body"]').evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await checkpoint(owner, "settings-import-phone");
  await owner.setViewportSize(desktop);

  // A help center comes by its address, not a key: its one part is ticked and can't be unticked, so there's nothing to select.
  await tile("Your help center").check();
  await expect(owner.getByRole("textbox", { name: "Address" })).toHaveAttribute("placeholder", "https://help.example.com");
  await expect(owner.getByRole("textbox", { name: "API key" })).toHaveCount(0);
  await expect(owner.getByRole("link", { name: /^Get your API key/ })).toHaveCount(0);
  await expect(owner.locator('[data-slot="setting-row"]').filter({ hasText: "Address" })).toContainText("Your help center's home page, like https://help.example.com.");
  await expect(bring).toHaveCount(1);
  await expect(owner.getByRole("checkbox", { name: "Help center", exact: true })).toBeChecked();
  await expect(owner.getByRole("checkbox", { name: "Help center", exact: true })).toBeDisabled();
  await expect(owner.locator('[data-slot="brings"]')).toHaveText("Its articles, as drafts");
  await expect(owner.getByRole("button", { name: "Select all" })).toHaveCount(0);
  await expect(owner.getByRole("button", { name: "Start import" })).toBeEnabled();
  await tile("Featurebase").check();
  await expect(bring.and(owner.locator(":checked"))).toHaveCount(3);

  const status = owner.getByRole("status").filter({ hasText: "Featurebase" });
  await owner.getByRole("textbox", { name: "API key" }).fill(FAKE_FEATUREBASE_KEY);
  await owner.getByRole("button", { name: "Start import" }).press("Enter");
  await expect(status).toHaveText("Imported from Featurebase. 2 invitations, 3 contacts, 1 profile picture brought across.", { timeout: 15_000 });
  // With no Continue here, focus is on the import's progress, not lost with the form.
  await expect(owner.locator(":focus")).toContainText("Imported from Featurebase");
  await checkpoint(owner, "settings-import-done");

  // The document clears the toolbar; progress needs only an 8px gap on desktop and phones.
  const viewport = owner.viewportSize()!;
  await owner.evaluate(() => {
    const room = document.createElement("div");
    room.dataset.scrollRoom = "";
    room.style.height = "200vh";
    document.body.append(room);
  });
  const progress = owner.getByRole("list", { name: "What's brought across", exact: true }).locator("..");
  for (const width of [1440, 390]) {
    await owner.setViewportSize({ width, height: 900 });
    await expect(owner.locator("main > header")).toHaveCSS("display", width === 390 ? "flex" : "none");
    // Scrolled again on each try, so a toolbar that settles late is measured with the box moved for it.
    await expect
      .soft.poll(() =>
        progress.evaluate((element) => {
          element.scrollIntoView({ block: "start" });
          return Math.round(element.getBoundingClientRect().y - parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop));
        }),
      )
      .toBe(8);
  }
  await owner.locator("[data-scroll-room]").evaluate((element) => element.remove());
  await owner.setViewportSize(viewport);

  await owner.getByRole("textbox", { name: "API key" }).fill(FAKE_FEATUREBASE_KEY);
  await owner.getByRole("button", { name: "Import again" }).click();
  await expect(status).toContainText("Nothing brought across.", { timeout: 15_000 });
  await expect(status).toContainText("Skipped what was already brought across earlier.");
  // Each part counts what it skipped as an earlier import brought it: importing again moving along.
  await expect(owner.getByRole("list", { name: "What's brought across", exact: true }).getByRole("listitem").filter({ hasText: "Contacts" })).toContainText("3 skipped (brought earlier)");
  await checkpoint(owner, "settings-import-again");
});

test("an import Featurebase's rate limit holds up says it's waiting and goes on by itself, rather than stopping", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  await owner.goto(`/app/${slug}/settings/import`);
  await owner.getByRole("radio", { name: /^Featurebase/ }).check();
  // A key whose lists Featurebase answers "too many requests, try again in ten minutes" (the start's checks pass).
  await owner.getByRole("textbox", { name: "API key" }).fill(FAKE_FEATUREBASE_LIMITED_KEY);
  await owner.getByRole("button", { name: "Start import" }).click();
  // The team came across; Contacts, held up, is still under way, and the import says why nothing moves.
  await expect(owner.getByText("Part 2 of 3. Paused for now, waiting for Featurebase to answer again (or for a hiccup of Tuti's to pass). It picks up again by itself.", { exact: false })).toBeVisible({ timeout: 15_000 });
  const parts = owner.getByRole("list", { name: "What's brought across", exact: true });
  await expect(parts.getByRole("listitem").filter({ has: owner.getByText("Contacts", { exact: true }) })).toContainText("In progress");
  await expect(owner.getByRole("button", { name: "Start import" })).toHaveCount(0);
  await checkpoint(owner, "settings-import-waiting");
  // The same under the title of its details.
  await owner.goto(`/app/${slug}`);
  await owner.getByRole("button", { name: "View progress" }).click();
  await expect(owner.getByRole("dialog").getByText("Paused for now, waiting for Featurebase to answer again (or for a hiccup of Tuti's to pass). It picks up again by itself.", { exact: false })).toBeVisible();
});

test("Feedback comes across with Contacts: the posts with their dates, votes and comments on the portal, and the team's private comment as a note in the app", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;

  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await owner.goto("/app/new");
  await owner.getByLabel("Name").fill("Acme");
  await owner.getByLabel("URL").fill(slug);
  await owner.getByRole("button", { name: "Create project" }).click();
  await owner.waitForURL(`**/app/${slug}/setup`);
  await owner.getByRole("radio", { name: /^Featurebase/ }).check();
  await onlyThePeople(owner);

  // Feedback needs Contacts: ticking it keeps Contacts ticked, and unticking Contacts unticks it.
  const contacts = owner.getByRole("checkbox", { name: /^Contacts/ });
  const feedback = owner.getByRole("checkbox", { name: /^Feedback/ });
  await feedback.check();
  await expect(contacts).toBeChecked();
  await contacts.uncheck();
  await expect(feedback).not.toBeChecked();
  await feedback.check();
  await expect(contacts).toBeChecked();
  // Profile pictures went with Contacts, and don't come back with them.
  const pictures = owner.getByRole("checkbox", { name: /^Profile pictures/ });
  await expect(pictures).not.toBeChecked();
  await pictures.check();
  await checkpoint(owner, "setup-featurebase-feedback");

  await owner.getByRole("textbox", { name: "API key" }).fill(FAKE_FEATUREBASE_KEY);
  await owner.getByRole("button", { name: "Import", exact: true }).click();
  const status = owner.getByRole("status").filter({ hasText: "Featurebase" });
  await expect(status).toContainText("Imported from Featurebase", { timeout: 30_000 });
  for (const count of ["3 contacts", "2 boards", "6 posts", "9 votes", "3 comments", "1 note", "1 profile picture"]) {
    await expect(status).toContainText(count);
  }
  await expect(status).toContainText("3 boards only some people see");
  await expect(status).toContainText("1 post hidden from the portal");
  await checkpoint(owner, "setup-featurebase-feedback-imported");

  // On the portal: the post with its date, its votes, its comments in date order and its status change; never the note.
  const visitor = await browser.newPage({ baseURL: portalUrl(slug) });
  await visitor.goto("/feedback/feature-requests");
  await expect(visitor.getByRole("link", { name: /Dark mode/ })).toBeVisible();
  await expect(visitor.getByText("Hidden from the portal")).toHaveCount(0);
  await checkpoint(visitor, "portal-board-imported");
  // The post Featurebase showed only to its author came as Private: not on the portal for anyone else.
  await visitor.goto("/feedback/bugs");
  await expect(visitor.getByRole("link", { name: /Export fails on Safari/ })).toBeVisible();
  await expect(visitor.getByText("Only for one customer")).toHaveCount(0);
  await visitor.goto("/feedback/feature-requests/dark-mode-1");
  const post = visitor.getByRole("article");
  await expect(post.getByRole("heading", { name: "Dark mode" })).toBeVisible();
  await expect(post.getByText("Night owls need it.")).toBeVisible();
  await expect(post.getByRole("img", { name: "A sketch" })).toBeVisible();
  await expect(post.locator('time[datetime="2024-01-10T08:00:00.000Z"]')).toBeVisible();
  // Signed out: its votes on the link to sign in and vote.
  await expect(visitor.getByRole("link", { name: "Upvote (3 votes), sign in to vote" })).toBeVisible();
  const activity = visitor.getByRole("region", { name: "Comments" });
  await expect(activity.getByText("Yes please!")).toBeVisible();
  await expect(activity.locator('time[datetime="2024-01-11T09:00:00.000Z"]')).toBeVisible();
  await expect(activity.getByText("On our list, thanks!")).toBeVisible();
  await expect(visitor.getByText("Planning it for June.")).toHaveCount(0);
  await checkpoint(visitor, "portal-post-imported");

  // In the app: the posts on their boards, and the team's private comment as an internal note.
  await owner.goto(`/app/${slug}/p/1`);
  await expect(owner.getByText("Planning it for June.")).toBeVisible();
  await expect(owner.getByRole("region", { name: "Comments" }).getByRole("listitem").getByText("Internal note", { exact: true })).toBeVisible();
  await expect(owner.getByText("Yes please!")).toBeVisible();
  await checkpoint(owner, "app-post-imported");
  await owner.goto(`/app/${slug}/p/2`);
  await expect(owner.getByRole("heading", { name: "Export fails on Safari" })).toBeVisible();
  await expect(owner.getByText("Fern Former").first()).toBeVisible();
  await checkpoint(owner, "app-post-imported-admin");
});

test("on a plan with a board limit, the setup step and Settings → Import say before starting what happens to Featurebase's boards past it, and which plan has room", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, CLOUD_URL, "Olive Owner");
  await createProject(owner, "Acme", slug, cloudPortalUrl);
  await owner.goto(`/app/${slug}/setup`);
  await owner.getByRole("radio", { name: /^Featurebase/ }).check();
  await onlyThePeople(owner);
  const note = owner.getByText(
    "Projects on the Free plan have up to 2 feedback boards: Featurebase's boards past that come across turned off, seen only by your team in the app until an upgrade lets you turn them on. Pro has up to 5, and Business any number.",
  );
  // Only while Feedback is picked.
  await expect(note).toHaveCount(0);
  await owner.getByRole("checkbox", { name: /^Feedback/ }).check();
  await expect(note).toBeVisible();
  await checkpoint(owner, "setup-featurebase-board-limit");
  await owner.getByRole("checkbox", { name: /^Feedback/ }).uncheck();
  await expect(note).toHaveCount(0);

  // Settings → Import says the same.
  await owner.goto(`/app/${slug}/settings/import`);
  await owner.getByRole("radio", { name: /^Featurebase/ }).check();
  await owner.getByRole("checkbox", { name: /^Feedback/ }).check();
  await expect(note).toBeVisible();
});

test("the help center comes across from Featurebase: the portal's docs have its collections, and its articles with their formatting, images and links to each other", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;

  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await owner.goto("/app/new");
  await owner.getByLabel("Name").fill("Acme");
  await owner.getByLabel("URL").fill(slug);
  await owner.getByRole("button", { name: "Create project" }).click();
  await owner.waitForURL(`**/app/${slug}/setup`);

  // The help center alone.
  await owner.getByRole("radio", { name: /^Featurebase/ }).check();
  await onlyThePeople(owner);
  await owner.getByRole("checkbox", { name: /^Help center/ }).check();
  await owner.getByRole("checkbox", { name: /^Contacts/ }).uncheck();
  await owner.getByRole("textbox", { name: "API key" }).fill(FAKE_FEATUREBASE_KEY);
  await checkpoint(owner, "setup-featurebase-help-center");
  await owner.getByRole("button", { name: "Import", exact: true }).click();
  const status = owner.getByRole("status").filter({ hasText: "Featurebase" });
  await expect(status).toContainText("Imported from Featurebase", { timeout: 30_000 });
  await expect(status).toContainText("3 collections, 3 articles, 1 article as a draft (only some people could see it) brought across.");
  await checkpoint(owner, "setup-help-center-imported");

  // On the portal: the collections at the top, with what's in them.
  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.goto("/docs");
  const cards = visitor.getByRole("list", { name: "Collections" });
  await expect(cards.getByRole("link", { name: /^Getting started/ })).toContainText("Your first steps.");
  await expect(cards.getByRole("link", { name: /^Getting started/ }).locator("svg.lucide-lightbulb")).toBeVisible();
  await expect(cards.getByRole("link", { name: /^Billing/ })).toBeVisible();
  await checkpoint(visitor, "portal-docs-imported");

  // An article with its formatting, image and document; its draft and the one only some could see aren't there.
  await visitor.goto("/docs/welcome-to-acme");
  const welcome = visitor.getByRole("article", { name: "Welcome to Acme" });
  await expect(welcome.getByRole("heading", { name: "Start here", level: 2 })).toBeVisible();
  await expect(welcome.locator("strong", { hasText: "every invoice" })).toBeVisible();
  await expect(welcome.getByRole("listitem")).toHaveText(["Add your team", "Connect your bank"]);
  await expect(welcome.getByRole("img", { name: "The dashboard" })).toBeVisible();
  await expect(welcome.getByText("setup-guide.pdf")).toBeVisible();
  const tree = visitor.getByRole("navigation", { name: "Docs", exact: true });
  await expect(tree.getByRole("link", { name: "Roadmap notes" })).toHaveCount(0);
  await checkpoint(visitor, "portal-imported-article");

  // Its link to another imported article goes to that one's page here, in the same tab (a link to the portal's own article).
  const link = welcome.getByRole("paragraph").getByRole("link", { name: "Paying by card" });
  await expect(link).toHaveAttribute("href", "/docs/paying-by-card");
  await link.click();
  await visitor.waitForURL(`${portalUrl(slug)}/docs/paying-by-card`);
  await expect(visitor.getByRole("article", { name: "Paying by card" })).toContainText("Cards are charged on the 1st.");
  await checkpoint(visitor, "portal-imported-linked-article");
});

test("the changelog comes across from Featurebase: its entries on the portal at their dates, with their images; drafts and those only some people see aren't there", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;

  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await owner.goto("/app/new");
  await owner.getByLabel("Name").fill("Acme");
  await owner.getByLabel("URL").fill(slug);
  await owner.getByRole("button", { name: "Create project" }).click();
  await owner.waitForURL(`**/app/${slug}/setup`);

  // The changelog alone.
  await owner.getByRole("radio", { name: /^Featurebase/ }).check();
  await onlyThePeople(owner);
  await owner.getByRole("checkbox", { name: /^Changelog/ }).check();
  await owner.getByRole("checkbox", { name: /^Team/ }).uncheck();
  await owner.getByRole("checkbox", { name: /^Contacts/ }).uncheck();
  await owner.getByRole("textbox", { name: "API key" }).fill(FAKE_FEATUREBASE_KEY);
  await checkpoint(owner, "setup-featurebase-changelog");
  await owner.getByRole("button", { name: "Import", exact: true }).click();
  const status = owner.getByRole("status").filter({ hasText: "Featurebase" });
  await expect(status).toContainText("Imported from Featurebase", { timeout: 30_000 });
  await expect(status).toContainText("3 changelog entries, 2 images in the changelog brought across.");
  await expect(status).toContainText("2 changelog entries only some people see");
  await expect(owner.getByRole("link", { name: "See changelog" })).toBeVisible();
  await checkpoint(owner, "setup-changelog-imported");

  // On the portal: the published entries, the newest first, with the image; the draft and the segment's one aren't there.
  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.goto("/changelog");
  await expect(visitor.getByRole("heading", { name: "Faster exports" })).toBeVisible();
  await expect(visitor.getByRole("heading", { name: "Dark mode is here" })).toBeVisible();
  await expect(visitor.getByText("Single sign-on")).toHaveCount(0);
  await expect(visitor.getByText("For our beta group")).toHaveCount(0);
  await checkpoint(visitor, "portal-changelog-imported");
  await visitor.setViewportSize({ width: 390, height: 844 });
  await checkpoint(visitor, "portal-changelog-imported-phone");
  await visitor.setViewportSize({ width: 1280, height: 720 });
  // On the list, the older entry's cover too, above its excerpt; on its page, its cover and the image in it.
  await expect(visitor.getByRole("article", { name: "Dark mode is here" }).getByRole("img", { name: "Dark mode is here", exact: true })).toBeVisible();
  await visitor.getByRole("link", { name: "Dark mode is here" }).click();
  await expect(visitor).toHaveURL(/\/changelog\/\d+$/);
  await expect(visitor.getByRole("img", { name: "Dark mode is here", exact: true })).toBeVisible();
  await expect(visitor.getByRole("img", { name: "Dark mode", exact: true })).toBeVisible();

  // In the app: the entry Featurebase emailed says so, and isn't emailed again; the one it didn't, says that.
  const email = owner.getByRole("group", { name: "Published in" }).getByRole("switch", { name: "Email" });
  await owner.goto(`/app/${slug}/changelog/1`);
  await expect(email).toBeChecked();
  await expect(email).toHaveAccessibleDescription("Sent from Featurebase");
  await owner.goto(`/app/${slug}/changelog/2`);
  await expect(email).not.toBeChecked();
  await expect(email).toHaveAccessibleDescription("Published without it");
  await checkpoint(owner, "app-changelog-imported-entry");
});

test("the inbox comes across from Featurebase: its conversations with their messages, notes, images and statuses, history marked as imported", async ({ browser }, testInfo) => {
  // Setup, the import, then several Inbox pages (each with its list beside the conversation).
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;

  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await owner.goto("/app/new");
  await owner.getByLabel("Name").fill("Acme");
  await owner.getByLabel("URL").fill(slug);
  await owner.getByRole("button", { name: "Create project" }).click();
  await owner.waitForURL(`**/app/${slug}/setup`);
  await owner.getByRole("radio", { name: /^Featurebase/ }).check();
  await onlyThePeople(owner);

  // The inbox needs contacts: they're ticked with it.
  await owner.getByRole("checkbox", { name: /^Contacts/ }).uncheck();
  await owner.getByRole("checkbox", { name: /^Inbox/ }).check();
  await expect(owner.getByRole("checkbox", { name: /^Contacts/ })).toBeChecked();
  await checkpoint(owner, "setup-featurebase-inbox");
  await owner.getByRole("textbox", { name: "API key" }).fill(FAKE_FEATUREBASE_KEY);
  await owner.getByRole("button", { name: "Import", exact: true }).click();
  const status = owner.getByRole("status").filter({ hasText: "Featurebase" });
  await expect(status).toContainText("Imported from Featurebase", { timeout: 30_000 });
  await expect(status).toContainText("3 contacts, 4 conversations, 1 attachment brought across.");
  await checkpoint(owner, "setup-featurebase-inbox-imported");

  // The one where the user wrote last needs a reply; the snoozed and closed ones are in their views.
  await owner.goto(`/app/${slug}/inbox`);
  const views = owner.getByRole("navigation", { name: "Inbox", exact: true });
  const rows = owner.getByRole("main").getByRole("listitem");
  await expect(views.getByRole("link", { name: "Needs reply 1" })).toBeVisible();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Exporting to CSV");
  await checkpoint(owner, "inbox-imported");

  // Its messages as they were: the user's, the team's reply (seen, as Featurebase's read receipt said), a note, an image.
  await rows.first().getByRole("link").click();
  await owner.waitForURL(`**/app/${slug}/inbox/1`);
  const messages = owner.getByRole("list", { name: "Messages" }).getByRole("listitem");
  await expect(messages).toHaveCount(4);
  await expect(messages.nth(0)).toContainText("Can I export my data to CSV?");
  await expect(messages.nth(1)).toContainText("Yes: Settings → Export. See the guide (https://docs.example.com/export).");
  await expect(messages.nth(1)).toContainText("Seen");
  await expect(messages.nth(2)).toContainText("Internal note · Olive Owner");
  await expect(messages.nth(2)).toContainText("They're on the pro plan.");
  await expect(messages.nth(3).getByRole("img", { name: "shot.png" })).toBeVisible();
  await checkpoint(owner, "conversation-imported");

  // Snoozed after the team's reply, which the user hadn't read: never emailed, so it says it was imported.
  await owner.goto(`/app/${slug}/inbox`);
  await (await moreView(owner, /^Snoozed/)).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Invoice for October");
  await rows.first().getByRole("link").click();
  // Opened from the Snoozed view, which it keeps.
  await owner.waitForURL(new RegExp(`/app/${slug}/inbox/2\\?view=snoozed$`));
  await expect(messages).toHaveCount(2);
  await expect(messages.nth(1)).toContainText("Sent again: it's in your inbox.");
  await expect(messages.nth(1)).toContainText("Imported from Featurebase");
  await expect(messages.nth(1)).not.toContainText("Emailed");
  // Sent by email: only its new part shows, the quote it carried behind "Show the whole email".
  const quote = messages.nth(1).getByText(/Tobias Quill <e2e-tobias@example\.com> wrote:/);
  await expect(quote).toBeHidden();
  await checkpoint(owner, "conversation-imported-unread");
  await messages.nth(1).getByText("Show the whole email").click();
  await expect(quote).toBeVisible();
  await checkpoint(owner, "conversation-imported-whole-email");

  // Closed: the bot's and the one from two years ago (this server keeps every closed conversation).
  await owner.goto(`/app/${slug}/inbox`);
  await (await moreView(owner, /^Closed/)).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "How do I reset my password?" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "Dark mode?" })).toHaveCount(1);
});

test("a help center in another language asks first: the new portal takes its language, then the import starts", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;

  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await owner.goto("/app/new");
  await owner.getByLabel("Name").fill("Acme");
  await owner.getByLabel("URL").fill(slug);
  await owner.getByRole("button", { name: "Create project" }).click();
  await owner.waitForURL(`**/app/${slug}/setup`);
  await owner.getByRole("radio", { name: /^Featurebase/ }).check();
  await owner.getByRole("textbox", { name: "API key" }).fill(FAKE_FEATUREBASE_GERMAN_KEY);

  // Its help center (brought with everything else, "Choose what to import" closed) is in German: asked before anything
  // changes; Cancel leaves the portal as it is, and the parts open, where Help center can be left out.
  const start = owner.getByRole("button", { name: "Import", exact: true });
  await start.click();
  const dialog = owner.getByRole("alertdialog", { name: "Change your portal's language?" });
  await expect(dialog).toContainText("Your portal's language becomes Deutsch, including its own text.");
  await checkpoint(owner, "setup-featurebase-language");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(owner.getByRole("textbox", { name: "API key" })).toHaveValue(FAKE_FEATUREBASE_GERMAN_KEY);
  await expect(owner.getByRole("checkbox", { name: /^Help center/ })).toBeChecked();
  // The help center alone.
  for (const part of ["Team", "Contacts", "Changelog"]) {
    await owner.getByRole("checkbox", { name: new RegExp(`^${part}`) }).uncheck();
  }

  await start.click();
  // Asked again (that start answered) before the next is held.
  await expect(dialog).toBeVisible();
  // While it starts (its request held here), the dialog stays: Cancel and Escape don't close it under the change.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const startRequest = "**/api/trpc/imports.start**";
  await owner.route(startRequest, async (route) => {
    await held;
    await route.fallback();
  });
  await dialog.getByRole("button", { name: "Change and import" }).click();
  await expect(dialog.getByRole("button", { name: "Checking the key…" })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  // Open, not closing: a closing dialog stays visible through its animation, so visible alone would pass either way.
  await owner.keyboard.press("Escape");
  await expect(dialog).toHaveAttribute("data-open");
  release();
  await owner.unroute(startRequest);
  await expect(owner.getByRole("status").filter({ hasText: "Featurebase" })).toContainText("Imported from Featurebase.", { timeout: 30_000 });
  await expect(dialog).toHaveCount(0);

  // The portal is in German now.
  await owner.goto(`/app/${slug}/settings/languages`);
  await expect(owner.getByRole("region", { name: "Languages" }).getByRole("combobox", { name: "Default language" })).toContainText("Deutsch");
});

test("an import's old addresses go to their pages, and Settings → Domain → Redirects counts them and removes them", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  // Featurebase's help center (in German, so the new portal takes German first), its articles with their addresses.
  await owner.goto(`/app/${slug}/settings/import`);
  await owner.getByRole("radio", { name: /^Featurebase/ }).check();
  for (const part of ["Team", "Contacts", "Profile pictures"]) {
    await owner.getByRole("checkbox", { name: part, exact: true }).uncheck();
  }
  await owner.getByRole("checkbox", { name: "Help center", exact: true }).check();
  await owner.getByRole("textbox", { name: "API key" }).fill(FAKE_FEATUREBASE_GERMAN_KEY);
  await owner.getByRole("button", { name: "Start import" }).click();
  await owner.getByRole("alertdialog", { name: "Change your portal's language?" }).getByRole("button", { name: "Change and import" }).click();
  await expect(owner.getByRole("status").filter({ hasText: "Featurebase" })).toContainText("Imported from Featurebase.", { timeout: 30_000 });

  await owner.goto(`${portalUrl(slug)}/de/articles/0200002-paying-by-card`);
  await expect(owner).toHaveURL(`${portalUrl(slug)}/docs/paying-by-card`);
  await owner.goto(`/app/${slug}/settings/domain`);
  const imported = owner.getByText(/^\d+ imported redirects/);
  await expect(imported).toBeVisible();
  await expect(owner.getByText("Your old help center's addresses, in each language.")).toBeVisible();
  await expect(owner.getByRole("heading", { level: 2, name: /^Redirects 0 of/ })).toBeVisible();
  await expect(owner.getByText("None of your own yet.")).toBeVisible();
  await checkpoint(owner, "settings-imported-redirects");
  // Removing them asks first; then the old address is the portal's again.
  await owner.getByRole("button", { name: "Remove imported redirects" }).click();
  const confirm = owner.getByRole("alertdialog", { name: /^Remove \d+ imported redirects\?$/ });
  await expect(confirm).toContainText("Links to your old help center's addresses will no longer reach their pages here. Your own redirects stay.");
  const removed = owner.waitForRequest((request) => new URL(request.url()).pathname.endsWith("/api/trpc/redirects.removeImported"));
  await confirm.getByRole("button", { name: "Remove", exact: true }).click();
  await removed;
  await expect(owner.getByText("Imported redirects removed")).toBeVisible();
  await expect(imported).toHaveCount(0);
  await expect(owner.getByText("No redirects yet. Send your old help center's addresses to the new ones, so links and search results keep working.")).toBeVisible();
  await owner.goto(`${portalUrl(slug)}/de/articles/0200002-paying-by-card`);
  await expect(owner).not.toHaveURL(`${portalUrl(slug)}/docs/paying-by-card`);
});
