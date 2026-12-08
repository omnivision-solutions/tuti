import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL } from "./env";
import { apiFor, callsTrpc, createProject, signUp } from "./helpers";

test("⌘K jumps to a post, an article or a settings page by name, and runs an action", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  await api("/articles", { title: "Turning on dark mode", body: "Open your profile menu." });
  await api("/collections", { name: "Billing and invoices" });
  await api("/users", { users: [{ id: "u-long", name: "Lou Long", email: "e2e-someone.with.a.very.long.name@subsidiary.department.example.com" }] });

  await team.goto(`/app/${slug}`);
  // A keydown with no key (as browsers send when autofilling a form) is nothing to it.
  const errors: string[] = [];
  team.on("pageerror", (error) => errors.push(error.message));
  await team.evaluate(() => window.dispatchEvent(new Event("keydown")));
  expect(errors).toEqual([]);
  // The sidebar's Search opens it, saying the shortcut as this platform writes it.
  await team.getByRole("button", { name: /^Search/ }).click();
  const menu = team.getByRole("dialog", { name: "Go to or do" });
  const box = menu.getByRole("combobox", { name: "Search the project" });
  // Before anything is typed, the three actions come first, then the pages and settings.
  const options = menu.getByRole("option");
  await expect(options.nth(0)).toHaveText("New article");
  await expect(options.nth(1)).toHaveText("New changelog entry");
  // Its words say "New post"; a screen reader hears where it goes.
  await expect(options.nth(2)).toHaveAccessibleName("New post (on your portal, opens in a new tab)");
  await expect(options.nth(3)).toHaveText("Home");
  // Each with the sidebar's icon for its part; an action a plus, so it isn't taken for the page it's on.
  const icon = (name: string) => menu.getByRole("option", { name, exact: true }).locator("svg");
  await expect(icon("New article")).toHaveClass(/lucide-plus/);
  await expect(icon("New changelog entry")).toHaveClass(/lucide-plus/);
  await expect(icon("New post (on your portal, opens in a new tab)")).toHaveClass(/lucide-plus/);
  await expect(icon("Home")).toHaveClass(/lucide-house/);
  // The page; Tuti AI's Answers, a settings page, with the settings' icon.
  await expect(icon("Inbox")).toHaveClass(/lucide-inbox/);
  await expect(icon("Answers")).toHaveClass(/lucide-settings/);
  // Feedback, then its settings' General, named by its group (Project has a General too).
  await expect(icon("Feedback")).toHaveClass(/lucide-lightbulb/);
  await expect(icon("Feedback › General")).toHaveClass(/lucide-settings/);
  await expect(icon("Project › General")).toHaveClass(/lucide-settings/);
  await expect(icon("Roadmap")).toHaveClass(/lucide-map/);
  await expect(icon("Users")).toHaveClass(/lucide-contact-round/);
  await expect(icon("Access & sign-in")).toHaveClass(/lucide-settings/);
  // Its group is read out with it.
  await expect(options.nth(0)).toHaveAccessibleDescription("Actions");
  await expect(options.nth(3)).toHaveAccessibleDescription("Pages");
  await expect(menu.getByRole("option", { name: "Access & sign-in" })).toHaveAccessibleDescription("Settings");
  await checkpoint(team, "command-menu-before-typing", { fullPage: false });
  // Scrolled away from the first option, typing filters the list: its first (New post, every action or page matching "p") is in sight.
  await menu.getByRole("listbox").evaluate((list) => (list.scrollTop = list.scrollHeight));
  await box.fill("p");
  await expect(menu.getByRole("option").first()).toHaveText(/New post/);
  await expect(menu.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await expect(menu.getByRole("option").first()).toBeInViewport();
  await box.fill("");
  // Up from the first goes round to the last, past the list's fold: it scrolls into sight.
  await box.press("ArrowUp");
  await expect(menu.getByRole("option").last()).toHaveAttribute("aria-selected", "true");
  await expect(menu.getByRole("option").last()).toBeInViewport();
  // Before the search answers, Enter opens nothing: not Branding (found by its Dark mode logo), which the results go above.
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await team.route("**/api/trpc/**", async (route) => {
    if (callsTrpc(route.request(), "commandMenu.search")) await answered;
    await route.fallback();
  });
  const searched = team.waitForRequest((request) => callsTrpc(request, "commandMenu.search"));
  await box.fill("dark");
  await searched;
  await expect(menu.getByRole("option")).toHaveCount(0);
  await box.press("Enter");
  await expect(box).toBeFocused();
  answer();
  await team.unroute("**/api/trpc/**");
  await expect(menu.getByRole("option", { name: /Dark mode/ })).toBeVisible();
  await expect(menu.getByRole("option", { name: /Turning on dark mode/ })).toBeVisible();
  // Found ones have their part's icon too, and their group read out: a post Feedback's, an article Help center's.
  await expect(menu.getByRole("option", { name: /^Dark mode/ }).locator("svg")).toHaveClass(/lucide-lightbulb/);
  await expect(menu.getByRole("option", { name: /^Dark mode/ })).toHaveAccessibleDescription("Posts");
  await expect(menu.getByRole("option", { name: /Turning on dark mode/ }).locator("svg")).toHaveClass(/lucide-book-open/);
  await expect(menu.getByRole("option", { name: /Turning on dark mode/ })).toHaveAccessibleDescription("Help center");
  // A Settings page found by a setting on it (Branding's Dark mode logo) comes after what the search found.
  await expect(menu.getByRole("option").last()).toHaveText("Branding");
  await checkpoint(team, "command-menu", { fullPage: false });
  // Arrow keys and Enter: the first is the post.
  await box.press("Enter");
  await team.waitForURL(`**/app/${slug}/p/1`);

  // ⌘K (Ctrl K off a Mac) from any page: the article.
  await team.keyboard.press("ControlOrMeta+k");
  await box.fill("turning on");
  await menu.getByRole("option", { name: /Turning on dark mode/ }).click();
  await team.waitForURL(`**/app/${slug}/help-center/turning-on-dark-mode`);

  // On a phone, a long email wraps rather than squeezing the name out or pushing the list sideways.
  await team.setViewportSize({ width: 390, height: 844 });
  await team.keyboard.press("ControlOrMeta+k");
  await expect(options.nth(3)).toHaveText("Home");
  await checkpoint(team, "command-menu-phone-before-typing", { fullPage: false });
  await box.fill("lou long");
  const lou = menu.getByRole("option", { name: /Lou Long/ });
  await expect(lou).toBeVisible();
  expect(await menu.getByRole("listbox").evaluate((list) => list.scrollWidth <= list.clientWidth)).toBe(true);
  expect((await lou.getByText("Lou Long", { exact: true }).boundingBox())!.width).toBeGreaterThan(40);
  await checkpoint(team, "command-menu-phone", { fullPage: false });
  await box.press("Escape");
  await expect(menu).toBeHidden();
  await team.setViewportSize({ width: 1280, height: 720 });

  // A docs collection, by its name.
  await team.keyboard.press("ControlOrMeta+k");
  await box.fill("billing and");
  await menu.getByRole("option", { name: /Billing and invoices/ }).click();
  await team.waitForURL(`**/app/${slug}/help-center/collections/billing-and-invoices`);

  // A settings page, by a setting on it (Single sign-on is on Access & sign-in), and an action.
  await team.keyboard.press("ControlOrMeta+k");
  await box.fill("single sign");
  await expect(menu.getByRole("option", { name: "Access & sign-in" })).toBeVisible();
  await box.press("Enter");
  await team.waitForURL(`**/app/${slug}/settings/access-sign-in`);
  // The spam filter's settings, on their own page under Workflows: there, not Workflows.
  await team.keyboard.press("ControlOrMeta+k");
  await box.fill("test a message");
  await menu.getByRole("option", { name: "Spam filter" }).click();
  await team.waitForURL(`**/app/${slug}/settings/workflows/spam`);
  await team.keyboard.press("ControlOrMeta+k");
  await box.fill("roadmap");
  await menu.getByRole("option", { name: "Roadmap", exact: true }).click();
  await team.waitForURL(`**/app/${slug}/feedback/roadmap`);
  await team.keyboard.press("ControlOrMeta+k");
  await box.fill("new article");
  await box.press("Enter");
  await team.waitForURL(`**/app/${slug}/help-center/new`);
  // In the article's editor ⌘K adds a link instead.
  await team.getByRole("textbox", { name: "Article" }).click();
  await team.keyboard.press("ControlOrMeta+k");
  await expect(team.getByRole("dialog", { name: "Add a link" })).toBeVisible();
  await expect(menu).toHaveCount(0);

  // Outside a project's pages (Account settings) there's no ⌘K, so no Search button either.
  await team.goto("/app/account");
  await expect(team.getByRole("heading", { name: "Account settings" })).toBeVisible();
  await expect(team.getByRole("button", { name: /^Search/ })).toHaveCount(0);
});
