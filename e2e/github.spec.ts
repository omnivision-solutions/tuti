import { randomInt, randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";
import pg from "pg";

import { checkpoints } from "./checkpoint";
import { setAnalysis } from "./autopilot";
import { APP_URL } from "./env";
import { connectGithub, nextInstall } from "./github";
import { createProject, signUp } from "./helpers";

test("an admin connects two projects to one GitHub account, gives each its repositories, and disconnects", async ({ browser }, testInfo) => {
  // Two projects, each connected, given repositories, Autopilot's settings and a disconnect: near 30 seconds on a busy runner.
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const [web, mobile] = [`e2e-${randomUUID().slice(0, 8)}`, `e2e-${randomUUID().slice(0, 8)}`];
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", web);
  await createProject(owner, "Acme Mobile", mobile);
  const id = randomInt(1_000_000, 2_000_000_000);
  const account = { id, account: "acme-e2e", repositories: [{ id, fullName: "acme-e2e/app" }, { id: id + 1, fullName: "acme-e2e/ios" }] };

  // Before connecting, it says what leaves: merged pull requests' diffs, to the AI provider.
  await owner.goto(`/app/${web}/settings/integrations`);
  await expect(owner.getByText("Tuti sends each merged pull request's diff, without secrets, to", { exact: false })).toBeVisible();
  // What's on the way is listed too, so a team sees it's coming (Slack has its own card: the journeys' servers have its app).
  const soon = owner.getByRole("region", { name: "Coming soon" });
  await expect(soon.getByRole("listitem")).toHaveText(["GitLabSoon", "LinearSoon", "JiraSoon"]);
  await expect(soon.getByRole("link")).toHaveCount(0);
  await expect(soon.getByRole("button")).toHaveCount(0);
  await checkpoint(owner, "settings-integrations");
  // On a phone the tiles go two to a row, and nothing reaches past the screen.
  await owner.setViewportSize({ width: 390, height: 844 });
  // The pane's body scrolls what's too wide for it, so it's the one to measure.
  await expect.poll(() => owner.locator('[data-slot="pane-body"]').last().evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  await checkpoint(owner, "settings-integrations-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });
  // The GitHub fake's authorize page sends the browser straight back, like GitHub once the app is authorized.
  await connectGithub(owner, web, account);
  // Connected, it's on GitHub's own settings page.
  await expect(owner.getByText("GitHub is connected.", { exact: false })).toBeVisible();
  // The account is beside the page's title, with what's rarely done to the connection under ⋯.
  const connectedTo = (login: string) => owner.getByText(`Connected · ${login}`, { exact: true }).filter({ visible: true });
  await expect(connectedTo("acme-e2e")).toBeVisible();
  // No intro, and no line on Autopilot: Integrations says what GitHub is for.
  await expect(owner.getByText("gather in the changelog's Next release draft", { exact: false })).toHaveCount(0);
  await expect(owner.getByRole("link", { name: "Settings → Code changes" })).toHaveCount(0);

  // The first project added both repositories; it lets the iOS app go.
  const ours = owner.getByRole("list", { name: "This project's repositories" });
  await expect(ours.getByRole("listitem")).toHaveText(["acme-e2e/app", "acme-e2e/ios"]);
  await expect(owner.getByRole("heading", { name: "Repositories 2" })).toBeVisible();
  await owner.getByRole("button", { name: "Actions for acme-e2e/ios" }).click();
  // The removal's own answer (github.setRepository, through tRPC) brings the page what's saved: focus is checked once it's in.
  const removalAnswered = owner.waitForResponse((response) => new URL(response.url()).pathname.split("/api/trpc/")[1]?.split(",").includes("github.setRepository") ?? false);
  await owner.getByRole("menuitem", { name: "Remove" }).click();
  await removalAnswered;
  await expect(owner.getByText("acme-e2e/ios removed")).toBeVisible();
  await expect(ours.getByRole("listitem")).toHaveText(["acme-e2e/app"]);
  await expect(owner.getByRole("heading", { name: "Repositories 1" })).toBeVisible();
  // Its row is gone, and its menu's button with it: focus is on "Add repository", not lost, and still there once the
  // page has what's saved.
  // (Enabled again: the removal's transition is over, and the page's own data came in with it.)
  await expect(owner.getByRole("button", { name: "Add repository" })).toBeEnabled();
  await expect(owner.getByRole("button", { name: "Add repository" })).toBeFocused();
  // And stays there: Enter opens its dialog, which it wouldn't with focus back on the page.
  await owner.keyboard.press("Enter");
  await expect(owner.getByRole("dialog", { name: "Add repository" })).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(owner.getByRole("dialog", { name: "Add repository" })).toBeHidden();
  // Which repositories the app can see is the account's to choose, on GitHub.
  await expect(owner.getByRole("link", { name: "Manage access on GitHub" })).toHaveAttribute(
    "href",
    new RegExp(`/organizations/acme-e2e/settings/installations/${id}$`),
  );
  await expect(owner.getByText("Missing one? Manage access on GitHub, then reconnect.")).toBeVisible();
  await checkpoint(owner, "settings-github-connected");
  // On a phone the account is above the card, whole, and nothing is wider than the screen.
  await owner.setViewportSize({ width: 390, height: 844 });
  const uncut = (element: HTMLElement) => element.scrollWidth <= element.clientWidth;
  await expect(connectedTo("acme-e2e")).toBeVisible();
  await expect.poll(() => connectedTo("acme-e2e").evaluate(uncut)).toBe(true);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "settings-github-connected-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });

  // Autopilot is on, and its owner can turn it off (and on again), in Settings → Code changes.
  await owner.goto(`/app/${web}/settings/code-changes`);
  await expect(owner.getByText("Nothing has gone out yet.", { exact: false })).toBeVisible();
  await checkpoint(owner, "settings-autopilot");
  const analysis = owner.getByRole("switch", { name: "Analyse merged pull requests" });
  await expect(analysis).toBeChecked();
  // What it sends: the docs agent reads the repository and the help center on every merged pull request.
  await owner.getByRole("button", { name: "See details" }).click();
  await expect(owner.getByText("the repository files Autopilot reads at its merge commit and your help center's articles and drafts", { exact: false })).toBeVisible();
  await owner.keyboard.press("Escape");
  await analysis.click();
  await expect(owner.getByText("Autopilot off")).toBeVisible();
  await owner.reload();
  await expect(analysis).not.toBeChecked();
  // GitHub's row on Integrations says Autopilot reads its repositories only while it does.
  await owner.goto(`/app/${web}/settings/integrations`);
  await expect(owner.getByRole("link", { name: "GitHub · acme-e2e Pull requests for the changelog Connected", exact: true })).toBeVisible();
  // Off, Autopilot's page says so, and takes its owner to the switch.
  await owner.goto(`/app/${web}/code-changes`);
  await expect(owner.getByText("Code changes is off for this project. Turn it on in its settings.")).toBeVisible();
  await owner.getByRole("link", { name: "Code changes settings" }).click();
  await owner.waitForURL("**/settings/code-changes");
  await analysis.click();
  await expect(owner.getByText("Autopilot on")).toBeVisible();
  // It doesn't promise that nothing changes until the team approves: some updates go out by themselves.
  await expect(owner.getByText(/until your team approves/)).toHaveCount(0);
  // Linking by itself is on for a new project; its owner can turn it off.
  const autoLinks = owner.getByRole("switch", { name: "Link posts", exact: true });
  await expect(autoLinks).toBeChecked();
  // Flipped from the keyboard, the switch keeps focus while it saves and after.
  await autoLinks.focus();
  await owner.keyboard.press("Space");
  await expect(owner.getByText("Autopilot doesn't link posts")).toBeVisible();
  await expect(autoLinks).not.toBeChecked();
  await expect(autoLinks).toBeFocused();
  // The page saves one way: switches and who's emailed as they change, the numbers (what always waits, and the hold) with the header's one Save.
  await expect(owner.getByRole("switch", { name: "Complete posts" })).not.toBeChecked();
  await owner.getByRole("switch", { name: "Complete posts" }).click();
  await expect(owner.getByText("Complete posts: on")).toBeVisible();
  await owner.getByLabel("Hold before anything goes out").fill("12");
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("Autopilot's settings saved")).toBeVisible();
  // Emails: owners always; the owner adds admins.
  await owner.getByRole("switch", { name: "Admins", exact: true }).click();
  await expect(owner.getByText("Emails saved")).toBeVisible();
  await expect(owner.getByRole("button", { name: /^Save/ })).toHaveCount(1);
  await owner.reload();
  await expect(owner.getByRole("switch", { name: "Complete posts" })).toBeChecked();
  await expect(owner.getByLabel("Hold before anything goes out")).toHaveValue("12");
  await expect(owner.getByRole("switch", { name: "Admins", exact: true })).toBeChecked();
  await checkpoint(owner, "settings-autopilot");
  // A refused save shows what's saved: here the owner stops being one (their row only), and Complete posts comes back on.
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  const { rows: demoted } = await db.query<{ id: string }>(
    `UPDATE team_member SET role = 'ADMIN' WHERE "projectId" = (SELECT id FROM project WHERE slug = $1) AND role = 'OWNER' RETURNING id`,
    [web],
  );
  expect(demoted).toHaveLength(1);
  const setRole = (role: string) => db.query(`UPDATE team_member SET role = $2 WHERE id = $1`, [demoted[0]!.id, role]);
  const complete = owner.getByRole("switch", { name: "Complete posts" });
  const sidebar = owner.locator('[data-slot="sidebar"][data-state]');
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await complete.click();
  await expect(owner.getByText("Only project owners can change Autopilot's settings")).toBeVisible();
  await expect(owner.getByText("Only project owners can change Autopilot's settings")).toBeInViewport();
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await expect(complete).toBeChecked();
  // The page they're on still lets them flip (it was loaded while they owned the project).
  await setRole("OWNER");
  await owner.reload();
  await expect(complete).toBeEnabled();
  await setRole("ADMIN");
  // A refusal that answers after the switch was flipped again leaves it be: flipped off (refused, its answer held until
  // the owner is one again), on and off (both saved), it ends off, as saved.
  let releaseSave!: () => void;
  const saveHeld = new Promise<void>((resolve) => (releaseSave = resolve));
  let sent = 0;
  let answered = 0;
  // Its saves (autopilot.update, through tRPC), one at a time in the order flipped.
  const isSave = (url: string) => new URL(url).pathname.split("/api/trpc/")[1]?.split(",").includes("autopilot.update") ?? false;
  await owner.route("**/*", async (route) => {
    if (!isSave(route.request().url())) {
      return route.fallback();
    }
    sent += 1;
    if (sent === 1) {
      await saveHeld;
    } else if (sent === 2) {
      await setRole("OWNER");
    }
    await route.fallback();
  });
  owner.on("response", (response) => {
    if (isSave(response.url())) {
      answered += 1;
    }
  });
  for (let i = 0; i < 3; i++) {
    await complete.click();
  }
  releaseSave();
  await expect.poll(() => answered).toBe(3);
  await expect(complete).not.toBeChecked();
  await owner.unrouteAll({ behavior: "ignoreErrors" });
  await owner.reload();
  await expect(complete).not.toBeChecked();
  // Each person picks when they hear, in Code changes' options: a daily digest, in the morning where their browser says they are.
  // An email sent before the rename links to Autopilot's address (`?emails`): it opens Code changes', its query kept.
  await owner.goto(`/app/${web}/autopilot?emails`);
  await expect(owner).toHaveURL(new RegExp(`/app/${web}/code-changes\\?emails`));
  // An option is its label (the radio itself is out of sight).
  await owner.getByRole("radiogroup", { name: "Code changes emails" }).locator("label").filter({ hasText: "Daily digest" }).click();
  await expect(owner.getByText("Saved", { exact: true })).toBeVisible();
  await owner.goto(`/app/${web}/code-changes?emails`);
  await expect(owner.getByRole("radio", { name: "Daily digest" })).toBeChecked();
  // Moved since: picking the digest again saves where their browser says they are now.
  const moved = await (
    await browser.newContext({ baseURL: APP_URL, storageState: await owner.context().storageState(), timezoneId: "Pacific/Chatham" })
  ).newPage();
  await moved.goto(`/app/${web}/code-changes?emails`);
  // It says which time zone it's saved in, and that picking it again moves it.
  await expect(moved.getByText(/Pick it again to use Pacific\/Chatham\.$/)).toBeVisible();
  await moved.getByRole("radiogroup", { name: "Code changes emails" }).locator("label").filter({ hasText: "Daily digest" }).click();
  await expect(moved.getByText("Saved", { exact: true })).toBeVisible();
  await expect(moved.getByText(/Daily at 8 am \(Pacific\/Chatham\)/)).toBeVisible();
  await expect(moved.getByText(/Pick it again/)).toHaveCount(0);
  // The first tab, opened again, shows the zone saved elsewhere, and offers its own.
  await owner.goto(`/app/${web}/code-changes?emails`);
  await expect(owner.getByText(/Daily at 8 am \(Pacific\/Chatham\)/)).toBeVisible();
  await expect(owner.getByText(/Pick it again to use /)).toBeVisible();
  const { rows: zone } = await db.query<{ autopilotTimeZone: string }>(`SELECT "autopilotTimeZone" FROM "user" WHERE email = $1`, [owner.email]);
  expect(zone[0]!.autopilotTimeZone).toBe("Pacific/Chatham");
  await moved.context().close();
  await db.end();
  await owner.goto(`/app/${web}/settings/integrations/github`);

  // The second project picks the same account: it starts with none, and adds the iOS app.
  await connectGithub(owner, mobile, { ...account, add: [] });
  await expect(owner.getByText("No repository yet", { exact: false })).toBeVisible();
  await owner.getByRole("button", { name: "Add repository" }).click();
  const toAdd = owner.getByRole("dialog", { name: "Add repository" }).getByRole("list", { name: "Repositories to add" });
  await expect(toAdd.getByRole("button", { name: /^acme-e2e\/app/ })).toBeDisabled();
  await expect(toAdd.getByText("In Acme", { exact: true })).toBeVisible();
  await owner.getByRole("textbox", { name: "Search repositories" }).fill("ios");
  await expect(toAdd.getByRole("button")).toHaveCount(1);
  await checkpoint(owner, "settings-github-add-repository", { fullPage: false });
  await toAdd.getByRole("button", { name: "ios" }).click();
  await expect(owner.getByText("acme-e2e/ios added")).toBeVisible();
  await expect(owner.getByRole("list", { name: "This project's repositories" }).getByRole("listitem")).toHaveText(["acme-e2e/ios"]);
  await checkpoint(owner, "settings-github-repositories");

  // Refresh list, under the header's ⋯, reads GitHub again, on the page.
  const url = owner.url();
  const actions = owner.getByRole("button", { name: "GitHub connection actions" });
  await actions.click();
  // It says which account and when GitHub was connected too.
  await expect(owner.getByRole("menu").getByText(/^Connected to @acme-e2e on \d/)).toBeVisible();
  await checkpoint(owner, "settings-github-menu", { fullPage: false });
  // Renamed on GitHub since (not this project's): the page shows the new name once refreshed, without a reload.
  await nextInstall(owner, { ...account, repositories: [{ id, fullName: "acme-e2e/web" }, account.repositories[1]!] });
  await owner.getByRole("menuitem", { name: "Refresh list" }).click();
  await expect(owner.getByText("List refreshed: 2 repositories")).toBeVisible();
  expect(owner.url()).toBe(url);
  await expect(owner.getByRole("list", { name: "This project's repositories" }).getByRole("listitem")).toHaveText(["acme-e2e/ios"]);
  await owner.getByRole("button", { name: "Add repository" }).click();
  const renamedList = owner.getByRole("list", { name: "Repositories to add" });
  await expect(renamedList.getByText("acme-e2e/web", { exact: true })).toBeVisible();
  await expect(renamedList.getByText("acme-e2e/app", { exact: true })).toHaveCount(0);
  await owner.keyboard.press("Escape");
  // A repository given access since is listed once they reconnect (GitHub says they can access it).
  await nextInstall(owner, { ...account, repositories: [...account.repositories, { id: id + 3, fullName: "acme-e2e/docs" }] });
  await owner.getByRole("link", { name: "reconnect", exact: true }).click();
  await owner.waitForURL(`**/app/${mobile}/settings/integrations/github?github=connected`);
  await expect(owner.getByRole("list", { name: "This project's repositories" }).getByRole("listitem")).toHaveText(["acme-e2e/ios"]);
  await owner.getByRole("button", { name: "Add repository" }).click();
  await expect(owner.getByRole("list", { name: "Repositories to add" }).getByRole("button", { name: "acme-e2e/docs", exact: true })).toBeEnabled();
  await owner.keyboard.press("Escape");

  // Integrations lists it as connected, the row opening its settings.
  await owner.getByRole("region", { name: "GitHub" }).getByRole("link", { name: "Integrations" }).click();
  await expect(owner.getByRole("link", { name: /GitHub · acme-e2e.*Connected/ })).toBeVisible();
  await checkpoint(owner, "settings-integrations-connected");
  await owner.setViewportSize({ width: 390, height: 844 });
  // The pane's body scrolls what's too wide for it, so it's the one to measure.
  await expect.poll(() => owner.locator('[data-slot="pane-body"]').last().evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  await checkpoint(owner, "settings-integrations-connected-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });
  await owner.getByRole("link", { name: /GitHub · acme-e2e.*Connected/ }).click();
  await owner.waitForURL(`**/app/${mobile}/settings/integrations/github`);
  await expect(connectedTo("acme-e2e")).toBeVisible();
  // The page as it is on any later visit, on a wide screen and on a phone.
  await owner.setViewportSize({ width: 1440, height: 900 });
  await checkpoint(owner, "settings-github");
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(connectedTo("acme-e2e")).toBeVisible();
  await checkpoint(owner, "settings-github-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });

  // Switch account: the mobile app moves to the team's other organization, and starts with none of its repositories.
  // Its login as long as GitHub allows (39 characters), letters and digits only: nowhere to break a line but anywhere.
  const labs = { id: id + 2, account: "acmelabse2eplatformandinfrastructure123", repositories: [{ id: id + 2, fullName: "acmelabse2eplatformandinfrastructure123/ios" }] };
  await nextInstall(owner, labs);
  await actions.click();
  await owner.getByRole("menuitem", { name: "Switch account" }).click();
  await owner.waitForURL(`**/app/${mobile}/settings/integrations/github?github=choose`);
  await expect(owner.getByText("This project's repositories from @acme-e2e are removed", { exact: false })).toBeVisible();
  await checkpoint(owner, "settings-github-switch-account");
  await owner.getByRole("link", { name: `Connect @${labs.account}` }).click();
  await owner.waitForURL(`**/app/${mobile}/settings/integrations/github?github=connected`);
  await expect(connectedTo(labs.account)).toBeVisible();
  // The long name leaves the title whole at every width: beside it on a wide screen (cut itself first where they'd
  // crowd), above the card on a tablet, where it's whole.
  const title = owner.getByRole("heading", { name: "GitHub", exact: true });
  for (const width of [1280, 1140, 960, 820]) {
    await owner.setViewportSize({ width, height: 900 });
    await expect(connectedTo(labs.account)).toBeVisible();
    await expect.poll(() => title.evaluate(uncut)).toBe(true);
    // On a wide screen the header has room for the whole name.
    if (width === 1280) {
      await expect.poll(() => connectedTo(labs.account).evaluate(uncut)).toBe(true);
    }
  }
  await expect.poll(() => connectedTo(labs.account).evaluate(uncut)).toBe(true);
  await checkpoint(owner, "settings-github-long-name-tablet");
  // On a phone the long name wraps, never cut.
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(connectedTo(labs.account)).toBeVisible();
  await expect.poll(() => connectedTo(labs.account).evaluate(uncut)).toBe(true);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "settings-github-long-name-phone");
  // So does its row on Integrations: the name on more lines, nothing wider than the pane.
  await owner.goto(`/app/${mobile}/settings/integrations`);
  const longRow = owner.getByText(`GitHub · ${labs.account}`, { exact: true });
  await expect.poll(() => longRow.evaluate(uncut)).toBe(true);
  expect(await owner.locator('[data-slot="pane-body"]').last().evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  await owner.goto(`/app/${mobile}/settings/integrations/github`);
  await owner.setViewportSize({ width: 1280, height: 720 });
  await expect(owner.getByText("No repository yet", { exact: false })).toBeVisible();
  const history = await owner.evaluate(() => window.history.length);
  await actions.click();
  await owner.getByRole("menuitem", { name: "Disconnect" }).click();
  const confirm = owner.getByRole("alertdialog", { name: "Disconnect GitHub?" });
  await checkpoint(owner, "settings-github-disconnect", { fullPage: false });
  await confirm.getByRole("button", { name: "Disconnect" }).click();
  await expect(owner.getByText("GitHub disconnected")).toBeVisible();
  // GitHub's page doesn't stay in the history: Back doesn't go to a page that's gone.
  expect(await owner.evaluate(() => window.history.length)).toBe(history);
  await expect(owner.getByRole("link", { name: "Connect GitHub" })).toBeVisible();
  await checkpoint(owner, "settings-integrations");
  // Not connected, the row names Autopilot only while the project has it on.
  await expect(owner.getByText("Pull requests for the changelog and Autopilot", { exact: true })).toBeVisible();
  await setAnalysis(mobile, false);
  await owner.reload();
  await expect(owner.getByText("Pull requests for the changelog", { exact: true })).toBeVisible();
});
