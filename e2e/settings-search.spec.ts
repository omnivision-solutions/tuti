import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL } from "./env";
import { createProject, signUp } from "./helpers";

test("the team finds a setting by searching Settings' menu, on a laptop and a phone", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/general`);
  const menu = owner.getByRole("navigation", { name: "Settings" });
  const search = owner.getByRole("searchbox", { name: "Search settings" });
  // What it found, for screen readers.
  const found = owner.getByRole("search").locator("[aria-live]");
  // Every page the app goes to (its requests for a page's content, not its prefetches).
  const opened: string[] = [];
  owner.on("request", (request) => {
    const headers = request.headers();
    if (headers.rsc && !headers["next-router-prefetch"] && !headers["next-router-segment-prefetch"]) opened.push(new URL(request.url()).pathname);
  });

  // A setting's name: its page, with the setting under it.
  await search.fill("logo");
  await expect(menu.getByRole("group")).toHaveCount(1);
  await expect(menu.getByRole("group", { name: "Portal & widget" }).getByRole("link")).toHaveText(["Branding", "Logo", "Dark mode logo"]);
  await checkpoint(owner, "settings-search", { fullPage: false });
  await menu.getByRole("link", { name: "Branding" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/branding`);

  // A word the team uses for it; Enter opens the first match.
  await search.fill("SMTP");
  await expect(menu.getByRole("group", { name: "Inbox" }).getByRole("link")).toHaveText(["Email"]);
  await expect(found).toHaveText("1 page");
  await search.press("Enter");
  await owner.waitForURL(`**/app/${slug}/settings/email`);
  // Enter that confirms an input method's characters opens nothing: while composing, or Safari's just after (key 229).
  await search.fill("spam");
  for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
    await search.dispatchEvent("keydown", { key: "Enter", bubbles: true, ...ime });
  }
  await search.fill("webhooks");
  await search.press("Enter");
  await owner.waitForURL(`**/app/${slug}/settings/mcp-api`);
  expect(opened.filter((path) => path.endsWith("/settings/workflows"))).toEqual([]);
  // A setting with a card of its own opens at that card.
  await search.fill("webhooks");
  await menu.getByRole("link", { name: "Webhooks" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/mcp-api#webhooks`);
  await expect(owner.locator("#webhooks")).toBeInViewport();
  // One on a page of its own under its page (the spam filter's, under Workflows) opens that page.
  await search.fill("test a message");
  await menu.getByRole("link", { name: "Test a message" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/workflows/spam`);

  // Nothing found says so; Escape brings the whole menu back.
  await search.fill("zzqx");
  await expect(menu).toHaveText("No settings match");
  await expect(found).toHaveText("No settings match");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(menu.getByRole("group")).toHaveCount(8);
  await expect(found).toHaveText("");
  // Enter with nothing typed opens nothing (not the menu's first page). Counted from here: General, where the journey
  // started, refreshes itself once just after it loads.
  opened.length = 0;
  await search.press("Enter");
  await search.fill("spam");
  await search.press("Enter");
  await owner.waitForURL(`**/app/${slug}/settings/workflows`);
  expect(opened.filter((path) => path.endsWith("/settings/general"))).toEqual([]);

  // On a phone the same field tops the menu's drawer; Escape empties it before it closes the drawer.
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.getByRole("button", { name: "Open the menu" }).click();
  const drawer = owner.getByRole("dialog", { name: "Settings" });
  await drawer.getByRole("searchbox", { name: "Search settings" }).fill("webhooks");
  await expect(drawer.getByRole("navigation").getByRole("link")).toHaveText(["MCP & API", "Webhooks"]);
  await checkpoint(owner, "settings-search-phone", { fullPage: false });
  await drawer.getByRole("searchbox", { name: "Search settings" }).press("Escape");
  await expect(drawer.getByRole("searchbox", { name: "Search settings" })).toHaveValue("");
  await expect(drawer.getByRole("link", { name: "MCP & API" })).toBeVisible();
  await drawer.getByRole("searchbox", { name: "Search settings" }).fill("webhooks");
  await drawer.getByRole("link", { name: "MCP & API" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/mcp-api`);
  await expect(drawer).toBeHidden();
});
