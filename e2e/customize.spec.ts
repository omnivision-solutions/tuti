import { randomUUID } from "node:crypto";

import { expect, type Locator, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL, portalUrl } from "./env";
import { apiFor, createProject, holdActions, newPerson, png, signUp, trpcRequest } from "./helpers";
import { latestEmailTo, linkIn } from "./mail";

test("the team sets what readers can do with an article and the help center's home, seeing each change before saving it", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/articles", { title: "Inviting your team", body: "Owners and admins send invites from the Team page." });
  await api("/articles/inviting-your-team/publish", {});
  // Changed since it was published, so its page says when.
  await api("/articles/inviting-your-team", { body: "Owners and admins send invites from the Team page. Invites last a week." }, "PATCH");
  await api("/articles/inviting-your-team/publish-changes", {});
  for (const title of ["Billing", "Exporting"]) {
    const article = await api("/articles", { title, body: `${title}.` });
    await api(`/articles/${article.slug}/publish`, {});
  }

  // How the portal looks is Settings' Portal & widget group, most pages beside a preview; Customize's old address lands on its first.
  await owner.goto(`/app/${slug}/customize`);
  await owner.waitForURL(`**/app/${slug}/settings/branding`);
  const rail = owner.getByRole("navigation", { name: "Settings" });
  await expect(rail.getByRole("group", { name: "Portal & widget", exact: true }).getByRole("link")).toHaveText(["Branding", "Navigation", "Widget", "Address", "Access & sign-in"]);
  await expect(rail.getByRole("link", { name: "Branding" })).toHaveAttribute("aria-current", "page");
  await expect(owner.getByRole("region", { name: "Branding" }).getByRole("heading", { name: "Branding", level: 1 })).toBeVisible();
  // Each of Customize's old addresses lands on its page (SEO's on its card in Branding).
  for (const [from, to] of [["seo", "branding#search-sharing"], ["home-page", "navigation"], ["widget", "widget"]]) {
    await owner.goto(`/app/${slug}/customize/${from}`);
    await owner.waitForURL((url) => `${url.pathname}${url.hash}` === `/app/${slug}/settings/${to}`);
  }
  await owner.goto(`/app/${slug}/settings/branding`);
  // The sidebar has no Customize of its own any more.
  await expect(owner.locator('[data-slot="sidebar"]').getByRole("link", { name: "Customize" })).toHaveCount(0);
  // The preview as a phone in dark mode stays so on the next page.
  const size = owner.getByRole("group", { name: "Preview size" });
  const mode = owner.getByRole("group", { name: "Preview mode" });
  await size.getByRole("button", { name: "Phone" }).click();
  await mode.getByRole("button", { name: "Dark mode" }).click();
  // Settings → Help center: its status, then its Home, Article page and Old addresses, beside a preview of the help center.
  await expect(rail.getByRole("group", { name: "Help center", exact: true }).getByRole("link")).toHaveText(["Help center"]);
  await rail.getByRole("link", { name: "Help center" }).click();
  await expect(owner.getByRole("heading", { name: "Help center", level: 1 })).toBeVisible();
  await expect(owner.getByRole("region", { name: "Help center status" })).toHaveText(/^Help center is on/);
  const actions = owner.locator("[data-slot=portal-settings]");
  await expect(actions.getByRole("heading", { level: 2 })).toHaveText(["Home", "Article page", /^Old addresses/]);
  await expect(size.getByRole("button", { name: "Phone" })).toHaveAttribute("aria-pressed", "true");
  await expect(mode.getByRole("button", { name: "Dark mode" })).toHaveAttribute("aria-pressed", "true");
  // And so does the preview itself: laid out at a phone's width, dark.
  const preview = owner.frameLocator('iframe[title="Portal preview"]');
  await expect(owner.locator('iframe[title="Portal preview"]')).toHaveCSS("width", "390px");
  await expect(preview.locator("html")).toHaveClass(/\bdark\b/);
  await size.getByRole("button", { name: "Desktop" }).click();
  await mode.getByRole("button", { name: "Light mode" }).click();
  // The preview opens on the help center's home; in the Article page card it shows one of its articles.
  await expect(preview.getByRole("heading", { name: "How can we help?", level: 1 })).toBeVisible();
  const menu = owner.getByRole("switch", { name: "Page actions menu", exact: true });
  await menu.focus();
  await expect(preview.getByRole("heading", { name: "Inviting your team" })).toBeVisible();
  await expect(preview.getByRole("button", { name: "Copy page" })).toBeVisible();
  await expect(preview.getByText(/^Updated /)).toBeVisible();
  // A card of switches, a short line at most: the preview shows what each does.
  const articleCard = owner.locator("#article-page");
  const inMenu = owner.getByRole("group", { name: "In the page actions menu" });
  await expect(articleCard.getByRole("switch")).toHaveCount(5);
  await expect(inMenu.getByRole("switch")).toHaveCount(3);
  await expect(articleCard.getByText("When you last published changes.")).toBeVisible();
  // Read with its switch.
  await expect(owner.getByRole("switch", { name: "Last updated date", exact: true })).toHaveAccessibleDescription("When you last published changes.");
  // What it waits for is behind its ⓘ.
  await articleCard.getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText("None shows until you publish changes to it.")).toBeVisible();
  await owner.keyboard.press("Escape");
  await checkpoint(owner, "customize-content-actions");
  // On a phone nothing runs off the side: each switch stays beside its name, and the menu's own are indented under it.
  const box = async (locator: Locator) => (await locator.boundingBox())!;
  const viewport = owner.viewportSize()!;
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(await actions.evaluate((column) => column.scrollWidth - column.clientWidth)).toBeLessThanOrEqual(0);
  const [actionsCard, menuLabel, menuSwitch, copyLabel, copySwitch] = await Promise.all(
    [articleCard.locator("> div").last(), actions.getByText("Page actions menu", { exact: true }), menu, actions.getByText("Copy as Markdown", { exact: true }), owner.getByRole("switch", { name: "Copy as Markdown" })].map(box),
  );
  expect(copyLabel.x).toBeGreaterThan(menuLabel.x);
  for (const [label, toggle] of [[menuLabel, menuSwitch], [copyLabel, copySwitch]]) {
    expect(toggle.x).toBeGreaterThan(label.x + label.width);
    expect(toggle.y).toBeLessThan(label.y + label.height);
    expect(toggle.x + toggle.width).toBeLessThanOrEqual(actionsCard.x + actionsCard.width);
  }
  await checkpoint(owner, "customize-content-actions-phone");
  await owner.setViewportSize(viewport);
  // Each switch shows in the preview at once.
  await owner.getByRole("switch", { name: "Copy as Markdown" }).uncheck();
  await expect(preview.getByRole("button", { name: "Copy page" })).toHaveCount(0);
  await expect(preview.getByRole("button", { name: "Page actions" })).toBeVisible();
  await owner.getByRole("switch", { name: "Last updated date", exact: true }).uncheck();
  await expect(preview.getByText(/^Updated /)).toHaveCount(0);
  // Saved through tRPC (branding.update), not a server action.
  const actionsSaved = trpcRequest(owner, "branding.update");
  await owner.getByRole("button", { name: "Save changes" }).click();
  await actionsSaved;
  await expect(owner.getByText("Article page saved")).toBeVisible();

  // Readers get the same.
  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.goto("/help/inviting-your-team");
  await expect(visitor.getByRole("heading", { name: "Inviting your team" })).toBeVisible();
  await expect(visitor.getByRole("button", { name: "Page actions" })).toBeVisible();
  await expect(visitor.getByRole("button", { name: "Copy page" })).toHaveCount(0);
  await expect(visitor.getByText(/^Updated /)).toHaveCount(0);
  // With the menu off, there's none.
  await menu.uncheck();
  await expect(preview.getByRole("button", { name: "Page actions" })).toHaveCount(0);
  await owner.getByRole("button", { name: "Save changes" }).click();
  // Saved once nothing's left to save (the last save's toast may still be up).
  await expect(owner.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await visitor.reload();
  await expect(visitor.getByRole("heading", { name: "Inviting your team" })).toBeVisible();
  await expect(visitor.getByRole("button", { name: "Page actions" })).toHaveCount(0);

  // Help center's Home: the heading at its top, and Popular articles (three read, but saved off: shown once switched on, before saving).
  for (const article of ["inviting-your-team", "billing", "exporting"]) {
    const counted = visitor.waitForResponse((response) => response.url().includes("/api/trpc/readerDocs.view"));
    await visitor.goto(`/help/${article}`);
    await counted;
  }
  await api("/branding", { docsHome: { popular: false } }, "PATCH");
  await owner.reload();
  await expect(preview.getByRole("heading", { name: "How can we help?", level: 1 })).toBeVisible();
  await expect(preview.getByRole("region", { name: "Popular articles" })).toHaveCount(0);
  // The article in the preview again, then back on the home once focus is in the Home card.
  await menu.focus();
  await expect(preview.getByRole("heading", { name: "Inviting your team" })).toBeVisible();
  // Left for the home by a link in the preview, the article opens again once focus is back in its card.
  await preview.getByRole("navigation", { name: "Portal" }).getByRole("link", { name: "Documentation" }).click();
  await expect(preview.getByRole("heading", { name: "How can we help?", level: 1 })).toBeVisible();
  await menu.focus();
  await expect(preview.getByRole("heading", { name: "Inviting your team" })).toBeVisible();
  // A press in the card opens it too, where nothing takes focus (Safari doesn't focus a switch that's clicked).
  await owner.getByLabel("Title", { exact: true }).focus();
  await expect(preview.getByRole("heading", { name: "How can we help?", level: 1 })).toBeVisible();
  await owner.locator("#article-page").getByRole("heading", { name: "Article page" }).click();
  await expect(preview.getByRole("heading", { name: "Inviting your team" })).toBeVisible();
  await owner.getByLabel("Title", { exact: true }).focus();
  await expect(preview.getByRole("heading", { name: "How can we help?", level: 1 })).toBeVisible();
  // A card of rows, a short line at most: the placeholders say what an empty field shows.
  const settings = owner.locator("#home");
  const popular = owner.getByRole("switch", { name: "Popular articles", exact: true });
  await expect(settings.getByText(/Empty for/)).toHaveCount(0);
  await expect(owner.getByLabel("Title", { exact: true })).toHaveAttribute("placeholder", "How can we help?");
  await expect(settings.getByText("Each tab's most-read articles.")).toBeVisible();
  await expect(popular).toHaveAccessibleDescription("Each tab's most-read articles.");
  await settings.getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText("Of the last 30 days, above its collections, once three or more have been read.")).toBeVisible();
  await owner.keyboard.press("Escape");
  await popular.check();
  await expect(preview.getByRole("region", { name: "Popular articles" }).getByRole("link")).toHaveCount(3);
  await popular.uncheck();
  await owner.getByLabel("Title", { exact: true }).fill("  Acme help  ");
  await owner.getByLabel("Subtitle").fill("Answers to everything about Acme.");
  await expect(preview.getByRole("heading", { name: "Acme help", level: 1 })).toBeVisible();
  await expect(preview.getByText("Answers to everything about Acme.")).toBeVisible();
  await checkpoint(owner, "customize-docs-home");
  // Saved through tRPC (branding.update), not a server action.
  const saved = trpcRequest(owner, "branding.update");
  await owner.getByRole("button", { name: "Save changes" }).click();
  await saved;
  await expect(owner.getByText("Help center home saved")).toBeVisible();
  // Saved as trimmed, and the form shows what's saved: nothing left to save.
  await expect(owner.getByLabel("Title", { exact: true })).toHaveValue("Acme help");
  await expect(owner.getByRole("button", { name: "Save changes" })).toBeDisabled();
  // On a phone nothing runs off the side: a field fills the card under its label, and the switch stays beside its own.
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(await actions.evaluate((column) => column.scrollWidth - column.clientWidth)).toBeLessThanOrEqual(0);
  const [card, titleLabel, title, popularLabel, toggle] = await Promise.all(
    [settings.locator("> div").last(), settings.getByText("Title", { exact: true }), owner.getByLabel("Title", { exact: true }), settings.getByText("Popular articles", { exact: true }), popular].map(box),
  );
  expect(title.y).toBeGreaterThanOrEqual(titleLabel.y + titleLabel.height);
  expect(title.width).toBeGreaterThan(card.width - 48);
  expect(toggle.x).toBeGreaterThan(popularLabel.x + popularLabel.width);
  expect(toggle.y).toBeLessThan(popularLabel.y + popularLabel.height);
  expect(toggle.x + toggle.width).toBeLessThanOrEqual(card.x + card.width);
  await checkpoint(owner, "customize-docs-home-phone");
  await owner.setViewportSize(viewport);
  // Settings search's way to a card on this page (no new page, no hashchange): its page in the preview too.
  await owner.getByLabel("Title", { exact: true }).focus();
  await expect(preview.getByRole("heading", { name: "Acme help", level: 1 })).toBeVisible();
  await owner.getByRole("searchbox", { name: "Search settings" }).fill("copy as markdown");
  await rail.getByRole("link", { name: "Copy as Markdown" }).click();
  await owner.waitForURL((url) => url.hash === "#article-page");
  await expect(preview.getByRole("heading", { name: "Inviting your team" })).toBeVisible();
  await visitor.goto("/help");
  await expect(visitor.getByRole("heading", { name: "Acme help", level: 1 })).toBeVisible();

  // Docs home's and Article page's old addresses (Settings' and Customize's) open their cards.
  for (const [from, card] of [["settings/docs-home", "home"], ["settings/content-actions", "article-page"], ["customize/docs-home", "home"], ["customize/content-actions", "article-page"]]) {
    await owner.goto(`/app/${slug}/${from}`);
    await owner.waitForURL((url) => `${url.pathname}${url.hash}` === `/app/${slug}/settings/help-center#${card}`);
    // Opened at Article page, the preview shows an article; at Home, the home.
    await expect(preview.getByRole("heading", { name: card === "home" ? "Acme help" : "Inviting your team" })).toBeVisible();
  }
});

test("the team sets the portal's search listing, seeing it as a search result and a shared link", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  await owner.setViewportSize({ width: 1440, height: 900 });
  // SEO's old address opens Branding on its card, Search & sharing.
  await owner.goto(`/app/${slug}/settings/seo`);
  await owner.waitForURL(`**/app/${slug}/settings/branding#search-sharing`);
  const result = owner.getByRole("figure", { name: "Search result preview" });
  const shared = owner.getByRole("figure", { name: "Shared link preview" });
  const settings = owner.locator('[data-slot="portal-settings"]');
  const searchCard = settings.locator("#search-sharing");
  await expect(searchCard.getByRole("heading", { name: "Search & sharing" })).toBeInViewport();
  await expect(result).toContainText("Acme");
  // One card of rows, the previews under it; no line on what files the image takes.
  await expect(searchCard.locator('[data-slot="setting-row"]')).toHaveCount(2);
  await expect(searchCard.getByText(/PNG|drop an image|works best/)).toHaveCount(0);
  // Without a page title the project's name is the title, so it's the field's placeholder.
  await expect(owner.getByLabel("Page title")).toHaveAttribute("placeholder", "Acme");
  await expect(owner.getByText("0/160")).toBeVisible();
  await owner.getByLabel("Page title").fill("Acme Help Center");
  await owner.getByLabel("Meta description").fill("Answers about Acme, from the team that makes it.");
  await expect(result).toContainText("Acme Help Center");
  await expect(shared).toContainText("Answers about Acme, from the team that makes it.");
  await expect(owner.getByText("48/160")).toBeVisible();
  // The share image is a row: its size under the label, then its thumbnail and "Upload", named for the image.
  const image = owner.getByLabel("Share image", { exact: true });
  await expect(owner.getByRole("button", { name: "Upload share image" })).toHaveAccessibleDescription("1200×630");
  await expect(shared).toContainText("No share image");
  await image.setInputFiles({ name: "share.png", mimeType: "image/png", buffer: png(1200, 630) });
  await expect(settings.getByRole("img", { name: "Share image preview" })).toBeVisible();
  await expect(shared.locator("img")).toBeVisible();
  // It can be taken away again (focus goes to "Upload", not out of the row), and put back.
  await owner.getByRole("button", { name: "Remove share image" }).click();
  await expect(settings.getByRole("img", { name: "Share image preview" })).toHaveCount(0);
  await expect(owner.getByRole("button", { name: "Upload share image" })).toBeFocused();
  await expect(shared).toContainText("No share image");
  await image.setInputFiles({ name: "share.png", mimeType: "image/png", buffer: png(1200, 630) });
  await expect(settings.getByRole("img", { name: "Share image preview" })).toBeVisible();
  await expect(shared.locator("img")).toBeVisible();
  await checkpoint(owner, "customize-seo");

  // On a phone nothing runs off the side, and the image's buttons stay on its label's line.
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(settings.getByRole("img", { name: "Share image preview" })).toBeVisible();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(await settings.evaluate((pane) => pane.scrollWidth - pane.clientWidth)).toBeLessThanOrEqual(0);
  const label = (await settings.getByText("Share image", { exact: true }).boundingBox())!;
  for (const name of ["Upload share image", "Remove share image"]) {
    const button = (await owner.getByRole("button", { name }).boundingBox())!;
    expect(button.x, name).toBeGreaterThan(label.x + label.width);
    expect(button.y, name).toBeLessThan(label.y + label.height);
    expect(button.x + button.width, name).toBeLessThanOrEqual(390);
  }
  // The title's field is under its label, at the card's width.
  const title = (await owner.getByLabel("Page title").boundingBox())!;
  expect(title.y).toBeGreaterThanOrEqual((await settings.getByText("Page title", { exact: true }).boundingBox())!.y + 16);
  expect(title.width).toBeGreaterThan(300);
  await checkpoint(owner, "customize-seo-phone");
  await owner.setViewportSize({ width: 1440, height: 900 });

  // Saved through tRPC (branding.update), not a server action.
  const saved = trpcRequest(owner, "branding.update");
  await owner.getByRole("button", { name: "Save changes" }).click();
  await saved;
  await expect(owner.getByText("Search & sharing saved")).toBeVisible();
  // Saved with the rest: still there when the page is opened again.
  await owner.reload();
  await expect(settings.getByRole("img", { name: "Share image preview" })).toBeVisible();
  await expect(owner.getByLabel("Page title")).toHaveValue("Acme Help Center");

  // Its title follows each page's; pages without a description of their own (signing in) have the portal's.
  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.goto("/roadmap");
  await expect(visitor).toHaveTitle("Roadmap · Acme Help Center");
  // A team's portal brings its default colour scheme (here, its readers' devices').
  expect(await visitor.content()).toContain("tuti-theme-default");
  await expect(visitor.locator('meta[property="og:site_name"]')).toHaveAttribute("content", "Acme Help Center");
  // A shared link shows a card made for the page, on the portal's address: a large one on X too.
  await expect(visitor.locator('link[rel="canonical"]')).toHaveAttribute("href", `${portalUrl(slug)}/roadmap`);
  await expect(visitor.locator('meta[property="og:image"]')).toHaveAttribute("content", `${portalUrl(slug)}/og/roadmap`);
  await expect(visitor.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary_large_image");
  await expect(visitor.locator('meta[name="twitter:image"]')).toHaveAttribute("content", `${portalUrl(slug)}/og/roadmap`);
  const card = await visitor.request.get(`${portalUrl(slug)}/og/roadmap`);
  expect(card.status()).toBe(200);
  expect(card.headers()["content-type"]).toBe("image/png");
  // The page the portal opens on is the portal in search results: the team's description.
  await visitor.goto("/");
  await expect(visitor.locator('meta[name="description"]')).toHaveAttribute("content", "Answers about Acme, from the team that makes it.");
  await visitor.goto("/sign-in");
  await expect(visitor).toHaveTitle("Sign in · Acme Help Center");
  await expect(visitor.locator('meta[name="description"]')).toHaveAttribute("content", "Answers about Acme, from the team that makes it.");
  await expect(visitor.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow");
});

test("the team sends its old help center's addresses to the new docs", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  // Redirects left Address for Help center's Old addresses; Customize's old address lands there.
  await owner.goto(`/app/${slug}/settings/address`);
  await expect(owner.getByRole("heading", { name: "Address", level: 1 })).toBeVisible();
  await expect(owner.getByRole("heading", { name: /^(Redirects|Old addresses)/ })).toHaveCount(0);
  await owner.goto(`/app/${slug}/customize/redirects`);
  await owner.waitForURL((url) => `${url.pathname}${url.hash}` === `/app/${slug}/settings/help-center#redirects`);
  await expect(owner.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Help center" })).toHaveAttribute("aria-current", "page");
  await expect(owner.getByText("No redirects yet. Send your old help center's addresses to the new ones, so links and search results keep working.")).toBeVisible();
  // Old address, new address, Add; what each takes is behind the card's ⓘ.
  const oldAddress = owner.getByLabel("Old address");
  const newAddress = owner.getByLabel("New address");
  await owner.getByRole("button", { name: "More about redirects" }).click();
  await expect(
    owner.getByText("The old address is a path on your portal, or a whole address of your old site: its path is taken. The new one is a path of your portal, or a full https:// address."),
  ).toBeVisible();
  await owner.keyboard.press("Escape");
  // In the column beside the preview, old → new on one line, each about half the card, and Add on its own line under
  // them: the placeholders and the arrow name the fields; their labels are for screen readers there.
  await expect(owner.getByText("Old address", { exact: true })).toHaveCSS("position", "absolute");
  const [oldField, newField, addButton] = await Promise.all([oldAddress, newAddress, owner.getByRole("button", { name: "Add redirect" })].map(async (field) => (await field.boundingBox())!));
  expect(newField.y).toBe(oldField.y);
  expect(Math.min(oldField.width, newField.width)).toBeGreaterThanOrEqual(128);
  expect(addButton.y).toBeGreaterThanOrEqual(oldField.y + oldField.height);
  // Where that column is narrower (a smaller laptop's), one under another, each under its label.
  await owner.setViewportSize({ width: 1100, height: 720 });
  await expect(owner.getByText("Old address", { exact: true })).toHaveCSS("position", "static");
  await expect(owner.getByText("New address", { exact: true })).toBeVisible();
  expect((await newAddress.boundingBox())!.y).toBeGreaterThan((await oldAddress.boundingBox())!.y);
  await owner.setViewportSize({ width: 1280, height: 720 });
  await expect(owner.getByText("Old address", { exact: true })).toHaveCSS("position", "absolute");
  await expect(owner.getByRole("button", { name: "Add redirect" })).toHaveText("Add");
  // Pasted from the old site: its path is what's matched.
  await owner.getByLabel("Old address").fill("https://help.acme.example/hc/en-us/articles/123-Billing");
  await owner.getByLabel("New address").fill("/roadmap");
  // Saved through tRPC (redirects.create), not a server action.
  const added = trpcRequest(owner, "redirects.create");
  await owner.getByRole("button", { name: "Add redirect" }).click();
  await added;
  await expect(owner.getByText("Redirect added")).toBeVisible();
  const list = owner.getByRole("list", { name: "Redirects" });
  await expect(list).toContainText("/hc/en-us/articles/123-billing");
  await expect(owner.getByLabel("Old address")).toHaveValue("");
  // How many of how many, beside the card's title.
  await expect(owner.getByRole("heading", { level: 2, name: "Old addresses 1 of" })).toBeVisible();
  // The portal's own addresses stay its own.
  await owner.getByLabel("Old address").fill("/sign-in");
  await owner.getByLabel("New address").fill("/help");
  await owner.getByRole("button", { name: "Add redirect" }).click();
  await expect(owner.getByText("/sign-in is one of the portal's own addresses")).toBeVisible();
  await checkpoint(owner, "customize-redirects");
  // On a phone the fields go one under another; nothing runs off the side.
  const redirectsDesktop = owner.viewportSize()!;
  await owner.setViewportSize({ width: 390, height: 844 });
  // Each under its label, shown here: typed in, a field still says which it is.
  const oldLabel = (await owner.getByText("Old address", { exact: true }).boundingBox())!;
  const oldBox = (await oldAddress.boundingBox())!;
  expect(oldBox.y).toBeGreaterThanOrEqual(oldLabel.y + oldLabel.height);
  await expect(owner.getByText("New address", { exact: true })).toHaveCSS("position", "static");
  expect((await newAddress.boundingBox())!.y).toBeGreaterThanOrEqual(oldBox.y + oldBox.height);
  expect(await owner.locator("[data-slot=portal-settings]").evaluate((column) => column.scrollWidth - column.clientWidth)).toBeLessThanOrEqual(0);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await checkpoint(owner, "customize-redirects-phone");
  await owner.setViewportSize(redirectsDesktop);

  // Someone following an old link lands on the new page.
  const visitor = await newPerson(browser, portalUrl(slug));
  // Within a few seconds: the proxy keeps a portal's redirects briefly (server/portal-redirects.ts).
  await expect(async () => {
    await visitor.goto("/hc/en-us/articles/123-billing");
    await expect(visitor).toHaveURL(`${portalUrl(slug)}/roadmap`, { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await expect(visitor.getByRole("heading", { name: "Roadmap" })).toBeVisible();

  // Deleted, the old address is nothing again.
  // Deleting, under the row's ⋯ menu, asks first: Cancel keeps it.
  await owner.getByRole("button", { name: "Actions for the redirect from /hc/en-us/articles/123-billing" }).click();
  await owner.getByRole("menuitem", { name: "Delete" }).click();
  const confirm = owner.getByRole("alertdialog", { name: "Delete this redirect?" });
  await expect(confirm).toContainText("Visitors to /hc/en-us/articles/123-billing will no longer be sent to /roadmap.");
  await checkpoint(owner, "customize-redirect-delete", { fullPage: false });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  await expect(list).toContainText("/hc/en-us/articles/123-billing");
  await owner.getByRole("button", { name: "Actions for the redirect from /hc/en-us/articles/123-billing" }).click();
  await owner.getByRole("menuitem", { name: "Delete" }).click();
  // While the delete runs the question stays: nothing closes it as if it were cancelled.
  const release = await holdActions(owner);
  await confirm.getByRole("button", { name: "Delete redirect" }).click();
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeDisabled();
  // The button keeps focus (disabled, still focusable), and Escape doesn't start closing the question.
  await expect(confirm.getByRole("button", { name: "Delete redirect" })).toHaveAttribute("aria-disabled", "true");
  await expect(confirm.getByRole("button", { name: "Delete redirect" })).toBeFocused();
  await owner.keyboard.press("Escape");
  await expect(confirm).toHaveAttribute("data-open");
  await expect(confirm).not.toHaveAttribute("data-closed");
  await release();
  await expect(owner.getByText("Redirect deleted")).toBeVisible();
  await expect(list).toBeHidden();
  // Its row, and the menu that had focus, is gone: focus is on the form's first field.
  await expect(oldAddress).toBeFocused();
  await expect(async () => {
    expect((await visitor.request.get("/hc/en-us/articles/123-billing", { maxRedirects: 0 })).status()).toBe(404);
  }).toPass({ timeout: 20_000 });

  // An old help center's address the help center has now (its home, /help): kept, and marked, since the page shows there.
  await oldAddress.fill("/help");
  await newAddress.fill("/feedback");
  await owner.getByRole("button", { name: "Add redirect" }).click();
  await expect(list.getByRole("listitem")).toHaveText([/^\/help.*\/feedback.*Hidden by a help center page$/]);
  await checkpoint(owner, "customize-redirect-hidden", { fullPage: false });
  expect((await visitor.request.get("/help", { maxRedirects: 0 })).status()).toBe(200);

  // The sidebar starts collapsed and keeps the user's choice through Branding, Docs, Settings and resizing.
  await owner.goto(`/app/${slug}/settings/branding`);
  const sidebar = owner.locator('[data-slot="sidebar"][data-state]');
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await owner.locator('[data-slot="sidebar-rail"]').click();
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await sidebar.getByRole("link", { name: "Help center", exact: true }).click();
  await owner.waitForURL(`**/app/${slug}/help-center`);
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await owner.setViewportSize({ width: 1100, height: 720 });
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await owner.setViewportSize({ width: 1280, height: 720 });
  await sidebar.getByRole("link", { name: "Settings", exact: true }).click();
  // Settings opens on General.
  await owner.waitForURL(`**/app/${slug}/settings/general`);
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  // Its panes sit on the shell's canvas beside the sidebar: the menu's pane from the sidebar's edge, the page's 8px in from the window's.
  await expect.poll(() => owner.evaluate(() => {
    // Measure in one frame while the sidebar finishes opening.
    const inset = document.querySelector('[data-slot="sidebar-inset"]')!.getBoundingClientRect();
    const panes = document.querySelector('[data-slot="pane-layout"]')!.getBoundingClientRect();
    return [Math.round(panes.x - inset.x), Math.round(panes.right - inset.right)];
  })).toEqual([0, -8]);
  // Settings' menu is a section pane beside the page's, Project, a group for each product, then Tuti AI and Connections.
  const menu = owner.getByRole("navigation", { name: "Settings" });
  await expect(menu).toBeVisible();
  for (const group of ["Project", "Portal & widget", "Inbox", "Feedback", "Changelog", "Help center", "Tuti AI", "Connections"]) {
    await expect(menu.getByRole("group", { name: group, exact: true })).toBeVisible();
  }
  await expect(menu.getByRole("group", { name: "Project", exact: true }).getByRole("link")).toHaveText(["General", "Team", "Billing", "Languages", "User data"]);
  await checkpoint(owner, "settings-panes", { fullPage: false });
  // And through a Portal page.
  await menu.getByRole("link", { name: "Branding" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/branding`);
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await menu.getByRole("group", { name: "Project", exact: true }).getByRole("link", { name: "General" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/general`);
  // User data is in the menu before any user has a property, and says where they come from.
  await menu.getByRole("link", { name: "User data" }).click();
  await expect(owner.locator("#properties")).toContainText("None yet.");
  // The page's own header is its title, without a separate bar.
  await owner.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Team", exact: true }).click();
  await owner.waitForURL(`**/app/${slug}/settings/team`);
  await owner.setViewportSize({ width: 1280, height: 500 });
  const heading = owner.getByRole("region", { name: "Team", exact: true }).getByRole("heading", { name: "Team", level: 1, exact: true });
  await expect(heading).toBeInViewport();
  await expect(owner.locator("main > header")).toBeHidden();
  // On a phone the page's pane alone, its header's button opening the menu.
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(heading).toBeVisible();
  await expect(menu).toBeHidden();
  await owner.getByRole("button", { name: "Open the menu" }).click();
  await expect(owner.getByRole("dialog", { name: "Settings" }).getByRole("link", { name: "Team", exact: true })).toHaveAttribute("aria-current", "page");
});

test("the team's own CSS shows in the preview as it's typed, and on the portal once saved", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  // Custom code is a card on Branding: its old address opens it there.
  await owner.goto(`/app/${slug}/settings/custom-code`);
  await owner.waitForURL(`**/app/${slug}/settings/branding#custom-code`);
  await expect(owner.locator("#custom-code").getByRole("heading", { name: "Custom code" })).toBeInViewport();
  const preview = owner.frameLocator('iframe[title="Portal preview"]');
  await expect(preview.locator(".portal-header")).toBeVisible();
  await owner.getByLabel("Custom CSS").fill(".portal-header { background: rgb(1, 2, 3); }");
  await expect(preview.locator(".portal-header")).toHaveCSS("background-color", "rgb(1, 2, 3)");
  // Its HTML runs only on an address of the team's own, which this portal doesn't have yet.
  await expect(owner.getByText("Runs only on your own domain.")).toBeVisible();
  await expect(owner.getByRole("link", { name: "Add a domain" })).toHaveAttribute("href", `/app/${slug}/settings/address`);
  // Each field keeps its name, and the HTML's says where it goes and where it runs.
  await expect(owner.getByRole("textbox", { name: "Custom HTML" })).toHaveAccessibleDescription("end of every page Runs only on your own domain. Add a domain");
  await owner.setViewportSize({ width: 1440, height: 900 });
  await checkpoint(owner, "customize-custom-code");
  // On a phone nothing runs past the edge: the fields take the card's width.
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(owner.getByLabel("Custom CSS")).toBeVisible();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(await owner.locator('[data-slot="portal-settings"]').evaluate((pane) => pane.scrollWidth - pane.clientWidth)).toBeLessThanOrEqual(0);
  await checkpoint(owner, "customize-custom-code-phone");
  await owner.setViewportSize({ width: 1440, height: 900 });
  // Saved through tRPC (branding.update), not a server action.
  const saved = trpcRequest(owner, "branding.update");
  await owner.getByRole("button", { name: "Save changes" }).click();
  await saved;
  await expect(owner.getByText("Custom code saved")).toBeVisible();

  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.goto("/roadmap");
  await expect(visitor.locator(".portal-header")).toHaveCSS("background-color", "rgb(1, 2, 3)");
});

test("custom code typed before the page's scripts ran is still a change to save", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  // The page's scripts held until after typing (a slow phone, a busy machine): typed into the server's field.
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const scripts = (url: URL) => url.pathname.includes("/_next/static/chunks/") && url.pathname.endsWith(".js");
  await owner.route(scripts, async (route) => {
    await released;
    await route.continue().catch(() => {});
  });
  await owner.goto(`/app/${slug}/settings/branding#custom-code`, { waitUntil: "commit" });
  await owner.getByLabel("Custom HTML").fill('<p id="early">Typed early</p>');
  await checkpoint(owner, "customize-custom-code-typed-early");
  release();
  // Once the page runs, Save changes sees it differs from what's saved.
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("Custom code saved")).toBeVisible();
  await owner.reload();
  await expect(owner.getByLabel("Custom HTML")).toHaveValue('<p id="early">Typed early</p>');
  await checkpoint(owner, "customize-custom-code-typed-early-saved");
  await owner.unroute(scripts);
});

test("on a laptop a Portal settings page fits the window, and each side scrolls on its own", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.setViewportSize({ width: 1280, height: 720 });
  const documentScroll = () => owner.evaluate(() => ({ y: window.scrollY, overflow: document.documentElement.scrollHeight - window.innerHeight }));

  // No section's page is taller than the window, a short one too: its panes scroll instead.
  for (const height of [720, 560]) {
    await owner.setViewportSize({ width: 1280, height });
    for (const section of ["branding", "navigation", "docs-home", "content-actions", "widget"]) {
      await owner.goto(`/app/${slug}/settings/${section}`);
      await expect(owner.getByRole("heading", { level: 1 })).toBeVisible();
      expect(await documentScroll(), `${section} at ${height}px`).toEqual({ y: 0, overflow: 0 });
    }
  }
  await owner.setViewportSize({ width: 1280, height: 720 });

  // Branding's settings are taller than the window: scrolling them moves them alone.
  await owner.goto(`/app/${slug}/settings/branding`);
  const header = owner.locator("main > header");
  const settings = owner.locator('[data-slot="portal-settings"]');
  const rail = owner.getByRole("navigation", { name: "Settings" });
  const preview = owner.locator('iframe[title="Portal preview"]');
  await expect(preview).toBeVisible();
  expect(await settings.evaluate((pane) => pane.scrollHeight > pane.clientHeight)).toBe(true);
  const before = { settings: await settings.boundingBox(), rail: await rail.boundingBox(), preview: await preview.boundingBox() };
  await expect(header).toBeHidden();
  expect(before.settings!.y).toBeGreaterThanOrEqual(0);
  await checkpoint(owner, "customize-branding-top", { fullPage: false });

  await owner.getByRole("heading", { name: "Header", exact: true }).hover();
  await owner.mouse.wheel(0, 600);
  await expect.poll(() => settings.evaluate((pane) => pane.scrollTop)).toBeGreaterThan(0);
  expect(await owner.evaluate(() => window.scrollY)).toBe(0);
  // The menu and preview stay put, with the page's title and "Save changes" in the pane's header above.
  await expect(header).toBeHidden();
  expect(await settings.boundingBox()).toEqual(before.settings);
  expect(await rail.boundingBox()).toEqual(before.rail);
  expect(await preview.boundingBox()).toEqual(before.preview);
  await expect(owner.getByRole("button", { name: "Save changes" })).toBeInViewport();
  await expect(owner.getByRole("heading", { name: "Branding", level: 1 })).toBeInViewport();
  await checkpoint(owner, "customize-branding-scrolled", { fullPage: false });
  // A field reached from below (Shift+Tab) shows under the title bar, not behind it.
  await settings.evaluate((pane) => pane.scrollTo(0, pane.scrollHeight));
  await owner.getByRole("switch").last().focus();
  const darkLogo = owner.getByRole("button", { name: "Upload dark mode logo" });
  for (let presses = 0; presses < 10 && !(await darkLogo.evaluate((button) => button === document.activeElement)); presses++) {
    await owner.keyboard.press("Shift+Tab");
  }
  await expect(darkLogo).toBeFocused();
  const bar = (await owner.getByRole("heading", { name: "Branding", level: 1 }).locator("..").boundingBox())!;
  expect((await darkLogo.boundingBox())!.y).toBeGreaterThanOrEqual(bar.y + bar.height);

  // Invitations to four other projects (they show once the email is verified): the banners scroll in their own room, leaving the panes theirs.
  await owner.goto(linkIn(await latestEmailTo(owner.email), `${APP_URL}/api/auth/verify-email`));
  await owner.goto(`/app/${slug}/settings/branding`);
  const inviter = await signUp(browser, APP_URL, "Ivan Inviter");
  for (const name of ["Globex", "Initech", "Umbrella", "Hooli"]) {
    const other = `e2e-${randomUUID().slice(0, 8)}`;
    await createProject(inviter, name, other);
    await inviter.goto(`/app/${other}/team`);
    await inviter.getByRole("button", { name: "Invite people" }).click();
    await inviter.getByRole("textbox", { name: "Email of the person to invite" }).fill(owner.email);
    await inviter.getByRole("button", { name: "Send invite" }).click();
    await expect(inviter.getByText(`Invite sent to ${owner.email}`)).toBeVisible();
  }
  await owner.reload();
  await expect(owner.getByRole("alert").filter({ hasText: "Join " })).toHaveCount(4);
  expect(await documentScroll()).toEqual({ y: 0, overflow: 0 });
  // Half the window with the pane's header (its height Settings' own): the banners take a third at most.
  const paneHeader = (await owner.locator('[data-slot="pane-header"]').boundingBox())!;
  expect((await settings.boundingBox())!.height + paneHeader.height).toBeGreaterThanOrEqual(420);
  await checkpoint(owner, "customize-branding-many-banners", { fullPage: false });
  // The open widget fits the preview the banners leave.
  await owner.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Widget" }).click();
  // Open from the start.
  const widgetPanel = owner.locator('iframe[title="Widget panel preview"]');
  await expect(widgetPanel).toBeVisible();
  const figure = (await owner.getByRole("figure", { name: "Widget preview" }).boundingBox())!;
  const panel = (await widgetPanel.boundingBox())!;
  // Under the window's bar (36px).
  expect(panel.y).toBeGreaterThanOrEqual(figure.y + 36);
  expect(panel.height).toBeGreaterThan(200);
  await checkpoint(owner, "customize-widget-many-banners", { fullPage: false });
  // On a very short window (200% zoom) the panel keeps its room, and the preview scrolls instead.
  await owner.setViewportSize({ width: 1280, height: 240 });
  const previewPane = owner.getByRole("figure", { name: "Widget preview" }).locator("..");
  await expect.poll(async () => (await widgetPanel.boundingBox())!.height).toBeGreaterThanOrEqual(200);
  // From its corner: the open panel takes the wheel over itself.
  await previewPane.hover({ position: { x: 8, y: 8 } });
  await owner.mouse.wheel(0, 300);
  await expect.poll(() => previewPane.evaluate((pane) => pane.scrollTop)).toBeGreaterThan(0);
  expect(await documentScroll()).toEqual({ y: 0, overflow: 0 });
  await owner.setViewportSize({ width: 1280, height: 720 });

  // On a tablet and a phone the page scrolls: the pane's header, with "Save changes", sticks at the top (under the menu row on phones).
  await owner.goto(`/app/${slug}/settings/branding`);
  const titleBar = owner.getByRole("region", { name: "Branding" }).locator('[data-slot="pane-header"]');
  for (const width of [800, 390]) {
    await owner.setViewportSize({ width, height: 844 });
    await owner.evaluate(() => window.scrollTo(0, document.querySelector("[data-slot=portal-settings]")!.getBoundingClientRect().bottom + window.scrollY - 600));
    expect(await owner.evaluate(() => window.scrollY), `${width}px`).toBeGreaterThan(0);
    const bar = (await titleBar.boundingBox())!;
    expect(bar.y, `${width}px`).toBe(width < 768 ? 48 : 0);
    if (width === 800) {
      await checkpoint(owner, "customize-branding-tablet-scrolled", { fullPage: false });
      // Each field reached from below (Shift+Tab) shows under the section title.
      await owner.getByRole("switch").last().focus();
      const bars = (await titleBar.boundingBox())!;
      for (let presses = 0; presses < 10 && !(await darkLogo.evaluate((button) => button === document.activeElement)); presses++) {
        await owner.keyboard.press("Shift+Tab");
        expect.soft(await owner.evaluate(() => document.activeElement!.getBoundingClientRect().top)).toBeGreaterThanOrEqual(bars.y + bars.height);
      }
      await expect(darkLogo).toBeFocused();
    }
  }
  // Nothing runs past the phone's edge; "Save changes" stays in reach, and what's focused or linked to lands under both bars.
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(owner.getByRole("button", { name: "Save changes" })).toBeInViewport();
  const stuck = (await titleBar.boundingBox())!;
  await expect(owner.locator("html")).toHaveCSS("scroll-padding-top", `${Math.round(stuck.y + stuck.height)}px`);
  await checkpoint(owner, "customize-branding-phone-scrolled", { fullPage: false });
  await owner.evaluate(() => window.scrollTo(0, 0));
  await checkpoint(owner, "customize-branding-phone");
  // Widget on a phone: the script tag, the colour with its hex and the open preview fit too.
  await owner.goto(`/app/${slug}/settings/widget`);
  await expect(owner.frameLocator('iframe[title="Widget panel preview"]').getByRole("link", { name: "Home" })).toBeVisible();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // A quick link's label and address are one over the other there, each within the screen.
  await owner.getByRole("button", { name: "Add link" }).click();
  const linkLabel = (await owner.getByLabel("Link 1 label").boundingBox())!;
  const linkUrl = (await owner.getByLabel("Link 1 URL").boundingBox())!;
  expect(linkUrl.y).toBeGreaterThanOrEqual(linkLabel.y + linkLabel.height);
  expect(linkUrl.x + linkUrl.width).toBeLessThanOrEqual(390);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(owner, "customize-widget-phone");
  await owner.getByRole("figure", { name: "Widget preview" }).scrollIntoViewIfNeeded();
  await checkpoint(owner, "customize-widget-phone-preview", { fullPage: false });
});

test("a broken link's \"Add redirect\" opens Old addresses with its old address filled in", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const article = await api("/articles", { title: "Billing", body: "Billing." });
  await api(`/articles/${article.slug}/publish`, {});

  // The link's shape (redirectLink): the old address, and the Old addresses card. One sent while it was Address's opens it too.
  await owner.goto(`/app/${slug}/settings/address?redirect=/help/old-article#redirects`);
  await owner.waitForURL(`**/app/${slug}/settings/help-center?redirect=%2Fhelp%2Fold-article#redirects`);
  await expect(owner.getByLabel("Old address")).toHaveValue("/help/old-article");
  await expect(owner.getByLabel("New address")).toBeFocused();
  await owner.keyboard.type(`/help/${article.slug}`);
  await checkpoint(owner, "redirect-prefilled");
  await owner.keyboard.press("Enter");
  await expect(owner.getByText("Redirect added")).toBeVisible();
  await expect(owner.getByRole("list", { name: "Redirects" })).toContainText("/help/old-article");
  // Saved, the form is empty again: what the link filled in doesn't come back.
  await expect(owner.getByLabel("Old address")).toHaveValue("");
  // On a phone too.
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(`/app/${slug}/settings/help-center?redirect=/help/another-one#redirects`);
  await expect(owner.getByLabel("Old address")).toHaveValue("/help/another-one");
  await expect(owner.getByLabel("New address")).toBeFocused();
  await expect(owner.getByLabel("New address")).toBeInViewport();
  await checkpoint(owner, "redirect-prefilled-phone");
  // That the portal then sends visitors on is the journey above's.
});
