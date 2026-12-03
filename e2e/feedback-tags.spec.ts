import { randomUUID } from "node:crypto";

import { checkpoints } from "./checkpoint";
import { APP_URL } from "./env";
import { expect, test } from "./fixtures";
import { apiFor, createProject, signUp } from "./helpers";

test("the team filters Feedback's list by tags: posts with any of them, kept in the address, and cleared", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  // Two tagged posts and one without: made through the API.
  const api = await apiFor(owner, slug);
  const invoices = await api("/posts", { board: "feature-requests", title: "Invoices as PDF" });
  const offline = await api("/posts", { board: "feature-requests", title: "Offline mode" });
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  // No tags yet: no Tags pill.
  await owner.goto(`/app/${slug}/feedback`);
  await expect(owner.getByRole("link", { name: "Dark mode" })).toBeVisible();
  await expect(owner.getByRole("button", { name: "Tags", exact: true })).toHaveCount(0);
  const [billing, mobile] = [await api("/tags", { name: "Billing" }), await api("/tags", { name: "Mobile" })];
  // A long name, too: it wraps inside its chip, never cut short.
  const LONG = "Enterprise customers on the annual plan";
  const enterprise = await api("/tags", { name: LONG });
  await api(`/posts/${invoices.number}/tags`, { add: [billing.id, enterprise.id] });
  await api(`/posts/${offline.number}/tags`, { add: [mobile.id] });

  await owner.goto(`/app/${slug}/feedback`);
  const rows = owner.getByRole("list", { name: "Posts" }).getByRole("listitem");
  const titles = rows.getByRole("link", { name: /^(Invoices as PDF|Offline mode|Dark mode)$/ });
  await expect(titles).toHaveCount(3);
  // Each row's tags in its meta line.
  await expect(rows.filter({ hasText: "Invoices as PDF" })).toContainText("Tags:Billing");
  await expect(rows.filter({ hasText: "Offline mode" })).toContainText("Tags:Mobile");
  await expect(rows.filter({ hasText: "Dark mode" })).not.toContainText("Tags:");
  const longChip = rows.filter({ hasText: "Invoices as PDF" }).getByText(LONG, { exact: true });
  // The post opened beside the list shows its tags, read-only.
  await owner.getByRole("link", { name: "Invoices as PDF" }).click();
  await expect(owner.getByRole("region", { name: `Post #${invoices.number}` })).toContainText("TagsTags:Billing");
  await checkpoint(owner, "feedback-tags-pane");
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "feedback-tags-pane-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });
  await owner.goto(`/app/${slug}/feedback`);

  // One tag: its post alone, and the address says it.
  await owner.getByRole("button", { name: "Tags", exact: true }).click();
  await owner.getByRole("menuitemcheckbox", { name: "Billing" }).click();
  await owner.waitForURL((url) => url.searchParams.get("tags") === billing.id);
  await expect(titles).toHaveText(["Invoices as PDF"]);
  await expect(owner.getByRole("menuitemcheckbox", { name: "Billing" })).toBeChecked();

  // A second: posts with either.
  await owner.getByRole("menuitemcheckbox", { name: "Mobile" }).click();
  await owner.waitForURL((url) => url.searchParams.get("tags") === `${billing.id},${mobile.id}`);
  await expect(titles).toHaveText(["Offline mode", "Invoices as PDF"]);
  await owner.keyboard.press("Escape");

  // Kept on reload.
  await owner.reload();
  await expect(titles).toHaveText(["Offline mode", "Invoices as PDF"]);
  const filter = owner.getByRole("button", { name: "Tags 2 (Billing, Mobile)" });
  await expect(filter).toBeVisible();

  for (const colorScheme of ["light", "dark"] as const) {
    await owner.emulateMedia({ colorScheme });
    await owner.setViewportSize({ width: 1280, height: 720 });
    await checkpoint(owner, `feedback-tags-desktop-${colorScheme}`);
    await owner.setViewportSize({ width: 390, height: 844 });
    expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(filter).toBeInViewport();
    // The long tag's whole name shows, wrapped inside its chip.
    await expect(longChip).toBeVisible();
    expect(await longChip.evaluate((chip) => chip.scrollWidth <= chip.clientWidth && chip.clientHeight > 24)).toBe(true);
    await checkpoint(owner, `feedback-tags-phone-${colorScheme}`);
  }
  await owner.emulateMedia({ colorScheme: "light" });
  await owner.setViewportSize({ width: 1280, height: 720 });

  // The tabs and the search keep it.
  await owner.getByRole("navigation", { name: "Statuses" }).getByRole("link", { name: /^All/ }).click();
  await owner.waitForURL((url) => url.searchParams.get("status") === "all" && url.searchParams.get("tags") === `${billing.id},${mobile.id}`);
  await owner.getByRole("searchbox", { name: "Search feedback" }).fill("mode");
  await owner.getByRole("searchbox", { name: "Search feedback" }).press("Enter");
  await owner.waitForURL((url) => url.searchParams.get("q") === "mode");
  expect(new URL(owner.url()).searchParams.get("tags")).toBe(`${billing.id},${mobile.id}`);
  await expect(titles).toHaveText(["Offline mode"]);

  // An id the project doesn't have (a deleted tag's) is left out.
  await owner.goto(`/app/${slug}/feedback?tags=gone,${billing.id}`);
  await expect(titles).toHaveText(["Invoices as PDF"]);
  await expect(owner.getByRole("button", { name: "Billing (tag)" })).toBeVisible();
  // Only such ids: no filter.
  await owner.goto(`/app/${slug}/feedback?tags=gone`);
  await expect(titles).toHaveCount(3);
  await expect(owner.getByRole("button", { name: "Tags", exact: true })).toBeVisible();

  // A tag on no posts: none match, and the menu's counts stay the project's.
  const unused = await api("/tags", { name: "Unused" });
  await owner.goto(`/app/${slug}/feedback?tags=${unused.id}`);
  await expect(owner.getByText("No posts match")).toBeVisible();
  await expect(owner.getByRole("link", { name: /^All posts/ })).toContainText("3");
  await owner.goto(`/app/${slug}/feedback?tags=gone,${billing.id}`);

  // Cleared: every post again.
  await owner.getByRole("button", { name: "Billing (tag)" }).click();
  await expect(owner.getByRole("menuitemcheckbox", { name: "Billing" })).toBeChecked();
  await checkpoint(owner, "feedback-tags-menu", { fullPage: false });
  await owner.getByRole("menuitem", { name: "Clear" }).click();
  await owner.waitForURL((url) => !url.searchParams.has("tags"));
  await expect(titles).toHaveCount(3);
  await expect(owner.getByRole("button", { name: "Tags", exact: true })).toBeVisible();

  // An address with more tags than the list takes (52 with Enterprise… and Unused): the first 50 by name, and ticking a 51st is off.
  const more = await Promise.all(Array.from({ length: 48 }, (_, i) => api("/tags", { name: `Area ${String(i).padStart(2, "0")}` })));
  await owner.goto(`/app/${slug}/feedback?tags=${[billing, enterprise, mobile, unused, ...more].map((tag) => tag.id).join(",")}`);
  await expect(titles).toHaveText(["Invoices as PDF"]);
  await owner.getByRole("button", { name: /^Tags 50 / }).click();
  await expect(owner.getByRole("menuitemcheckbox", { name: "Mobile" })).not.toBeChecked();
  await expect(owner.getByRole("menuitemcheckbox", { name: "Mobile" })).toBeDisabled();
});
