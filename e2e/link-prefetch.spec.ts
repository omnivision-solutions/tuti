import { randomUUID } from "node:crypto";

import { type Locator, type Page } from "@playwright/test";

import { APP_URL, portalUrl } from "./env";
import { expect, test } from "./fixtures";
import { afterIntersections, apiFor, createProject, newPerson, signUp } from "./helpers";

/** The router's prefetches from now on, by path. */
function prefetches(page: Page) {
  const asked: string[] = [];
  page.on("request", (request) => request.headers()["next-router-prefetch"] && asked.push(new URL(request.url()).pathname));
  return asked;
}

/** Once the page has `link` running (React has it) and has been told what's in view, which is when Next.js's own Link prefetches. */
async function linksInView(page: Page, link: Locator) {
  await expect.poll(() => link.evaluate((element) => Object.keys(element).some((key) => key.startsWith("__reactProps")))).toBe(true);
  await afterIntersections(page);
}

test("a page asks for none of its links until one is clicked: on a portal's board, and in the Inbox after a live refresh too", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  await api("/conversations", { email: "e2e-asker@example.com", subject: "A discount?", body: "Do you have one for nonprofits?" });

  const visitor = await newPerson(browser, portalUrl(slug));
  const visitorAsked = prefetches(visitor);
  await visitor.goto("/feedback");
  const post = visitor.getByRole("main").getByRole("link", { name: "Dark mode" });
  await linksInView(visitor, post);
  // Nor as the pointer comes to it; the click opens it in the page as it is, not as a new one.
  await visitor.evaluate(() => Object.assign(window, { samePage: true }));
  await post.click();
  await expect(visitor.getByRole("heading", { name: "Dark mode", level: 1 })).toBeVisible();
  expect(await visitor.evaluate(() => "samePage" in window)).toBe(true);

  const ownerAsked = prefetches(owner);
  await owner.goto(`/app/${slug}/inbox`);
  const list = owner.getByRole("region", { name: "Conversations" });
  await linksInView(owner, list.getByRole("link", { name: /A discount\?/ }));
  await api("/conversations", { email: "e2e-other@example.com", subject: "CSV export", body: "It does nothing." });
  const other = list.getByRole("link", { name: /CSV export/ });
  await linksInView(owner, other);
  await other.click();
  await expect(owner.getByRole("heading", { name: "CSV export", level: 1 })).toBeVisible();
  // Each once its click has been answered, so whatever its links asked for before that is in.
  expect({ portal: visitorAsked, inbox: ownerAsked }).toEqual({ portal: [], inbox: [] });
});
