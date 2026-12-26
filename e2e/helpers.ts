import { randomInt, randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";

import { type Browser, expect, type Locator, type Page, type Request, type Route } from "@playwright/test";

import { APP_URL, CLOUD_URL, portalUrl, TRIAL_URL } from "./env";
import { latestEmailTo, linkIn } from "./mail";

export type TestPage = Page & { email: string; ip: string };

/**
 * A new browser session for one person. Each gets its own client IP (Better Auth
 * reads a single-address X-Forwarded-For), so journeys running in parallel don't
 * share its per-IP sign-up limit.
 */
export async function newPerson(browser: Browser, baseUrl: string): Promise<Page & { ip: string }> {
  const ip = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
  const context = await browser.newContext({ baseURL: baseUrl, extraHTTPHeaders: { "x-forwarded-for": ip } });
  const page = await context.newPage();
  const slowdown = Number(process.env.E2E_CPU_THROTTLE ?? 1);
  if (slowdown > 1) {
    const client = await context.newCDPSession(page);
    await client.send("Emulation.setCPUThrottlingRate", { rate: slowdown });
  }
  return Object.assign(page, { ip });
}

/** A new browser session that signed up at `baseUrl` (the app, or a portal: on the app, and back to it). */
export async function signUp(
  browser: Browser,
  baseUrl: string,
  name: string,
  email = `e2e-${randomUUID()}@example.com`,
): Promise<TestPage> {
  const page = await newPerson(browser, baseUrl);
  // The app's sign-up, or from a portal the same (its sign-up's "Use a password instead"), and back.
  await page.goto([APP_URL, CLOUD_URL, TRIAL_URL].includes(baseUrl) ? "/app/auth/sign-up" : "/continue?sign-up=1");
  await fillSignUp(page, name, email);
  await page.waitForURL((url) => url.pathname !== "/app/auth/sign-up");
  if (new URL(page.url()).pathname === "/app/auth/continue") {
    await backToPortal(page);
  }
  return Object.assign(page, { email });
}

/** On the app's "Continue to <project>" (a portal sent them to sign in there): back to the portal, signed in. */
export async function backToPortal(page: Page) {
  const app = new URL(page.url()).origin;
  await page.getByRole("button", { name: /^Continue as / }).click();
  await page.waitForURL((url) => url.origin !== app);
}

/**
 * On a portal's sign-in page: "Use a password instead" signs in on the app (passwords are typed only there, never on a
 * host a portal's team may run) and comes back to the portal.
 */
export async function signInWithPassword(page: Page, email: string, password = "correct horse battery staple") {
  await page.getByRole("link", { name: "Use a password instead" }).click();
  await expect(page.getByText(/^Sign in to continue to /)).toBeVisible();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/app/auth/continue");
  await backToPortal(page);
}

/**
 * Fills and submits the sign-up form on the current page (the email may be prefilled), then opens the emailed link that
 * verifies the address and signs in (server/auth/auth.ts). From a portal, that link comes back through a new handoff: its
 * "Continue as" goes on to the app's "Continue as" button (backToPortal), as before verifying.
 */
export async function fillSignUp(page: Page, name: string, email?: string) {
  await page.getByLabel("Name").fill(name);
  if (email) {
    await page.getByLabel("Email").fill(email);
  }
  const address = await page.getByLabel("Email").inputValue();
  await page.getByLabel("Password").fill("correct horse battery staple");
  // "Start free trial" on a cloud with trials (TRIAL_URL).
  await page.getByRole("button", { name: /^(Sign up|Start free trial)$/ }).click();
  await expect(page.getByText("Check your email")).toBeVisible();
  const verify = new URL("/api/auth/verify-email", page.url()).href;
  await page.goto(linkIn(await latestEmailTo(address, { subject: /^Verify your email/ }), verify));
  const landed = new URL(page.url());
  if (landed.pathname === "/app/auth/continue" && landed.searchParams.has("mac")) {
    await page.getByRole("link", { name: /^Continue as / }).click();
    await page.waitForURL((url) => url.pathname === "/app/auth/continue" && url.searchParams.has("state"));
  }
}

/**
 * One of the app's saves (a tRPC mutation), sent as the page of whoever's signed in on `page` sends it, and its answer:
 * for a journey's setup, where the screen it's saved from is another journey's.
 */
async function save<Answer>(page: Page, procedure: string, input: object) {
  const response = await page.request.post(`/api/trpc/${procedure}`, { headers: { "sec-fetch-site": "same-origin" }, data: { json: input } });
  expect(response.ok(), `${procedure}: ${await response.text()}`).toBe(true);
  return ((await response.json()) as { result: { data: { json: Answer } } }).result.data.json;
}

/** Creates a project and opens its Home. In one request: /app/new's form, and skipping the first run's setup, are feedback.spec.ts's. */
export async function createProject(page: Page, name: string, slug: string) {
  await save(page, "projects.create", { name, slug });
  await page.goto(`/app/${slug}`);
}

/** Turns the widget's Messages on: Settings → Widget's Tabs (chat's one switch), saved. */
export async function turnOnMessages(page: Page, slug: string) {
  await page.goto(`/app/${slug}/settings/widget`);
  await page.getByRole("switch", { name: "Messages", exact: true }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Widget saved")).toBeVisible();
}

/** The first run's setup, right after "Create project" (first-run.spec.ts goes through it): skipped, to Home. */
export async function skipSetup(page: Page, slug: string) {
  await page.waitForURL(`**/app/${slug}/setup`);
  await page.getByRole("link", { name: "Skip setup" }).click();
  await page.waitForURL(`**/app/${slug}`);
}

/** Posts an idea on the portal board that's open: its New idea, then the dialog's form. */
export async function postFeedback(page: Page, title: string) {
  await page.getByRole("button", { name: "New post" }).click();
  const dialog = page.getByRole("dialog", { name: "Share an idea" });
  await dialog.getByLabel("Title").fill(title);
  await dialog.getByRole("button", { name: "Submit post" }).click();
  await expect(page.getByRole("link", { name: title })).toBeVisible({ timeout: 15_000 });
}

/**
 * Makes an API key named `name` for project `slug` and gives it: read and write unless `write` is false. In one request:
 * MCP & API's Create key dialog is api.spec.ts's.
 */
export async function createApiKey(team: Page, slug: string, name: string, { write = true } = {}) {
  return (await save<{ key: string }>(team, "apiKeys.create", { project: slug, name, scope: write ? "WRITE" : "READ" })).key;
}

/** A read and write API key for project `slug`, and a call to the API with it (a POST unless `method` says otherwise). */
export async function apiFor(team: Page, slug: string) {
  const key = await createApiKey(team, slug, "Help test");
  return async (path: string, body?: object, method = "POST") => {
    const response = await fetch(`${APP_URL}/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.ok).toBe(true);
    // What the API's answers that tests read carry: an id and slug (articles, collections), a number (posts, changelog entries).
    return (await response.json()) as { id: string; slug: string; number: number };
  };
}

/**
 * A row of tabs or pills (`FilterPills`) on one line however narrow the window, the page no wider than it, and the current tab
 * scrolled into the row's view.
 */
export async function expectOneRowOfTabs(page: Page, tabs: Locator) {
  const row = (await tabs.boundingBox())!;
  expect(row.height).toBeLessThanOrEqual((await tabs.getByRole("link").first().boundingBox())!.height + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  const current = tabs.locator("[aria-current]");
  // Scrolled there once the page has loaded its scripts.
  await expect
    .poll(async () => {
      const box = (await current.boundingBox())!;
      return box.x >= row.x - 1 && box.x + box.width <= row.x + row.width + 1;
    })
    .toBe(true);
}

/**
 * The next toast that says exactly `text`; ask for it before the step that brings it. Toasts already on screen don't
 * count: two saves in a row leave two "Saved" there, and the first one's says nothing about the second.
 */
export async function nextToast(page: Page, text: string) {
  await page.locator("[data-sonner-toast]").evaluateAll((shown) => shown.forEach((toast) => toast.setAttribute("data-seen", "")));
  return page.locator("[data-sonner-toast]:not([data-seen])").getByText(text, { exact: true });
}

/** One of the Inbox's views in its section pane (`name` with its count). */
export async function moreView(page: Page, name: string | RegExp) {
  return page.getByRole("navigation", { name: "Inbox", exact: true }).getByRole("link", { name });
}

/** That one of the Inbox's views (`name` with its count) is there, once it is (the counts come with a refresh). */
export async function expectMoreView(page: Page, name: string | RegExp) {
  await expect(await moreView(page, name)).toBeVisible();
}

/** A grey PNG `width` by `height` pixels. */
export function png(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => (bytes.reduce((c, byte) => crcTable[(c ^ byte) & 0xff] ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8); // 8-bit greyscale
  // Each row: filter byte 0, then a grey pixel per column.
  const rows = Buffer.alloc((width + 1) * height, 0x88);
  for (let row = 0; row < height; row++) rows[row * (width + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/**
 * Once the page has had its next round of intersection reports (one of its own), and two frames for what they change to
 * render: for checking that something watching where things are on screen (the phone bar's title) did nothing.
 */
export async function afterIntersections(page: Page) {
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      const round = new IntersectionObserver(() => {
        round.disconnect();
        resolve();
      });
      round.observe(document.body);
    });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

/** Opens every section of a conversation's details (their conversations and feedback, Activity, Attributes & links). */
export async function openPersonDetails(page: Page) {
  await page
    .locator(".inbox-detail-sections > details")
    .evaluateAll((sections) => sections.forEach((section) => { (section as HTMLDetailsElement).open = true; }));
}

/**
 * The page's next call to a tRPC procedure (`conversations.update`), batched or not: the save it waits for went through
 * tRPC (docs/plan.md, "One way in").
 */
export const trpcRequest = (page: Page, procedure: string) => page.waitForRequest((request) => callsTrpc(request, procedure));

/** Whether a request calls a tRPC procedure, batched or not. */
export const callsTrpc = (request: Request, procedure: string) => new URL(request.url()).pathname.split("/api/trpc/")[1]?.split(",").includes(procedure) ?? false;

/** Whether a request is one of the page's saves: a server action, or a tRPC mutation (a POST to /api/trpc). */
export const isSave = (request: Request) => request.method() === "POST" && (!!request.headers()["next-action"] || new URL(request.url()).pathname.includes("/api/trpc/"));

/**
 * Holds the page's saves (isSave) until the returned `release()` is called, so what a page shows while one runs (a
 * button that's off, still focused) is asserted without racing it.
 */
export async function holdActions(page: Page) {
  let letGo!: () => void;
  const held = new Promise<void>((resolve) => (letGo = resolve));
  const handler = async (route: Route) => {
    if (isSave(route.request())) await held;
    await route.fallback();
  };
  await page.route("**/*", handler);
  return async () => {
    letGo();
    await page.unroute("**/*", handler);
  };
}

/**
 * Replaces a rich text editor's text once Edit has put the keyboard in it: before then, the caret the editor puts at the
 * text's end as it starts would land on what's typed. Selected with the editor's own Select all, not the browser's
 * (fill's): ProseMirror, just after it takes the focus, puts back the caret it last read over a browser selection it
 * hasn't read yet.
 */
export async function replaceText(editor: Locator, text: string) {
  await expect(editor).toBeFocused();
  await editor.press("ControlOrMeta+a");
  await editor.page().keyboard.insertText(text);
  await expect(editor).toHaveText(text);
}

/**
 * Lets a held live stream (/api/live) open as one whose page may have missed something, so it refreshes the page: a page
 * that missed no Inbox change isn't refreshed (LiveRefresh), whatever else the test changed meanwhile.
 */
export async function openRefreshing(route: Route) {
  const url = new URL(route.request().url());
  url.searchParams.delete("heard");
  await route.fallback({ url: url.href });
}

/**
 * Holds the page's navigations and refreshes (router.refresh: an RSC request, not a prefetch) to addresses `what` matches,
 * until the function it returns is called.
 */
export async function holdNavigations(page: Page, what: RegExp) {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  await page.route(what, async (route) => {
    const headers = route.request().headers();
    if (headers["rsc"] && !headers["next-router-prefetch"]) {
      await held;
    }
    await route.fallback();
  });
  return async () => {
    release();
    await page.unroute(what);
  };
}

/**
 * How a piece of rich text looks, to compare an editor with the published page: its size, line height, colour, weight
 * and letter spacing. The app and the portal each have a palette of their own, so the colour is named by its part in
 * the page's: "reading" (the text's colour softened 82% toward the page: globals.css's `reading`), "text" (the text's
 * colour, a heading's), or the colour itself when it is neither.
 */
export const textLook = (text: Locator) =>
  text.evaluate((el) => {
    const probe = (colour: string) => {
      const i = document.body.appendChild(document.createElement("i"));
      i.style.color = colour;
      const computed = getComputedStyle(i).color;
      i.remove();
      return computed;
    };
    const style = getComputedStyle(el);
    const part = style.color === probe("color-mix(in oklch, var(--foreground) 82%, var(--background))") ? "reading" : style.color === probe("var(--foreground)") ? "text" : style.color;
    return [style.fontSize, style.lineHeight, part, style.fontWeight, style.letterSpacing];
  });

/** A colour token (`--muted`) as the browser resolves it on a page, written as a background's computed colour is. */
export const tokenFill = (page: Page, name: string) =>
  page.evaluate((token) => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.backgroundColor = `var(${token})`;
    const colour = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return colour;
  }, name);
