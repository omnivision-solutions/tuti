import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL } from "./env";
import { callsTrpc, createProject, png, signUp } from "./helpers";

test("after Create project, the team starts fresh, picks what it will use (all four to begin with: an unticked one is switched off), and makes the portal its own with a logo and colour; Finish opens Home, whose Get set up has the products that are on", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;

  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await owner.goto("/app/new");
  await owner.getByLabel("Name").fill("Acme");
  await owner.getByLabel("URL").fill(slug);
  await owner.getByRole("button", { name: "Create project" }).click();

  // Where are you coming from: starting fresh (picked to begin with).
  await owner.waitForURL(`**/app/${slug}/setup`);
  const setupPane = owner.getByRole("region", { name: "Setup" });
  await expect(setupPane.getByRole("heading", { level: 1, name: "Set up" })).toBeVisible();
  // Where it is, as bars; the question as the screen's heading, and beside it the project's portal, live in its frame.
  await expect(setupPane.getByRole("img", { name: "Step 1 of 3" })).toBeVisible();
  const question = setupPane.getByRole("heading", { level: 2 });
  await expect(question).toHaveText("Where are you coming from?");
  const portal = setupPane.frameLocator('iframe[title="Portal preview"]');
  await expect(portal.getByRole("banner")).toContainText("Acme");
  const frame = setupPane.locator('iframe[title="Portal preview"]');
  expect((await frame.boundingBox())!.x).toBeGreaterThan((await question.boundingBox())!.x + (await question.boundingBox())!.width);
  await expect(owner.getByRole("radio", { name: /^Starting fresh/ })).toBeChecked();
  await checkpoint(owner, "setup-coming-from");
  // A tool picked: its key under the tiles, Import and Skip; what comes across is behind "Choose what to import", all of it to begin with.
  await owner.getByRole("radio", { name: /^Featurebase/ }).check();
  await expect(owner.getByLabel("API key")).toBeVisible();
  await expect(owner.getByRole("button", { name: "Import", exact: true })).toBeVisible();
  const feedback = owner.getByRole("checkbox", { name: /^Feedback/ });
  await expect(feedback).toBeHidden();
  await owner.getByText("Choose what to import").click();
  await expect(feedback).toBeChecked();
  await checkpoint(owner, "setup-coming-from-choose");
  // Starting fresh again: Continue.
  await owner.getByRole("radio", { name: /^Starting fresh/ }).check();
  await expect(owner.getByLabel("API key")).toBeHidden();
  // On a phone the portal comes under the question, and nothing is wider than the screen.
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await frame.boundingBox())!.y).toBeGreaterThan((await owner.getByRole("button", { name: "Continue" }).boundingBox())!.y);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(owner, "setup-coming-from-phone");
  await frame.scrollIntoViewIfNeeded();
  await expect(portal.getByRole("banner")).toContainText("Acme");
  await checkpoint(owner, "setup-portal-phone", { fullPage: false });
  await owner.setViewportSize({ width: 1280, height: 720 });
  await owner.getByRole("button", { name: "Continue" }).click();

  // What will you use: several at once, all four to begin with; an unticked one is off everywhere.
  await owner.waitForURL(`**/app/${slug}/setup?step=use`);
  await expect(setupPane.getByRole("img", { name: "Step 2 of 3" })).toBeVisible();
  await expect(question).toHaveText("What will you use?");
  const uses = ["Inbox", "Feedback", "Changelog", "Help center"].map((name) => owner.getByRole("checkbox", { name: new RegExp(`^${name}`) }));
  await expect(owner.getByRole("group", { name: "What will you use? Pick any" })).toHaveAccessibleDescription("Anything unticked is off everywhere until you switch it on in Settings; none ticked turns them all on.");
  for (const use of uses) {
    await expect(use).toBeChecked();
  }
  await checkpoint(owner, "setup-what-you-use");
  // Nothing picked, Continue would only do what Skip does: it waits for a pick.
  const next = owner.getByRole("button", { name: "Continue" });
  await expect(next).toBeEnabled();
  for (const use of uses) {
    await use.uncheck();
  }
  await expect(next).toBeDisabled();
  // Sample content alone is something to continue with (every product on, sample content for each).
  await owner.getByRole("checkbox", { name: /^Add sample content/ }).check();
  await expect(next).toBeEnabled();
  await owner.getByRole("checkbox", { name: /^Add sample content/ }).uncheck();
  await expect(next).toBeDisabled();
  for (const use of uses) {
    await use.check();
  }
  // On a phone and in dark mode too, nothing wider than the screen.
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.emulateMedia({ colorScheme: "dark" });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(owner, "setup-what-you-use-phone-dark");
  await owner.setViewportSize({ width: 1280, height: 720 });
  await owner.emulateMedia({ colorScheme: "light" });
  // Continue as they start: all four stay on, and no switch is sent (one changed elsewhere meanwhile stays as it is).
  const saved = owner.waitForRequest("**/api/trpc/project.update*");
  await next.click();
  expect((await saved).postData()).toContain('"products":{}');
  // And the old picks, which the previous release's sample content reads while a deploy runs both.
  expect((await saved).postData()).toContain('"uses":["support","feedback","changelog","docs"]');
  await owner.waitForURL(`**/app/${slug}/setup?step=brand`);
  // Back to the question, the picks are there as saved; two fewer, Continue switches those two off.
  await owner.goBack();
  await owner.waitForURL(`**/app/${slug}/setup?step=use`);
  for (const use of uses) {
    await expect(use).toBeChecked();
  }
  await owner.getByRole("checkbox", { name: /^Help center/ }).uncheck();
  await owner.getByRole("checkbox", { name: /^Inbox/ }).uncheck();
  const switchedOff = owner.waitForRequest("**/api/trpc/project.update*");
  await next.click();
  // Only the two unticked: Feedback's and Changelog's switches, left as they were, aren't sent.
  expect((await switchedOff).postData()).toContain('"products":{"INBOX":false,"HELP_CENTER":false}');

  // Make it yours: Branding's logo and accent colour, shown in the portal beside them before anything is saved.
  await owner.waitForURL(`**/app/${slug}/setup?step=brand`);
  await expect(setupPane.getByRole("img", { name: "Step 3 of 3" })).toBeVisible();
  await expect(question).toHaveText("Make it yours");
  await checkpoint(owner, "setup-make-it-yours");
  await owner.getByLabel("Logo", { exact: true }).setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: png(120, 40) });
  await expect(owner.getByRole("img", { name: "Logo preview" })).toBeVisible();
  await owner.getByLabel("Colour", { exact: true }).fill("#7c3aed");
  await expect(portal.getByRole("banner").getByRole("img", { name: "Acme" }).first()).toBeVisible();
  await expect.poll(() => portal.locator("html").evaluate((html) => getComputedStyle(html).getPropertyValue("--primary").trim())).toBe("#7c3aed");
  await checkpoint(owner, "setup-make-it-yours-picked");
  // On a phone the portal comes first, then the fields; nothing wider than the screen.
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await frame.boundingBox())!.y).toBeLessThan((await question.boundingBox())!.y);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(owner, "setup-make-it-yours-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });
  // Finish saves them as Settings → Branding does, and opens Home.
  const branded = owner.waitForRequest("**/api/trpc/branding.update*");
  await owner.getByRole("button", { name: "Finish" }).click();
  const sent = (await branded).postData()!;
  expect(sent).toContain('"color":"#7c3aed"');
  // The logo too: the upload's id.
  expect(sent).toMatch(/"logo":"[^"]+"/);

  // Home's Get set up (its Setup lane's View steps) has the products that are on, in the order a team does them: none of
  // Help center's or the Inbox's steps, which were unticked; the logo and colour done.
  await owner.waitForURL(`**/app/${slug}`);
  await owner.getByRole("region", { name: "Setup" }).getByRole("link", { name: "View steps" }).click();
  const setup = owner.getByRole("region", { name: "Get set up" });
  await expect(setup.getByRole("button", { name: /\((to do|done|skipped)\)$/ })).toHaveText([
    // Starting fresh skipped the import: Settings → Import & export is still there.
    "Import your data(skipped)Skipped",
    "Add your logo(done)",
    "Connect GitHub(to do)",
    "Publish an update(to do)",
    "Add the widget(to do)",
    "Set up SSO(to do)",
    "Invite your team(to do)",
  ]);
  // The next step is the first neither done nor skipped; a skipped one isn't counted as done.
  await expect(setup.getByRole("heading", { level: 3 })).toHaveText("Connect GitHub");
  await expect(setup.getByText("1 of 7 done")).toBeVisible();
  await checkpoint(owner, "home-get-set-up");
  // Off everywhere: their sidebar sections are gone, and General's switches are off.
  const sidebar = owner.locator('[data-slot="sidebar"][data-state]');
  await expect(sidebar.getByRole("link", { name: "Changelog", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: /^Inbox/ })).toHaveCount(0);
  await expect(sidebar.getByRole("link", { name: "Help center", exact: true })).toHaveCount(0);
  await owner.goto(`/app/${slug}/settings/general`);
  await expect(owner.getByRole("switch", { name: "Inbox" })).not.toBeChecked();
  await expect(owner.getByRole("switch", { name: "Help center" })).not.toBeChecked();
  await expect(owner.getByRole("switch", { name: "Feedback" })).toBeChecked();
  await expect(owner.getByRole("switch", { name: "Changelog" })).toBeChecked();
  // Saved as Settings → Branding saves them: the logo is there.
  await owner.goto(`/app/${slug}/settings/branding`);
  await expect(owner.getByRole("img", { name: "Logo preview" })).toBeVisible();

  // Back in setup, the picks are the switches, and unticking them all can still be saved: every product on (those that
  // were off switched on). Skip setup goes straight to Home.
  await owner.goto(`/app/${slug}/setup?step=use`);
  await expect(owner.getByRole("checkbox", { name: /^Changelog/ })).toBeChecked();
  await expect(owner.getByRole("checkbox", { name: /^Help center/ })).not.toBeChecked();
  // Samples that fail once the switches are saved: Changelog unticked is off, so ticked again, Continue switches it back on.
  // Inbox, switched on in another tab meanwhile, is sent neither time, so it stays on.
  const elsewhere = await owner.context().newPage();
  await elsewhere.goto(`/app/${slug}/settings/general`);
  const inboxOn = elsewhere.waitForResponse((response) => callsTrpc(response.request(), "project.update"));
  await elsewhere.getByRole("switch", { name: "Inbox" }).click();
  expect((await inboxOn).ok()).toBe(true);
  await elsewhere.close();
  await expect(sidebar.getByRole("link", { name: "Changelog", exact: true })).toBeVisible();
  await owner.route("**/api/trpc/sampleContent.add*", (route) => route.abort(), { times: 1 });
  await owner.getByRole("checkbox", { name: /^Changelog/ }).uncheck();
  await owner.getByRole("checkbox", { name: /^Add sample content/ }).check();
  const first = owner.waitForRequest("**/api/trpc/project.update*");
  const failed = owner.waitForEvent("requestfailed", (request) => request.url().includes("sampleContent.add"));
  await next.click();
  expect((await first).postData()).toContain('"products":{"CHANGELOG":false}');
  await failed;
  // Changelog's switch saved before the samples failed, so the page reads it again: its sidebar section goes.
  await expect(sidebar.getByRole("link", { name: "Changelog", exact: true })).toHaveCount(0);
  await expect(next).toHaveText("Continue");
  expect(owner.url()).toContain("setup?step=use");
  await owner.getByRole("checkbox", { name: /^Changelog/ }).check();
  await owner.getByRole("checkbox", { name: /^Add sample content/ }).uncheck();
  const retried = owner.waitForRequest("**/api/trpc/project.update*");
  await next.click();
  expect((await retried).postData()).toContain('"products":{"CHANGELOG":true}');
  await owner.waitForURL(`**/app/${slug}/setup?step=brand`);
  await owner.goto(`/app/${slug}/setup?step=use`);
  await expect(owner.getByRole("checkbox", { name: /^Changelog/ })).toBeChecked();
  await expect(owner.getByRole("checkbox", { name: /^Inbox/ })).toBeChecked();
  await owner.getByRole("checkbox", { name: /^Inbox/ }).uncheck();
  await owner.getByRole("checkbox", { name: /^Feedback/ }).uncheck();
  await owner.getByRole("checkbox", { name: /^Changelog/ }).uncheck();
  const allOn = owner.waitForRequest("**/api/trpc/project.update*");
  await owner.getByRole("button", { name: "Continue" }).click();
  expect((await allOn).postData()).toContain('"products":{"HELP_CENTER":true}');
  await owner.waitForURL(`**/app/${slug}/setup?step=brand`);
  await owner.getByRole("link", { name: "Skip setup" }).click();
  await owner.waitForURL(`**/app/${slug}`);
});

test("with a tool picked, a refusal that names a part opens Choose what to import, and Skip goes on with Home's import step skipped", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/setup`);
  await owner.getByRole("radio", { name: /^Featurebase/ }).check();
  await owner.getByRole("textbox", { name: "API key" }).fill("sk_any_key");
  // Sent as if Feedback were picked without Contacts: the refusal names a part, so the parts open where it's put right.
  await owner.route("**/api/trpc/imports.start*", (route) => route.continue({ postData: route.request().postData()!.replace(/"parts":\[[^\]]*\]/, '"parts":["feedback"]') }));
  const feedback = owner.getByRole("checkbox", { name: /^Feedback/ });
  await expect(feedback).toBeHidden();
  await owner.getByRole("button", { name: "Import", exact: true }).click();
  await expect(owner.getByText("Feedback needs Contacts: pick it too.")).toBeVisible();
  await expect(feedback).toBeVisible();

  await owner.getByRole("button", { name: "Skip", exact: true }).click();
  await owner.waitForURL(`**/app/${slug}/setup?step=use`);
  await owner.goto(`/app/${slug}?steps`);
  await expect(owner.getByRole("region", { name: "Get set up" }).getByRole("button", { name: /^Import your data/ })).toHaveText("Import your data(skipped)Skipped");
});

test("Make it yours: Skip opens Home without saving the logo or colour picked, and Skip setup asks first", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(`/app/${slug}/setup?step=brand`);
  await checkpoint(owner, "setup-make-it-yours-phone-empty");
  await owner.setViewportSize({ width: 1280, height: 720 });
  // A colour picked and not saved goes with its step: Back to the step before, its portal has the default accent.
  const pane = owner.getByRole("region", { name: "Setup" });
  const portal = pane.frameLocator('iframe[title="Portal preview"]');
  const primary = () => portal.locator("html").evaluate((html) => getComputedStyle(html).getPropertyValue("--primary").trim());
  await owner.goto(`/app/${slug}/setup?step=use`);
  // The frame has taken what the page sends it once dark mode, posted after the look, shows: then its accent is the look's.
  const lookTaken = async () => {
    await pane.getByRole("button", { name: "Dark mode", exact: true }).click();
    await expect(portal.locator("html")).toHaveClass(/\bdark\b/);
    await pane.getByRole("button", { name: "Light mode", exact: true }).click();
    await expect(portal.locator("html")).not.toHaveClass(/\bdark\b/);
    return primary();
  };
  // The portal's own accent, with nothing picked.
  const unbranded = await lookTaken();
  expect(unbranded).not.toBe("");
  // The preview's size stays from one step to the next.
  const phone = pane.getByRole("button", { name: "Phone", exact: true });
  await phone.click();
  await owner.getByRole("button", { name: "Continue", exact: true }).click();
  await owner.waitForURL(`**/app/${slug}/setup?step=brand`);
  await expect(phone).toHaveAttribute("aria-pressed", "true");
  await pane.getByRole("button", { name: "Desktop", exact: true }).click();
  await owner.getByLabel("Colour", { exact: true }).fill("#7c3aed");
  // Read once the step's frame (a new one, maybe still loading) has taken the look: not while it loads.
  expect(await lookTaken()).toBe("#7c3aed");
  await owner.goBack();
  await owner.waitForURL(`**/app/${slug}/setup?step=use`);
  // The new frame, once it has taken what the page sends it: the portal's own accent again.
  expect(await lookTaken()).toBe(unbranded);
  await owner.goForward();
  await owner.waitForURL(`**/app/${slug}/setup?step=brand`);
  const colour = owner.getByLabel("Colour", { exact: true });
  await colour.fill("#7c3aed");
  // Skip setup with a pick not saved asks first: Keep editing stays with the pick, Leave goes to Home without it.
  await owner.getByRole("link", { name: "Skip setup" }).click();
  const leave = owner.getByRole("alertdialog", { name: "Leave without saving?" });
  await expect(leave).toBeVisible();
  await leave.getByRole("button", { name: "Keep editing" }).click();
  await expect(leave).toBeHidden();
  expect(owner.url()).toContain("setup?step=brand");
  await expect(colour).toHaveValue("#7c3aed");
  await owner.getByRole("link", { name: "Skip setup" }).click();
  await leave.getByRole("button", { name: "Leave" }).click();
  await owner.waitForURL(`**/app/${slug}`);
  const viewSteps = owner.getByRole("region", { name: "Setup" }).getByRole("link", { name: "View steps" });
  await viewSteps.click();
  const logoStep = owner.getByRole("region", { name: "Get set up" }).getByRole("button", { name: /^Add your logo/ });
  await expect(logoStep).toHaveText("Add your logo(to do)");
  // Skip on the screen goes without asking.
  await owner.goto(`/app/${slug}/setup?step=brand`);
  await colour.fill("#7c3aed");
  await owner.getByRole("button", { name: "Skip", exact: true }).click();
  await owner.waitForURL(`**/app/${slug}`);
  await viewSteps.click();
  await expect(logoStep).toHaveText("Add your logo(to do)");
});

test("Create project says a taken URL under the URL, and a disposable address's refusal under the form", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const taken = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", taken);
  await owner.goto("/app/new");
  await owner.getByLabel("Name").fill("Acme again");
  // Refused by the input's own check, before Create project runs.
  await owner.getByLabel("URL").fill("my project");
  await owner.getByRole("button", { name: "Create project" }).click();
  await expect(owner.getByText("Use lowercase letters, numbers and single dashes")).toBeVisible();
  await expect(owner.getByLabel("URL")).toHaveAttribute("aria-invalid", "true");
  await owner.getByLabel("URL").fill(taken);
  await owner.getByRole("button", { name: "Create project" }).click();
  await expect(owner.getByText("That URL is already taken")).toBeVisible();
  await expect(owner.getByLabel("URL")).toHaveAttribute("aria-invalid", "true");

  const throwaway = await signUp(browser, APP_URL, "Tess Throwaway", `e2e-${randomUUID()}@mailinator.com`);
  await throwaway.goto("/app/new");
  await throwaway.getByLabel("Name").fill("Throwaway");
  await throwaway.getByLabel("URL").fill(`e2e-${randomUUID().slice(0, 8)}`);
  await throwaway.getByRole("button", { name: "Create project" }).click();
  await expect(throwaway.getByRole("alert").filter({ hasText: "Projects need your own email address, not a disposable one. Sign out and sign up with it." })).toBeVisible();
  await expect(throwaway.getByLabel("URL")).not.toHaveAttribute("aria-invalid");
  await checkpoint(throwaway, "create-project-disposable");
});
