import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL, portalUrl } from "./env";
import { apiFor, createProject, signUp } from "./helpers";

test("Reporting's Broken links lists a link to a missing article, opens its fixes, and drops it once the article exists", async ({ browser }, testInfo) => {
  // Three checks, four screenshots and a few pages: past the default 30 seconds with 4× CPU throttling.
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const missing = `${portalUrl(slug)}/help/refund-policy`;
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
  // The page's reads (its server components, RSC) pass through here, so the journey can wait for the one that shows a check
  // ended (the save's own refresh, or one of the page's re-reads while a check runs) rather than for a timer.
  let waiting: { found: string; before: string | null; done: () => void }[] = [];
  await owner.route(
    (url) => url.pathname.endsWith("/reporting/broken-links"),
    async (route) => {
      if (!("rsc" in route.request().headers())) {
        return route.continue();
      }
      // One the page dropped (a newer read, the test ending) has nothing to wait for.
      const fetched = await route.fetch().then(async (response) => ({ response, read: await response.text() })).catch(() => null);
      if (!fetched) {
        return route.abort().catch(() => {});
      }
      const { response, read } = fetched;
      await route.fulfill({ response, body: read });
      waiting = waiting.filter(({ found, before, done }) =>
        read.includes("Checking…") || !read.includes(found) || (before !== null && read.includes(before)) ? true : (done(), false),
      );
    },
  );
  /**
   * The page's first read from now on with no check running, saying `found` and not `before` (the last check's end time, for one
   * finding the same): asserted after it, what it shows is on the page once it renders.
   */
  const checkEnded = (found: string, before: string | null = null) => new Promise<void>((done) => waiting.push({ found, before, done }));
  /** What the live region says once a check has ended: its result and when it ended. */
  const endedSaying = (result: string) => new RegExp(`^${result}\\. Checked at \\d\\d:\\d\\d:\\d\\d UTC$`);
  // The project's live stream refreshes the page once as it opens: after that, only the page's own re-reads can show the check ended.
  const streamRefresh = owner.waitForRequest((request) => new URL(request.url()).pathname.endsWith("/reporting/broken-links") && "rsc" in request.headers());
  await owner.goto(`/app/${slug}/reporting/broken-links`);
  await (await streamRefresh).response();
  await expect(owner.getByRole("status")).toHaveText("Checking…");
  await expect(owner.getByRole("button", { name: "Check now" })).toBeDisabled();
  let ended = checkEnded("Not checked yet");
  await hold(false);
  await ended;
  await expect(owner.getByRole("status")).toHaveText("");
  await expect(owner.getByRole("button", { name: "Check now" })).toBeEnabled();
  ended = checkEnded("1 broken link");
  await owner.getByRole("button", { name: "Check now" }).click();
  await ended;
  const row = owner.getByRole("list", { name: "Broken links" }).getByRole("listitem");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(missing);
  await expect(row).toContainText("Missing page · in “Billing guide”");
  await expect(owner.getByRole("status")).toHaveText(endedSaying("1 broken link"));
  await expect(owner.getByText(/^Checked /)).toBeVisible();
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
  // Settings → Help center's Old addresses, its old address filled in (the portal's path) and focus on the new one.
  await owner.waitForURL(`**/app/${slug}/settings/help-center?redirect=%2Fhelp%2Frefund-policy#redirects`);
  await expect(owner.getByLabel("Old address")).toHaveValue("/help/refund-policy");
  await expect(owner.getByLabel("New address")).toBeFocused();
  await owner.goBack();
  await row.getByRole("link", { name: "Edit article “Billing guide”" }).click();
  await owner.waitForURL(`**/app/${slug}/help-center/${guide}`);

  // Checked again with the same result: the live region still changes (its end time), so the check's end is read out.
  await owner.goto(`/app/${slug}/reporting/broken-links`);
  const first = (await owner.getByRole("status").textContent())!;
  expect(first).toMatch(endedSaying("1 broken link"));
  ended = checkEnded("1 broken link", first.slice(first.indexOf("Checked at")));
  await owner.getByRole("button", { name: "Check now" }).click();
  await ended;
  await expect(owner.getByRole("status")).toHaveText(endedSaying("1 broken link"));
  await expect(owner.getByRole("status")).not.toHaveText(first);

  // The missing article written: the next check finds nothing broken.
  const { slug: written } = await api("/articles", { title: "Refund policy", body: "Refunds within 30 days." });
  await api(`/articles/${written}/publish`, {});
  expect(written).toBe("refund-policy");
  await owner.goto(`/app/${slug}/reporting/broken-links`);
  ended = checkEnded("No broken links");
  await owner.getByRole("button", { name: "Check now" }).click();
  await ended;
  await expect(owner.getByRole("status")).toHaveText(endedSaying("No broken links"));
  await expect(row).toHaveCount(0);
  await owner.unrouteAll({ behavior: "ignoreErrors" });
});
