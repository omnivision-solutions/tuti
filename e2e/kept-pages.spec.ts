import { randomUUID } from "node:crypto";

import { APP_URL, portalUrl } from "./env";
import { expect, test } from "./fixtures";
import { apiFor, createProject, newPerson, signUp } from "./helpers";

/**
 * An article read again is sent as this server made it before, while nothing on it has changed (server/kept-pages.ts): as
 * a browser gets it, through Next.js, which the database test can't see. A page made anew says the route that made it.
 */
test("an article read again is the same working page, sent without making it anew, until it changes or isn't for everyone", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Kim Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/articles", { title: "Billing", body: "Pay by card." });
  await api("/articles/billing/publish", {});

  const reader = await newPerson(browser, portalUrl(slug));
  const errors: string[] = [];
  reader.on("pageerror", (error) => errors.push(error.message));
  const open = async () => {
    // Counted by the page itself once it runs, kept or not.
    const counted = reader.waitForResponse((response) => response.url().includes("/api/trpc/readerDocs.view"));
    const response = (await reader.goto("/help/billing"))!;
    const { "x-middleware-rewrite": madeBy, "content-type": type, "content-encoding": encoding, "cache-control": cache } = response.headers();
    const html = await response.text();
    await counted;
    return { html, madeAnew: madeBy !== undefined, type, encoding, cache };
  };
  const first = await open();
  expect(first.madeAnew).toBe(true);
  await open();
  const again = await open();
  expect(again.madeAnew).toBe(false);
  expect(again.html).toBe(first.html);
  expect([again.type, again.encoding]).toEqual([first.type, "gzip"]);
  // Never in the browser's or anyone's cache: each visit asks.
  expect(again.cache).toContain("no-store");
  await expect(reader.getByText("Pay by card.")).toBeVisible();

  await api("/articles/billing", { body: "Pay by invoice." }, "PATCH");
  await api("/articles/billing/publish-changes", {});
  const changed = await open();
  expect(changed.madeAnew).toBe(true);
  await expect(reader.getByText("Pay by invoice.")).toBeVisible();
  await open();
  expect((await open()).madeAnew).toBe(false);
  expect(errors).toEqual([]);

  await api("/portal", { access: "private" }, "PATCH");
  await reader.goto("/help/billing");
  await expect(reader).toHaveURL(/\/sign-in\?next=%2Fhelp%2Fbilling$/);
});
