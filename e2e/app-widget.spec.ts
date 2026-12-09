import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_WIDGET_SLUG, CLOUD_URL, cloudPortalUrl } from "./env";
import { createProject, signUp } from "./helpers";

// On Tuti's cloud, whose team app shows its own project's widget (ownPortal.widgetProject).
test("Tuti's own widget in the team app signs people in with their account once SSO is on, and isn't on the signed-out pages", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const owner = await signUp(browser, CLOUD_URL, "Olive Owner");
  await createProject(owner, "Tuti", APP_WIDGET_SLUG, cloudPortalUrl);
  // The launcher, not the home page's Feedback tab.
  const launcher = owner.locator('body > button[aria-controls="tuti-widget"]');
  const panel = owner.frameLocator('iframe[title="Feedback"]');

  // SSO off: the panel asks to sign in on the portal.
  await launcher.click();
  await panel.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await panel.getByRole("button", { name: "Share an idea" }).click();
  // Sign in to post opens the portal's sign-in in a new tab.
  {
    const [signIn] = await Promise.all([owner.waitForEvent("popup"), panel.getByRole("button", { name: "Sign in to post" }).click()]);
    await signIn.waitForURL(/\/sign-in\?/);
    await signIn.close();
  }

  // Not on Settings' pages with a preview, whose previews show the project's own widget: opened there, the app doesn't install it…
  const appLauncher = owner.locator('body > button[aria-controls="tuti-widget"]');
  const script = owner.locator('script[src*="/widget.js"]');
  const sidebar = owner.locator('[data-slot="sidebar"][data-state]');
  // Before the page's scripts load, the preview's launcher shows it would do nothing yet, so a click then waits for it.
  let load!: () => void;
  const loaded = new Promise<void>((resolve) => (load = resolve));
  const chunks = "**/_next/static/chunks/**/*.js";
  await owner.route(chunks, async (route) => {
    await loaded;
    await route.fallback();
  });
  await owner.goto(`/app/${APP_WIDGET_SLUG}/settings/widget`, { waitUntil: "commit" });
  const previewLauncher = owner.getByRole("figure", { name: "Widget preview" }).getByRole("button", { name: "Launcher: Feedback" });
  await expect(previewLauncher).toBeDisabled();
  await checkpoint(owner, "app-widget-settings-widget-before-scripts", { fullPage: false });
  load();
  await expect(owner.getByTitle("Widget panel preview")).toBeVisible();
  // Released for good: a route left in place turns off the cache for the rest of the journey.
  await owner.unroute(chunks);
  await checkpoint(owner, "app-widget-settings-widget", { fullPage: false });
  // The preview's panel closing means the page is hydrated, so the app would have added the script by now.
  await previewLauncher.click();
  await expect(previewLauncher).toHaveAttribute("aria-expanded", "false");
  await expect(script).toHaveCount(0);
  await expect(appLauncher).toHaveCount(0);
  // …it comes on leaving (Settings' other pages have it), and when a Portal page opens from another page it's closed (if
  // it was open) and away; back after.
  await sidebar.getByRole("link", { name: "Settings", exact: true }).click();
  await owner.waitForURL(`**/app/${APP_WIDGET_SLUG}/settings/general`);
  // Waited for: until it's there, "Feedback" also names the preview's launcher, still on the page.
  await expect(appLauncher).toBeVisible();
  // Under the app's dialogs (⌘K's here), still over the page.
  const onTop = () =>
    appLauncher.evaluate((button) => {
      const box = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    });
  expect(await onTop()).toBe(true);
  await owner.keyboard.press("ControlOrMeta+k");
  await expect(owner.getByRole("dialog")).toBeVisible();
  expect(await onTop()).toBe(false);
  await checkpoint(owner, "app-widget-under-dialog", { fullPage: false });
  await owner.keyboard.press("Escape");
  // On a phone, scrolled to its end, the page ends clear of it.
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const pageEnd = await owner.evaluate(() => {
    const page = document.querySelector("[data-app-widget]")!.parentElement!;
    return Math.max(...[...page.children].filter((child) => child.tagName !== "STYLE").map((child) => child.getBoundingClientRect().bottom));
  });
  expect(pageEnd).toBeLessThanOrEqual((await appLauncher.boundingBox())!.y);
  await checkpoint(owner, "app-widget-phone-page-end", { fullPage: false });
  // Over the tab bar on a list, its More still in reach; with a little more room, the floating panel opens above it.
  await owner.goto(`/app/${APP_WIDGET_SLUG}/feedback`);
  const tabBar = owner.getByRole("navigation", { name: "Main" });
  const more = tabBar.getByRole("button", { name: "More" });
  await expect.poll(async () => (await appLauncher.boundingBox())!.y + (await appLauncher.boundingBox())!.height).toBeLessThanOrEqual((await tabBar.boundingBox())!.y);
  // However long the list, its end scrolls clear of the raised launcher: the page leaves that much room at its bottom.
  const room = await owner.evaluate(() => parseFloat(getComputedStyle(document.querySelector("[data-app-widget]")!.parentElement!).paddingBottom));
  expect(room).toBeGreaterThanOrEqual(844 - (await appLauncher.boundingBox())!.y);
  const moreBox = (await more.boundingBox())!;
  expect(await more.evaluate((button, [x, y]) => button.contains(document.elementFromPoint(x!, y!)), [moreBox.x + moreBox.width / 2, moreBox.y + moreBox.height / 2])).toBe(true);
  await owner.setViewportSize({ width: 700, height: 900 });
  await launcher.click();
  const floating = owner.locator("#tuti-widget");
  await expect(floating).toBeVisible();
  await expect.poll(async () => (await floating.boundingBox())!.y + (await floating.boundingBox())!.height).toBeLessThanOrEqual((await appLauncher.boundingBox())!.y);
  await launcher.click();
  await expect(floating).toBeHidden();
  await owner.setViewportSize({ width: 1280, height: 720 });
  await launcher.click();
  await expect(panel.getByRole("navigation", { name: "Widget" })).toBeVisible();
  await sidebar.getByRole("link", { name: "Settings", exact: true }).click();
  const settingsMenu = owner.getByRole("navigation", { name: "Settings" });
  await settingsMenu.getByRole("link", { name: "Branding" }).click();
  await expect(owner.getByRole("heading", { name: "Branding", level: 1 })).toBeVisible();
  await expect(appLauncher).toBeAttached();
  await expect(appLauncher).toBeHidden();
  await expect(owner.locator("#tuti-widget")).toBeHidden();
  await settingsMenu.getByRole("group", { name: "Project", exact: true }).getByRole("link", { name: "General" }).click();
  await expect(appLauncher).toBeVisible();
  await expect(appLauncher).toHaveAttribute("aria-expanded", "false");
  await expect(owner.locator("#tuti-widget")).toBeHidden();
  // Nor in the Inbox, where the team chats with its own customers.
  await sidebar.getByRole("link", { name: /^Inbox/ }).click();
  await expect(owner).toHaveURL(/\/inbox/);
  await expect(appLauncher).toBeHidden();
  await checkpoint(owner, "app-widget-not-in-inbox", { fullPage: false });
  await sidebar.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(appLauncher).toBeVisible();
  // Nor in the first run, whose frame shows the project's own portal and widget (opened from Home here).
  await sidebar.getByRole("link", { name: "Home", exact: true }).click();
  await owner.getByRole("link", { name: "Set up your project" }).click();
  await owner.waitForURL(`**/app/${APP_WIDGET_SLUG}/setup`);
  await expect(appLauncher).toBeAttached();
  await expect(appLauncher).toBeHidden();
  await sidebar.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(appLauncher).toBeVisible();

  // With the popup on (Settings → Changelog), an announcement published since the last visit shows by the launcher: under
  // the app's dialogs, above the launcher where it's raised over a phone's tab bar, and not in the Inbox. Every cloud
  // journey shows this project's widget, so its settings and changelog stay as they are: this page alone is told of one.
  await owner.route("**/api/widget/latest*", async (route) => {
    const answer = await (await route.fetch()).json();
    await route.fulfill({
      json: { ...answer, latest: new Date().toISOString(), announcement: { slug: "calendar-sync-is-here", title: "Calendar sync is here", excerpt: "Your events, both ways.", image: null } },
    });
  });
  await owner.evaluate((slug) => localStorage.setItem(`tuti:visit:${slug}`, "2000-01-01T00:00:00.000Z"), APP_WIDGET_SLUG);
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(`/app/${APP_WIDGET_SLUG}/feedback`);
  const popup = owner.locator("#tuti-popup");
  await expect(popup).toBeVisible();
  await expect(popup).toHaveCSS("z-index", "40");
  await expect.poll(async () => (await popup.boundingBox())!.y + (await popup.boundingBox())!.height).toBeLessThanOrEqual((await appLauncher.boundingBox())!.y);
  await checkpoint(owner, "app-widget-popup-phone", { fullPage: false });
  await owner.setViewportSize({ width: 1280, height: 720 });
  await sidebar.getByRole("link", { name: /^Inbox/ }).click();
  await expect(owner).toHaveURL(/\/inbox/);
  await expect(popup).toBeHidden();
  await sidebar.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(popup).toBeVisible();
  await popup.getByRole("button", { name: "Close" }).click();
  await expect(popup).toHaveCount(0);
  await owner.unroute("**/api/widget/latest*");

  // On, the app signs them in to the widget (Tuti.identify), as any app does.
  await owner.goto(`/app/${APP_WIDGET_SLUG}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  await expect(owner.getByRole("alert").filter({ hasText: "Copy your secret key now" })).toBeVisible();
  await owner.reload();
  await launcher.click();
  await panel.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await panel.getByRole("button", { name: "Share an idea" }).click();
  await panel.getByLabel("Title").fill("Export to CSV");
  await panel.getByRole("button", { name: "Post", exact: true }).click();
  await expect(panel.getByText("Feedback posted")).toBeVisible();
  await checkpoint(owner, "app-widget-signed-in");
  await expect(owner.locator('script[src$="/widget.js"]')).toHaveCount(1);

  // Signing out goes to signing in without a reload, so the launcher stays: its panel is signed out too.
  await launcher.click();
  await owner.getByRole("button", { name: /Olive Owner/ }).click();
  await owner.getByRole("menuitem", { name: "Sign out" }).press("Enter");
  await owner.waitForURL(`${CLOUD_URL}/app/auth/sign-in`);
  await launcher.click();
  await panel.getByRole("button", { name: "Share an idea" }).click();
  // Sign in to post opens the portal's sign-in in a new tab.
  {
    const [signIn] = await Promise.all([owner.waitForEvent("popup"), panel.getByRole("button", { name: "Sign in to post" }).click()]);
    await signIn.waitForURL(/\/sign-in\?/);
    await signIn.close();
  }

  // Not on the signed-out pages, loaded afresh: no script (the launcher would only come after it loads).
  await owner.goto("/app/auth/sign-in");
  await expect(owner.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await expect(script).toHaveCount(0);
  await expect(launcher).toHaveCount(0);
  await owner.goto(`${cloudPortalUrl(APP_WIDGET_SLUG)}/feedback/feature-requests`);
  await expect(owner.getByRole("link", { name: "Export to CSV" })).toBeVisible();
  // On a portal, the project's own widget (Customize → Widget, on by default) as any site has it: one script, not the app's too.
  await expect(script).toHaveCount(1);
  await expect(script).toHaveAttribute("data-project", APP_WIDGET_SLUG);
});
