import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL } from "./env";
import { createProject, signUp } from "./helpers";
import { latestEmailTo } from "./mail";

test("after Create project, the team starts fresh, picks what it will use, gets the widget's snippet and invites a teammate; Home's Get set up follows", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const teammate = `e2e-${randomUUID()}@example.com`;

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
  await expect(setupPane.getByRole("img", { name: "Step 1 of 4" })).toBeVisible();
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

  // What will you use: several at once.
  await owner.waitForURL(`**/app/${slug}/setup?step=use`);
  await expect(setupPane.getByRole("img", { name: "Step 2 of 4" })).toBeVisible();
  await expect(question).toHaveText("What will you use?");
  for (const name of ["Feedback", "Docs", "Changelog", "Support"]) {
    await expect(owner.getByRole("checkbox", { name: new RegExp(`^${name}`) })).not.toBeChecked();
  }
  // Nothing picked, Continue would only do what Skip does: it waits for a pick.
  const next = owner.getByRole("button", { name: "Continue" });
  await expect(next).toBeDisabled();
  // Sample content alone is something to continue with (sample content for everything).
  await owner.getByRole("checkbox", { name: /^Add sample content/ }).check();
  await expect(next).toBeEnabled();
  await owner.getByRole("checkbox", { name: /^Add sample content/ }).uncheck();
  await expect(next).toBeDisabled();
  await owner.getByRole("checkbox", { name: /^Feedback/ }).check();
  await expect(next).toBeEnabled();
  await owner.getByRole("checkbox", { name: /^Changelog/ }).check();
  await checkpoint(owner, "setup-what-you-use");
  // On a phone and in dark mode too, nothing wider than the screen.
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.emulateMedia({ colorScheme: "dark" });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(owner, "setup-what-you-use-phone-dark");
  await owner.setViewportSize({ width: 1280, height: 720 });
  await owner.emulateMedia({ colorScheme: "light" });
  await owner.getByRole("button", { name: "Continue" }).click();
  await owner.waitForURL(`**/app/${slug}/setup?step=widget`);
  // Back to the question, the picks are there as saved, and Continue keeps them.
  await owner.goBack();
  await owner.waitForURL(`**/app/${slug}/setup?step=use`);
  await expect(owner.getByRole("checkbox", { name: /^Feedback/ })).toBeChecked();
  await expect(owner.getByRole("checkbox", { name: /^Changelog/ })).toBeChecked();
  await expect(owner.getByRole("checkbox", { name: /^Docs/ })).not.toBeChecked();
  await owner.getByRole("button", { name: "Continue" }).click();

  // The widget's script tag, to copy.
  await owner.waitForURL(`**/app/${slug}/setup?step=widget`);
  await expect(setupPane.getByRole("img", { name: "Step 3 of 4" })).toBeVisible();
  await expect(question).toHaveText("Add the widget to your site");
  const snippet = `<script src="${APP_URL}/api/widget.js" data-project="${slug}" async></script>`;
  await expect(owner.getByText(snippet)).toBeVisible();
  await owner.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await owner.getByRole("button", { name: "Copy the widget's script tag" }).click();
  await expect(owner.getByText("Copied")).toBeVisible();
  expect(await owner.evaluate(() => navigator.clipboard.readText())).toBe(snippet);
  await checkpoint(owner, "setup-widget");
  // Not on the site yet: skipped.
  await owner.getByRole("link", { name: "Skip", exact: true }).click();

  // Invite the team: the invitation Settings → Team sends.
  await owner.waitForURL(`**/app/${slug}/setup?step=team`);
  await expect(setupPane.getByRole("img", { name: "Step 4 of 4" })).toBeVisible();
  await expect(question).toHaveText("Invite your team");
  await owner.getByRole("textbox", { name: "Email of the person to invite" }).fill(teammate);
  await owner.getByRole("button", { name: "Send invite" }).click();
  await expect(owner.getByText(`Invite sent to ${teammate}`)).toBeVisible();
  expect((await latestEmailTo(teammate)).subject).toBe("Olive Owner invited you to Acme on Tuti");
  await checkpoint(owner, "setup-invite-team");
  await owner.getByRole("link", { name: "Go to Home" }).click();

  // Home's Get set up follows the picks, in the order a team does them: the changelog's step, no article's (Docs wasn't picked), the invite done, under the rest.
  // Each left to do says what it's for; a done one is a line.
  await owner.waitForURL(`**/app/${slug}`);
  const setup = owner.getByRole("list", { name: "Get set up" });
  await expect(setup.getByRole("listitem")).toHaveText([
    "Add your logo and colour(to do)Your portal, widget and emails look like yours.Add logo",
    "Connect GitHub(to do)Autopilot follows what you ship.Connect",
    "Publish an update(to do)Show users what shipped.New entry",
    "Add the widget to your site(to do)Help, feedback and news inside Acme.Get snippet",
    "Set up single sign-on(to do)Posts and messages say who they're from.Set up",
    // Starting fresh skipped the import: Settings → Import is still there.
    "Import from your old tool(skipped)",
    "Invite your team(done)",
  ]);
  await expect(owner.getByRole("progressbar", { name: "Steps done" })).toHaveAttribute("aria-valuenow", "2");
  await checkpoint(owner, "home-get-set-up");

  // Back in setup, the picks are kept, and unticking them all can still be saved (all of Get set up again); Skip setup goes straight to Home.
  await owner.goto(`/app/${slug}/setup?step=use`);
  await expect(owner.getByRole("checkbox", { name: /^Changelog/ })).toBeChecked();
  await expect(owner.getByRole("checkbox", { name: /^Docs/ })).not.toBeChecked();
  await owner.getByRole("checkbox", { name: /^Feedback/ }).uncheck();
  await owner.getByRole("checkbox", { name: /^Changelog/ }).uncheck();
  await expect(owner.getByRole("button", { name: "Continue" })).toBeEnabled();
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
  await owner.goto(`/app/${slug}`);
  await expect(owner.getByRole("list", { name: "Get set up" }).getByRole("listitem").filter({ hasText: "Import from your old tool" })).toHaveText("Import from your old tool(skipped)");
});
