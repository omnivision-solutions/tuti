import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_PORTAL_OWNER, APP_PORTAL_SLUG, APP_URL, portalUrl } from "./env";
import { createProject, signUp } from "./helpers";
import { latestEmailTo, linkIn } from "./mail";

test("Tuti's own portal under its path on the app's domain: one sign-in for the app and the portal, and the rest of the app as it was", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  // Only its owner can create the project, once their address is verified.
  const owner = await signUp(browser, APP_URL, "Olive Owner", APP_PORTAL_OWNER);
  await owner.goto(linkIn(await latestEmailTo(APP_PORTAL_OWNER, { subject: /verify/i }), `${APP_URL}/api/auth/verify-email`));
  await createProject(owner, "Tuti", APP_PORTAL_SLUG);
  const own = `${APP_URL}/${APP_PORTAL_SLUG}`;

  // Signed in on the app, so signed in on its portal too.
  await owner.goto(`${own}/feedback/feature-requests`);
  await expect(owner.getByRole("heading", { name: "Feature requests" })).toBeVisible();
  // Light or dark mode here is the app's, its user's pick: no portal default touches it.
  expect(await owner.content()).not.toContain("tuti-theme-default");
  // Nor the readers' theme switch: here the theme is the app's, its user's own.
  await expect(owner.getByRole("contentinfo")).toBeVisible();
  await expect(owner.getByRole("radiogroup", { name: "Theme" })).toHaveCount(0);
  await owner.getByRole("button", { name: "New post" }).click();
  await owner.getByLabel("Title").fill("Dark mode for the dashboard");
  await owner.getByRole("button", { name: "Submit post" }).click();
  await owner.getByRole("link", { name: "Dark mode for the dashboard" }).click();
  await owner.waitForURL(`${own}/feedback/feature-requests/dark-mode-for-the-dashboard-1`);
  await checkpoint(owner, "app-portal-post");
  // Its name in the header goes to the portal's home, under the path.
  await owner.getByRole("banner").getByRole("link", { name: "Tuti" }).click();
  await owner.waitForURL(`${own}/feedback/feature-requests`);
  await owner.getByRole("navigation", { name: "Portal" }).getByRole("link", { name: "Help center" }).click();
  await owner.waitForURL(`${own}/help`);
  // The project's own widget, its panel under the path too, and its links.
  await owner.getByRole("button", { name: "Feedback" }).click();
  await expect(owner.locator('iframe[title="Feedback"]')).toHaveAttribute("src", `${own}/widget`);
  const panel = owner.frameLocator('iframe[title="Feedback"]').getByRole("navigation", { name: "Widget" });
  await panel.getByRole("link", { name: "Feedback" }).click();
  await expect(panel.getByRole("link", { name: "Feedback" })).toHaveAttribute("aria-current", "page");
  await owner.reload();
  // The account, with its password, is the app's.
  await owner.getByRole("button", { name: "Account" }).click();
  await owner.getByRole("menuitem", { name: "Account settings" }).click();
  await owner.waitForURL(`${APP_URL}/app/account`);
  // The app's look here and the portal's back there, though no page was loaded in between (they share the origin, so <html>
  // stays): each takes its own mark, which its styles go by, and leaves none of the other's.
  await owner.evaluate(() => { document.documentElement.dataset.samePage = ""; });
  const page = owner.locator("html[data-same-page]");
  for (let round = 0; round < 2; round++) {
    await owner.goBack();
    await owner.waitForURL(`${own}/help`);
    await expect(page).toHaveAttribute("data-portal", "");
    await expect(page).not.toHaveAttribute("data-app-look");
    await owner.goForward();
    await owner.waitForURL(`${APP_URL}/app/account`);
    await expect(page).toHaveAttribute("data-app-look", "");
    await expect(page).not.toHaveAttribute("data-portal");
  }

  // Its widget on another site on the app's domain (tuti.so's marketing pages): the panel is under the path too, where the
  // account is signed in (at its portal host nobody is), so it greets them.
  await owner.route(`${APP_URL}/e2e-site`, (route) =>
    route.fulfill({ contentType: "text/html", body: `<!doctype html><title>Site</title><script src="/api/widget.js" data-project="${APP_PORTAL_SLUG}"></script>` }),
  );
  await owner.goto("/e2e-site");
  await owner.getByRole("button", { name: "Feedback" }).click();
  await expect(owner.locator('iframe[title="Feedback"]')).toHaveAttribute("src", `${own}/widget`);
  await expect(owner.frameLocator('iframe[title="Feedback"]').getByText("Hi Olive")).toBeVisible();

  // The rest of the app is as it was: the API is still the app's.
  expect((await owner.request.get(`${APP_URL}/api/v1/openapi.json`)).ok()).toBe(true);

  // Its Tuti address shows it too (production sends people on to the app's domain, see
  // app-portal.db.test.ts; locally Next.js would make that redirect a loop).
  const visitor = await browser.newPage();
  await visitor.goto(`${portalUrl(APP_PORTAL_SLUG)}/roadmap`);
  await expect(visitor.getByRole("heading", { name: "Roadmap" })).toBeVisible();
});
