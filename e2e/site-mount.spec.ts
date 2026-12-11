import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";
import pg from "pg";

import { checkpoints } from "./checkpoint";
import { APP_URL, portalUrl } from "./env";
import { apiFor, backToPortal, createProject, fillSignUp, holdActions, newPerson, signUp, trpcRequest, turnOnMessages } from "./helpers";
import { latestEmailTo, linkIn } from "./mail";
import { nextModelReply } from "./model";
import { similar } from "./openai";
import { forwardToPortal, siteUrl } from "./site";

test("the team puts the portal under a path of its own site: its site forwards it, Tuti checks it, and people read it there", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  await owner.goto(`/app/${slug}/settings/address`);
  // Settings → Address: the Tuti address, a domain of its own or a sub-folder of the site: they pick the sub-folder.
  await checkpoint(owner, "settings-own-address-choice");
  await owner.getByRole("radio", { name: /Sub-folder/ }).click();
  await owner.getByRole("textbox", { name: "Your site" }).fill(siteUrl());
  await owner.getByRole("textbox", { name: "Path" }).fill("/portal");
  // A row each. What takes longer to say is behind the row's ⓘ.
  const pathRow = owner.locator('[data-slot="setting-row"]', { hasText: "Where on it, like /support." });
  await pathRow.getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText(`Until it's checked, your portal stays at ${new URL(portalUrl(slug)).host}.`)).toBeVisible();
  await owner.keyboard.press("Escape");
  // On a phone each field goes under its label; nothing runs off the side.
  const desktop = owner.viewportSize()!;
  await owner.setViewportSize({ width: 390, height: 844 });
  const pathLabel = (await pathRow.getByText("Where on it, like /support.").boundingBox())!;
  expect((await owner.getByRole("textbox", { name: "Path" }).boundingBox())!.y).toBeGreaterThanOrEqual(pathLabel.y + pathLabel.height);
  expect(await owner.locator('[data-slot="pane-body"]').last().evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await checkpoint(owner, "settings-site-form-phone");
  await owner.setViewportSize(desktop);
  // While it's set up the button is off, and keeps focus.
  let release = await holdActions(owner);
  // Saved through tRPC (site.set), not a server action.
  const settingUp = trpcRequest(owner, "site.set");
  await owner.getByRole("button", { name: "Set up sub-folder" }).click();
  await settingUp;
  await expect(owner.getByRole("button", { name: "Setting up…" })).toHaveAttribute("aria-disabled", "true");
  await expect(owner.getByRole("button", { name: "Setting up…" })).toBeFocused();
  await release();
  await expect(owner.getByText("Waiting for your site")).toBeVisible();
  // Not both: with the path set, there's no domain to add until it's removed.
  await expect(owner.getByRole("radio", { name: /Custom domain/ })).toHaveAttribute("aria-disabled", "true");
  await expect(owner.getByRole("textbox", { name: "Custom domain" })).toHaveCount(0);
  await expect(owner.getByText(`To switch, remove ${new URL(siteUrl()).host}/portal first.`)).toBeVisible();
  // A prompt for the team's coding agent first, folded (what it does, Copy); in full, the team's own path and Tuti address.
  await expect(owner.getByText("Proxy /portal/* and /_tuti/* to Tuti")).toBeVisible();
  const prompt = owner.locator("pre").filter({ hasText: "Put our Tuti help portal at" });
  await expect(prompt).toHaveCount(0);
  await owner.getByRole("button", { name: "Show full prompt" }).click();
  await expect(prompt).toContainText(`Put our Tuti help portal at ${siteUrl()}/portal on our site.`);
  await expect(prompt).toContainText(`/_tuti/*  ->  ${portalUrl(slug)}/_tuti/*`);
  await owner.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await owner.getByRole("button", { name: "Copy prompt" }).click();
  await expect.poll(() => owner.evaluate(() => navigator.clipboard.readText())).toContain(`${siteUrl()}/portal/.well-known/tuti-site`);
  await checkpoint(owner, "settings-site-prompt", { fullPage: false });
  // The rules by hand, as the other tab.
  await owner.getByRole("tab", { name: "Rules" }).click();
  await expect(prompt).toHaveCount(0);
  await expect(owner.getByRole("listitem", { name: "Forward /portal/*" })).toContainText(`${portalUrl(slug)}/portal/*`);
  await expect(owner.getByText("Forward /portal itself too.", { exact: false })).toBeVisible();
  await owner.getByRole("button", { name: "Copy where /_tuti/* goes" }).click();
  await expect.poll(() => owner.evaluate(() => navigator.clipboard.readText())).toBe(`${portalUrl(slug)}/_tuti/*`);
  await owner.getByRole("tab", { name: "Prompt for your agent" }).click();
  // Not forwarded yet. While it checks, the button is off and keeps focus.
  release = await holdActions(owner);
  await owner.getByRole("button", { name: "Check setup" }).click();
  await expect(owner.getByRole("button", { name: "Checking…" })).toHaveAttribute("aria-disabled", "true");
  await expect(owner.getByRole("button", { name: "Checking…" })).toBeFocused();
  await release();
  await expect(owner.getByText("didn't answer with this portal's check", { exact: false })).toBeVisible();
  await checkpoint(owner, "settings-site-pending");
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.locator('[data-slot="pane-body"]').last().evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await checkpoint(owner, "settings-site-pending-phone");
  await owner.setViewportSize(desktop);

  // The team's site forwards /portal to the portal, path and all; the check says /_tuti (scripts and styles) is missing.
  await forwardToPortal("/portal", portalUrl(slug));
  await owner.getByRole("button", { name: "Check setup" }).click();
  await expect(owner.getByText(`Make sure your site forwards /_tuti/*`, { exact: false })).toBeVisible();
  await forwardToPortal("/_tuti", portalUrl(slug));
  await owner.getByRole("button", { name: "Check setup" }).click();
  await expect(owner.getByText(`Your portal is at ${siteUrl()}/portal`)).toBeVisible();
  await expect(owner.getByText("Verified", { exact: true })).toBeVisible();
  // Verified: the rules to keep, with no setup tabs.
  await expect(owner.getByText(`Your portal answers at ${siteUrl()}/portal.`)).toBeVisible();
  await expect(owner.getByRole("listitem", { name: "Forward /portal/*" })).toContainText(`${portalUrl(slug)}/portal/*`);
  await expect(owner.getByRole("tab", { name: "Prompt for your agent" })).toHaveCount(0);
  // The project switcher's View portal says the portal's address, path and all.
  await owner.reload();
  await owner.getByRole("button", { name: /Acme/ }).first().click();
  await expect(owner.getByRole("menuitem", { name: /^View portal/ })).toContainText(`${new URL(siteUrl()).host}/portal`);
  await owner.keyboard.press("Escape");

  // People read it on the site, and its links stay under the path.
  const visitor = await newPerson(browser, siteUrl());
  await expect(async () => {
    await visitor.goto("/portal");
    await expect(visitor).toHaveURL(`${siteUrl()}/portal/feedback/feature-requests`, { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await expect(visitor.getByRole("heading", { name: "Feature requests" })).toBeVisible();
  // Its scripts come through the site too (/_tuti), and they run: the tabs below are client navigations.
  await expect(visitor.locator('script[src^="/_tuti/_next/"]').first()).toBeAttached();
  await visitor.getByRole("navigation", { name: "Portal" }).getByRole("link", { name: "Roadmap" }).click();
  await expect(visitor).toHaveURL(`${siteUrl()}/portal/roadmap`);
  await expect(visitor.getByRole("heading", { name: "Roadmap" })).toBeVisible();
  await visitor.getByRole("navigation", { name: "Portal" }).getByRole("link", { name: "Help center" }).click();
  await expect(visitor).toHaveURL(`${siteUrl()}/portal/help`);
  await expect(visitor.getByRole("banner").getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/portal/sign-in?next=%2Fhelp");
  await checkpoint(visitor, "portal-on-site");

  // With the readers' theme switch off, the team's default doesn't replace a theme the site itself keeps (the portal shares
  // its storage there).
  const api = await apiFor(owner, slug);
  await api("/branding", { themeSwitch: false, colorScheme: "light" }, "PATCH");
  await visitor.evaluate(() => localStorage.setItem("theme", "dark"));
  await visitor.reload();
  await expect(visitor.locator("html")).toHaveClass(/\bdark\b/);
  expect(await visitor.evaluate(() => localStorage.getItem("theme"))).toBe("dark");
  await visitor.evaluate(() => localStorage.removeItem("theme"));

  // The team's own HTML (Branding → Custom code) runs on their site, and not when the same path is
  // opened on the portal's Tuti host (which answers it too: the site forwards there).
  await owner.goto(`/app/${slug}/settings/branding#custom-code`);
  await owner.getByLabel("Custom HTML").fill('<p id="team-html">From the team</p><script>document.body.dataset.teamScript = "ran"</script>');
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("Custom code saved")).toBeVisible();
  await visitor.goto("/portal/help");
  await expect(visitor.locator("#team-html")).toHaveText("From the team");
  await expect(visitor.locator("body")).toHaveAttribute("data-team-script", "ran");
  // The project's own widget (Customize → Widget): the launcher opens its panel under the path too, through the site (its
  // links keeping the path: the journey below).
  await expect(visitor.locator("script[data-on-portal]")).toHaveAttribute("data-on-portal", "/portal");
  // At an address of its own there, so no browser's copy of an older loader (which didn't read the path) runs it.
  await expect(visitor.locator("script[data-on-portal]")).toHaveAttribute("src", /\/widget\.js\?v=8$/);
  await visitor.getByRole("button", { name: "Feedback" }).click();
  await expect(visitor.locator('iframe[title="Feedback"]')).toHaveAttribute("src", `${siteUrl()}/portal/widget`);
  const panel = visitor.frameLocator('iframe[title="Feedback"]').getByRole("navigation", { name: "Widget" });
  await expect(panel.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/portal/widget");
  await panel.getByRole("link", { name: "Feedback" }).click();
  await expect(panel.getByRole("link", { name: "Feedback" })).toHaveAttribute("aria-current", "page");
  await checkpoint(visitor, "portal-on-site-widget");
  const direct = await newPerson(browser, portalUrl(slug));
  await direct.goto("/portal/help");
  await expect(direct.getByRole("heading", { name: "How can we help?" }).first()).toBeVisible();
  await expect(direct.locator("#team-html")).toHaveCount(0);
  await expect(direct.locator("body")).not.toHaveAttribute("data-team-script", "ran");
  // Customize → Widget says the same as for any portal beside its switch: nothing about a path.
  await owner.goto(`/app/${slug}/settings/widget`);
  // What it does is behind the row's ⓘ, not a line that's always there.
  await expect(owner.getByText(/The launcher on every page of your portal too/)).toHaveCount(0);
  await owner.locator('[data-slot="setting-row"]').filter({ hasText: "Show on your portal" }).getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText("The launcher on every page of your portal too, opening the same panel as on your site.")).toBeVisible();
  await owner.keyboard.press("Escape");
  await owner.goto(`/app/${slug}/settings/address`);

  // Signing up, posting and signing out there, all under the path (the panel closed: it's over the header's corner).
  await visitor.reload();
  await visitor.getByRole("banner").getByRole("link", { name: "Sign in" }).click();
  await expect(visitor).toHaveURL(`${siteUrl()}/portal/sign-in?next=%2Fhelp`);
  // The account is made on the app (a password is never typed on the team's site), and back under the path.
  await visitor.getByRole("link", { name: "Create an account" }).click();
  await expect(visitor).toHaveURL(`${siteUrl()}/portal/sign-up?next=%2Fhelp`);
  await visitor.getByRole("link", { name: "Use a password instead" }).click();
  await expect(visitor).toHaveURL(new RegExp(`^${APP_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/app/auth/sign-up\\?`));
  const email = `e2e-${randomUUID()}@example.com`;
  await fillSignUp(visitor, "Ada", email);
  await visitor.waitForURL((url) => url.pathname === "/app/auth/continue");
  await backToPortal(visitor);
  await expect(visitor).toHaveURL(`${siteUrl()}/portal/help`);
  await expect(visitor.getByRole("button", { name: "Account" })).toBeVisible();
  await visitor.goto("/portal/feedback/feature-requests");
  await visitor.getByRole("button", { name: "New post" }).click();
  await visitor.getByLabel("Title").fill("Dark mode on our site");
  // An image in it, uploaded through the path (the site forwards only <path>/*): its tRPC calls under it.
  const uploadCall = trpcRequest(visitor, "uploads.create");
  await visitor.locator('input[type="file"]').setInputFiles({ name: "dark.png", mimeType: "image/png", buffer: await visitor.screenshot({ clip: { x: 0, y: 0, width: 200, height: 120 } }) });
  expect((await uploadCall).url().startsWith(`${siteUrl()}/portal/api/trpc/`)).toBe(true);
  const inEditor = visitor.getByRole("textbox", { name: "Details" }).locator("img");
  await expect.poll(() => inEditor.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
  await visitor.getByRole("button", { name: "Submit post" }).click();
  await visitor.getByRole("link", { name: "Dark mode on our site" }).click();
  await visitor.waitForURL((url) => url.origin === siteUrl() && url.pathname.startsWith("/portal/feedback/feature-requests/"));
  await expect(visitor.getByRole("heading", { name: "Dark mode on our site" })).toBeVisible();
  await expect(visitor.getByRole("main").locator("img").filter({ hasNot: visitor.locator("[data-slot=avatar-image]") }).first()).toBeVisible();
  await checkpoint(visitor, "portal-on-site-signed-in");
  await visitor.getByRole("button", { name: "Account" }).click();
  await visitor.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(visitor.getByRole("banner").getByRole("link", { name: "Sign in" })).toBeVisible();
  expect(new URL(visitor.url()).pathname.startsWith("/portal")).toBe(true);
  // Back in with an emailed link, under the path too, to the page they were on.
  await visitor.goto("/portal/roadmap");
  await visitor.getByRole("banner").getByRole("link", { name: "Sign in" }).click();
  await expect(visitor).toHaveURL(`${siteUrl()}/portal/sign-in?next=%2Froadmap`);
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(visitor.getByText("Check your email")).toBeVisible();
  await visitor.goto(linkIn(await latestEmailTo(email), `${siteUrl()}/portal/sign-in/link?`));
  await visitor.getByRole("main").getByRole("button", { name: "Sign in" }).click();
  await expect(visitor).toHaveURL(`${siteUrl()}/portal/roadmap`);
  await expect(visitor.getByRole("button", { name: "Account" })).toBeVisible();
  // The rest of the site is the site's.
  await visitor.goto("/pricing");
  await expect(visitor.getByRole("heading", { name: "The site's own page" })).toBeVisible();

  // Its Tuti address sends people there.
  const elsewhere = await newPerson(browser, portalUrl(slug));
  await elsewhere.goto("/roadmap");
  await expect(elsewhere).toHaveURL(`${siteUrl()}/portal/roadmap`);

  // Removed, the portal is back at its Tuti address.
  await owner.getByRole("button", { name: "Remove sub-folder" }).click();
  await owner.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(owner.getByText(`${siteUrl()}/portal removed`)).toBeVisible();
  // Its Remove button went with it: focus is on the option still picked. And either can be picked again.
  await expect(owner.getByRole("radio", { name: /Sub-folder/ })).toBeFocused();
  await expect(owner.getByRole("radio", { name: /Custom domain/ })).toHaveAttribute("aria-disabled", "false");
  await expect(async () => {
    await elsewhere.goto("/roadmap");
    expect(elsewhere.url()).toBe(`${portalUrl(slug)}/roadmap`);
  }).toPass({ timeout: 20_000 });
});

test("the widget's panel under a path of the team's site keeps the path in its tabs, searches, links and live updates", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  // The Help center: two docs tabs, a collection with one in it (and one in the other tab), and articles (one close to a question for the AI, one
  // read today, so Home suggests it). Ideas for Feedback, an update for What's new that completes one, and Messages on.
  const api = await apiFor(owner, slug);
  const collection = await api("/collections", { name: "Getting started" });
  const question = `How do I add a colleague to Acme ${slug}?`;
  await similar(question, "Inviting your team\n\nOwners send invites from the Team page.", 0.8);
  const inviting = await api("/articles", { title: "Inviting your team", body: "Owners send invites from the Team page.", collection: collection.slug });
  await api(`/articles/${inviting.slug}/publish`, {});
  const exporting = await api("/articles", { title: "Exporting your data", body: "Download a CSV of every post." });
  await api(`/articles/${exporting.slug}/publish`, {});
  const advanced = await api("/collections", { name: "Advanced", parent: collection.slug });
  const roles = await api("/articles", { title: "Roles", body: "Who can do what.", collection: advanced.slug });
  await api(`/articles/${roles.slug}/publish`, {});
  await api("/tabs", { name: "Guides" });
  await api("/tabs", { name: "API" });
  const endpoints = await api("/collections", { name: "Endpoints", tab: "api" });
  const keys = await api("/articles", { title: "API keys", body: "Make one in Settings.", collection: endpoints.slug });
  await api(`/articles/${keys.slug}/publish`, {});
  // One that links to others: by the portal's Tuti address, and by its address on the site (once that's set up).
  const text = (words: string, href?: string) => ({ type: "text", text: words, ...(href && { marks: [{ type: "link", attrs: { href } }] }) });
  const content = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [text("Start with "), text("inviting people", `${portalUrl(slug)}/help/${inviting.slug}`), text(", then "), text("roles", `${siteUrl()}/support/help/${roles.slug}`)],
      },
    ],
  };
  const setup = await api("/articles", { title: "Team setup", content });
  await api(`/articles/${setup.slug}/publish`, {});
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  await db.query(
    `INSERT INTO article_view_day ("articleId", day, views) SELECT a.id, (now() AT TIME ZONE 'UTC')::date, 1 FROM article a JOIN project p ON p.id = a."projectId" WHERE p.slug = $1 AND a.slug = $2`,
    [slug, exporting.slug],
  );
  await db.end();
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  await api("/posts", { board: "feature-requests", title: "CSV export" });
  await api("/changelog", { title: "CSV export is here", posts: [2] });
  await api("/changelog/1/publish", {});
  await turnOnMessages(owner, slug);

  // The portal under /support on the team's site.
  await owner.goto(`/app/${slug}/customize/address`);
  await owner.getByRole("radio", { name: /Sub-folder/ }).click();
  await owner.getByRole("textbox", { name: "Your site" }).fill(siteUrl());
  await owner.getByRole("textbox", { name: "Path" }).fill("/support");
  await owner.getByRole("button", { name: "Set up sub-folder" }).click();
  await expect(owner.getByText("Waiting for your site")).toBeVisible();
  await forwardToPortal("/support", portalUrl(slug));
  await forwardToPortal("/_tuti", portalUrl(slug));
  await owner.getByRole("button", { name: "Check setup" }).click();
  await expect(owner.getByText("Verified", { exact: true })).toBeVisible();

  // The panel, opened there.
  const visitor = await newPerson(browser, siteUrl());
  const tabs = visitor.getByRole("navigation", { name: "Widget" });
  await expect(async () => {
    await visitor.goto("/support/widget");
    await expect(tabs).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });

  const at = (path: string) => `${siteUrl()}/support/widget${path}`;
  // The panel's page under the path, with these in its query (the Help center may add its docs tab).
  const under = (params: Record<string, string>) => (url: URL) =>
    url.origin === siteUrl() && url.pathname === "/support/widget" && Object.entries(params).every(([key, value]) => url.searchParams.get(key) === value);

  // Home's cards and suggested article.
  await expect(visitor.getByRole("link", { name: /^Send us a message/ })).toHaveAttribute("href", "/support/widget?tab=messages&new=1&from=home");
  await expect(visitor.getByRole("link", { name: /^Share feedback/ })).toHaveAttribute("href", "/support/widget?tab=feedback");
  await expect(visitor.getByRole("list", { name: "Suggested articles" }).getByRole("link", { name: "Exporting your data" })).toHaveAttribute(
    "href",
    `/support/widget?tab=docs&article=${exporting.slug}&from=home`,
  );

  // Home's latest update: See all opens Updates there; the update opens there, Back to Home.
  const latest = visitor.getByRole("region", { name: "Latest update" });
  await expect(latest.getByRole("link", { name: /^See all/ })).toHaveAttribute("href", "/support/widget?tab=whats-new");
  await latest.getByRole("link", { name: /CSV export is here/ }).click();
  await expect(visitor).toHaveURL(at("?tab=whats-new&entry=csv-export-is-here&from=home"));
  await expect(visitor.getByRole("link", { name: "CSV export", exact: true })).toHaveAttribute("href", "/support/feedback/feature-requests/csv-export-2");
  await visitor.getByRole("link", { name: "Home", exact: true }).click();
  await expect(visitor).toHaveURL(at(""));

  // Home's help card opens the Help center there, its search ready; Enter searches at its own address there. Once the
  // page's script runs (its Search button goes), the box searches in the page; nothing found, it offers all articles;
  // cleared, it's back to them, the field still open.
  await visitor.getByRole("link", { name: /^Search for help/ }).click();
  await expect(visitor).toHaveURL(at("?tab=docs&focus=search"));
  const docsSearch = visitor.getByRole("searchbox", { name: "Search the help center" });
  await expect(visitor.getByRole("search").filter({ has: docsSearch })).toHaveAttribute("action", "/support/widget");
  await expect(visitor.getByRole("search").filter({ has: docsSearch }).getByRole("button")).toHaveCount(0);
  await docsSearch.fill("export");
  await docsSearch.press("Enter");
  await expect(visitor).toHaveURL(at("?tab=docs&q=export"));
  await expect(visitor.getByRole("list", { name: "Search results" }).getByRole("link", { name: "Exporting your data" })).toHaveAttribute(
    "href",
    `/support/widget?tab=docs&q=export&article=${exporting.slug}`,
  );
  await docsSearch.fill("invite");
  await docsSearch.press("Enter");
  await expect(visitor).toHaveURL(at("?tab=docs&q=invite"));
  await docsSearch.fill("qwxyz");
  await docsSearch.press("Enter");
  await expect(visitor).toHaveURL(at("?tab=docs&q=qwxyz"));
  await expect(visitor.getByRole("link", { name: "All articles" })).toHaveAttribute("href", "/support/widget?tab=docs");
  await docsSearch.fill("");
  await expect(visitor).toHaveURL(at("?tab=docs&focus=search"));

  // The tabs, a collection, an article and the ways back. The header's Search, a link there until the page's script runs.
  await tabs.getByRole("link", { name: "Help" }).click();
  await expect(visitor).toHaveURL(at("?tab=docs"));
  await expect(visitor.getByRole("button", { name: "Search", exact: true })).toHaveAttribute("href", "/support/widget?tab=docs&focus=search");
  await expect(visitor.getByRole("navigation", { name: "Help center tabs" }).getByRole("link", { name: "API" })).toHaveAttribute("href", "/support/widget?tab=docs&docsTab=api");
  await expect(visitor.getByRole("region", { name: "More articles" }).getByRole("link", { name: "Exporting your data" })).toHaveAttribute(
    "href",
    `/support/widget?tab=docs&docsTab=guides&article=${exporting.slug}`,
  );
  await visitor.getByRole("link", { name: /^Getting started/ }).click();
  await expect(visitor).toHaveURL(under({ tab: "docs", collection: collection.slug }));
  await expect(visitor.getByRole("link", { name: /^Advanced/ })).toHaveAttribute("href", `/support/widget?tab=docs&docsTab=guides&collection=${advanced.slug}`);
  await visitor.getByRole("link", { name: "Inviting your team" }).click();
  await expect(visitor).toHaveURL(under({ tab: "docs", collection: collection.slug, article: inviting.slug }));
  await expect(visitor.getByRole("heading", { name: "Inviting your team" })).toBeVisible();
  await expect(visitor.getByRole("link", { name: "Open in new tab" })).toHaveAttribute("href", `/support/help/${inviting.slug}`);
  await checkpoint(visitor, "widget-under-path-article");
  await visitor.getByRole("link", { name: "Getting started" }).click();
  await expect(visitor).toHaveURL((url) => under({ tab: "docs", collection: collection.slug })(url) && !url.searchParams.has("article"));
  await visitor.getByRole("link", { name: "Help", exact: true }).click();
  await expect(visitor).toHaveURL((url) => under({ tab: "docs" })(url) && !url.searchParams.has("collection"));
  await tabs.getByRole("link", { name: "Feedback" }).click();
  await expect(visitor).toHaveURL(at("?tab=feedback"));
  // Signing in to vote opens the portal there, in a new tab; an idea opens in the panel there, its "Open in new tab" the
  // portal's post there.
  await expect(visitor.getByRole("link", { name: /^Sign in to vote/ })).toHaveAttribute("href", /^\/support\/sign-in\?next=%2Ffeedback%2Ffeature-requests%2F/);
  await expect(visitor.getByRole("link", { name: "Dark mode" })).toHaveAttribute("href", /^\/support\/widget\?tab=feedback&post=\d+$/);
  await visitor.getByRole("link", { name: "Dark mode" }).click();
  await expect(visitor).toHaveURL((url) => under({ tab: "feedback" })(url) && url.searchParams.has("post"));
  await expect(visitor.getByRole("heading", { name: "Dark mode", level: 1 })).toBeVisible();
  await expect(visitor.getByRole("link", { name: "Open in new tab" })).toHaveAttribute("href", /^\/support\/feedback\/feature-requests\/dark-mode-\d+$/);
  await visitor.getByRole("link", { name: "Back" }).click();
  await expect(visitor).toHaveURL(at("?tab=feedback"));
  await tabs.getByRole("link", { name: "Messages" }).click();
  await expect(visitor).toHaveURL(at("?tab=messages"));
  await expect(visitor.getByRole("region", { name: "Messages" }).getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/support/sign-in");
  await tabs.getByRole("link", { name: "Home" }).click();
  await expect(visitor).toHaveURL(at(""));

  // The docs' AI: its sources open in the panel there, and after asking a person, so does Messages.
  await tabs.getByRole("link", { name: "Help" }).click();
  await visitor.getByRole("button", { name: "Search", exact: true }).click();
  await visitor.getByRole("searchbox", { name: "Search the help center" }).fill(question);
  await visitor.getByRole("searchbox", { name: "Search the help center" }).press("Enter");
  await nextModelReply(JSON.stringify({ answer: "Owners send invites from the Team page.", sources: ["s1"] }), question);
  await visitor.getByRole("button", { name: `Ask AI: ${question}` }).click();
  const ai = visitor.getByRole("dialog", { name: "Assistant" }).getByRole("log", { name: "Conversation" });
  await expect(ai.getByText("Owners send invites from the Team page.")).toBeVisible();
  await expect(ai.getByRole("list", { name: "Sources" }).getByRole("link", { name: "Inviting your team" })).toHaveAttribute(
    "href",
    `/support/widget?tab=docs&article=${inviting.slug}`,
  );
  await ai.getByRole("button", { name: "Not helpful" }).click();
  await ai.getByRole("button", { name: "Ask a person" }).click();
  const askAPerson = ai.getByRole("form", { name: "Ask a person" });
  await askAPerson.getByLabel("Your email").fill(`e2e-ask-${slug}@example.com`);
  await nextModelReply("They want to add a colleague.", question);
  await askAPerson.getByRole("button", { name: "Send to the team" }).click();
  await expect(ai.getByRole("link", { name: "Open Messages" })).toHaveAttribute("href", "/support/widget?tab=messages");
  await checkpoint(visitor, "widget-under-path-ai");

  // Signed in there, Messages listens for changes through the site too.
  await visitor.goto("/support/continue?sign-up=1");
  await fillSignUp(visitor, "Ada", `e2e-${randomUUID()}@example.com`);
  await visitor.waitForURL((url) => url.pathname === "/app/auth/continue");
  await backToPortal(visitor);
  await expect(visitor.getByRole("button", { name: "Account" })).toBeVisible();
  const live = visitor.waitForRequest((request) => request.url().includes("/api/widget/live"));
  await visitor.goto("/support/widget?tab=messages");
  expect(new URL((await live).url()).pathname).toBe("/support/api/widget/live");
  await checkpoint(visitor, "widget-under-path-messages");

  // Their idea's news on Home opens it on the portal there. Home shows the portal's reader once the page around the
  // panel says it signs nobody in, as the portal's own launcher does: here, a page of the site framing the panel.
  await visitor.goto("/support/feedback/feature-requests/dark-mode-1");
  // Saved through the site's own path: <base>/api/trpc, which the site forwards with the rest.
  const voted = visitor.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/support/api/trpc/votes.set");
  await visitor.getByRole("button", { name: /^Upvote/ }).click();
  expect((await voted).ok()).toBe(true);
  await api("/posts/1", { status: "planned" }, "PATCH");
  await visitor.route(`${siteUrl()}/our-app`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<iframe title="Panel" src="/support/widget" style="width:400px;height:700px"></iframe>
        <script>addEventListener("message", (event) => event.data?.type === "tuti:ready" && event.source.postMessage({ type: "tuti:identify", token: null }, "*"));</script>`,
    }),
  );
  await visitor.goto("/our-app");
  const panel = visitor.frameLocator('iframe[title="Panel"]');
  await expect(panel.getByText("Hi Ada")).toBeVisible();
  await expect(panel.getByRole("region", { name: "Your ideas" }).getByRole("link", { name: /Dark mode/ })).toHaveAttribute(
    "href",
    "/support/widget?tab=feedback&post=1&from=home",
  );

  // An article's links to others, at either address, stay under the path: on its page, and in the panel.
  const linkReader = await newPerson(browser, siteUrl());
  await linkReader.goto(`/support/help/${setup.slug}`);
  const page = linkReader.getByRole("article");
  for (const [name, article] of [["inviting people", inviting.slug], ["roles", roles.slug]]) {
    await expect(page.getByRole("link", { name, exact: true })).toHaveAttribute("href", `/support/help/${article}`);
    await expect(page.getByRole("link", { name, exact: true })).not.toHaveAttribute("target", /.*/);
  }
  await linkReader.goto(`/support/widget?tab=docs&article=${setup.slug}`);
  await expect(linkReader.getByRole("article").getByRole("link", { name: "roles", exact: true })).toHaveAttribute("href", `/support/widget?tab=docs&article=${roles.slug}`);

  // Private, the panel asks people to sign in there.
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("combobox", { name: "Who can see your portal" }).click();
  await owner.getByRole("option", { name: "Private" }).click();
  await expect(owner.getByText("Portal is now private")).toBeVisible();
  const stranger = await newPerson(browser, siteUrl());
  await stranger.goto("/support/widget");
  await expect(stranger.getByText("Sign in to see this.", { exact: false })).toBeVisible();
  await expect(stranger.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/support/sign-in");
});
