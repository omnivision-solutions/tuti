import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL, portalUrl } from "./env";
import { createApiKey, createProject, holdActions, postFeedback, signUp, trpcRequest } from "./helpers";

test("an admin creates an API key, reads posts with it and revokes it", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const ada = await signUp(browser, portalUrl(slug), "Ada");
  await ada.goto("/feedback/feature-requests");
  await postFeedback(ada, "Dark mode");

  // The key is shown once, with a command to try it.
  await owner.goto(`/app/${slug}/settings/mcp-api`);
  await expect(owner.getByText("No API keys yet")).toBeVisible();
  // An empty list has no count beside its title.
  await expect(owner.getByRole("heading", { name: "API keys", exact: true })).toBeVisible();
  await owner.getByRole("button", { name: "Create key" }).click();
  const dialog = owner.getByRole("dialog", { name: "Create an API key" });
  const name = dialog.getByRole("textbox", { name: "Key name" });
  await expect(name).toBeFocused();
  await name.fill("Zapier");
  // While the key is made, its button stays focused (disabled, not dropped), so the keyboard keeps its place.
  const create = dialog.getByRole("button", { name: /^(Create key|Creating…)$/ });
  const release = await holdActions(owner);
  const creating = trpcRequest(owner, "apiKeys.create");
  await create.focus();
  await owner.keyboard.press("Enter");
  await creating;
  await expect(create).toHaveText("Creating…");
  await expect(create).toHaveAttribute("aria-disabled", "true");
  await expect(create).toBeFocused();
  // Nothing closes the dialog meanwhile: the key couldn't be shown.
  await owner.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeVisible();
  await create.focus();
  await release();
  await expect(create).toHaveText("Create key");
  await expect(create).toBeFocused();
  const shown = dialog.getByRole("alert").filter({ hasText: "Copy the key for Zapier now" });
  const key = (await shown.locator("code").first().innerText()).trim();
  expect(key).toMatch(/^tuti_/);
  await checkpoint(owner, "settings-api-key-created", { fullPage: false });
  // A tap beside the dialog doesn't close it: the key isn't shown again.
  await owner.mouse.click(5, 5);
  await expect(shown).toBeVisible();
  // Closed, the key is in the list by how it starts; opened again, the dialog is empty.
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  const row = owner.getByRole("list", { name: "API keys" }).getByRole("listitem");
  await expect(row).toContainText("Read only");
  await expect(row).toContainText(`${key.slice(0, 9)}… · never used`);
  await expect(owner.getByRole("heading", { name: "API keys 1" })).toBeVisible();
  await owner.getByRole("button", { name: "Create key" }).click();
  await expect(name).toHaveValue("");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await owner.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await checkpoint(owner, "settings-developers");

  // Connecting an AI tool: each tool's setup with the MCP server's address, copied whole.
  const connect = owner.locator("#connect-ai");
  await expect(connect.getByText(`${APP_URL}/api/mcp`, { exact: true })).toBeVisible();
  await expect(connect.getByRole("tab")).toHaveText(["Claude Code", "Codex", "Cursor"]);
  await expect(connect.getByRole("tabpanel", { name: "Claude Code" }).locator("pre")).toHaveText(
    `claude mcp add --transport http tuti ${APP_URL}/api/mcp --header "Authorization: Bearer YOUR_API_KEY"`,
  );
  await connect.getByRole("tab", { name: "Codex" }).click();
  await expect(connect.getByRole("tabpanel", { name: "Codex" }).locator("pre")).toHaveText(
    `[mcp_servers.tuti] url = "${APP_URL}/api/mcp" http_headers = { Authorization = "Bearer YOUR_API_KEY" }`,
  );
  await connect.getByRole("tab", { name: "Cursor" }).click();
  await expect(connect.getByRole("tabpanel", { name: "Cursor" })).toContainText("~/.cursor/mcp.json");
  await owner.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await connect.getByRole("button", { name: "Copy config" }).click();
  await expect(owner.getByText("Copied", { exact: true })).toBeVisible();
  expect(JSON.parse(await owner.evaluate(() => navigator.clipboard.readText()))).toEqual({
    mcpServers: { tuti: { url: `${APP_URL}/api/mcp`, headers: { Authorization: "Bearer YOUR_API_KEY" } } },
  });

  const posts = (token = key) => fetch(`${APP_URL}/api/v1/posts`, { headers: { authorization: `Bearer ${token}` } });
  const response = await posts();
  expect(response.status).toBe(200);
  // Check the complete wire response from the production build, including the author's public fields.
  expect(await response.json()).toEqual({
    posts: [{
      number: 1, title: "Dark mode", status: "open", votes: 1, comments: 0, board: "feature-requests",
      author: { name: "Ada" }, visibility: "public", createdAt: expect.any(String), url: expect.stringContaining(portalUrl(slug)),
    }],
    nextCursor: null,
  });

  // Revoked (after confirming), it stops working at once.
  await owner.reload();
  await expect(row).toContainText("… · used just now");
  await owner.getByRole("button", { name: "Actions for Zapier" }).click();
  await owner.getByRole("menuitem", { name: "Revoke" }).click();
  await owner.getByRole("alertdialog", { name: "Revoke Zapier?" }).getByRole("button", { name: "Revoke key" }).click();
  await expect(owner.getByText("Zapier revoked")).toBeVisible();
  await expect(owner.getByText("No API keys yet")).toBeVisible();
  expect((await posts()).status).toBe(401);

  // On a phone nothing runs off the side, and the dialog and its key fit the window.
  await owner.getByRole("button", { name: "Create key" }).click();
  const long = "production-crm-sync-integration-key-for-zapier";
  await name.fill(long);
  await dialog.getByRole("combobox", { name: "What the key can do" }).click();
  await owner.getByRole("option", { name: "Read and write" }).click();
  await create.click();
  await expect(dialog.getByRole("alert")).toContainText(`Copy the key for ${long} now`);
  await owner.setViewportSize({ width: 390, height: 844 });
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await checkpoint(owner, "settings-api-key-created-phone", { fullPage: false });
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toContainText("Read and write");
  expect(await owner.locator('[data-slot="pane-body"]').last().evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  // The help center's guide, in a new tab.
  await expect(owner.getByRole("link", { name: "API docs (opens in a new tab)", exact: true })).toHaveAttribute("href", "https://tuti.so/support/help/api-and-mcp");
  await expect(owner.getByRole("link", { name: "API docs" })).toHaveAttribute("target", "_blank");
  await expect(owner.getByRole("link", { name: "API docs" })).toBeInViewport({ ratio: 1 });
  await checkpoint(owner, "settings-developers-phone");
  await owner.getByRole("button", { name: `Actions for ${long}` }).click();
  await owner.getByRole("menuitem", { name: "Revoke" }).click();
  const revoke = owner.getByRole("alertdialog", { name: `Revoke ${long}?` });
  await expect(revoke).toBeVisible();
  expect(await revoke.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await expect(revoke.getByRole("button", { name: "Revoke key" })).toBeInViewport({ ratio: 1 });
  await revoke.getByRole("button", { name: "Cancel" }).click();
  await expect(revoke).toBeHidden();
  await owner.setViewportSize({ width: 1280, height: 720 });

  // The API is how a team takes its data out: there's no separate export.
  await expect(owner.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Export", exact: true })).toHaveCount(0);
  expect((await owner.request.get(`/app/${slug}/settings/export/zip`)).status()).toBe(404);

  // The same URL, now with the same owner's key for an empty project, must return only that project's data.
  const other = `e2e-${randomUUID().slice(0, 8)}`;
  await createProject(owner, "Other", other);
  const otherKey = await createApiKey(owner, other, "Other project", { write: false });
  const empty = await posts(otherKey);
  expect(empty.status).toBe(200);
  expect(await empty.json()).toEqual({ posts: [], nextCursor: null });
});
