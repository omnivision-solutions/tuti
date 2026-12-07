import { randomUUID } from "node:crypto";

import { checkpoints } from "./checkpoint";
import { APP_URL } from "./env";
import { expect, test } from "./fixtures";
import { apiFor, createProject, holdActions, signUp, trpcRequest } from "./helpers";

test("an owner adds a tag in Settings → Boards & tags, renames it and deletes it; a name there already in another case is that tag", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  // A tag on a post, made through the API: its row counts the post.
  const api = await apiFor(owner, slug);
  const { number } = await api("/posts", { board: "feature-requests", title: "Invoices as PDF" });
  const billing = await api("/tags", { name: "Billing" });
  await api(`/posts/${number}/tags`, { add: [billing.id] });

  // Settings → Feedback › Boards & tags, beside General in the menu; Tags' old address opens it at its card.
  await owner.goto(`/app/${slug}/settings/feedback`);
  await owner.locator(`a[href="/app/${slug}/settings/boards-tags"]`).first().click();
  await owner.waitForURL(`**/app/${slug}/settings/boards-tags`);
  await expect(owner.getByRole("heading", { name: "Boards & tags", level: 1 })).toBeVisible();
  await owner.goto(`/app/${slug}/settings/tags`);
  await owner.waitForURL(`**/app/${slug}/settings/boards-tags#tags`);
  const tags = owner.getByRole("list", { name: "Tags" });
  await expect(tags.getByRole("listitem")).toHaveText(["Billing1 post"]);

  // Added in its dialog: saved through tRPC, in the list by name.
  const adding = owner.getByRole("dialog", { name: "Add tag" });
  await owner.getByRole("button", { name: "Add tag" }).click();
  await adding.getByRole("textbox", { name: "Name" }).fill("Mobile");
  await checkpoint(owner, "tags-add", { fullPage: false });
  const created = trpcRequest(owner, "tags.create");
  await adding.getByRole("textbox", { name: "Name" }).press("Enter");
  await created;
  await expect(owner.getByText("Mobile added")).toBeVisible();
  await expect(adding).toBeHidden();
  await expect(tags.getByRole("listitem")).toHaveText(["Billing1 post", "Mobile0 posts"]);

  // One there already, in another case: that tag, no second one.
  await owner.getByRole("button", { name: "Add tag" }).click();
  await adding.getByRole("textbox", { name: "Name" }).fill("billing");
  await adding.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByText("Billing is a tag already")).toBeVisible();
  await expect(adding).toBeHidden();
  await expect(tags.getByRole("listitem")).toHaveCount(2);

  // A name another tag has, in any case, is refused: the form keeps what was typed.
  await owner.getByRole("button", { name: "Actions for Mobile" }).click();
  await owner.getByRole("menuitem", { name: "Rename" }).click();
  await owner.getByRole("textbox", { name: "Rename Mobile" }).fill("BILLING");
  // Escape while it saves leaves the form open: a refusal still finds what was typed.
  const release = await holdActions(owner);
  await owner.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByRole("button", { name: "Saving…" })).toBeVisible();
  await owner.getByRole("textbox", { name: "Rename Mobile" }).press("Escape");
  await expect(owner.getByRole("textbox", { name: "Rename Mobile" })).toBeVisible();
  // Add tag is off meanwhile: pressed anyway, the rename stays open.
  await owner.getByRole("button", { name: "Add tag" }).click({ force: true });
  await expect(owner.getByRole("dialog", { name: "Add tag" })).toBeHidden();
  await expect(owner.getByRole("textbox", { name: "Rename Mobile" })).toBeVisible();
  await release();
  await expect(owner.getByText("There's a tag with that name already")).toBeVisible();
  await expect(owner.getByRole("textbox", { name: "Rename Mobile" })).toHaveValue("BILLING");
  await owner.getByRole("textbox", { name: "Rename Mobile" }).press("Escape");
  await expect(owner.getByRole("button", { name: "Actions for Mobile" })).toBeFocused();

  // Renamed in its row.
  await owner.getByRole("button", { name: "Actions for Mobile" }).click();
  await owner.getByRole("menuitem", { name: "Rename" }).click();
  await owner.getByRole("textbox", { name: "Rename Mobile" }).fill("iOS");
  await checkpoint(owner, "tags-rename", { toasts: false });
  await owner.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByText("Tag renamed")).toBeVisible();
  await expect(tags.getByRole("listitem")).toHaveText(["Billing1 post", "iOS0 posts"]);
  await expect(owner.getByRole("button", { name: "Actions for iOS" })).toBeFocused();

  for (const colorScheme of ["light", "dark"] as const) {
    await owner.emulateMedia({ colorScheme });
    await owner.setViewportSize({ width: 1280, height: 720 });
    await checkpoint(owner, `tags-desktop-${colorScheme}`, { toasts: false });
    await owner.setViewportSize({ width: 390, height: 844 });
    expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await checkpoint(owner, `tags-phone-${colorScheme}`, { toasts: false });
  }
  await owner.emulateMedia({ colorScheme: "light" });
  await owner.setViewportSize({ width: 1280, height: 720 });

  // Deleted, after asking: its posts stay.
  await owner.getByRole("button", { name: "Actions for Billing" }).click();
  await owner.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = owner.getByRole("alertdialog", { name: "Delete Billing?" });
  await expect(dialog).toContainText("It comes off its posts; they keep everything else.");
  await checkpoint(owner, "tags-delete", { fullPage: false, toasts: false });
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(owner.getByText("Billing deleted")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(owner.getByRole("button", { name: "Add tag" })).toBeFocused();
  await expect(tags.getByRole("listitem")).toHaveText(["iOS0 posts"]);
  await owner.getByRole("button", { name: "Actions for iOS" }).click();
  await owner.getByRole("menuitem", { name: "Delete" }).click();
  await owner.getByRole("alertdialog", { name: "Delete iOS?" }).getByRole("button", { name: "Delete" }).click();
  await expect(owner.getByText("No tags yet")).toBeVisible();
  await owner.goto(`/app/${slug}/feedback`);
  await expect(owner.getByText("Invoices as PDF")).toBeVisible();
});
