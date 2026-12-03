import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL, portalUrl } from "./env";
import { apiFor, createProject, signUp } from "./helpers";

test("Reporting's Broken links lists a link to a missing article, opens its fixes, and drops it once the article exists", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const missing = `${portalUrl(slug)}/docs/refund-policy`;
  const { slug: guide } = await api("/articles", {
    title: "Billing guide",
    content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "The refund policy", marks: [{ type: "link", attrs: { href: missing } }] }] }] },
  });
  await api(`/articles/${guide}/publish`, {});

  // A check under way (the hourly job's, held here): the page says so, and reads itself again until it ends.
  const hold = (running: boolean) =>
    query(
      `INSERT INTO link_check ("projectId", "runningSince") SELECT id, CASE WHEN $2 THEN now() AT TIME ZONE 'UTC' END FROM project WHERE slug = $1
       ON CONFLICT ("projectId") DO UPDATE SET "runningSince" = EXCLUDED."runningSince"`,
      [slug, running],
    );
  await hold(true);
  // The project's live stream refreshes the page once as it opens: after that, only the page's own re-reads can show the check ended.
  const streamRefresh = owner.waitForRequest((request) => new URL(request.url()).pathname.endsWith("/reporting/broken-links") && "rsc" in request.headers());
  await owner.goto(`/app/${slug}/reporting/broken-links`);
  await streamRefresh;
  await expect(owner.getByRole("status")).toHaveText("Checking…");
  await expect(owner.getByRole("button", { name: "Check now" })).toBeDisabled();
  await hold(false);
  await expect(owner.getByRole("status")).toHaveText("");
  await expect(owner.getByRole("button", { name: "Check now" })).toBeEnabled();
  await owner.getByRole("button", { name: "Check now" }).click();
  const row = owner.getByRole("list", { name: "Broken links" }).getByRole("listitem");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(missing);
  await expect(row).toContainText("Missing page · in “Billing guide”");
  await expect(owner.getByRole("status").filter({ hasText: "Checked" })).toBeVisible();
  for (const scheme of ["light", "dark"] as const) {
    await owner.emulateMedia({ colorScheme: scheme });
    await owner.setViewportSize({ width: 1280, height: 720 });
    await checkpoint(owner, `broken-links-desktop-${scheme}`);
    await owner.setViewportSize({ width: 390, height: 844 });
    await checkpoint(owner, `broken-links-phone-${scheme}`);
  }
  await owner.setViewportSize({ width: 1280, height: 720 });
  await owner.emulateMedia({ colorScheme: "light" });

  await row.getByRole("link", { name: "Add redirect for" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/domain`);
  await owner.goBack();
  await row.getByRole("link", { name: "Edit article “Billing guide”" }).click();
  await owner.waitForURL(`**/app/${slug}/docs/${guide}`);

  // The missing article written: the next check finds nothing broken.
  const { slug: written } = await api("/articles", { title: "Refund policy", body: "Refunds within 30 days." });
  await api(`/articles/${written}/publish`, {});
  expect(written).toBe("refund-policy");
  await owner.goto(`/app/${slug}/reporting/broken-links`);
  await owner.getByRole("button", { name: "Check now" }).click();
  await expect(owner.getByText("No broken links", { exact: true })).toBeVisible();
  await expect(row).toHaveCount(0);
});
