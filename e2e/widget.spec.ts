import { createHmac, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { expect, type Locator, type Page, type Request, type Route, test } from "./fixtures";
import pg from "pg";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL, portalUrl, SUPPORT_EMAIL_DOMAIN } from "./env";
import { apiFor, callsTrpc, createApiKey, createProject, holdNavigations, openPersonDetails, newPerson, png, postFeedback, replaceText, signInWithPassword, signUp, trpcRequest, turnOnMessages } from "./helpers";
import { rawEmail, receive } from "./inbound";
import { latestEmailTo, linkIn } from "./mail";
import { heldModelReply, modelRequests, nextDecision, nextModelReply, releaseModelReply } from "./model";
import { similar } from "./openai";

/** An HS256 SSO token, as a customer's app signs it (see docs/sso.md). */
function ssoToken(secret: string, claims: Record<string, unknown>) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${part({ alg: "HS256", typ: "JWT" })}.${part({ iat: now, exp: now + 60, jti: randomUUID(), ...claims })}`;
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}

// A customer's site: /<project> is a page with that project's widget script tag. With the
// project's SSO secret in `ssoSecrets`, its page signs its user in: TutiSettings.identify
// fetches a fresh token from /token/<project>, like a customer's own server would make one.
// `?hide-launcher` adds data-hide-launcher to the script tag, `?display=sidebar` (or inline)
// data-display, `?theme=dark` (or light, auto) data-theme, and each `?inline=<tab>` an inline mount at that tab (`?inline=`: the default).
const ssoSecrets = new Map<string, string>();

/** Escape closes the panel (before its page's scripts have run too). */
/**
 * One long item read in the panel, scrolled to its end: its Back link still in view, flush with the panel's top (its
 * row's what's there, not the item's text scrolled under it).
 */
async function backPinned(back: Locator) {
  const pinned = () =>
    back.evaluate((link) => {
      const panel = link.closest("[data-widget-scroll]")!;
      // Long enough to scroll away from it.
      if (panel.scrollHeight - panel.clientHeight < 100) {
        return "too short";
      }
      panel.scrollTo(0, panel.scrollHeight);
      const { left, top, width } = panel.getBoundingClientRect();
      return link.parentElement!.contains(document.elementFromPoint(left + width / 2, top + 2)) ? "pinned" : "covered";
    });
  await expect.poll(pinned).toBe("pinned");
  await expect(back).toBeInViewport();
}

/** Once the panel's move to another view (its animation) has finished: what's in the view can be clicked again. */
async function moved(page: Page) {
  await expect.poll(() => page.evaluate(() => document.activeViewTransition === null)).toBe(true);
}

/**
 * Picks `item` in one of Feedback's filters in the widget (its Board, Status or Sort pill's menu), opening their row with
 * the header's Filter where it's closed.
 */
async function pickFilter(widget: Pick<Page, "getByRole">, pill: "Board" | "Status" | "Sort", item: string | RegExp) {
  const filter = widget.getByRole("button", { name: "Filter" });
  await expect(filter).toBeEnabled();
  if ((await filter.getAttribute("aria-expanded")) !== "true") {
    await filter.click();
  }
  await widget.getByRole("group", { name: "Filter" }).getByRole("button", { name: new RegExp(`^${pill}`) }).click();
  await widget.getByRole("menuitemradio", { name: item }).click();
}

async function closeWithEscape(page: Page, panel: Locator) {
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
}

/**
 * Waits for a sheet to finish opening: its slide-in starts as `data-starting-style` goes (nothing runs before that) and
 * goes on for a moment after, when a click on its Close can land where the button was, not where it is.
 */
async function finishedOpening(sheet: Locator) {
  await expect(sheet).not.toHaveAttribute("data-starting-style");
  await expect.poll(() => sheet.evaluate((element) => element.getAnimations().length)).toBe(0);
}

/**
 * Counts, from now, the widget script's answers to the panel's "what had they seen?" that arrive while the panel
 * shows `view` (Home's "2 new", What's new's unread marks), so a journey can wait for that view's own answer before
 * saying something isn't marked: not another view's, nor text the server rendered before any answer came. In the
 * panel's page now and any it loads next (a link clicked before the page is hydrated loads a new one).
 */
const counting = new WeakSet<Page>();
async function seenAnswers(page: Page, view: "home" | "whats-new") {
  type Counted = { seenAnswers: string[]; seenCounting?: boolean };
  const count = () => {
    const counted = window as unknown as Counted;
    if (!counted.seenCounting) {
      counted.seenCounting = true;
      counted.seenAnswers = [];
      addEventListener("message", (event) => {
        if (event.data?.type === "tuti:seen-before") counted.seenAnswers.push(location.search.includes("tab=whats-new") ? "whats-new" : "home");
      });
    }
  };
  if (!counting.has(page)) {
    counting.add(page);
    await page.addInitScript(count);
  }
  const frame = () => page.frames().find((frame) => new URL(frame.url()).pathname === "/widget")!;
  await frame().evaluate(count);
  await frame().evaluate(() => void ((window as unknown as Counted).seenAnswers = []));
  return () => frame().evaluate((view) => (window as unknown as Counted).seenAnswers.filter((answer) => answer === view).length, view);
}

/** The email the customer's app gives for its signed-in user, per project. */
const samEmail = (project: string) => `e2e-sam-${project}@example.com`;
let site: Server;
test.beforeAll(async () => {
  site = createServer((request, response) => {
    const url = new URL(request.url!, "http://site");
    const path = url.pathname.slice(1);
    const word = (value: string) => value.replace(/[^a-z-]/g, "");
    const display = url.searchParams.get("display");
    const theme = url.searchParams.get("theme");
    const scriptAttributes =
      (url.searchParams.has("hide-launcher") ? " data-hide-launcher" : "") +
      (display ? ` data-display="${word(display)}"` : "") +
      (theme ? ` data-theme="${word(theme)}"` : "");
    const inline = url.searchParams
      .getAll("inline")
      .map((tab) => `<div data-tuti-inline="${word(tab)}" style="max-width: 480px"></div>`)
      .join("");
    if (path.startsWith("token/")) {
      response.setHeader("content-type", "text/plain");
      const project = path.slice("token/".length);
      response.end(ssoToken(ssoSecrets.get(project)!, { sub: "app-user-7", name: "Sam from Acme", email: samEmail(project) }));
      return;
    }
    // `?signed-out`: a page of the site's that signs nobody in.
    const identify = ssoSecrets.has(path) && !url.searchParams.has("signed-out")
      ? `<script>window.TutiSettings = { identify: () => fetch("/token/${path}").then((r) => r.text()) };</script>`
      : "";
    response.setHeader("content-type", "text/html");
    response.end(`<!doctype html><title>Customer site</title><h1>Customer site</h1>${inline}${identify}
      <script src="${APP_URL}/api/widget.js" data-project="${path}"${scriptAttributes} async></script>`);
  });
  await new Promise<void>((resolve) => site.listen(0, resolve));
});
test.afterAll(() => site.close());
const sitePage = (host: string, slug: string) => `http://${host}:${(site.address() as AddressInfo).port}/${slug}`;

type Sent = Parameters<typeof callsTrpc>[0];
/**
 * The panel trading `token` for a sign-in (widgetSession.signIn carrying it): not its other calls, such as its lists
 * reloading for whoever's signed in now, which can still be on their way from a step before.
 */
const trades = (token: string) => (request: Sent) => callsTrpc(request, "widgetSession.signIn") && !!request.postData()?.includes(token);
/** The panel's calls through the router (/api/trpc, batched or not). */
const PANEL_CALLS = "**/api/trpc/**";

test("a customer's site shows the widget: feedback and what's new", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  // The team publishes a changelog entry with an API key.
  const key = await createApiKey(owner, slug, "Widget test");
  const api = (path: string, body: object) =>
    fetch(`${APP_URL}/api/v1${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  // A cover, uploaded in the team's editor.
  const addCover = async (n: number, colour: string) => {
    await owner.goto(`/app/${slug}/changelog/${n}`);
    const scratch = await owner.context().newPage();
    await scratch.setContent(`<div id="cover" style="width:1200px;height:600px;background:${colour}"></div>`);
    const picture = await scratch.locator("#cover").screenshot();
    await scratch.close();
    const featured = owner.getByRole("group", { name: "Featured image" });
    await featured.locator('input[type="file"]').setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: picture });
    await expect(featured.getByRole("img")).toBeVisible();
    await owner.getByRole("button", { name: "Save", exact: true }).click();
    await expect(owner.getByText("Saved", { exact: true })).toBeVisible();
  };
  // An earlier announcement, ten quiet entries after it (the announcements still show in Updates: they're what the dot is
  // about; the last quiet one with a cover), then the latest.
  expect((await api("/changelog", { title: "Faster search", body: "Results as you type." })).ok).toBe(true);
  expect((await api("/changelog/1/publish", {})).ok).toBe(true);
  for (let n = 2; n <= 11; n++) {
    expect((await api("/changelog", { title: `Quiet fix ${n}`, body: "Small things." })).ok).toBe(true);
    if (n === 11) {
      await addCover(n, "#0ea5e9");
    }
    expect((await api(`/changelog/${n}/publish`, { announce: false })).ok).toBe(true);
  }
  // Long enough to be cut to two lines on its card.
  const darkModeBody = `Switch themes from your profile menu. ${"Every screen follows your system's setting until you pick one. ".repeat(6)}`;
  expect((await api("/changelog", { title: "Dark mode is here", body: darkModeBody, tags: ["new"] })).ok).toBe(true);
  await addCover(12, "#1d4ed8");
  expect((await api("/changelog/12/publish", {})).ok).toBe(true);

  const ada = await signUp(browser, portalUrl(slug), "Ada");
  await ada.goto("/feedback/feature-requests");
  await postFeedback(ada, "Dark mode");

  // On another site the portal's cookies aren't sent, so the widget asks to sign in (in a new tab).
  await ada.goto(sitePage("customer.localhost", slug));
  const launcher = ada.getByRole("button", { name: "Feedback" });
  // The entry was announced, and this browser hasn't seen it: the button says so.
  await expect(launcher).toHaveAccessibleName("Feedback, new updates");
  await checkpoint(ada, "widget-new-updates");
  await launcher.click();
  await expect(launcher).toHaveAttribute("aria-expanded", "true");
  const widget = ada.frameLocator('iframe[title="Feedback"]');
  // It opens at Home: a way into each part.
  await expect(widget.getByText("How can we help?")).toBeVisible();
  // The tabs at the bottom (no Help center or Messages: there are no articles and the inbox is off), then the badge.
  const tabs = widget.getByRole("navigation", { name: "Widget" });
  await expect(tabs.getByRole("link")).toHaveText(["Home", "Feedback", "Updates"]);
  await expect(widget.getByRole("link", { name: /Powered by/ })).toHaveAttribute(
    "href",
    "https://tuti.so/?utm_source=widget&utm_medium=powered_by&utm_campaign=badge",
  );
  // Home's card: the latest update and how many are new to this browser (the announcement; quiet ones aren't news);
  // See all opens Updates, the update opens in the panel.
  const whatsNewCard = widget.getByRole("region", { name: "Latest update" });
  await expect(whatsNewCard.getByRole("link", { name: /^See all/ })).toHaveAttribute("href", "/widget?tab=whats-new");
  await expect(whatsNewCard.getByRole("link", { name: /Dark mode is here/ })).toHaveAttribute("href", /^\/widget\?tab=whats-new&entry=/);
  await expect(whatsNewCard).toContainText("2 new");
  await checkpoint(ada, "widget-home");
  // Feedback: anyone may read the trending ideas; voting and posting sign in on the portal, in a new tab.
  await tabs.getByRole("link", { name: "Feedback" }).click();
  const ideas = widget.getByRole("region", { name: "Ideas" });
  // An idea opens in the panel; its vote box signs in on the portal, in a new tab.
  await expect(ideas.getByRole("link", { name: "Dark mode" })).not.toHaveAttribute("target");
  await expect(ideas.getByRole("link", { name: "Sign in to vote (1 vote)" })).toHaveAttribute("target", "_blank");
  await checkpoint(ada, "widget-feedback-signed-out");
  // Typing an idea shows the similar ones, to vote on instead. One board without words of its own: "Share an idea" opens its form.
  await widget.getByRole("button", { name: "Share an idea" }).click();
  await expect(widget.getByLabel("Title")).toBeFocused();
  await widget.getByLabel("Title").fill("Dark mode");
  const similarIdeas = widget.getByRole("status").filter({ hasText: "Already posted? Vote on it instead:" });
  await expect(similarIdeas.getByRole("link", { name: "Sign in to vote (1 vote)" })).toBeVisible();
  await checkpoint(ada, "widget-feedback-similar-signed-out");
  await ada.emulateMedia({ colorScheme: "dark" });
  await checkpoint(ada, "widget-feedback-similar-signed-out-dark");
  await ada.emulateMedia({ colorScheme: "light" });
  // Posting comes back to the board on the portal, with the title typed (only that: no details box to lose).
  await expect(widget.getByRole("textbox", { name: "Details" })).toHaveCount(0);
  const [boardTab] = await Promise.all([ada.waitForEvent("popup"), widget.getByRole("button", { name: "Sign in to post" }).click()]);
  await boardTab.waitForURL(/\/sign-in\?/);
  const params = new URL(boardTab.url()).searchParams;
  expect([params.get("next"), params.get("title")]).toEqual(["/feedback/feature-requests", "Dark mode"]);
  await boardTab.close();

  // Someone not signed in votes: signing in, in the new tab, opens the idea, where the vote counts; the panel shows it.
  const bea = await signUp(browser, portalUrl(slug), "Bea");
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(sitePage("customer.localhost", slug));
  await visitor.getByRole("button", { name: "Feedback" }).click();
  const visitorPanel = visitor.frameLocator('iframe[title="Feedback"]');
  const visitorIdeas = visitorPanel.getByRole("region", { name: "Ideas" });
  await visitorPanel.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  const [ideaTab] = await Promise.all([visitor.waitForEvent("popup"), visitorIdeas.getByRole("link", { name: "Sign in to vote (1 vote)" }).click()]);
  // Its script loaded, so the form signs in rather than sending itself as a page's address.
  await ideaTab.waitForLoadState("load");
  await signInWithPassword(ideaTab, bea.email);
  await ideaTab.getByRole("button", { name: "Upvote (1 vote)" }).click();
  await expect(ideaTab.getByRole("button", { name: "Upvoted (2 votes)" })).toBeVisible();
  await visitor.reload();
  await visitor.getByRole("button", { name: "Feedback" }).click();
  await visitorPanel.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await expect(visitorIdeas.getByRole("link", { name: "Sign in to vote (2 votes)" })).toBeVisible();
  await checkpoint(visitor, "widget-feedback-vote-counted");
  await visitor.emulateMedia({ colorScheme: "dark" });
  await checkpoint(visitor, "widget-feedback-vote-counted-dark");
  await Promise.all([visitor.context().close(), bea.context().close()]);

  // The form's Back link, to the list and its tabs.
  await widget.getByRole("link", { name: "Back" }).click();
  await tabs.getByRole("link", { name: "Home" }).click();
  await whatsNewCard.getByRole("link", { name: /^See all/ }).click();
  // The latest as a card: its date, "New" while it's unread, the title, the cover, two lines of it and its reactions.
  const darkMode = widget.getByRole("article", { name: "Dark mode is here" });
  await expect(darkMode.getByText("New", { exact: true })).toBeVisible();
  const cover = darkMode.locator("img");
  await expect(cover).toBeVisible();
  await expect.poll(() => cover.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
  // The first cover loads at once, those under it as they scroll near.
  await expect(cover).toHaveAttribute("loading", "eager");
  const excerpt = darkMode.getByText(/^Switch themes from your profile menu\./);
  await expect(excerpt).toBeVisible();
  const lines = await excerpt.evaluate((p) => ({ height: p.clientHeight, full: p.scrollHeight, line: parseFloat(getComputedStyle(p).lineHeight) }));
  expect(lines.height).toBeCloseTo(2 * lines.line, 0);
  expect(lines.full).toBeGreaterThan(lines.height);
  // Signed in only on the portal, not by this site: shown, but not hers to give.
  await expect(darkMode.getByRole("button", { name: /^React with 🎉/ })).toBeDisabled();
  // As pills with the emoji in full colour, not greyed out.
  await expect(darkMode.getByRole("button", { name: /^React with 🎉/ }).locator("span").first()).toHaveCSS("filter", "none");
  // Every other one as the same card, newest first: an earlier one with its cover and reactions too; the other
  // announcement (older than the ten newest, listed all the same) "New" too, without a cover as it has none; quiet ones
  // not news.
  const cards = widget.getByRole("article");
  await expect(cards).toHaveCount(11);
  await expect(cards.first()).toHaveAccessibleName("Dark mode is here");
  const fasterSearch = cards.last();
  await expect(fasterSearch).toHaveAccessibleName("Faster search");
  await expect(fasterSearch.getByText("New", { exact: true })).toBeVisible();
  await expect(fasterSearch.getByText("Results as you type.")).toBeVisible();
  await expect(fasterSearch.locator("img")).toHaveCount(0);
  const quiet = widget.getByRole("article", { name: "Quiet fix 11" });
  await expect(quiet.locator("img")).toBeVisible();
  await expect(quiet.locator("img")).toHaveAttribute("loading", "lazy");
  await expect(quiet.getByRole("button", { name: /^React with 🎉/ })).toBeVisible();
  await expect(quiet.getByText("New", { exact: true })).toHaveCount(0);
  // Its own tab, lit, under the tab's header (the project's name, on the panel's surface).
  await expect(widget.locator("header").getByText("Acme", { exact: true })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Updates" })).toHaveAttribute("aria-current", "page");
  const backHome = tabs.getByRole("link", { name: "Home" });
  await checkpoint(ada, "widget-whats-new");
  // Seen now, here and after a reload.
  await expect(launcher).toHaveAccessibleName("Feedback");
  // Its card opens it in the panel, the way back to the list above it.
  // The panel widens for it, and narrows back on the list.
  const panelWidth = async () => (await ada.locator("#tuti-widget").boundingBox())?.width;
  expect(await panelWidth()).toBe(400);
  await darkMode.getByRole("link", { name: "Dark mode is here", exact: true }).click();
  await expect(widget.getByRole("heading", { level: 1, name: "Dark mode is here" })).toBeVisible();
  await expect.poll(panelWidth).toBe(560);
  // Without the tab bar while reading (Back is the way out), the cover short enough to show the title and text under it.
  await expect(tabs).toHaveCount(0);
  const entryCover = widget.getByRole("img", { name: "Dark mode is here" });
  await expect.poll(() => entryCover.evaluate((img) => img.getBoundingClientRect().height)).toBeLessThanOrEqual(192);
  // At its top, under its own header: ‹ back to Updates, its title (Updates), its portal page in a new tab, Close; not the tab's
  // (the project's name) and no Back row.
  await expect(widget.getByRole("link", { name: "Updates", exact: true })).toBeInViewport();
  const entryHeader = widget.locator("header").filter({ has: widget.getByRole("link", { name: "Updates", exact: true }) });
  await expect(entryHeader.getByRole("link")).toHaveCount(2);
  await expect(entryHeader.locator("p")).toHaveText("Updates");
  await expect(entryHeader.getByRole("link", { name: "Open in new tab" })).toHaveAttribute("target", "_blank");
  await expect(entryHeader.getByRole("link", { name: "Open in new tab" })).toHaveAttribute("href", /\/changelog\/dark-mode-is-here$/);
  await expect(entryHeader.getByRole("button", { name: "Close" })).toBeVisible();
  await expect(widget.getByRole("button", { name: "Close" })).toHaveCount(1);
  await expect(widget.getByText("Acme", { exact: true })).toHaveCount(0);
  await expect(widget.getByText("Every screen follows your system's setting until you pick one.").first()).toBeVisible();
  // Its reactions: signed in only on the portal, not by this site, so they're shown but not hers to give.
  await expect(widget.getByRole("button", { name: /^React with 🎉/ })).toBeDisabled();
  await checkpoint(ada, "widget-whats-new-entry");
  await ada.emulateMedia({ colorScheme: "dark" });
  await checkpoint(ada, "widget-whats-new-entry-dark");
  await ada.emulateMedia({ colorScheme: "light" });
  // Not unread any more, once the widget's script has said what this browser has seen.
  const answers = await seenAnswers(ada, "whats-new");
  await widget.getByRole("link", { name: "Updates", exact: true }).click();
  await expect(darkMode).toBeVisible();
  await expect.poll(panelWidth).toBe(400);
  await expect(tabs).toBeVisible();
  await expect.poll(answers).toBeGreaterThan(0);
  await expect(darkMode.getByText("New", { exact: true })).toHaveCount(0);
  await expect(fasterSearch.getByText("New", { exact: true })).toHaveCount(0);
  // Home and the list, dark and on a phone.
  await ada.emulateMedia({ colorScheme: "dark" });
  await checkpoint(ada, "widget-whats-new-dark");
  const answered = await seenAnswers(ada, "home");
  await backHome.click();
  await expect(widget.getByText("How can we help?")).toBeVisible();
  await expect.poll(answered).toBeGreaterThan(0);
  await expect(whatsNewCard).not.toContainText(/\d+ new/);
  await checkpoint(ada, "widget-home-dark");
  await ada.setViewportSize({ width: 390, height: 844 });
  await checkpoint(ada, "widget-home-phone-dark");
  await ada.emulateMedia({ colorScheme: "light" });
  await checkpoint(ada, "widget-home-phone");
  // Each view starts at its top: on a short screen, Home scrolled down, then Updates.
  await ada.setViewportSize({ width: 390, height: 320 });
  const scroller = widget.locator("[data-widget-scroll]");
  const scrolledBy = await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop;
  });
  expect(scrolledBy).toBeGreaterThan(0);
  await whatsNewCard.click();
  await expect(widget.getByRole("heading", { name: "Dark mode is here" })).toBeAttached();
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(0);
  await expect(widget.getByRole("article").first()).toBeInViewport();
  await ada.setViewportSize({ width: 390, height: 844 });
  await expect(widget.getByRole("heading", { name: "Dark mode is here" })).toBeVisible();
  await checkpoint(ada, "widget-whats-new-phone");
  await ada.emulateMedia({ colorScheme: "dark" });
  await checkpoint(ada, "widget-whats-new-phone-dark");
  await ada.emulateMedia({ colorScheme: "light" });
  // Before the panel's page has run its scripts (a slow phone), its Close and Escape work all the same.
  let load!: () => void;
  const loaded = new Promise<void>((resolve) => (load = resolve));
  await ada.route("**/_next/static/chunks/**/*.js", async (route) => {
    await loaded;
    await route.fallback();
  });
  await ada.reload();
  await expect(launcher).toHaveAccessibleName("Feedback");
  await launcher.click();
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await expect(widget.getByRole("button", { name: "Share an idea" })).toBeVisible();
  // Still held: the page isn't up, so the loader's own Close stands in for the panel's (on a phone).
  await expect(ada.locator('#tuti-widget > button[aria-label="Close"]')).toBeVisible();

  // Escape closes it and gives focus back to the button.
  await closeWithEscape(ada, ada.locator("#tuti-widget"));
  await expect(launcher).toBeFocused();
  // So does its Close (wide, where the loader has none of its own).
  await ada.setViewportSize({ width: 1280, height: 720 });
  await launcher.click();
  await widget.getByRole("button", { name: "Close" }).click();
  await expect(ada.locator("#tuti-widget")).toBeHidden();
  await expect(launcher).toBeFocused();
  load();

  // On the portal's own site (another port of the same host) the session comes along:
  // post, with suggestions while typing.
  await ada.context().addInitScript(recordMoves);
  await ada.goto(sitePage(`${slug}.localhost`, slug));
  await ada.getByRole("button", { name: "Feedback" }).click();
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  const moves = () => widget.locator("body").evaluate(() => (window as unknown as { recorded: Moves }).recorded);
  await expect(widget.getByRole("button", { name: "Share an idea" })).toBeVisible();
  await expect.poll(() => widget.locator("body").evaluate(() => document.activeViewTransition === null)).toBe(true);
  const movesBefore = (await moves()).moves.length;
  await widget.getByRole("button", { name: "Share an idea" }).click();
  // The form's own move, then none as the router follows the address it set (changing only what's inside the screen):
  // a move then would hold that commit, and what's typed meanwhile wouldn't reach the form.
  await expect.poll(async () => (await moves()).replaced.some((address) => address.includes("new="))).toBe(true);
  await expect.poll(() => widget.locator("body").evaluate(() => document.activeViewTransition === null)).toBe(true);
  expect((await moves()).moves).toHaveLength(movesBefore + 1);
  await widget.getByLabel("Title").fill("Dark mode");
  const suggestions = widget.getByRole("status").filter({ hasText: "Already posted? Vote on it instead:" });
  await expect(suggestions.getByRole("link", { name: /Dark mode/ })).toHaveAttribute("target", "_blank");
  await checkpoint(ada, "widget-similar-while-typing");
  await widget.getByLabel("Title").fill("Export to CSV");
  // With an image, uploaded through tRPC from the widget (its own provider, for the portal's signed-in reader).
  const uploaded = trpcRequest(ada, "uploads.create");
  // The details editor's image input (it takes several; "Attach an image", the screenshot's, takes one).
  await widget.locator('input[type="file"][multiple]').setInputFiles({ name: "csv.png", mimeType: "image/png", buffer: await ada.screenshot({ clip: { x: 0, y: 0, width: 200, height: 120 } }) });
  await uploaded;
  const inEditor = widget.getByRole("textbox", { name: "Details" }).locator("img");
  await expect.poll(() => inEditor.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
  await widget.getByRole("button", { name: "Post", exact: true }).click();
  await expect(widget.getByText("Feedback posted")).toBeVisible();
  await checkpoint(ada, "widget-posted");
  // Mine: what she posted and voted for.
  await pickFilter(widget, "Sort", "Mine");
  await expect(ideas.getByRole("link")).toHaveText(["Export to CSV", "Dark mode"]);
  // Each with where it stands.
  await expect(ideas.getByRole("listitem").first()).toContainText("Open");
  await checkpoint(ada, "widget-feedback-mine");
  await ada.emulateMedia({ colorScheme: "dark" });
  await checkpoint(ada, "widget-feedback-mine-dark");
  await ada.emulateMedia({ colorScheme: "light" });

  await widget.getByRole("button", { name: "Close" }).click();
  await expect(ada.locator("#tuti-widget")).toBeHidden();
  await ada.goto("/feedback/feature-requests");
  await expect(ada.getByRole("link", { name: "Export to CSV" })).toBeVisible();

  // Signed in on the portal, the announcement is new to her (what a browser saw on another
  // site isn't hers): Changelog says so until she's looked, then on every device.
  const changelogTab = ada.getByRole("navigation", { name: "Portal" }).getByRole("link", { name: /^Changelog/ });
  await expect(changelogTab).toContainText("New");
  await checkpoint(ada, "portal-changelog-new");
  // On a phone the parts are in the header's menu: its Changelog says so too.
  const laptop = ada.viewportSize()!;
  await ada.setViewportSize({ width: 390, height: 844 });
  await ada.getByRole("banner").getByRole("button", { name: "Menu" }).click();
  const menu = ada.getByRole("dialog", { name: "Menu" });
  await expect(menu.getByRole("navigation", { name: "Portal" }).getByRole("link", { name: /^Changelog/ })).toContainText("New");
  await ada.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await ada.setViewportSize(laptop);
  // On the changelog itself it isn't new any more, even before her visit is recorded (held here).
  let releaseSeen = () => {};
  let seenHeld = () => {};
  const held = new Promise<void>((resolve) => (seenHeld = resolve));
  await ada.route("**/api/trpc/changelog.seen**", async (route) => {
    await new Promise<void>((resolve) => {
      releaseSeen = resolve;
      seenHeld();
    });
    await route.continue();
  });
  await changelogTab.click();
  await expect(ada.getByRole("article", { name: "Dark mode is here" })).toBeVisible();
  await expect(changelogTab).toHaveText("Changelog");
  // Released only once it's actually held (the page may render before it sends the request).
  await held;
  const recorded = ada.waitForResponse((response) => response.url().includes("/api/trpc/changelog.seen"));
  releaseSeen();
  await recorded;
  await ada.unroute("**/api/trpc/changelog.seen**");
  const otherDevice = await (await browser.newContext({ storageState: await ada.context().storageState() })).newPage();
  await otherDevice.goto(`${portalUrl(slug)}/roadmap`);
  await expect(otherDevice.getByRole("navigation", { name: "Portal" }).getByRole("link", { name: /^Changelog/ })).toHaveText("Changelog");
  await otherDevice.context().close();

  // Other sites may frame the widget; the app, the portal's other pages (Customize's preview).
  const framing = async (path: string) => (await ada.request.get(path)).headers()["content-security-policy"];
  expect(await framing("/widget")).toBeUndefined();
  expect(await framing("/feedback/feature-requests")).toBe(`frame-ancestors ${new URL(APP_URL).origin}`);
});

test("the widget's Feedback filters by board, status and order and searches, kept in its address; its floating button posts in the board's own words", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  // A name with a word longer than a row: it wraps, never cut off.
  const longName = "Olive Owner Wolfeschlegelsteinhausenbergerdorffvoralternwarengewissenhaft";
  const owner = await signUp(browser, APP_URL, longName);
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  // A second board with its own words for posting (Boards → Edit), newer than Feature requests.
  await query(
    `INSERT INTO board (id, "projectId", slug, name, "postButton", "titlePlaceholder", "detailsPlaceholder", "createdAt", "updatedAt")
       SELECT $2, id, 'bugs', 'Bugs', 'Report a bug', 'What went wrong?', 'Steps to reproduce?', now() + interval '1 second', now() FROM project WHERE slug = $1`,
    [slug, randomUUID()],
  );
  // Oldest first: Dark mode, Offline mode, then the bug; by votes too.
  await api("/posts", { board: "feature-requests", title: "Dark mode", body: "Easier on the eyes at night." });
  await api("/posts", { board: "feature-requests", title: "Offline mode" });
  const crash = await api("/posts", { board: "bugs", title: "Crash on save", body: "The editor freezes when a file is large." });
  await api(`/posts/${crash.number}`, { status: "planned" }, "PATCH");
  await api(`/posts/${crash.number}/comments`, { body: "We're on it." });
  await query(`UPDATE post SET "voteCount" = CASE title WHEN 'Dark mode' THEN 5 WHEN 'Offline mode' THEN 3 ELSE 2 END WHERE "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);

  // Signed in on the portal: its panel, as the widget's frame shows it.
  const rita = await signUp(browser, portalUrl(slug), "Rita Reader");
  await rita.goto("/widget?tab=feedback");
  const ideas = rita.getByRole("region", { name: "Ideas" });
  const titles = ideas.getByRole("listitem").getByRole("link");
  const filter = rita.getByRole("button", { name: "Filter" });
  const search = rita.getByRole("button", { name: "Search" });
  // All boards, Trending: every board's ideas; the bug with where it stands and a line of it, not its board or comments.
  await expect(titles).toHaveText(["Dark mode", "Offline mode", "Crash on save"]);
  const crashRow = ideas.getByRole("listitem").filter({ hasText: "Crash on save" });
  // Its status, title, then who posted it, when, and its comment; no line of its text, and no board on any row.
  await expect(crashRow).toContainText("Planned");
  await expect(crashRow).not.toContainText("The editor freezes");
  await expect(crashRow).toContainText(new RegExp(`${longName}\\s*(just now|\\d+m ago) · 1 comment`));
  // None commented: no "0 comments".
  await expect(ideas.getByRole("listitem").filter({ hasText: "Dark mode" })).not.toContainText("comment");
  await expect(ideas).not.toContainText(/Bugs|Feature requests/);
  // The mock's sizes: the status and the line under the title 13px, the title and the vote count 14px.
  for (const [part, size] of [[crashRow.getByText("Planned"), "13px"], [crashRow.getByText("Olive Owner"), "13px"], [crashRow.getByRole("link"), "14px"], [crashRow.getByRole("button"), "14px"]] as const) {
    await expect(part).toHaveCSS("font-size", size);
  }
  // Hovered, a row's title stays put: the first row's too (no line above it, so its hover's fading line mustn't make one
  // that takes room in the row).
  for (const title of [titles.first(), titles.last()]) {
    const left = (await title.boundingBox())!.x;
    await title.hover();
    expect((await title.boundingBox())!.x).toBe(left);
  }
  await rita.mouse.move(0, 0);
  // At a phone's width, the long name breaks onto a second line, all of it shown, inside its row.
  await rita.setViewportSize({ width: 380, height: 720 });
  const name = crashRow.getByText(longName);
  expect(await name.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const [nameBox, rowBox] = [(await name.boundingBox())!, (await crashRow.boundingBox())!];
  expect(nameBox.height).toBeGreaterThan(20);
  expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
  // Beside the face, not under it: the face's top on the name's first line.
  const faceBox = (await name.locator("xpath=preceding-sibling::*[1]").boundingBox())!;
  expect(Math.abs(faceBox.y - nameBox.y)).toBeLessThanOrEqual(2);
  await rita.setViewportSize({ width: 1280, height: 720 });
  // The header: the project, then Filter, Search and Close; on All boards the button says "Share an idea".
  expect(await rita.locator("header").getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")))).toEqual(["Filter", "Search", "Close"]);
  const share = rita.getByRole("button", { name: "Share an idea" });
  await expect(share).toBeVisible();
  await checkpoint(rita, "widget-feedback-all-boards");
  await rita.emulateMedia({ colorScheme: "dark" });
  await checkpoint(rita, "widget-feedback-all-boards-dark");
  await rita.emulateMedia({ colorScheme: "light" });

  // Filter: the filters' row atop the list, the focus on its first pill: the board, the status and the order, none set.
  const filters = rita.getByRole("group", { name: "Filter" });
  const pills = filters.getByRole("button");
  await expect(filters).toBeHidden();
  await expect(filter).toHaveAttribute("aria-expanded", "false");
  await filter.click();
  await expect(filter).toHaveAttribute("aria-expanded", "true");
  await expect(pills).toHaveText(["Board: All boards", "Status Not done yet", "Sort Trending"]);
  await expect(pills.first()).toBeFocused();
  // None set: no dot on Filter.
  const dot = filter.locator("[data-filters-set]");
  await expect(dot).toHaveCount(0);
  await checkpoint(rita, "widget-feedback-filters");
  // Each pill's menu: the boards with their counts; each status with ideas, with its count; the orders, Mine included.
  const choices = async (pill: RegExp, all: string[], checked: string) => {
    await filters.getByRole("button", { name: pill }).click();
    await expect(rita.getByRole("menuitemradio")).toHaveText(all);
    await expect(rita.getByRole("menuitemradio", { checked: true })).toHaveText([checked]);
  };
  await choices(/^Board/, ["All boards3", "Feature requests2", "Bugs1"], "All boards3");
  await rita.keyboard.press("Escape");
  await choices(/^Sort/, ["Trending", "Top", "New", "Mine"], "Trending");
  await rita.keyboard.press("Escape");
  await choices(/^Status/, ["Not done yet3", "Planned1", "Open2"], "Not done yet3");
  await checkpoint(rita, "widget-feedback-filter");
  // A status: its ideas alone, in the address; its pill says it, set (bolder, in the accent), and each board counts its own in it.
  await expect(filters.getByRole("button", { name: /^Status/ })).toHaveCSS("font-weight", "500");
  await rita.getByRole("menuitemradio", { name: /^Planned/ }).click();
  await expect(rita).toHaveURL(/[?&]status=planned/);
  await expect(titles).toHaveText(["Crash on save"]);
  await expect(pills).toHaveText(["Board: All boards", "Status Planned", "Sort Trending"]);
  await expect(filters.getByRole("button", { name: /^Status/ })).toHaveCSS("font-weight", "600");
  // One set: the dot on Filter.
  await expect(dot).toBeVisible();
  await choices(/^Board/, ["All boards1", "Feature requests0", "Bugs1"], "All boards1");
  await rita.keyboard.press("Escape");
  await checkpoint(rita, "widget-feedback-status");
  await rita.emulateMedia({ colorScheme: "dark" });
  await checkpoint(rita, "widget-feedback-status-dark");
  await rita.emulateMedia({ colorScheme: "light" });
  // A post opened from it, and its Back: the list on that status still (the address keeps it through both), the row saying so.
  await titles.first().click();
  await expect(rita.getByRole("article", { name: "Crash on save" })).toBeVisible();
  await expect(rita).toHaveURL(/[?&]status=planned/);
  await rita.getByRole("link", { name: "Back" }).click();
  await expect(titles).toHaveText(["Crash on save"]);
  await expect(rita).toHaveURL(/[?&]status=planned/);
  await expect(pills).toHaveText(["Board: All boards", "Status Planned", "Sort Trending"]);
  // Mine lists every status, so picking it takes the status off for good: back on Trending the list isn't on Planned again.
  await pickFilter(rita, "Sort", "Mine");
  await expect(rita).not.toHaveURL(/[?&]status=/);
  // The last filter taken off: the row goes, the focus its pill had to Filter.
  await pickFilter(rita, "Sort", "Trending");
  await expect(filters).toBeHidden();
  await expect(filter).toHaveAttribute("aria-expanded", "false");
  await expect(filter).toBeFocused();
  await expect(dot).toHaveCount(0);
  await expect(titles).toHaveText(["Dark mode", "Offline mode", "Crash on save"]);
  await pickFilter(rita, "Status", /^Planned/);
  await expect(titles).toHaveText(["Crash on save"]);
  // Gone another way, Back past its one filter: the focus a pill had comes to Filter too.
  await expect(filters.getByRole("button", { name: /^Status/ })).toBeFocused();
  await rita.goBack();
  await expect(filters).toBeHidden();
  await expect(filter).toBeFocused();
  await rita.goForward();
  await expect(titles).toHaveText(["Crash on save"]);
  // With the focus on nothing, Filter doesn't take it.
  await rita.evaluate(() => (document.activeElement as HTMLElement).blur());
  await rita.goBack();
  await expect(filters).toBeHidden();
  await expect(titles).toHaveText(["Dark mode", "Offline mode", "Crash on save"]);
  await expect(filter).not.toBeFocused();
  await rita.goForward();
  await expect(titles).toHaveText(["Crash on save"]);
  // Kept by a reload, the row open as the page is read. A status without ideas (by its address) says so, and is in the menu.
  await rita.reload();
  await expect(pills).toHaveText(["Board: All boards", "Status Planned", "Sort Trending"]);
  await expect(titles).toHaveText(["Crash on save"]);
  await rita.goto("/widget?tab=feedback&status=completed");
  await expect(ideas).toContainText("No posts with this status yet");
  await choices(/^Status/, ["Not done yet3", "Planned1", "Open2", "Completed0"], "Completed0");
  await rita.keyboard.press("Escape");
  // Filter again: the row closed and every filter off, the whole list back.
  await filter.click();
  await expect(filters).toBeHidden();
  await expect(rita).not.toHaveURL(/[?&]status=/);
  await expect(titles).toHaveText(["Dark mode", "Offline mode", "Crash on save"]);
  await pickFilter(rita, "Board", /^Bugs/);
  await expect(rita).toHaveURL(/[?&]board=bugs/);
  await expect(titles).toHaveText(["Crash on save"]);
  await expect(ideas).not.toContainText(/Bugs|Feature requests/);
  // The status menu counts the board shown: Open has ideas, none on this board.
  await choices(/^Status/, ["Not done yet1", "Planned1", "Open0"], "Not done yet1");
  await rita.keyboard.press("Escape");
  // One board shown: the button is its own words, straight to its form, in the panel and its address, no list or tabs.
  await rita.getByRole("button", { name: "Report a bug" }).click();
  const tabBar = rita.getByRole("navigation", { name: "Widget" });
  await expect(rita.getByRole("region", { name: "Report a bug" })).toBeVisible();
  // Its heading the board's own words, marked as the team's language; "New idea" (the panel's words) isn't.
  await expect(rita.getByRole("heading", { name: "Report a bug" })).toHaveAttribute("lang", "en");
  await expect(rita).toHaveURL(/[?&]new=bugs/);
  await expect(rita.getByLabel("Title")).toHaveAttribute("placeholder", "What went wrong?");
  await expect(rita.getByLabel("Title")).toBeFocused();
  await expect(ideas).toBeHidden();
  await expect(tabBar).toBeHidden();
  await expect(filter).toBeHidden();
  // Its own header only: the tab's (Filter, Search and its Close) gone, as the form opens in the panel and as the server reads it.
  const oneHeader = async () => {
    await expect(rita.getByRole("button", { name: "Close" })).toHaveCount(1);
    await expect(filter).toHaveCount(0);
    await expect(search).toHaveCount(0);
  };
  await oneHeader();
  const back = rita.getByRole("link", { name: "Back" });
  await expect(back).toBeVisible();
  // Similar posts under the title as it's typed.
  await rita.getByLabel("Title").fill("Crash when saving");
  await expect(rita.getByRole("status").getByRole("link", { name: /Crash on save/ })).toBeVisible();
  // The boards under the box: another keeps what's typed and has its own words (none of its own: "New idea", "What's on
  // your mind?" and Post), in the address without a new entry.
  const details = rita.getByRole("textbox", { name: "Details" }).locator("p");
  const boardChoice = rita.getByRole("radiogroup", { name: "Board" });
  // A board's pill: its radio's label, the face that's seen its first child.
  const pill = (name: string) => boardChoice.locator("label").filter({ hasText: name });
  const entries = await rita.evaluate(() => history.length);
  await expect(details).toHaveAttribute("data-placeholder", "Steps to reproduce?");
  // Written as the widget shows a post: the compact style (docs/design.md, Type scale), 14px on 22px lines.
  await expect(details).toHaveCSS("font-size", "14px");
  await expect(details).toHaveCSS("line-height", "22px");
  // Held, a pill's face gives a little (its radio stays put); let go, that board's picked.
  await pill("Feature requests").hover();
  await rita.mouse.down();
  await expect(pill("Feature requests").locator("span").first()).toHaveCSS("scale", "0.97");
  await rita.mouse.up();
  await expect(rita.getByRole("region", { name: "New idea" })).toBeVisible();
  await expect(rita.getByRole("heading", { name: "New idea" })).not.toHaveAttribute("lang", /./);
  await expect(rita).toHaveURL(/[?&]new=feature-requests/);
  await expect(rita.getByLabel("Title")).toHaveValue("Crash when saving");
  await expect(details).toHaveAttribute("data-placeholder", "What's on your mind?");
  await expect(rita.getByRole("button", { name: "Post", exact: true })).toBeVisible();
  await pill("Bugs").click();
  await expect(boardChoice.getByRole("radio", { name: "Bugs" })).toBeChecked();
  // By the keyboard, as radios: the arrows pick the next board, the focus staying on it (not sent back to the title).
  await boardChoice.getByRole("radio", { name: "Bugs" }).focus();
  for (const [key, name] of [["ArrowRight", "Feature requests"], ["ArrowLeft", "Bugs"]] as const) {
    await rita.keyboard.press(key);
    await expect(boardChoice.getByRole("radio", { name })).toBeChecked();
    await expect(boardChoice.getByRole("radio", { name })).toBeFocused();
    await expect(rita.getByLabel("Title")).not.toBeFocused();
  }
  expect(await rita.evaluate(() => history.length)).toBe(entries);
  await expect(rita.getByRole("region", { name: "Report a bug" })).toBeVisible();
  await checkpoint(rita, "widget-new-post");
  await rita.emulateMedia({ colorScheme: "dark" });
  await checkpoint(rita, "widget-new-post-dark");
  await rita.emulateMedia({ colorScheme: "light" });
  // Kept by a reload; Back is the list it came from, with the tabs.
  await rita.reload();
  await expect(rita.getByRole("region", { name: "Report a bug" })).toBeVisible();
  await expect(tabBar).toBeHidden();
  await oneHeader();
  await back.click();
  await expect(titles).toHaveText(["Crash on save"]);
  await expect(tabBar).toBeVisible();
  await expect(rita).not.toHaveURL(/[?&]new=/);
  // On All boards "Share an idea" opens the first board's form; posted on the one picked under the box (the bugs board),
  // and back on the list with it.
  await pickFilter(rita, "Board", /^All boards/);
  // From a list on one status: once posted, the list is off that status, so the new idea (Open) is on it.
  await pickFilter(rita, "Status", /^Planned/);
  await expect(titles).toHaveText(["Crash on save"]);
  await share.click();
  await expect(boardChoice.getByRole("radio", { name: "Feature requests" })).toBeChecked();
  await pill("Bugs").click();
  await rita.getByLabel("Title").fill("Typo in the footer");
  await rita.getByRole("button", { name: "Report a bug" }).click();
  await expect(rita.getByText("Feedback posted")).toBeVisible();
  await expect(crashRow).toBeVisible();
  await expect(ideas.getByRole("listitem").filter({ hasText: "Typo in the footer" })).toBeVisible();
  await expect(rita).not.toHaveURL(/[?&]status=/);
  // Its one filter off with that: the row gone too.
  await expect(filters).toBeHidden();
  // Its board from the database: the rows don't show it.
  expect(
    await query(
      `SELECT board.slug AS board FROM post JOIN board ON board.id = post."boardId" JOIN project ON project.id = post."projectId" WHERE project.slug = $1 AND post.title = 'Typo in the footer'`,
      [slug],
    ),
  ).toEqual([{ board: "bugs" }]);
  await expect(tabBar).toBeVisible();
  await expect(rita).not.toHaveURL(/[?&]new=/);
  await expect(share).toBeFocused();

  // One board: its ideas alone; its own words straight to its form.
  await filter.click();
  await choices(/^Board/, ["All boards4", "Feature requests2", "Bugs2"], "All boards4");
  await rita.getByRole("menuitemradio", { name: /^Bugs/ }).click();
  await expect(rita).toHaveURL(/[?&]board=bugs/);
  await expect(titles).toHaveText(["Crash on save", "Typo in the footer"]);
  await checkpoint(rita, "widget-feedback-one-board");
  await rita.emulateMedia({ colorScheme: "dark" });
  await checkpoint(rita, "widget-feedback-one-board-dark");
  await rita.emulateMedia({ colorScheme: "light" });
  await rita.getByRole("button", { name: "Report a bug" }).click();
  await expect(rita.getByLabel("Title")).toHaveAttribute("placeholder", "What went wrong?");
  // Back to the board it came from.
  await rita.getByRole("link", { name: "Back" }).click();
  await expect(rita.getByRole("button", { name: "Report a bug" })).toBeFocused();

  // The orders, as the portal's board: New, then every board's in Top's.
  await pickFilter(rita, "Sort", "New");
  await expect(rita).toHaveURL(/[?&]sort=new/);
  await expect(titles).toHaveText(["Typo in the footer", "Crash on save"]);
  await pickFilter(rita, "Board", /^All boards/);
  await expect(titles).toHaveText(["Typo in the footer", "Crash on save", "Offline mode", "Dark mode"]);
  await pickFilter(rita, "Sort", "Top");
  await expect(titles).toHaveText(["Dark mode", "Offline mode", "Crash on save", "Typo in the footer"]);
  // Kept by a reload, and Back goes to the board and order before.
  await rita.reload();
  await expect(titles).toHaveText(["Dark mode", "Offline mode", "Crash on save", "Typo in the footer"]);
  await expect(pills).toHaveText(["Board: All boards", "Status Not done yet", "Sort Top"]);
  await rita.goBack();
  await expect(titles).toHaveText(["Typo in the footer", "Crash on save", "Offline mode", "Dark mode"]);
  await rita.goBack();
  await expect(titles).toHaveText(["Typo in the footer", "Crash on save"]);
  // Mine on one board: hers there; a reload keeps the board and Mine.
  await pickFilter(rita, "Sort", "Mine");
  await expect(rita).toHaveURL(/[?&]sort=mine/);
  await expect(titles).toHaveText(["Typo in the footer"]);
  await expect(ideas).not.toContainText(/Bugs|Feature requests/);
  await rita.reload();
  await expect(titles).toHaveText(["Typo in the footer"]);
  // Mine lists every status: the status filter is off with it.
  await expect(pills).toHaveText(["Board: Bugs", "Status Every idea", "Sort Mine"]);
  await expect(filters.getByRole("button", { name: /^Status/ })).toBeDisabled();

  // Too little room for them (the panel's 400px, a long board name, all three set): the board's name is cut short and all
  // three stay on one line; narrower still, they wrap, none cut off.
  const rename = (name: string) => query(`UPDATE board SET name = $2 WHERE slug = 'bugs' AND "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug, name]);
  await rename("Integrations and automations");
  await rita.setViewportSize({ width: 400, height: 720 });
  await rita.goto("/widget?tab=feedback&board=bugs&status=planned&sort=top");
  await expect(pills).toHaveText(["Board: Integrations and automations", "Status Planned", "Sort Top"]);
  const layout = () =>
    pills.evaluateAll((all) => ({
      lines: new Set(all.map((pill) => pill.getBoundingClientRect().top)).size,
      inside: all.every((pill) => pill.getBoundingClientRect().right <= pill.parentElement!.getBoundingClientRect().right + 0.5),
      cut: all.map((pill) => [...pill.children].some((part) => part.scrollWidth > part.clientWidth && getComputedStyle(part).position !== "absolute")),
    }));
  await expect.poll(layout).toEqual({ lines: 1, inside: true, cut: [true, false, false] });
  await checkpoint(rita, "widget-feedback-filters-long-board");
  await rita.emulateMedia({ colorScheme: "dark" });
  await checkpoint(rita, "widget-feedback-filters-long-board-dark");
  await rita.emulateMedia({ colorScheme: "light" });
  await rita.setViewportSize({ width: 240, height: 720 });
  await expect.poll(layout).toMatchObject({ lines: 2, inside: true });
  await rita.setViewportSize({ width: 1280, height: 720 });
  await rename("Bugs");

  // Search: a field atop the list, with the focus; the ideas with its words, in the address, kept by a reload.
  await rita.goto("/widget?tab=feedback");
  await expect(search).toHaveAttribute("aria-expanded", "false");
  await search.click();
  const field = rita.getByRole("searchbox", { name: "Search ideas" });
  await expect(field).toBeFocused();
  await field.fill("mode");
  await expect(titles).toHaveText(["Dark mode", "Offline mode"]);
  // Said to screen readers too.
  await expect(rita.getByRole("status")).toHaveText('2 ideas match "mode"');
  await expect(ideas).not.toContainText(/Bugs|Feature requests/);
  await expect(rita).toHaveURL(/[?&]q=mode/);
  await checkpoint(rita, "widget-feedback-search");
  await rita.reload();
  await expect(field).toHaveValue("mode");
  await expect(titles).toHaveText(["Dark mode", "Offline mode"]);
  // Back from an idea opened from it: the search as it was.
  await titles.first().click();
  await expect(rita.getByRole("article", { name: "Dark mode" })).toBeVisible();
  await rita.getByRole("link", { name: "Back" }).click();
  await expect(field).toHaveValue("mode");
  await expect(titles).toHaveText(["Dark mode", "Offline mode"]);
  // Words nobody used say so; Escape closes the search (not the panel), the focus back on Search, every idea again.
  await field.fill("zebra");
  await expect(ideas.getByText('No ideas match "zebra"')).toBeVisible();
  await field.press("Escape");
  await expect(field).toBeHidden();
  await expect(search).toBeFocused();
  await expect(titles).toHaveCount(4);
  await expect(rita).not.toHaveURL(/[?&]q=/);
  // Open but empty, it's still open after a trip to an idea and Back.
  await search.click();
  await expect(rita).toHaveURL(/[?&]q=(&|$)/);
  await titles.first().click();
  await expect(rita).toHaveURL(/[?&]post=/);
  await rita.getByRole("link", { name: "Back" }).click();
  await expect(rita).not.toHaveURL(/[?&]post=/);
  await expect(rita).toHaveURL(/[?&]q=(&|$)/);
  await expect(field).toBeVisible();
  // Cleared, then straight to the form before the search's wait is over (its timers held): Back comes to the cleared search.
  // (In a context of its own: a clock is the whole context's.)
  const quick = await (await browser.newContext({ baseURL: portalUrl(slug) })).newPage();
  await quick.clock.install();
  await quick.goto("/widget?tab=feedback&q=mode");
  await quick.clock.pauseAt(Date.now() + 60_000);
  await quick.getByRole("searchbox", { name: "Search ideas" }).fill("");
  await quick.getByRole("button", { name: "Share an idea" }).click();
  await expect(quick).toHaveURL(/[?&]new=/);
  await quick.goBack();
  await expect(quick).not.toHaveURL(/[?&]new=/);
  await expect(quick).toHaveURL(/[?&]q=(&|$)/);
  await expect(quick.getByRole("searchbox", { name: "Search ideas" })).toHaveValue("");
  // An address with more words than a search takes: searched for as many as it does.
  await rita.goto(`/widget?tab=feedback&q=${"z".repeat(300)}`);
  await expect(ideas.getByText(`No ideas match "${"z".repeat(255)}"`)).toBeVisible();
  // And one Postgres couldn't hold (a NUL) leaves it out.
  await rita.goto("/widget?tab=feedback&q=da%00rk");
  await expect(titles).toHaveText(["Dark mode"]);
  await rita.goto("/widget?tab=feedback");

  // On a page just read (its header hears of the address before its list does), Back past the one filter with the
  // focus on its pill: Filter takes the focus there too.
  await pickFilter(rita, "Sort", "New");
  await expect(filters.getByRole("button", { name: /^Sort/ })).toBeFocused();
  await rita.goBack();
  await expect(filters).toBeHidden();
  await expect(filter).toBeFocused();
  // A board picked in the panel, then Home and Back (the panel brought back from the router's cache, read at All boards):
  // that board's ideas, not the page's first read.
  await pickFilter(rita, "Board", /^Bugs/);
  await expect(titles).toHaveText(["Crash on save", "Typo in the footer"]);
  await tabBar.getByRole("link", { name: "Home" }).click();
  await expect(ideas).toBeHidden();
  await rita.goBack();
  await expect(titles).toHaveText(["Crash on save", "Typo in the footer"]);
  await expect(rita.getByRole("button", { name: "Report a bug" })).toBeVisible();

  // More matching than the list holds (its first 50): "50+" said, as the page reads it and as it's typed.
  await query(
    `INSERT INTO post (id, "projectId", "boardId", "authorId", number, title, "updatedAt")
       SELECT gen_random_uuid()::text, p.id, b.id, m."userId", 1000 + n, 'Bulk idea ' || n, now()
       FROM project p JOIN board b ON b."projectId" = p.id AND b.slug = 'feature-requests'
       JOIN team_member m ON m."projectId" = p.id, generate_series(1, 51) n WHERE p.slug = $1`,
    [slug],
  );
  await rita.goto("/widget?tab=feedback&q=bulk");
  await expect(titles).toHaveCount(50);
  await expect(rita.getByRole("status")).toHaveText('50+ ideas match "bulk"');
  await rita.getByRole("searchbox", { name: "Search ideas" }).fill("bulk idea");
  await expect(rita.getByRole("status")).toHaveText('50+ ideas match "bulk idea"');

  // On All boards the button says "Share an idea" even where the first board has words of its own: its form, in those
  // words, has the boards to pick from.
  await query(`UPDATE board SET "postButton" = 'Suggest a feature' WHERE slug = 'feature-requests' AND "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
  await rita.goto("/widget?tab=feedback");
  await share.click();
  await expect(rita.getByRole("heading", { name: "Suggest a feature" })).toBeVisible();
  await expect(boardChoice.getByRole("radio", { name: "Feature requests" })).toBeChecked();
  await back.click();


  // A board with nothing on it yet: its empty state names its own button, the one at the bottom.
  await query(
    `INSERT INTO board (id, "projectId", slug, name, "postButton", "createdAt", "updatedAt")
       SELECT $2, id, 'questions', 'Questions', 'Ask a question', now() + interval '2 seconds', now() FROM project WHERE slug = $1`,
    [slug, randomUUID()],
  );
  await rita.goto("/widget?tab=feedback&board=questions");
  await expect(ideas.getByText("No posts yet")).toBeVisible();
  await expect(ideas.getByText("Be the first: use “Ask a question” below.")).toBeVisible();
  await expect(rita.getByRole("button", { name: "Ask a question" })).toBeVisible();
  await checkpoint(rita, "widget-feedback-empty-board");
});

test("on a phone the widget's new post fills the panel, its form and the list each keep their place, a post still sending lands on the list, and with no board a new post's address shows the empty state", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  // A second board with its own words for posting, and four ideas on the two.
  await query(
    `INSERT INTO board (id, "projectId", slug, name, "postButton", "titlePlaceholder", "createdAt", "updatedAt")
       SELECT $2, id, 'bugs', 'Bugs', 'Report a bug', 'What went wrong?', now() + interval '1 second', now() FROM project WHERE slug = $1`,
    [slug, randomUUID()],
  );
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  await api("/posts", { board: "feature-requests", title: "Offline mode" });
  await api("/posts", { board: "bugs", title: "Crash on save" });
  await api("/posts", { board: "bugs", title: "Typo in the footer" });
  const rita = await signUp(browser, portalUrl(slug), "Rita Reader");
  const ideas = rita.getByRole("region", { name: "Ideas" });
  const titles = ideas.getByRole("listitem").getByRole("link");
  const share = rita.getByRole("button", { name: "Share an idea" });

  // On a phone (the panel full screen): All boards.
  await rita.setViewportSize({ width: 390, height: 844 });
  await rita.goto("/widget?tab=feedback");
  await expect(titles).toHaveCount(4);
  await checkpoint(rita, "widget-feedback-all-boards-phone");
  await share.click();
  await expect(rita.getByLabel("Title")).toBeFocused();
  await checkpoint(rita, "widget-new-post-phone");
  // The details fill the panel: a press in the empty space under them writes there.
  await rita.getByLabel("Title").fill("Crash when saving");
  const similarLink = rita.getByRole("status").getByRole("link", { name: /Crash on save/ });
  await expect(similarLink).toBeVisible();
  const detailsBox = rita.getByRole("textbox", { name: "Details" });
  const under = (await detailsBox.boundingBox())!;
  await rita.mouse.click(under.x + 20, under.y + under.height + 120);
  await expect(detailsBox).toBeFocused();
  // Longer than the panel: the line being written stays in view, Post after it rather than over it.
  await rita.keyboard.type(Array.from({ length: 30 }, (_, line) => `Step ${line + 1}`).join("\n"));
  const inView = (locator: Locator) =>
    locator.evaluate((element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(left + Math.min(width / 2, 20), top + height / 2)) ? "shown" : "covered";
    });
  await expect.poll(() => inView(detailsBox.locator("p").last())).toBe("shown");
  // Something above, scrolled under the header pinned over the form and focused again, comes out from under it.
  await similarLink.evaluate((link) => {
    const panel = link.closest("[data-widget-scroll]")!;
    panel.scrollTop += link.getBoundingClientRect().top - panel.getBoundingClientRect().top - 10;
  });
  await similarLink.focus();
  await expect.poll(() => similarLink.evaluate((link) => {
    const { left, top } = link.getBoundingClientRect();
    return link.contains(document.elementFromPoint(left + 10, top + 2)) ? "shown" : "covered";
  })).toBe("shown");
  await rita.getByRole("link", { name: "Back" }).click();
  // Back on the list once its move has run (the browser scrolls a list focused mid-move again as it ends).
  await moved(rita);
  // Short enough that the list scrolls: tabbing to the last idea scrolls it clear of the floating button, not under it.
  await rita.setViewportSize({ width: 390, height: 380 });
  await ideas.getByRole("listitem").nth(2).getByRole("button").focus();
  await rita.keyboard.press("Tab");
  await expect(titles.last()).toBeFocused();
  const [focused, button] = [(await titles.last().boundingBox())!, (await share.boundingBox())!];
  expect(focused.y + focused.height).toBeLessThanOrEqual(button.y - 8);
  // Scrolled to the end, the last idea's vote box clears the button too.
  const scroller = rita.locator("[data-widget-scroll]");
  await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  const lastVote = (await ideas.getByRole("listitem").last().getByRole("button").boundingBox())!;
  expect(lastVote.y + lastVote.height).toBeLessThanOrEqual((await share.boundingBox())!.y);
  // The form starts at the top, and Back finds the list where it was.
  const scrolled = await scroller.evaluate((element) => element.scrollTop);
  expect(scrolled).toBeGreaterThan(0);
  await share.click();
  await expect(rita.getByLabel("Title")).toBeFocused();
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(0);
  await rita.getByRole("link", { name: "Back" }).click();
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(scrolled);
  // A post still sending when its form is left: it lands on the list, and a form opened since keeps its draft.
  let releasePost!: () => void;
  const postHeld = new Promise<void>((resolve) => (releasePost = resolve));
  await rita.route(PANEL_CALLS, async (route) => {
    if (callsTrpc(route.request(), "posts.create")) {
      await postHeld;
    }
    await route.fallback();
  });
  await share.click();
  await rita.getByLabel("Title").fill("Slow to send");
  const sent = rita.waitForRequest((request) => callsTrpc(request, "posts.create"));
  await rita.getByRole("button", { name: "Post", exact: true }).click();
  await sent;
  await rita.getByRole("link", { name: "Back" }).click();
  await share.click();
  await rita.getByLabel("Title").fill("Half-written idea");
  releasePost();
  await expect(rita.getByText("Feedback posted")).toBeVisible();
  await expect(rita.getByLabel("Title")).toHaveValue("Half-written idea");
  await expect(rita).toHaveURL(/[?&]new=feature-requests/);
  await rita.unroute(PANEL_CALLS);

  // No board to post on (its boards deleted, their ideas with them): an address asking for a new post shows Feedback's
  // empty state, with the tabs to leave it.
  await query(`DELETE FROM board WHERE "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(`${portalUrl(slug)}/widget?tab=feedback&new=bugs`);
  await expect(stranger.getByText("No boards yet")).toBeVisible();
  await expect(stranger.getByRole("navigation", { name: "Widget" })).toBeVisible();
  await expect(stranger.getByRole("button", { name: "Filter" })).toHaveCount(0);
});

test("a post opens in the widget's panel: its status, text and comments, voting and commenting there, Back to the list it came from", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  ssoSecrets.set(slug, await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText());
  await query(
    `INSERT INTO board (id, "projectId", slug, name, "postButton", "createdAt", "updatedAt")
       SELECT $2, id, 'bugs', 'Bugs', 'Report a bug', now() + interval '1 second', now() FROM project WHERE slug = $1`,
    [slug, randomUUID()],
  );
  const darkMode = await api("/posts", { board: "feature-requests", title: "Dark mode", body: "Easier on the eyes at night." });
  const crash = await api("/posts", { board: "bugs", title: "Crash on save", body: "The editor freezes when a file is large." });
  await api("/posts", { board: "bugs", title: "Typo in the footer" });
  await api(`/posts/${crash.number}`, { status: "planned" }, "PATCH");
  await api(`/posts/${crash.number}/comments`, { body: "We're on it." });
  // Enough ideas for the list to scroll on a short phone screen.
  for (let n = 1; n <= 6; n++) {
    await api("/posts", { board: "feature-requests", title: `Idea ${n}` });
  }
  // Only its author (the owner) and the team see it.
  const secret = await api("/posts", { board: "feature-requests", title: "Secret plan", visibility: "private" });

  // Signed in on the portal: its panel, on one board in New's order.
  const rita = await signUp(browser, portalUrl(slug), "Rita Reader");
  await rita.goto("/widget?tab=feedback&board=bugs&sort=new");
  const ideas = rita.getByRole("region", { name: "Ideas" });
  const tabBar = rita.getByRole("navigation", { name: "Widget" });
  // The tab header's Close, as it is before a screen opens over it.
  const close = rita.getByRole("button", { name: "Close" });
  const closeNow = async () => ({ box: await close.boundingBox(), colour: await close.evaluate((button) => getComputedStyle(button).color) });
  const closeOnTab = await closeNow();
  await ideas.getByRole("link", { name: "Crash on save" }).click();
  // In the panel, in its address, no tabs: its status, title, vote box, text and the team's comment.
  const post = rita.getByRole("article", { name: "Crash on save" });
  await expect(rita).toHaveURL(new RegExp(`[?&]post=${crash.number}(&|$)`));
  await expect(post.getByRole("heading", { level: 1 })).toHaveText("Crash on save");
  await expect(post).toContainText("Planned");
  await expect(post).toContainText("The editor freezes when a file is large.");
  await expect(tabBar).toBeHidden();
  // Its header: Back, the board's own words ("Report a bug"), its portal page in a new tab, Close; no row of them in the post.
  const postHeader = rita.locator("header", { hasText: "Report a bug" });
  // The team's words, marked as theirs.
  await expect(postHeader.getByText("Report a bug")).toHaveAttribute("lang", "en");
  await expect(postHeader.getByRole("link", { name: "Back" })).toBeVisible();
  await expect(postHeader.getByRole("link", { name: "Open in new tab" })).toBeVisible();
  await expect(postHeader.getByRole("button", { name: "Close" })).toBeVisible();
  await expect(rita.getByRole("button", { name: "Close" })).toHaveCount(1);
  // At the tab header's size and colours: Close where it was and as it looked, the title the project's name's 16px.
  await expect.poll(closeNow).toEqual(closeOnTab);
  await expect(postHeader.getByText("Report a bug")).toHaveCSS("font-size", "16px");
  await expect(rita.getByRole("link", { name: "Feedback" })).toHaveCount(0);
  await expect(rita.getByRole("link", { name: "Open in new tab" })).toHaveAttribute("target", "_blank");
  await expect(rita.getByRole("link", { name: "Open in new tab" })).toHaveAttribute("href", new RegExp(`/feedback/bugs/crash-on-save-${crash.number}$`));
  const comments = rita.getByRole("region", { name: "Comments" });
  await expect(comments.getByRole("heading", { name: "1 comment" })).toBeVisible();
  await expect(comments).toContainText("We're on it.");
  // Its comments only: its move to Planned is on its portal page.
  await expect(comments).not.toContainText("Moved to");
  // The panel's own type (the title 16px, not its portal page's 20px); the team's comment plain, its Team badge saying so.
  await expect(post.getByRole("heading", { level: 1 })).toHaveCSS("font-size", "16px");
  const teams = comments.locator("[data-comment]").filter({ hasText: "We're on it." });
  await expect(teams.getByText("Team", { exact: true })).toBeVisible();
  await expect(teams).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(teams).toHaveCSS("border-left-width", "0px");
  await checkpoint(rita, "widget-post");
  await rita.emulateMedia({ colorScheme: "dark" });
  await checkpoint(rita, "widget-post-dark");
  await rita.emulateMedia({ colorScheme: "light" });
  // Voting, as on the list (its author's vote was the first).
  await post.getByRole("button", { name: "Upvote (1 vote)" }).click();
  await expect(post.getByRole("button", { name: "Remove vote (2 votes)" })).toBeVisible();
  // Its text, its comments and the box in the compact style (docs/design.md, Type scale): 14px on 22px lines, its text in
  // the reading grey (not the title's ink). On a touch screen the box is 16px, under which iOS zooms in on focus.
  const postText = post.getByText("The editor freezes when a file is large.");
  await expect(postText).toHaveCSS("font-size", "14px");
  await expect(postText).toHaveCSS("line-height", "22px");
  await expect(postText).not.toHaveCSS("color", await post.getByRole("heading", { level: 1 }).evaluate((title) => getComputedStyle(title).color));
  // In the panel's narrow frame too when written with a mouse (the box's size follows the pointer, not the width).
  const wide = rita.viewportSize();
  await rita.setViewportSize({ width: 390, height: 844 });
  await expect(teams.getByText("We're on it.")).toHaveCSS("font-size", "14px");
  const commentBox = rita.getByRole("textbox", { name: "Comment" });
  await expect(commentBox).toHaveCSS("font-size", "14px");
  await expect(commentBox).toHaveCSS("line-height", "22px");
  if (wide) await rita.setViewportSize(wide);
  const touch = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: await rita.context().storageState() })).newPage();
  await touch.goto(rita.url());
  await expect(touch.getByRole("textbox", { name: "Comment" })).toHaveCSS("font-size", "16px");
  // A new post's details too.
  await touch.goto(new URL("/widget?tab=feedback&new=bugs", touch.url()).href);
  await expect(touch.getByRole("textbox", { name: "Details" })).toHaveCSS("font-size", "16px");
  await touch.context().close();
  // Commenting, in the box docked under the post: one line, its formatting row once it's written in.
  await expect(rita.getByRole("toolbar", { name: "Formatting" })).toBeHidden();
  await rita.getByRole("textbox", { name: "Comment" }).fill("Happens to me too.");
  await expect(rita.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
  await rita.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(rita.getByText("Comment posted")).toBeVisible();
  await expect(comments.getByRole("heading", { name: "2 comments" })).toBeVisible();
  await expect(comments.getByRole("listitem").filter({ hasText: "Happens to me too." })).toContainText("Rita Reader");
  // A reload keeps it, with the vote.
  await rita.reload();
  await expect(post.getByRole("button", { name: "Remove vote (2 votes)" })).toBeVisible();
  await expect(tabBar).toBeHidden();
  // On a short phone screen, scrolled to its comments' end: Back stays in view.
  await rita.setViewportSize({ width: 390, height: 360 });
  await backPinned(rita.getByRole("link", { name: "Back" }));
  // Scrolled back to its top, the comment box is still at the bottom of the panel.
  const postScroller = rita.locator("[data-widget-scroll]");
  await postScroller.evaluate((element) => element.scrollTo(0, 0));
  await expect(rita.getByRole("textbox", { name: "Comment" })).toBeInViewport();
  await expect
    .poll(() => postScroller.evaluate((element) => Math.round(element.getBoundingClientRect().bottom - element.querySelector('[role="textbox"][aria-label="Comment"]')!.closest("form")!.parentElement!.getBoundingClientRect().bottom)))
    .toBe(0);
  // What's scrolled to lands above it: its height is the scroller's bottom scroll padding.
  await expect
    .poll(() => postScroller.evaluate((element) => element.style.scrollPaddingBottom === `${(element.querySelector('[role="textbox"][aria-label="Comment"]')!.closest("form")!.parentElement as HTMLElement).offsetHeight}px`))
    .toBe(true);
  await rita.setViewportSize({ width: 1280, height: 720 });
  // Back: the board and order it came from, with the tabs.
  await rita.getByRole("link", { name: "Back" }).click();
  await expect(rita).toHaveURL(/[?&]board=bugs&sort=new(&|$)/);
  await expect(ideas.getByRole("listitem").getByRole("link")).toHaveText(["Typo in the footer", "Crash on save"]);
  await expect(tabBar).toBeVisible();
  // The vote shows on the list too.
  await expect(ideas.getByRole("listitem").filter({ hasText: "Crash on save" }).getByRole("button", { name: "Remove vote (2 votes)" })).toBeVisible();

  // From All boards: an idea nobody's commented on says so; Back is All boards.
  await rita.goto("/widget?tab=feedback");
  // Scrolled down the list, a post opened, then Back (its link, or the browser's): the list where it was, the focus on
  // that idea's link.
  await rita.setViewportSize({ width: 390, height: 520 });
  const scroller = rita.locator("[data-widget-scroll]");
  const last = ideas.getByRole("listitem").getByRole("link").last();
  await expect(last).toBeVisible();
  await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  const scrolled = await scroller.evaluate((element) => element.scrollTop);
  expect(scrolled).toBeGreaterThan(0);
  const lastTitle = (await last.textContent())!;
  for (const back of [() => rita.getByRole("link", { name: "Back" }).click(), () => rita.goBack()]) {
    await ideas.getByRole("link", { name: lastTitle, exact: true }).click();
    await expect(rita.getByRole("article", { name: lastTitle })).toBeVisible();
    await back();
    await expect(ideas.getByRole("link", { name: lastTitle, exact: true })).toBeFocused();
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(scrolled);
    // Clicked only once the move back has run: until then the list can't be clicked (a click lands on the page around
    // it), and the click's retries would scroll it.
    await moved(rita);
  }
  await rita.setViewportSize({ width: 1280, height: 720 });
  await ideas.getByRole("link", { name: "Dark mode" }).click();
  await expect(rita.getByRole("article", { name: "Dark mode" })).toContainText("Easier on the eyes at night.");
  // A board without its own words: "Request", in the panel's language.
  await expect(rita.locator("header", { hasText: "Request" }).getByRole("link", { name: "Back" })).toBeVisible();
  await expect(rita.locator("header").getByText("Request")).not.toHaveAttribute("lang");
  await expect(rita.getByRole("region", { name: "Comments" })).toContainText("No comments yet.");
  await rita.setViewportSize({ width: 390, height: 844 });
  await checkpoint(rita, "widget-post-phone");
  await rita.setViewportSize({ width: 1280, height: 720 });
  await rita.getByRole("link", { name: "Back" }).click();
  await expect(ideas.getByRole("link", { name: "Dark mode" })).toBeVisible();
  await expect(rita).not.toHaveURL(/[?&](post|board|sort)=/);

  // One merged into another opens that one, Back still to its board, order and status.
  const typo = await api("/posts", { board: "bugs", title: "Typo on the footer" });
  await api(`/posts/${typo.number}/merge`, { into: crash.number });
  await rita.goto(`/widget?tab=feedback&board=bugs&sort=new&status=open&post=${typo.number}`);
  await expect(rita.getByRole("article", { name: "Crash on save" })).toBeVisible();
  await expect(rita).toHaveURL(new RegExp(`[?&]status=open&post=${crash.number}(&|$)`));
  await rita.getByRole("link", { name: "Back" }).click();
  await expect(rita).toHaveURL(/[?&]board=bugs&sort=new&status=open(&|$)/);

  // A post she may not see says so, with no tabs; signed out, the way to sign in.
  await rita.goto(`/widget?tab=feedback&post=${secret.number}`);
  await expect(rita.getByText("That post isn't available any more.")).toBeVisible();
  await expect(rita.getByText("Secret plan")).toHaveCount(0);
  await expect(tabBar).toBeHidden();
  // Its header is the way out: Back to the list and Close, nothing to open in a new tab.
  const goneHeader = rita.locator("header", { hasText: "Request" });
  await expect(goneHeader.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/widget?tab=feedback");
  await expect(goneHeader.getByRole("link", { name: "Open in new tab" })).toHaveCount(0);
  await expect(rita.getByRole("button", { name: "Close" })).toHaveCount(1);
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`${portalUrl(slug)}/widget?tab=feedback&post=${secret.number}`);
  await expect(visitor.getByText("That post isn't available any more.")).toBeVisible();
  await expect(visitor.getByRole("link", { name: "Sign in" })).toHaveAttribute("target", "_blank");
  await expect(visitor.locator("header", { hasText: "Request" }).getByRole("link", { name: "Back" })).toHaveAttribute("href", "/widget?tab=feedback");
  await expect(visitor.getByRole("button", { name: "Close" })).toHaveCount(1);
  // Signed out on one they may see: they write, and sending asks them to sign in (a new tab), coming back to the post.
  await visitor.goto(`${portalUrl(slug)}/widget?tab=feedback&post=${darkMode.number}`);
  const signIn = visitor.getByRole("link", { name: "Sign in", exact: true });
  await expect(signIn).toHaveCount(0);
  await visitor.getByRole("textbox", { name: "Comment" }).fill("Please!");
  await visitor.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(visitor.getByRole("status").filter({ hasText: "Sign in to comment." })).toBeVisible();
  await expect(visitor.getByRole("textbox", { name: "Comment" })).toHaveText("Please!");
  await expect(signIn).toHaveAttribute("target", "_blank");
  expect(new URL((await signIn.getAttribute("href"))!, portalUrl(slug)).searchParams.get("next")).toBe(`/feedback/feature-requests/dark-mode-${darkMode.number}`);
  await checkpoint(visitor, "widget-post-signed-out");
  await visitor.context().close();

  // Signed out on the customer's page (it signs nobody in as it loads), they write; then the page signs them in: what they
  // wrote is still in the box, and goes as theirs.
  const later = await (await browser.newContext()).newPage();
  // (The site's page signs nobody in while it has no secret for the project; its token address needs it back.)
  const siteSecret = ssoSecrets.get(slug)!;
  ssoSecrets.delete(slug);
  await later.goto(sitePage("customer.localhost", slug));
  ssoSecrets.set(slug, siteSecret);
  await later.getByRole("button", { name: /^Feedback/ }).click();
  const laterWidget = later.frameLocator('iframe[title="Feedback"]');
  await laterWidget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await laterWidget.getByRole("region", { name: "Ideas" }).getByRole("link", { name: "Dark mode" }).click();
  const laterBox = laterWidget.getByRole("textbox", { name: "Comment" });
  await laterBox.fill("Written before signing in.");
  const traded = later.waitForResponse((response) => callsTrpc(response.request(), "widgetSession.signIn"));
  await later.evaluate(() =>
    (window as unknown as { Tuti: { identify(getToken: () => Promise<string>): void } }).Tuti.identify(() => fetch(`/token${location.pathname}`).then((r) => r.text())),
  );
  await traded;
  await expect(laterBox).toHaveText("Written before signing in.");
  await laterWidget.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(laterWidget.getByRole("region", { name: "Comments" }).getByRole("listitem").filter({ hasText: "Written before signing in." })).toContainText("Sam from Acme");
  await later.context().close();

  // Sam, whom the customer's site signs in: votes and comments on a post in the panel as himself.
  // On a short phone screen (the panel full screen), so the list scrolls.
  const sam = await (await browser.newContext({ viewport: { width: 390, height: 600 } })).newPage();
  await sam.goto(sitePage("customer.localhost", slug));
  await sam.getByRole("button", { name: /^Feedback/ }).click();
  const widget = sam.frameLocator('iframe[title="Feedback"]');
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  // Signed in (Mine is his), his list scrolled to its end, its last idea opened, then Back: the list where it was, the
  // focus on that idea, once the page has signed him in again and his own list has come.
  await widget.getByRole("button", { name: "Filter" }).click();
  await widget.getByRole("group", { name: "Filter" }).getByRole("button", { name: /^Sort/ }).click();
  await expect(widget.getByRole("menuitemradio", { name: "Mine" })).toBeVisible();
  await sam.keyboard.press("Escape");
  await expect(widget.getByRole("menu")).toBeHidden();
  const samScroller = widget.locator("[data-widget-scroll]");
  const samLast = widget.getByRole("region", { name: "Ideas" }).getByRole("listitem").getByRole("link").last();
  await expect(samLast).toBeVisible();
  await samScroller.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  const samScrolled = await samScroller.evaluate((element) => element.scrollTop);
  expect(samScrolled).toBeGreaterThan(0);
  const samTitle = (await samLast.textContent())!;
  await samLast.click();
  await expect(widget.getByRole("article", { name: samTitle })).toBeVisible();
  await widget.getByRole("link", { name: "Back" }).click();
  await expect(widget.getByRole("region", { name: "Ideas" }).getByRole("link", { name: samTitle, exact: true })).toBeFocused();
  await expect.poll(() => samScroller.evaluate((element) => element.scrollTop)).toBe(samScrolled);
  await widget.getByRole("region", { name: "Ideas" }).getByRole("link", { name: "Dark mode" }).click();
  const samPost = widget.getByRole("article", { name: "Dark mode" });
  await samPost.getByRole("button", { name: "Upvote (1 vote)" }).click();
  await expect(samPost.getByRole("button", { name: "Remove vote (2 votes)" })).toBeVisible();
  const samComments = widget.getByRole("region", { name: "Comments" });
  await widget.getByRole("textbox", { name: "Comment" }).fill("Sent from the app.");
  await widget.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(samComments.getByRole("listitem").filter({ hasText: "Sent from the app." })).toContainText("Sam from Acme");
  // His vote stays his after the page reads the post again.
  await expect(samPost.getByRole("button", { name: "Remove vote (2 votes)" })).toBeVisible();
  await sam.context().close();
});

test("a customer's site signs its users in to the widget with SSO, and they post from it", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  const secret = await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText();
  ssoSecrets.set(slug, secret);

  // A visitor of the customer's site, not signed in to Tuti at all.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(sitePage("customer.localhost", slug));
  await visitor.getByRole("button", { name: "Feedback" }).click();
  const widget = visitor.frameLocator('iframe[title="Feedback"]');
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await widget.getByRole("button", { name: "Share an idea" }).click();
  await expect(widget.getByText("Posting as Sam from Acme")).toBeVisible();
  await widget.getByLabel("Title").fill("Calendar sync");
  await checkpoint(visitor, "widget-signed-in-with-sso");
  await widget.getByRole("button", { name: "Post", exact: true }).click();
  await expect(widget.getByText("Feedback posted")).toBeVisible();
  // Back on the list, with his vote on it (an author's), which he takes back; Mine still has it, as his. (From the
  // keyboard: the toast is over the first idea for a few seconds.)
  const ideas = widget.getByRole("region", { name: "Ideas" });
  await ideas.getByRole("button", { name: "Remove vote (1 vote)" }).press("Enter");
  await expect(ideas.getByRole("button", { name: "Upvote (0 votes)" })).toBeVisible();
  // The similar ideas as he types say so too.
  const newPost = async () => {
    await widget.getByRole("button", { name: "Share an idea" }).click();
    await widget.getByLabel("Title").fill("Calendar sync");
  };
  // The form's Back link, to the list.
  const backToList = () => widget.getByRole("link", { name: "Back" }).click();
  await newPost();
  const similarIdeas = widget.getByRole("status").filter({ hasText: "Already posted? Vote on it instead:" });
  await expect(similarIdeas.getByRole("button", { name: "Upvote (0 votes)" })).toBeVisible();
  // He votes there, and the list says so. Mine (held a moment) shows nothing until it comes, not the
  // trending list, and coming doesn't undo the vote on screen.
  await similarIdeas.getByRole("button", { name: "Upvote (0 votes)" }).click();
  await expect(similarIdeas.getByRole("button", { name: "Remove vote (1 vote)" })).toBeVisible();
  await backToList();
  await expect(ideas.getByRole("button", { name: "Remove vote (1 vote)" })).toBeVisible();
  let releaseMine!: () => void;
  const mineHeld = new Promise<void>((resolve) => (releaseMine = resolve));
  const panelActions = PANEL_CALLS;
  await visitor.route(panelActions, async (route) => {
    if (callsTrpc(route.request(), "widgetIdeas.list")) {
      await mineHeld;
    }
    await route.continue();
  });
  await pickFilter(widget, "Sort", "Mine");
  await expect(ideas).toHaveAttribute("aria-busy", "true");
  await expect(ideas.getByRole("link")).toHaveCount(0);
  await checkpoint(visitor, "widget-feedback-mine-loading");
  releaseMine();
  await expect(ideas.getByRole("link")).toHaveText(["Calendar sync"]);
  await visitor.unroute(panelActions);
  await expect(ideas.getByRole("button", { name: "Remove vote (1 vote)" })).toBeVisible();
  await checkpoint(visitor, "widget-feedback-mine-with-sso");

  // The page signs someone else in: nothing of Sam's shows for them, and the similar ideas are looked for again, as theirs.
  type Identify = { Tuti: { identify(getToken: () => Promise<string>): void } };
  await visitor.route("**/token/**", (route) =>
    route.fulfill({ contentType: "text/plain", body: ssoToken(secret, { sub: "app-user-8", name: "Kim from Acme", email: `e2e-kim-${slug}@example.com` }) }),
  );
  // The form open (its similar ideas Sam's) as they're signed in.
  await newPost();
  await expect(similarIdeas.getByRole("button", { name: "Remove vote (1 vote)" })).toBeVisible();
  await visitor.evaluate((slug) => (window as unknown as Identify).Tuti.identify(() => fetch(`/token/${slug}`).then((r) => r.text())), slug);
  await expect(widget.getByText("Posting as Kim from Acme")).toBeVisible();
  await expect(similarIdeas.getByRole("button", { name: "Upvote (1 vote)" })).toBeVisible();
  await backToList();
  await expect(ideas.getByText("Nothing of yours yet")).toBeVisible();
  await pickFilter(widget, "Sort", "Trending");
  await expect(ideas.getByRole("button", { name: "Upvote (1 vote)" })).toBeVisible();
  await visitor.unroute("**/token/**");

  // Someone else votes meanwhile: the similar ideas' newer answer shows, in both lists.
  await (await apiFor(owner, slug))("/posts/1/vote", { voted: true, author: { id: "app-user-9", name: "Bea" } });
  await newPost();
  await widget.getByLabel("Title").fill("Calendar");
  await widget.getByLabel("Title").fill("Calendar sync");
  await expect(similarIdeas.getByRole("button", { name: "Upvote (2 votes)" })).toBeVisible();
  await backToList();
  await expect(ideas.getByRole("button", { name: "Upvote (2 votes)" })).toBeVisible();

  // A list that can't load says so, rather than looking empty.
  const failing = PANEL_CALLS;
  await visitor.route(failing, (route) => (callsTrpc(route.request(), "widgetIdeas.list") ? route.abort() : route.continue()));
  await pickFilter(widget, "Sort", "Mine");
  await expect(ideas.getByText("Couldn't load the ideas")).toBeVisible();
  await visitor.unroute(failing);

  // The post is Sam's, on the portal.
  await owner.goto(`${portalUrl(slug)}/feedback/feature-requests`);
  await expect(owner.getByRole("link", { name: "Calendar sync" })).toBeVisible();
  await expect(owner.getByText("Sam from Acme")).toBeVisible();

  // Then the site's next token doesn't check out (someone else, an expired one): nobody's posting,
  // not Sam still. Another part of the panel asks for it, as the docs' assistant does when opened.
  await visitor.route("**/token/**", (route) => route.fulfill({ contentType: "text/plain", body: "not-a-token" }));
  const asked = visitor.waitForResponse((response) => trades("not-a-token")(response.request()));
  // The panel's "ready for a token" message (WIDGET_READY_MESSAGE).
  await visitor.frames().find((frame) => frame.url().includes("/widget"))!.evaluate(() => window.parent.postMessage({ type: "tuti:ready" }, "*"));
  await asked;
  await expect(widget.getByText("Couldn't sign you in")).toBeVisible();
  await expect(widget.getByText("Posting as Sam from Acme")).toHaveCount(0);

  // Two at once: Sam's token, then one that doesn't check out, Sam's slower to trade. They're traded
  // in turn (Next.js sends a page's server actions one at a time), so the newest has the last word:
  // nobody, not Sam.
  const panel = visitor.frames().find((frame) => frame.url().includes("/widget"))!;
  type Counted = { identified: number };
  await panel.evaluate(() => {
    (window as unknown as Counted).identified = 0;
    window.addEventListener("message", (event) => {
      if ((event.data as { type?: unknown } | null)?.type === "tuti:identify") {
        (window as unknown as Counted).identified += 1;
      }
    });
  });
  let tokens = 0;
  const samToken = ssoToken(secret, { sub: "app-user-7", name: "Sam from Acme", email: samEmail(slug) });
  await visitor.unroute("**/token/**");
  await visitor.route("**/token/**", (route) => {
    tokens += 1;
    return route.fulfill({ contentType: "text/plain", body: tokens === 1 ? samToken : "not-a-token" });
  });
  const isSam = trades(samToken);
  const isExchange = (request: Sent) => isSam(request) || trades("not-a-token")(request);
  let releaseSam!: () => void;
  const samReleased = new Promise<void>((resolve) => (releaseSam = resolve));
  let answered = 0;
  visitor.on("response", (response) => isExchange(response.request()) && (answered += 1));
  await visitor.route(
    PANEL_CALLS,
    async (route) => {
      if (isSam(route.request())) {
        await samReleased;
      }
      await route.continue();
    },
  );
  const samAsked = visitor.waitForRequest(isSam);
  await panel.evaluate(() => window.parent.postMessage({ type: "tuti:ready" }, "*"));
  await samAsked;
  await panel.evaluate(() => window.parent.postMessage({ type: "tuti:ready" }, "*"));
  await panel.waitForFunction(() => (window as unknown as Counted).identified >= 2);
  releaseSam();
  await expect.poll(() => answered).toBeGreaterThanOrEqual(2);
  await expect(widget.getByText("Couldn't sign you in")).toBeVisible();
  await expect(widget.getByText("Posting as Sam from Acme")).toHaveCount(0);
});

test("someone a customer's site signs in attaches an image to a post from the widget, blurs and boxes it, and it shows in the post", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  ssoSecrets.set(slug, await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText());

  const visitor = await (await browser.newContext()).newPage();
  // The browser's capture (its picker can't be driven headless): first held until refuseCapture(), as a person refusing
  // it; with `captureTab` set, a tab's stream instead (a 640×360 canvas painted red), as one picking the tab.
  type Capture = { refuseCapture?: () => void; captureAsks?: number; captureTab?: boolean };
  await visitor.addInitScript(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const page = window as Capture;
      page.captureAsks = (page.captureAsks ?? 0) + 1;
      if (page.captureTab) {
        const tab = Object.assign(document.createElement("canvas"), { width: 640, height: 360 });
        const paint = () => {
          const context = tab.getContext("2d")!;
          context.fillStyle = "#ff0000";
          context.fillRect(0, 0, 640, 360);
        };
        paint();
        setInterval(paint, 50);
        return tab.captureStream(30);
      }
      return new Promise((_, reject) => (page.refuseCapture = () => reject(new DOMException("Refused", "NotAllowedError"))));
    };
  });
  await visitor.goto(sitePage("customer.localhost", slug));
  await visitor.getByRole("button", { name: "Feedback" }).click();
  const widget = visitor.frameLocator('iframe[title="Feedback"]');
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await widget.getByRole("button", { name: "Share an idea" }).click();
  await expect(widget.getByText("Posting as Sam from Acme")).toBeVisible();
  await widget.getByLabel("Title").fill("The chart is cut off");
  const submit = widget.getByRole("button", { name: "Post", exact: true });
  // The post waits from the moment a capture's asked for (not once it's come); refused, it goes on, and an image can be attached instead.
  const attachScreenshot = widget.getByRole("button", { name: "Attach a screenshot" });
  await attachScreenshot.click();
  await expect(submit).toBeDisabled();
  // Meanwhile another capture or an image does nothing: one at a time.
  await expect(attachScreenshot).toBeDisabled();
  await attachScreenshot.click({ force: true });
  const picker = widget.locator('input[type="file"][aria-label="Attach an image"]');
  const image = { name: "page.png", mimeType: "image/png", buffer: png(800, 400) };
  await picker.setInputFiles(image);
  const panel = visitor.frames().find((frame) => frame.url().includes("/widget"))!;
  await panel.evaluate(() => (window as Capture).refuseCapture!());
  await expect(submit).toBeEnabled();
  expect(await panel.evaluate(() => (window as Capture).captureAsks)).toBe(1);
  await expect(widget.getByRole("group", { name: "Screenshot" })).toHaveCount(0);
  await expect(widget.getByRole("button", { name: "Attach an image" })).toBeVisible();
  // A tab picked: its frame is the editor's, and what's added. Cancelled, the focus is back on Attach a screenshot.
  await panel.evaluate(() => void ((window as Capture).captureTab = true));
  const editor = widget.getByRole("group", { name: "Screenshot" });
  await attachScreenshot.click();
  await expect(editor.getByText("Shown with your post")).toBeVisible();
  await editor.getByRole("button", { name: "Cancel" }).click();
  await expect(editor).toHaveCount(0);
  await expect(attachScreenshot).toBeFocused();
  // Cancelled while Add's export is still being written (held): nothing's attached.
  type HeldExport = { releaseExport?: () => void; toBlobAsWritten?: HTMLCanvasElement["toBlob"] };
  await panel.evaluate(() => {
    const page = window as HeldExport;
    page.toBlobAsWritten = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      page.releaseExport = () => page.toBlobAsWritten!.apply(this, args);
    };
  });
  await attachScreenshot.click();
  await editor.getByRole("button", { name: "Add" }).click();
  await expect.poll(() => panel.evaluate(() => !!(window as HeldExport).releaseExport)).toBe(true);
  await editor.getByRole("button", { name: "Cancel" }).click();
  await panel.evaluate(() => {
    const page = window as HeldExport;
    HTMLCanvasElement.prototype.toBlob = page.toBlobAsWritten!;
    page.releaseExport!();
  });
  await expect(editor).toHaveCount(0);
  await expect(widget.getByRole("img", { name: "Screenshot" })).toHaveCount(0);
  await expect(submit).toBeEnabled();
  await attachScreenshot.click();
  await editor.getByRole("button", { name: "Add" }).click();
  const preview = widget.getByRole("img", { name: "Screenshot" });
  const captured = await preview.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: img.naturalWidth, height: img.naturalHeight });
    const context = canvas.getContext("2d")!;
    context.drawImage(img, 0, 0);
    return { width: img.naturalWidth, height: img.naturalHeight, pixel: [...context.getImageData(320, 180, 1, 1).data] };
  });
  expect(captured.width).toBe(640);
  expect(captured.height).toBe(360);
  expect(captured.pixel[0]).toBeGreaterThan(200);
  expect(captured.pixel[1]).toBeLessThan(50);
  expect(captured.pixel[2]).toBeLessThan(50);
  await widget.getByRole("button", { name: "Remove Screenshot" }).click();
  await expect(attachScreenshot).toBeFocused();
  // The image picker's file, as phones attach one. One that isn't an image says so.
  await picker.setInputFiles({ name: "notes.png", mimeType: "image/png", buffer: Buffer.from("not an image") });
  await expect(widget.getByRole("alert").filter({ hasText: "Couldn't open that image" })).toBeVisible();
  await picker.setInputFiles(image);
  await expect(editor.getByText("Shown with your post")).toBeVisible();
  const drag = async (from: [number, number], to: [number, number]) => {
    const box = (await editor.locator("canvas").boundingBox())!;
    await visitor.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
    await visitor.mouse.down();
    await visitor.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 4 });
    await visitor.mouse.up();
  };
  // An Escape another control handles is its own: closing the details' / menu keeps the editor and its marks.
  await drag([0.1, 0.1], [0.4, 0.3]);
  const details = widget.getByRole("textbox", { name: "Details" });
  await details.click();
  await details.pressSequentially("/");
  const blocks = widget.getByRole("listbox", { name: "Blocks" });
  await expect(blocks).toBeVisible();
  await visitor.keyboard.press("Escape");
  await expect(blocks).toBeHidden();
  await expect(editor).toBeVisible();
  await expect(editor.getByRole("button", { name: "Undo" })).toBeEnabled();
  // Escape after drawing (the focus no longer in the editor) leaves the editor, not the panel.
  await drag([0.5, 0.5], [0.6, 0.6]);
  await visitor.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  await expect(widget.getByLabel("Title")).toBeVisible();
  await expect(attachScreenshot).toBeFocused();
  await picker.setInputFiles(image);
  // It opens on the blur; the post waits until it's added.
  await expect(editor.getByRole("button", { name: "Blur" })).toHaveAttribute("aria-pressed", "true");
  await expect(submit).toBeDisabled();
  await drag([0.1, 0.1], [0.4, 0.3]);
  await editor.getByRole("button", { name: "Box" }).click();
  await drag([0.5, 0.5], [0.9, 0.8]);
  await expect(editor.getByRole("button", { name: "Undo" })).toBeEnabled();
  await checkpoint(visitor, "widget-screenshot-editor");
  await editor.getByRole("button", { name: "Add" }).click();
  await expect(widget.getByRole("img", { name: "Screenshot" })).toBeVisible();
  await expect(widget.getByRole("button", { name: "Remove Screenshot" })).toBeFocused();
  // An upload that fails keeps the post and its screenshot, and says so.
  await visitor.route(PANEL_CALLS, (route) => (callsTrpc(route.request(), "uploads.create") ? route.abort() : route.continue()));
  await submit.click();
  await expect(widget.getByText("Couldn't upload it")).toBeVisible();
  await expect(widget.getByRole("img", { name: "Screenshot" })).toBeVisible();
  await expect(widget.getByText("Feedback posted")).toHaveCount(0);
  await visitor.unroute(PANEL_CALLS);
  // A post that fails after the upload: trying again posts the same upload, not another.
  let uploads = 0;
  visitor.on("request", (request) => callsTrpc(request, "uploads.create") && uploads++);
  await visitor.route(PANEL_CALLS, (route) => (callsTrpc(route.request(), "posts.create") ? route.abort() : route.continue()));
  await submit.click();
  await expect(widget.getByText("Something went wrong. Try again.")).toBeVisible();
  await visitor.unroute(PANEL_CALLS);
  // While it's going, the screenshot stays as shown: it can't be taken off (the post would go with it all the same).
  let releasePost!: () => void;
  const postHeld = new Promise<void>((resolve) => (releasePost = resolve));
  await visitor.route(PANEL_CALLS, async (route) => {
    if (callsTrpc(route.request(), "posts.create")) {
      await postHeld;
    }
    await route.continue();
  });
  const posting = visitor.waitForRequest((request) => callsTrpc(request, "posts.create"));
  await submit.click();
  await posting;
  await expect(widget.getByRole("button", { name: "Remove Screenshot" })).toBeDisabled();
  await expect(widget.getByRole("img", { name: "Screenshot" })).toBeVisible();
  releasePost();
  await expect(widget.getByText("Feedback posted")).toBeVisible();
  await visitor.unroute(PANEL_CALLS);
  await expect(widget.getByRole("img", { name: "Screenshot" })).toHaveCount(0);
  expect(uploads).toBe(1);

  // On the portal, the post shows it.
  await owner.goto(`${portalUrl(slug)}/feedback/feature-requests`);
  await owner.getByRole("link", { name: "The chart is cut off" }).click();
  const shown = owner.getByRole("main").locator("figure.rich-image").getByRole("img", { name: "Screenshot" });
  await expect.poll(() => shown.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  // The one shown: the 800×400 image, as wide again as it's tall.
  expect(await shown.evaluate((img: HTMLImageElement) => img.naturalWidth / img.naturalHeight)).toBe(2);
  await checkpoint(owner, "portal-post-with-screenshot");
});

test("a private portal's widget asks visitors to sign in; people the customer's site signs in see it", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  const secret = await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText();
  // An announcement: new to whoever may read the portal, and nobody else hears of it.
  const api = await apiFor(owner, slug);
  await api("/changelog", { title: "Calendar sync is here", body: "Your events, both ways." });
  await api("/changelog/1/publish", {});
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("combobox", { name: "Who can see your portal" }).click();
  await owner.getByRole("option", { name: "Private" }).click();
  await expect(owner.getByText("Portal is now private")).toBeVisible();

  // The customer's site doesn't sign this visitor in: the panel shows nothing of the portal.
  const visitor = await (await browser.newContext()).newPage();
  const latest = visitor.waitForResponse((response) => response.url().includes("/api/widget/latest"));
  await visitor.goto(sitePage("customer.localhost", slug));
  await latest;
  await expect(visitor.getByRole("button", { name: "Feedback" })).toHaveAccessibleName("Feedback");
  await visitor.getByRole("button", { name: "Feedback" }).click();
  const widget = visitor.frameLocator('iframe[title="Feedback"]');
  await expect(widget.getByText("Sign in to see this.", { exact: false })).toBeVisible();
  await expect(widget.getByRole("navigation", { name: "Widget" })).toHaveCount(0);
  await checkpoint(visitor, "widget-private-signed-out");

  // Once it signs them in (Tuti.identify), the panel shows the portal, on every tab.
  // The launcher's dot and Home's "1 new" say there's an update they haven't seen.
  ssoSecrets.set(slug, secret);
  await visitor.reload();
  await expect(visitor.getByRole("button", { name: /^Feedback/ })).toHaveAccessibleName("Feedback, new updates");
  await visitor.getByRole("button", { name: /^Feedback/ }).click();
  await expect(widget.getByRole("region", { name: "Latest update" })).toContainText("1 new");
  await checkpoint(visitor, "widget-private-whats-new");
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await widget.getByRole("button", { name: "Share an idea" }).click();
  await expect(widget.getByText("Posting as Sam from Acme")).toBeVisible();
  // The form's Back link, to the list and its tabs.
  await widget.getByRole("link", { name: "Back" }).click();
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Home" }).click();
  await expect(widget.getByText("How can we help?")).toBeVisible();
  await checkpoint(visitor, "widget-private-signed-in-with-sso");

  // Then the site's next token doesn't check out (someone else, an expired one): nobody's signed in,
  // not Sam still. Another part of the panel asks for it, as the docs' assistant does when opened.
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await widget.getByRole("button", { name: "Share an idea" }).click();
  await expect(widget.getByText("Posting as Sam from Acme")).toBeVisible();
  await visitor.route("**/token/**", (route) => route.fulfill({ contentType: "text/plain", body: "not-a-token" }));
  const asked = visitor.waitForResponse((response) => callsTrpc(response.request(), "widgetSession.signIn"));
  await visitor.frames().find((frame) => frame.url().includes("/widget"))!.evaluate(() => window.parent.postMessage({ type: "tuti:ready" }, "*"));
  await asked;
  // The panel's pages don't show the private portal to them any more.
  await expect(widget.getByText("Sign in to see this.", { exact: false })).toBeVisible();
  await expect(widget.getByText("Posting as Sam from Acme")).toHaveCount(0);
});

test("a new announcement pops up by the launcher, once, for visitors who were here before it, with the setting on", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const announce = async (number: number, title: string, body: string) => {
    await api("/changelog", { title, body });
    await api(`/changelog/${number}/publish`, {});
  };
  await announce(1, "Faster search", "Results as you type.");

  // Visitors on the customer's site. Routing turns off the browser's cache, so every page load reads /api/widget/latest
  // afresh (it's cached for a minute), as a visitor coming back later would.
  const visit = async (page: Page, query = "") => {
    const latest = page.waitForResponse((response) => response.url().includes("/api/widget/latest"));
    await page.goto(sitePage("customer.localhost", slug) + query);
    return (await (await latest).json()) as Record<string, unknown>;
  };
  const visitorOn = async (options: Parameters<typeof browser.newContext>[0] = {}) => {
    const page = await (await browser.newContext(options)).newPage();
    await page.route("**/api/widget/latest*", (route) => route.continue());
    return page;
  };
  const ada = await visitorOn();
  const bo = await visitorOn({ colorScheme: "dark" });
  const launcherOf = (page: Page) => page.getByRole("button", { name: /^Feedback/ });
  const popupOf = (page: Page) => page.getByRole("region", { name: "What's new" });

  // A first visit: the dot for the announcement, never a popup (nobody's greeted by old news).
  await visit(ada);
  await expect(launcherOf(ada)).toHaveAccessibleName("Feedback, new updates");
  await expect(popupOf(ada)).toHaveCount(0);

  // On by default, in Settings → Changelog (not Widget, where it was). Turned off, saved through tRPC (widget.update):
  // an announcement published since Ada's visit is only the dot, and the script isn't told about it.
  await owner.goto(`/app/${slug}/settings/changelog`);
  const setting = owner.getByRole("switch", { name: "Announcement popup" });
  // Saved once nothing's left to save ("Saving…" till then), not by its toast: the first save's may still be up.
  const save = async () => {
    const saved = trpcRequest(owner, "widget.update");
    await owner.getByRole("button", { name: "Save changes" }).click();
    await saved;
    await expect(owner.getByRole("button", { name: "Save changes" })).toBeDisabled();
  };
  await expect(setting).toBeChecked();
  await setting.scrollIntoViewIfNeeded();
  await checkpoint(owner, "settings-changelog-popup", { fullPage: false });
  await setting.click();
  await save();
  await expect(owner.getByText("Announcements saved")).toBeVisible();
  await announce(2, "Saved filters", "Keep the views you use.");
  expect(await visit(ada)).not.toHaveProperty("announcement");
  await expect(launcherOf(ada)).toHaveAccessibleName("Feedback, new updates");
  await expect(popupOf(ada)).toHaveCount(0);
  // That visit is dated ten seconds early (a publish still committing counts as after it): Ada's last visit, as a later
  // one would be, is well after the announcement.
  await ada.evaluate((slug) => localStorage.setItem(`tuti:visit:${slug}`, new Date(Date.now() + 60_000).toISOString()), slug);

  // The team turns it back on.
  await setting.click();
  await expect(setting).toBeChecked();
  await save();

  // Published before Ada's last visit and still unseen: the dot, no popup.
  expect(await visit(ada)).toMatchObject({ announcement: { slug: "saved-filters", title: "Saved filters" } });
  await expect(launcherOf(ada)).toHaveAccessibleName("Feedback, new updates");
  await expect(popupOf(ada)).toHaveCount(0);
  await visit(bo);

  // A new announcement, with a cover, published after both visited.
  await api("/changelog", { title: "Calendar sync is here", body: `Your events, both ways. ${"Meetings you add in Acme show up in your calendar, and back. ".repeat(4)}` });
  await owner.goto(`/app/${slug}/changelog/3`);
  const scratch = await owner.context().newPage();
  await scratch.setContent('<div id="cover" style="width:1200px;height:600px;background:linear-gradient(135deg,#0f766e,#1d4ed8)"></div>');
  const coverPicture = await scratch.locator("#cover").screenshot();
  await scratch.close();
  const featured = owner.getByRole("group", { name: "Featured image" });
  await featured.locator('input[type="file"]').setInputFiles({ name: "cover.png", mimeType: "image/png", buffer: coverPicture });
  await expect(featured.getByRole("img")).toBeVisible();
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.getByText("Saved", { exact: true })).toBeVisible();
  await api("/changelog/3/publish", {});

  // Ada comes back: it pops up by the launcher, without taking focus.
  await visit(ada);
  const popup = popupOf(ada);
  await expect(popup.getByText("Calendar sync is here")).toBeVisible();
  await expect(popup.getByText(/^Your events, both ways\./)).toBeVisible();
  await expect(popup.locator("img")).toHaveJSProperty("complete", true);
  await expect(popup.getByRole("button", { name: "Close" })).toBeVisible();
  expect(await ada.evaluate(() => document.activeElement === document.body)).toBe(true);
  // Keyboard: right after the launcher.
  await launcherOf(ada).focus();
  await ada.keyboard.press("Tab");
  await expect(popup.getByRole("button", { name: "Read more" })).toBeFocused();
  await ada.evaluate(() => (document.activeElement as HTMLElement).blur());
  await checkpoint(ada, "popup-desktop-light");
  // On a phone it's as wide as the screen allows, above the launcher, never over it.
  await ada.setViewportSize({ width: 390, height: 844 });
  const [card, button] = [(await popup.boundingBox())!, (await launcherOf(ada).boundingBox())!];
  expect(card.x).toBeGreaterThanOrEqual(0);
  expect(card.x + card.width).toBeLessThanOrEqual(390);
  expect(card.y + card.height).toBeLessThanOrEqual(button.y);
  await checkpoint(ada, "popup-phone-light");
  // On its side the card fits above the launcher, scrolling, its Close on screen.
  await ada.setViewportSize({ width: 844, height: 360 });
  expect((await popup.getByRole("button", { name: "Close" }).boundingBox())!.y).toBeGreaterThanOrEqual(0);
  expect((await popup.boundingBox())!.y).toBeGreaterThanOrEqual(0);
  await ada.setViewportSize({ width: 1280, height: 720 });

  // Closing it keeps it away for that entry in this browser, without marking it seen: the dot stays.
  await popup.getByRole("button", { name: "Close" }).click();
  await expect(popup).toHaveCount(0);
  await expect(launcherOf(ada)).toBeFocused();
  await expect(launcherOf(ada)).toHaveAccessibleName("Feedback, new updates");
  // Still away after a reload, even as if Ada hadn't been here since it was published.
  await ada.evaluate((key) => localStorage.setItem(key, "2000-01-01T00:00:00.000Z"), `tuti:visit:${slug}`);
  await visit(ada);
  await expect(launcherOf(ada)).toHaveAccessibleName("Feedback, new updates");
  await expect(popup).toHaveCount(0);

  // Bo, in dark mode: Read more opens the panel at the entry, and the popup is gone.
  await visit(bo);
  const boPopup = popupOf(bo);
  await expect(boPopup.getByText("Calendar sync is here")).toBeVisible();
  await expect(boPopup.locator("img")).toHaveJSProperty("complete", true);
  await checkpoint(bo, "popup-desktop-dark");
  await bo.setViewportSize({ width: 390, height: 844 });
  await checkpoint(bo, "popup-phone-dark");
  await bo.setViewportSize({ width: 1280, height: 720 });
  await boPopup.getByRole("button", { name: "Read more" }).click();
  const panel = bo.frameLocator('iframe[title="Feedback"]');
  await expect(panel.getByRole("heading", { level: 1, name: "Calendar sync is here" })).toBeVisible();
  await expect(boPopup).toHaveCount(0);
  await closeWithEscape(bo, bo.locator("#tuti-widget"));
  await expect(boPopup).toHaveCount(0);
  // Read, it's seen: the dot's gone.
  await expect(launcherOf(bo)).toHaveAccessibleName("Feedback");

  // On the portal itself (its own browser storage): under the portal's dialogs and menus, as its launcher, and gone once
  // the visitor goes to the changelog, where the announcement is (without reloading the script).
  await ada.goto(portalUrl(slug));
  await expect(ada.getByRole("button", { name: /^Feedback/ })).toBeVisible();
  await announce(4, "Exports", "Download your data.");
  await ada.reload();
  const portalPopup = popupOf(ada);
  await expect(portalPopup.getByText("Exports")).toBeVisible();
  await expect(ada.locator("#tuti-popup")).toHaveCSS("z-index", "45");
  await ada.getByRole("banner").getByRole("link", { name: "Changelog" }).click();
  await expect(ada).toHaveURL(/\/changelog/);
  await expect(portalPopup).toHaveCount(0);

  // Reactions on the card. The site signs its users in now: Ada is Sam there. Someone reacted ❤️ already.
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  ssoSecrets.set(slug, await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText());
  await announce(5, "Bulk edit", "Change many posts at once.");
  await api("/changelog/5/reactions", { reaction: "heart", reacted: true, author: { id: "e2e-someone-else" } });
  await visit(ada);
  const reactable = popupOf(ada);
  await expect(reactable.getByText("Bulk edit")).toBeVisible();
  const heart = reactable.getByRole("button", { name: /^React with ❤️/ });
  await expect(heart).toHaveAccessibleName("React with ❤️ (1)");
  await expect(heart).toBeEnabled();
  // Sam reacts: shown at once, and saved; the card stays, not marked seen.
  const saved = ada.waitForResponse((response) => response.url().includes("/api/widget/seen") && response.request().method() === "PUT");
  await heart.click();
  await expect(heart).toHaveAccessibleName("React with ❤️ (2)");
  await expect(heart).toHaveAttribute("aria-pressed", "true");
  expect(await (await saved).json()).toEqual({ reactions: { thumbs_up: 0, heart: 2, tada: 0 } });
  await expect(launcherOf(ada)).toHaveAccessibleName("Feedback, new updates");
  await ada.mouse.move(0, 0);
  await checkpoint(ada, "popup-reacted");
  // Theirs on the next page too (read for them, never from this browser).
  await ada.evaluate((slug) => (localStorage.removeItem(`tuti:popup:${slug}`), localStorage.setItem(`tuti:visit:${slug}`, "2000-01-01T00:00:00.000Z")), slug);
  await visit(ada);
  await expect(reactable.getByRole("button", { name: "React with ❤️ (2)" })).toHaveAttribute("aria-pressed", "true");
  // Bo, on a page that signs nobody in: the counts, nothing to press.
  await visit(bo, "?signed-out");
  const boHeart = popupOf(bo).getByRole("button", { name: "React with ❤️ (2)" });
  await expect(boHeart).toBeDisabled();
  await expect(boHeart).toHaveAttribute("title", "Sign in to react");
  await expect(boHeart).toHaveAttribute("aria-pressed", "false");

  // A private portal says nothing of its announcements to the script: no popup, nor a dot.
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("combobox", { name: "Who can see your portal" }).click();
  await owner.getByRole("option", { name: "Private" }).click();
  await expect(owner.getByText("Portal is now private")).toBeVisible();
  await announce(6, "Audit log", "See who changed what.");
  expect(await visit(ada, "?signed-out")).toMatchObject({ latest: null, private: true });
  await expect(launcherOf(ada)).toHaveAccessibleName("Feedback");
  await expect(popupOf(ada)).toHaveCount(0);
});

test("someone a customer's site signs in gets the popup for an update for their reader group; a visitor it signs nobody in gets everyone's", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  ssoSecrets.set(slug, await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText());
  // The site's signed-in user (Sam) is an enterprise customer; the newest update is for enterprise customers only.
  const api = await apiFor(owner, slug);
  await api("/users", { users: [{ id: "app-user-7", properties: { plan: "enterprise" } }] });
  await api("/groups", { name: "Enterprise", conditions: [{ property: "plan", op: "is", value: "enterprise" }] });
  await api("/changelog", { title: "Dark mode", body: "Switch themes from your profile menu." });
  await api("/changelog/1/publish", {});
  await api("/changelog", { title: "Audit log export", body: "Download your audit log as CSV.", groups: ["enterprise"] });
  await api("/changelog/2/publish", {});

  // Both were here before these went out (never a popup on a first visit).
  const visitor = async (query = "") => {
    const page = await (await browser.newContext()).newPage();
    const address = sitePage("customer.localhost", slug) + query;
    await page.goto(address);
    await expect(page.getByRole("button", { name: /^Feedback/ })).toBeVisible();
    await page.evaluate((slug) => localStorage.setItem(`tuti:visit:${slug}`, "2000-01-01T00:00:00.000Z"), slug);
    await page.goto(address);
    return page;
  };
  const sam = await visitor();
  const bo = await visitor("?signed-out");
  const popupOf = (page: Page) => page.getByRole("region", { name: "What's new" });

  // Sam's card is the enterprise update (the public answer, everyone's, only says a newer one is for some groups).
  const card = popupOf(sam);
  await expect(card.getByText("Audit log export")).toBeVisible();
  await expect(card.getByText("Download your audit log as CSV.")).toBeVisible();
  await expect(card.getByText("Dark mode")).toHaveCount(0);
  await sam.mouse.move(0, 0);
  await checkpoint(sam, "popup-group-reader");
  // Their reaction goes on it.
  const saved = sam.waitForResponse((response) => response.url().includes("/api/widget/seen") && response.request().method() === "PUT");
  await card.getByRole("button", { name: /^React with 👍/ }).click();
  expect(JSON.parse((await saved).request().postData()!)).toMatchObject({ entry: "audit-log-export", reaction: "thumbs_up", reacted: true });
  await expect(card.getByRole("button", { name: "React with 👍 (1)" })).toHaveAttribute("aria-pressed", "true");

  // Bo, whom the site signs nobody in for: everyone's newest, never the enterprise one.
  await expect(popupOf(bo).getByText("Dark mode")).toBeVisible();
  await expect(popupOf(bo).getByText("Audit log export")).toHaveCount(0);
  await bo.mouse.move(0, 0);
  await checkpoint(bo, "popup-signed-out-everyones");
});

test("someone a customer's site signs in sees what's new on one device, and it isn't new on their others", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  ssoSecrets.set(slug, await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText());
  const key = await createApiKey(owner, slug, "Widget seen test");
  const api = async (path: string, body: object) => {
    const response = await fetch(`${APP_URL}/api/v1${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.ok).toBe(true);
  };
  await api("/changelog", { title: "Calendar sync is here", body: "Your events, both ways." });
  await api("/changelog/1/publish", {});

  // Sam (signed in by the customer's site) on their phone: new, until they look.
  const site = sitePage("customer.localhost", slug);
  const phone = await (await browser.newContext()).newPage();
  await phone.goto(site);
  const launcher = phone.getByRole("button", { name: "Feedback" });
  await expect(launcher).toHaveAttribute("aria-label", "Feedback, new updates");
  await checkpoint(phone, "widget-new-for-signed-in-user");
  await launcher.click();
  const widget = phone.frameLocator('iframe[title="Feedback"]');
  const latest = widget.getByRole("region", { name: "Latest update" });
  await expect(latest).toContainText("1 new");
  await expect(latest.getByText("New", { exact: true })).toBeVisible();
  // Opened from Home, the update itself (not Updates' list) marks it seen, and Back goes to Home, where it isn't new.
  await latest.getByRole("link", { name: /Calendar sync is here/ }).click();
  await expect(widget.getByRole("heading", { level: 1, name: "Calendar sync is here" })).toBeVisible();
  await expect(launcher).toHaveAttribute("aria-label", "Feedback");
  await checkpoint(phone, "widget-whats-new-seen");
  const homeAnswered = await seenAnswers(phone, "home");
  await widget.getByRole("link", { name: "Home", exact: true }).click();
  await expect.poll(homeAnswered).toBeGreaterThan(0);
  await expect(latest).not.toContainText("1 new");
  await expect(latest.getByText("New", { exact: true })).toHaveCount(0);

  // On their laptop (another browser, nothing in its storage) it isn't new. It's recorded as
  // the panel shows it, so that may take a moment.
  const laptop = await (await browser.newContext()).newPage();
  await expect(async () => {
    await laptop.goto(site);
    await expect(laptop.getByRole("button", { name: "Feedback" })).toHaveAttribute("aria-label", "Feedback", { timeout: 5_000 });
  }).toPass();
  // Nor in its panel: Home counts nothing new, and the update isn't unread.
  await laptop.getByRole("button", { name: "Feedback" }).click();
  const laptopWidget = laptop.frameLocator('iframe[title="Feedback"]');
  await expect(laptopWidget.getByText("How can we help?")).toBeVisible();
  // Counting What's new's own answer: Home's (asked as it hydrates) says nothing about the list.
  const answered = await seenAnswers(laptop, "whats-new");
  await laptopWidget.getByRole("region", { name: "Latest update" }).getByRole("link", { name: /^See all/ }).click();
  await expect(laptopWidget.getByRole("article", { name: "Calendar sync is here" })).toBeVisible();
  await expect.poll(answered).toBeGreaterThan(0);
  await expect(laptopWidget.getByRole("article", { name: "Calendar sync is here" }).getByText("New", { exact: true })).toHaveCount(0);
  await checkpoint(laptop, "widget-seen-on-another-device");
  // Reacting in the panel, as them: 🎉 on the laptop is theirs on the phone too.
  await laptopWidget.getByRole("link", { name: "Calendar sync is here", exact: true }).click();
  // The update open, not still loading: until then the list's card is there, its own 🎉 live for them too.
  await expect(laptopWidget.getByRole("heading", { level: 1, name: "Calendar sync is here" })).toBeVisible();
  const tada = laptopWidget.getByRole("button", { name: /^React with 🎉/ });
  await expect(tada).toBeEnabled();
  await tada.click();
  await expect(tada).toHaveAttribute("aria-pressed", "true");
  await expect(tada).toHaveAccessibleName("React with 🎉 (1)");
  await checkpoint(laptop, "widget-entry-reacted");
  // The page switches to someone else: until their token is traded (held here), nobody's reactions, and none to give.
  await laptop.route("**/*", (route) => (callsTrpc(route.request(), "widgetSession.signIn") ? undefined : route.fallback()));
  await laptop.evaluate(() => (window as unknown as { Tuti: { identify(getToken: () => string): void } }).Tuti.identify(() => "late-token"));
  await expect(tada).toHaveAttribute("aria-pressed", "false");
  await expect(tada).toBeDisabled();
  // On the phone, from Home's card: the update open (its own 🎉, not a list card's).
  await latest.getByRole("link", { name: /Calendar sync is here/ }).click();
  await expect(widget.getByRole("heading", { level: 1, name: "Calendar sync is here" })).toBeVisible();
  await expect(widget.getByRole("button", { name: "React with 🎉 (1)" })).toHaveAttribute("aria-pressed", "true");
  // The page signs them out: the count stays, but it isn't theirs any more, nor anyone's to give.
  await phone.evaluate(() => (window as unknown as { Tuti: { identify(getToken: () => null): void } }).Tuti.identify(() => null));
  await expect(widget.getByRole("button", { name: "React with 🎉 (1)" })).toHaveAttribute("aria-pressed", "false");
  await expect(widget.getByRole("button", { name: "React with 🎉 (1)" })).toBeDisabled();
  // On a third device: their token is traded, but until their own reactions are read (held here), none to give.
  const tablet = await (await browser.newContext()).newPage();
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = false;
  // The read of which reactions they left (changelog.myReactions).
  await tablet.route("**/*", async (route) => {
    if (callsTrpc(route.request(), "changelog.myReactions")) {
      held = true;
      await released;
    }
    await route.fallback();
  });
  await tablet.goto(site);
  await tablet.getByRole("button", { name: /^Feedback/ }).click();
  const tabletWidget = tablet.frameLocator('iframe[title="Feedback"]');
  await tabletWidget.getByRole("region", { name: "Latest update" }).getByRole("link", { name: /^See all/ }).click();
  await tabletWidget.getByRole("link", { name: "Calendar sync is here", exact: true }).click();
  // The update's own 🎉, not the list card's (which shows the count too).
  await expect(tabletWidget.getByRole("heading", { level: 1, name: "Calendar sync is here" })).toBeVisible();
  await expect.poll(() => held).toBe(true);
  const tabletTada = tabletWidget.getByRole("button", { name: "React with 🎉 (1)" });
  await expect(tabletTada).toBeDisabled();
  await expect(tabletTada).toHaveAttribute("aria-pressed", "false");
  release();
  await expect(tabletTada).toBeEnabled();
  await expect(tabletTada).toHaveAttribute("aria-pressed", "true");
  await tablet.context().close();
  await phone.context().close();
  await laptop.context().close();

  // A newer announcement, opened from Home on another device: the earlier one seen (in Updates, on the laptop) as only the
  // widget's script knows, opening this one marks it seen, and Home's "1 new" goes.
  await api("/changelog", { title: "Offline mode", body: "Works on the train." });
  await api("/changelog/2/publish", {});
  const desktop = await (await browser.newContext()).newPage();
  await desktop.goto(site);
  await desktop.getByRole("button", { name: /^Feedback/ }).click();
  const desktopWidget = desktop.frameLocator('iframe[title="Feedback"]');
  const desktopLatest = desktopWidget.getByRole("region", { name: "Latest update" });
  await expect(desktopLatest).toContainText("Offline mode");
  await expect(desktopLatest).toContainText("1 new");
  // Marked once the script has answered the update's own panel (what they'd seen decides it).
  const entryAnswered = await seenAnswers(desktop, "whats-new");
  await desktopLatest.getByRole("link", { name: /Offline mode/ }).click();
  await expect(desktopWidget.getByRole("heading", { level: 1, name: "Offline mode" })).toBeVisible();
  await expect.poll(entryAnswered).toBeGreaterThan(0);
  const desktopAnswered = await seenAnswers(desktop, "home");
  await desktopWidget.getByRole("link", { name: "Home", exact: true }).click();
  await expect.poll(desktopAnswered).toBeGreaterThan(0);
  await expect(desktopLatest).not.toContainText("1 new");
  await desktop.context().close();
});

test("someone a customer's site signs in comments on an update in the widget, edits and deletes their own; signed out, it says how to sign in", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  ssoSecrets.set(slug, await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText());
  const api = await apiFor(owner, slug);
  // Longer than a short phone's panel, so its reactions are pinned there (below).
  await api("/changelog", { title: "Calendar sync is here", markdown: `Your events, both ways.\n\n${"Meetings you add in Acme show up in your calendar, and the ones in your calendar show up in Acme.\n\n".repeat(8)}[How to connect your calendar](https://example.com/calendar-guide)` });
  await api("/changelog/1/publish", {});

  // Sam, signed in by the customer's site, opens the update from What's new.
  const sam = await (await browser.newContext()).newPage();
  await sam.goto(sitePage("customer.localhost", slug));
  await sam.getByRole("button", { name: /^Feedback/ }).click();
  const widget = sam.frameLocator('iframe[title="Feedback"]');
  await widget.getByRole("region", { name: "Latest update" }).getByRole("link", { name: /^See all/ }).click();
  await widget.getByRole("link", { name: "Calendar sync is here", exact: true }).click();
  const comments = widget.getByRole("region", { name: "Comments" });
  await expect(comments.getByRole("heading", { name: "0 comments" })).toBeVisible();
  // Under the reactions: the box, theirs once the page signed them in.
  await comments.getByRole("textbox", { name: "Comment" }).fill("Works with my work calendar too.");
  await comments.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(widget.getByText("Comment posted")).toBeVisible();
  await expect(comments.getByRole("heading", { name: "1 comment" })).toBeVisible();
  const own = comments.getByRole("listitem").filter({ hasText: "Sam from Acme" });
  await expect(own).toContainText("Works with my work calendar too.");
  await checkpoint(sam, "widget-entry-commented");
  // They edit it.
  await own.getByRole("button", { name: "Edit your comment" }).click();
  await expect(comments.getByRole("textbox", { name: "Edit your comment" })).toHaveText("Works with my work calendar too.");
  await replaceText(comments.getByRole("textbox", { name: "Edit your comment" }), "Works with my work and home calendars.");
  await comments.getByRole("button", { name: "Save" }).click();
  await expect(widget.getByText("Comment saved")).toBeVisible();
  await expect(own).toContainText("Works with my work and home calendars.");
  // The page signs Sam in again (a fresh token for the same person) while they're editing: what they typed stays, and saves.
  await own.getByRole("button", { name: "Edit your comment" }).click();
  const editing = comments.getByRole("textbox", { name: "Edit your comment" });
  await expect(editing).toHaveText("Works with my work and home calendars.");
  await replaceText(editing, "Works with all my calendars.");
  // Their own comments read again with the fresh token (changelogComments.mine through /api/trpc).
  const reread = sam.waitForResponse((response) => response.url().includes("/api/trpc/changelogComments.mine"));
  await sam.evaluate(() =>
    (window as unknown as { Tuti: { identify(getToken: () => Promise<string>): void } }).Tuti.identify(() => fetch(`/token${location.pathname}`).then((r) => r.text())),
  );
  await reread;
  await expect(editing).toHaveText("Works with all my calendars.");
  await comments.getByRole("button", { name: "Save" }).click();
  await expect(own).toContainText("Works with all my calendars.");
  await expect(own.getByRole("button", { name: "Edit your comment" })).toBeVisible();
  // A comment of theirs with an image (written on their behalf through the API, the image uploaded in the team's editor):
  // the image shows in its editor too, though the panel adds no images for them.
  await owner.goto(`/app/${slug}/changelog/1`);
  const body = owner.getByRole("textbox", { name: "What changed" });
  const picture = await owner.evaluateHandle((bytes) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(bytes)], "screen.png", { type: "image/png" }));
    return transfer;
  }, [...png(40, 20)]);
  await body.evaluate((element, transfer) => {
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer as DataTransfer, bubbles: true, cancelable: true }));
  }, picture);
  await expect(body.locator("figure img")).toHaveAttribute("src", /.+/);
  type Node = { type: string; content?: Node[] };
  const find = (node: Node): Node | undefined => (node.type === "image" ? node : node.content?.map(find).find(Boolean));
  let image: Node | undefined;
  await expect.poll(async () => (image = find(JSON.parse((await owner.locator('input[name="content"]').first().inputValue()) || "{}")))).toBeTruthy();
  await api("/changelog/1/comments", {
    content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Here's my setup." }] }, image] },
    author: { id: "app-user-7" },
  });
  await sam.reload();
  await sam.getByRole("button", { name: /^Feedback/ }).click();
  await widget.getByRole("region", { name: "Latest update" }).getByRole("link", { name: /^See all/ }).click();
  await widget.getByRole("link", { name: "Calendar sync is here", exact: true }).click();
  const setup = comments.getByRole("listitem").filter({ hasText: "Here's my setup." });
  await setup.getByRole("button", { name: "Edit your comment" }).click();
  const inEditor = comments.getByRole("textbox", { name: "Edit your comment" }).locator("img");
  await expect.poll(() => inEditor.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
  await comments.getByRole("button", { name: "Cancel" }).click();
  await setup.getByRole("button", { name: "Delete your comment" }).click();
  await widget.getByRole("alertdialog", { name: "Delete this comment?" }).getByRole("button", { name: "Delete comment" }).click();
  await expect(widget.getByText("Comment deleted").last()).toBeVisible();
  await expect(setup).toHaveCount(0);
  // Signed in again with the trade held: no token yet, so commenting sends nothing (the server would act for the portal's
  // session, which could be someone else's), and what they typed stays for once it's in.
  let releaseTrade!: () => void;
  const tradeReleased = new Promise<void>((resolve) => (releaseTrade = resolve));
  let trading = false;
  // The trade (widgetSession.signIn).
  await sam.route("**/*", async (route) => {
    if (callsTrpc(route.request(), "widgetSession.signIn")) {
      trading = true;
      await tradeReleased;
    }
    await route.fallback();
  });
  const sent: string[] = [];
  // A comment's save through /api/trpc (changelogComments.create, update or delete), or any server action.
  const record = (request: { headers(): Record<string, string>; postData(): string | null; url(): string }) =>
    void ((request.headers()["next-action"] || /\/api\/trpc\/changelogComments\.(create|update|delete)/.test(request.url())) && sent.push(request.postData() ?? request.url()));
  const box = comments.getByRole("textbox", { name: "Comment", exact: true });
  await box.fill("Sent while signing in?");
  await own.getByRole("button", { name: "Edit your comment" }).click();
  const editBox = comments.getByRole("textbox", { name: "Edit your comment" });
  // (Once it has the comment's text: typing before then would be added to it.)
  await expect(editBox).toHaveText("Works with all my calendars.");
  await replaceText(editBox, "Edited while signing in?");
  await sam.evaluate(() =>
    (window as unknown as { Tuti: { identify(getToken: () => Promise<string>): void } }).Tuti.identify(() => fetch(`/token${location.pathname}`).then((r) => r.text())),
  );
  await expect.poll(() => trading).toBe(true);
  // From here till the trade's done, nothing may be sent.
  sam.on("request", record);
  // Comment waits for the token (the same person's, or someone else's, then their box goes); sent anyway, it sends nothing.
  await expect(comments.getByText("Signing you in…", { exact: true })).toBeVisible();
  await expect(comments.getByRole("button", { name: "Comment", exact: true })).toBeDisabled();
  await box.evaluate((element) => element.closest("form")!.requestSubmit());
  await expect(comments.getByText("Signing you in… Try again in a moment.")).toHaveCount(1);
  await expect(box).toHaveText("Sent while signing in?");
  // Saving the edit sends nothing either: it says why, and what's typed stays.
  await comments.getByRole("button", { name: "Save" }).click();
  await expect(comments.getByText("Signing you in… Try again in a moment.")).toHaveCount(2);
  await expect(editBox).toHaveText("Edited while signing in?");
  await comments.getByRole("button", { name: "Cancel" }).click();
  // Nor does deleting: the comment stays.
  await own.getByRole("button", { name: "Delete your comment" }).click();
  await widget.getByRole("alertdialog", { name: "Delete this comment?" }).getByRole("button", { name: "Delete comment" }).click();
  await expect(widget.locator("[data-sonner-toast]").filter({ hasText: "Signing you in… Try again in a moment." })).toBeVisible();
  expect(sent).toEqual([]);
  sam.off("request", record);
  releaseTrade();
  await sam.unroute("**/*");
  // Its dialog stays, to delete it once they're signed in: here, they change their mind.
  const deleteDialog = widget.getByRole("alertdialog", { name: "Delete this comment?" });
  await expect(deleteDialog.getByRole("button", { name: "Delete comment" })).toBeEnabled();
  await deleteDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(deleteDialog).toHaveCount(0);
  await expect(own).toContainText("Works with all my calendars.");
  await expect(own.getByRole("button", { name: "Edit your comment" })).toBeVisible();
  await expect(comments.getByRole("button", { name: "Comment", exact: true })).toBeEnabled();
  await sam.emulateMedia({ colorScheme: "dark" });
  await checkpoint(sam, "widget-entry-comments-dark");
  await sam.setViewportSize({ width: 390, height: 844 });
  await checkpoint(sam, "widget-entry-comments-phone-dark");
  await sam.emulateMedia({ colorScheme: "light" });
  await checkpoint(sam, "widget-entry-comments-phone");
  // Scrolled to its comments on a short phone, its way back stays at the top.
  await sam.setViewportSize({ width: 390, height: 400 });
  // At the top of it, its reactions are in reach already: pinned to the bottom of what scrolls, over the entry.
  const reactions = widget.getByRole("button", { name: /^React with 🎉/ });
  const atTop = () =>
    reactions.evaluate((button) => {
      const panel = button.closest("[data-widget-scroll]")!;
      panel.scrollTo(0, 0);
      // The entry alone is taller than the panel, so in its place (after it) the reactions would be out of sight.
      const article = panel.querySelector("h1")!.closest("article")!;
      if (article.getBoundingClientRect().bottom < panel.getBoundingClientRect().bottom) {
        return "too short";
      }
      const shown = panel.getBoundingClientRect();
      const { left, top, width, height } = button.getBoundingClientRect();
      if (top < shown.top || top + height > shown.bottom) {
        return "out of sight";
      }
      return button.contains(document.elementFromPoint(left + width / 2, top + height / 2)) ? "in reach" : "covered";
    });
  await expect.poll(atTop).toBe("in reach");
  // One of theirs picked in the capsule, in both modes.
  await reactions.click();
  await expect(reactions).toHaveAttribute("aria-pressed", "true");
  await checkpoint(sam, "widget-entry-reactions-pinned-phone");
  await sam.emulateMedia({ colorScheme: "dark" });
  await checkpoint(sam, "widget-entry-reactions-pinned-phone-dark");
  await sam.emulateMedia({ colorScheme: "light" });
  // A link at the entry's end that the keyboard reaches lands above them and their fade, never under: scrolled to just inside
  // the panel's bottom, it's under them (in view to the browser, which wouldn't scroll to it without the panel's bottom padding).
  const guide = widget.getByRole("link", { name: "How to connect your calendar" });
  const shown = () =>
    guide.evaluate((link) => {
      const foot = link.closest("[data-widget-scroll]")!.querySelector("[data-widget-foot]")!;
      return link.getBoundingClientRect().bottom <= foot.getBoundingClientRect().top ? "clear" : "covered";
    });
  await guide.evaluate((link) => {
    const panel = link.closest<HTMLElement>("[data-widget-scroll]")!;
    panel.scrollTop += link.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom + 8;
  });
  await expect.poll(shown).toBe("covered");
  await guide.focus();
  await expect.poll(shown).toBe("clear");
  await backPinned(widget.getByRole("link", { name: "Updates" }));
  await sam.setViewportSize({ width: 1280, height: 720 });

  // The page signs Sam out: while that's done (held here), they're leaving, so their box and their comments' Edit go.
  let releaseSignOut!: () => void;
  const signOutReleased = new Promise<void>((resolve) => (releaseSignOut = resolve));
  let signingOut = false;
  // widgetSession.signOut.
  await sam.route("**/*", async (route) => {
    if (callsTrpc(route.request(), "widgetSession.signOut")) {
      signingOut = true;
      await signOutReleased;
    }
    await route.fallback();
  });
  await expect(comments.getByRole("textbox", { name: "Comment" })).toBeVisible();
  // An edit they'd left open goes too: what they typed isn't left for whoever's next.
  await own.getByRole("button", { name: "Edit your comment" }).click();
  await expect(comments.getByRole("textbox", { name: "Edit your comment" })).toHaveText("Works with all my calendars.");
  await replaceText(comments.getByRole("textbox", { name: "Edit your comment" }), "Half-typed when signed out");
  await sam.evaluate(() => (window as unknown as { Tuti: { identify(getToken: () => null): void } }).Tuti.identify(() => null));
  await expect.poll(() => signingOut).toBe(true);
  await expect(comments.getByRole("textbox", { name: /comment/i })).toHaveCount(0);
  await expect(own.getByRole("button", { name: /Edit|Delete/ })).toHaveCount(0);
  await expect(own).not.toContainText("Half-typed when signed out");
  // Their delete refused while signing in earlier wasn't a comment gone: the keyboard isn't sent to the heading.
  await expect(comments.getByRole("heading", { name: "1 comment" })).not.toBeFocused();
  releaseSignOut();
  await expect(comments.getByText("Sign in to comment.")).toBeVisible();
  await sam.unroute("**/*");
  // Signed in again, Sam opens Delete's dialog on their comment; then the page switches to someone else.
  await sam.evaluate(() =>
    (window as unknown as { Tuti: { identify(getToken: () => Promise<string>): void } }).Tuti.identify(() => fetch(`/token${location.pathname}`).then((r) => r.text())),
  );
  // (Once their reactions and comments are read: the hold below is for Bo's.)
  await expect(widget.getByRole("button", { name: /^React with 🎉/ })).toBeEnabled();
  await own.getByRole("button", { name: "Delete your comment" }).click();
  const samsDelete = widget.getByRole("alertdialog", { name: "Delete this comment?" });
  await expect(samsDelete).toBeVisible();
  // The page switches to someone else: until their own comments are read (held here), nobody's are theirs to edit.
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = false;
  // The read of whose comments are theirs (changelogComments.mine through /api/trpc).
  await sam.route("**/*", async (route) => {
    if (route.request().url().includes("/api/trpc/changelogComments.mine")) {
      held = true;
      await released;
    }
    await route.fallback();
  });
  const bo = ssoToken(ssoSecrets.get(slug)!, { sub: "app-user-8", name: "Bo from Acme", email: `e2e-bo-${slug}@example.com` });
  await sam.evaluate((token) => (window as unknown as { Tuti: { identify(getToken: () => string): void } }).Tuti.identify(() => token), bo);
  await expect.poll(() => held).toBe(true);
  // Sam's dialog is gone with them: never Bo's to press.
  await expect(samsDelete).toHaveCount(0);
  await expect(own.getByRole("button", { name: /Edit|Delete/ })).toHaveCount(0);
  await expect(comments.getByRole("textbox", { name: "Comment" })).toHaveCount(0);
  release();
  // Bo's box, and Sam's comment still isn't theirs.
  await expect(comments.getByRole("textbox", { name: "Comment" })).toBeVisible();
  await expect(own.getByRole("button", { name: /Edit|Delete/ })).toHaveCount(0);
  await sam.context().close();

  // Signed out, a visitor reads the comments and the counts, and how to sign in to comment (on the portal, in a new tab).
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`${portalUrl(slug)}/widget?tab=whats-new&entry=calendar-sync-is-here`);
  const theirs = visitor.getByRole("region", { name: "Comments" });
  await expect(theirs.getByRole("heading", { name: "1 comment" })).toBeVisible();
  await expect(theirs.getByRole("listitem")).toContainText("Works with all my calendars.");
  await expect(theirs.getByText("Sign in to comment.")).toBeVisible();
  await expect(theirs.getByRole("link", { name: "Sign in" })).toHaveAttribute("target", "_blank");
  await expect(theirs.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", /\/sign-in\?next=%2Fchangelog%2Fcalendar-sync-is-here$/);
  await expect(theirs.getByRole("textbox", { name: "Comment" })).toHaveCount(0);
  await expect(theirs.getByRole("button", { name: /Edit|Delete/ })).toHaveCount(0);
  await checkpoint(visitor, "widget-entry-comments-signed-out");
  // The comment's on the portal's page for the update too.
  await visitor.goto(`${portalUrl(slug)}/changelog/calendar-sync-is-here`);
  await expect(visitor.getByRole("region", { name: "Comments" }).getByRole("listitem").filter({ hasText: "Sam from Acme" })).toContainText("Works with all my calendars.");
  await visitor.context().close();
});

test("the portal shows the project's own widget, until the team turns it off in Settings → Widget", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  // On by default: the launcher on the portal's pages opens the panel. Its script tag is in the page as sent.
  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.goto("/");
  const script = visitor.locator('script[src*="/widget.js"][data-on-portal]');
  await expect(script).toHaveCount(1);
  const launcher = visitor.getByRole("button", { name: "Feedback" });
  await launcher.click();
  await expect(visitor.frameLocator('iframe[title="Feedback"]').getByRole("navigation", { name: "Widget" })).toBeVisible();
  await checkpoint(visitor, "portal-widget-open");
  // The portal's Ask AI is the widget's assistant: the panel opens with it (its box ready to type in), already open or not.
  const api = await apiFor(owner, slug);
  await api("/collections", { name: "Guides" });
  const article = await api("/articles", { title: "Getting started", body: "Install the app.", collection: "guides" });
  await api(`/articles/${article.slug}/publish`, {});
  // From a docs page with the launcher: its collection's (an article's has the Ask a question bar in the launcher's place).
  await visitor.goto("/help/guides");
  // `back`: where closing the panel gives focus (what opened it: the header's search, or the launcher when it was open already).
  const askAI = async (back = visitor.getByRole("banner").getByRole("button", { name: /^Search or ask AI/ })) => {
    await visitor.getByRole("banner").getByRole("button", { name: /^Search or ask AI/ }).click();
    await visitor.getByRole("dialog", { name: "Search or ask AI" }).getByRole("button", { name: "Open the assistant" }).click();
    const assistant = visitor.frameLocator('iframe[title="Feedback"]').getByRole("dialog", { name: "Assistant" });
    await expect(assistant.getByRole("textbox", { name: "Ask a question" })).toBeFocused();
    // Once it has finished opening (a close mid-animation can be lost).
    await finishedOpening(assistant);
    // Its Back leaves the assistant alone, the panel under it staying.
    await assistant.getByRole("button", { name: "Back" }).click();
    await expect(assistant).toBeHidden();
    await expect(visitor.locator("#tuti-widget")).toBeVisible();
    // Closed, the panel gives focus back (from the search dialog, gone by then, to the header's search).
    await visitor.keyboard.press("Escape");
    await expect(visitor.locator("#tuti-widget")).toBeHidden();
    await expect(back).toBeFocused();
  };
  await askAI();
  await visitor.reload();
  await launcher.click();
  await askAI(launcher);
  // A turn from the page that isn't shaped as an answer is left out, and the assistant still opens.
  await launcher.click();
  await visitor.evaluate(() =>
    (document.querySelector("#tuti-widget iframe") as HTMLIFrameElement).contentWindow!.postMessage(
      { type: "tuti:ask", ask: "", turn: { question: "Not an answer", answer: { id: "x" } } },
      "*",
    ),
  );
  const injected = visitor.frameLocator('iframe[title="Feedback"]').getByRole("dialog", { name: "Assistant" });
  await expect(injected.getByRole("textbox", { name: "Ask a question" })).toBeVisible();
  await expect(injected.getByRole("log", { name: "Conversation" })).not.toContainText("Not an answer");
  await finishedOpening(injected);
  // Its Close is the widget's, as every screen's: the whole panel closes.
  await injected.getByRole("button", { name: "Close" }).click();
  await expect(visitor.locator("#tuti-widget")).toBeHidden();
  // On phones the page ends clear of the launcher (5.5rem); wider, it doesn't need to.
  await visitor.setViewportSize({ width: 390, height: 844 });
  await expect(visitor.locator("body")).toHaveCSS("padding-bottom", "88px");
  // There, an open panel is the whole screen, over the launcher: its tabs at the bottom right take taps.
  await visitor.reload();
  // Closed, the portal keeps its scrollbar's room (its header doesn't shift between pages); while the panel is the whole
  // screen it doesn't, so the panel is edge to edge, as on a customer's site, with no strip of the portal down its side.
  const html = visitor.locator("html");
  await expect(html).toHaveCSS("scrollbar-gutter", "stable");
  await launcher.click();
  const frame = visitor.locator('iframe[title="Feedback"]');
  const wholeScreen = { x: 0, y: 0, width: 390, height: 844 };
  await expect.poll(async () => await frame.boundingBox()).toEqual(wholeScreen);
  await expect(html).toHaveCSS("scrollbar-gutter", "auto");
  await checkpoint(visitor, "portal-widget-open-phone", { fullPage: false });
  const phonePanel = visitor.frameLocator('iframe[title="Feedback"]');
  await phonePanel.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await expect(phonePanel.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" })).toHaveAttribute("aria-current", "page");
  await visitor.keyboard.press("Escape");
  await expect(visitor.locator("#tuti-widget")).toBeHidden();
  await expect(html).toHaveCSS("scrollbar-gutter", "stable");
  await visitor.reload();
  await visitor.setViewportSize({ width: 1280, height: 720 });
  await expect(visitor.locator("body")).toHaveCSS("padding-bottom", "0px");

  // Turned off, the portal has no launcher.
  await owner.goto(`/app/${slug}/settings/widget`);
  const onPortal = owner.getByRole("switch", { name: "Show on your portal" });
  await expect(onPortal).toBeChecked();
  // What it does is behind the row's ⓘ, not a line that's always there.
  await expect(owner.getByText(/The launcher on every page of your portal too/)).toHaveCount(0);
  await owner.locator('[data-slot="setting-row"]').filter({ hasText: "Show on your portal" }).getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText("The launcher on every page of your portal too, opening the same panel as on your site.")).toBeVisible();
  await owner.keyboard.press("Escape");
  await onPortal.scrollIntoViewIfNeeded();
  await checkpoint(owner, "customize-widget-on-portal", { fullPage: false });
  await onPortal.click();
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("Widget saved")).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByRole("banner")).toBeVisible();
  await expect(launcher).toHaveCount(0);
  // Its script stays, without the launcher, for Ask AI; on phones the page needs no room for one.
  await expect(script).toHaveAttribute("data-hide-launcher", "");
  await askAI();
  // Opened by the page's own call on a phone, the panel is the whole screen too; closed, the room for a scrollbar is back.
  await visitor.setViewportSize({ width: 390, height: 844 });
  await expect(html).toHaveCSS("scrollbar-gutter", "stable");
  await visitor.evaluate(() => (window as unknown as { Tuti: { open(): void } }).Tuti.open());
  await expect.poll(async () => await frame.boundingBox()).toEqual(wholeScreen);
  await expect(html).toHaveCSS("scrollbar-gutter", "auto");
  await visitor.evaluate(() => (window as unknown as { Tuti: { close(): void } }).Tuti.close());
  await expect(visitor.locator("#tuti-widget")).toBeHidden();
  await expect(html).toHaveCSS("scrollbar-gutter", "stable");
  await visitor.setViewportSize({ width: 1280, height: 720 });
  // Without the widget after all (its script didn't load), Ask AI is the docs' search, with its AI answer.
  const unloaded = await newPerson(browser, portalUrl(slug));
  await unloaded.route("**/widget.js*", (route) => route.abort());
  await unloaded.goto(`/help/${article.slug}`);
  await unloaded.getByRole("banner").getByRole("button", { name: /^Search or ask AI/ }).click();
  await unloaded.getByRole("dialog", { name: "Search or ask AI" }).getByRole("combobox", { name: "Search or ask AI" }).fill("How do I install it?");
  await unloaded.getByRole("dialog", { name: "Search or ask AI" }).getByRole("combobox", { name: "Search or ask AI" }).press("Enter");
  await unloaded.waitForURL(`${portalUrl(slug)}/help?q=How+do+I+install+it%3F`);
  await unloaded.context().close();
  // So too when it failed while the page was still loading (its events gone by before anyone asked): once 5 seconds have
  // passed (the page's clock, run on).
  const stillLoading = await newPerson(browser, portalUrl(slug));
  await stillLoading.clock.install();
  await stillLoading.route("**/widget.js*", (route) => route.abort());
  await stillLoading.addInitScript(() => Object.defineProperty(document, "readyState", { get: () => "interactive" }));
  await stillLoading.goto(`/help/${article.slug}`);
  // The header's search, empty: Open the assistant.
  const openAssistant = async () => {
    await stillLoading.getByRole("banner").getByRole("button", { name: /^Search or ask AI/ }).click();
    await stillLoading.getByRole("dialog", { name: "Search or ask AI" }).getByRole("button", { name: "Open the assistant" }).click();
  };
  await openAssistant();
  await stillLoading.clock.runFor(5_100);
  await stillLoading.waitForURL(`${portalUrl(slug)}/help`);
  // Gone on to another page meanwhile, the reader stays there.
  await stillLoading.goto(`/help/${article.slug}`);
  await openAssistant();
  await stillLoading.getByRole("navigation", { name: "Portal" }).getByRole("link", { name: "Roadmap" }).click();
  await stillLoading.waitForURL(`${portalUrl(slug)}/roadmap`);
  await stillLoading.clock.runFor(6_000);
  await expect(stillLoading.getByRole("heading", { name: "Roadmap" })).toBeVisible();
  expect(stillLoading.url()).toBe(`${portalUrl(slug)}/roadmap`);
  // A search's "Ask a follow-up" leaves the reader on the search, with its answer: they're where the fallback would take them.
  const searched = `${portalUrl(slug)}/help?${new URLSearchParams({ q: "Is there a dark mode?" })}`;
  await stillLoading.goto(searched);
  const answer = stillLoading.getByRole("region", { name: "AI answer" });
  await answer.getByRole("button", { name: "Ask AI" }).click();
  await expect(answer.getByText("I don't know")).toBeVisible();
  await answer.getByRole("button", { name: "Ask a follow-up" }).click();
  await stillLoading.clock.runFor(6_000);
  await expect(answer.getByText("I don't know")).toBeVisible();
  expect(stillLoading.url()).toBe(searched);
  await stillLoading.context().close();
  // Asked twice while the widget is still loading: only the latest is asked, once it's there.
  const late = await newPerson(browser, portalUrl(slug));
  await late.clock.install();
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await late.route("**/widget.js*", async (route) => {
    await released;
    await route.continue();
  });
  await late.addInitScript(() => {
    type Open = (options: { ask?: unknown }) => void;
    let tuti: { open: Open } | undefined;
    Object.defineProperty(window, "Tuti", {
      configurable: true,
      get: () => tuti,
      set: (value: { open: Open }) => {
        tuti = { ...value, open: (options) => ((window as unknown as { asked: unknown[] }).asked.push(options.ask), value.open(options)) };
      },
    });
    (window as unknown as { asked: unknown[] }).asked = [];
  });
  await late.goto(`/help/${article.slug}`, { waitUntil: "domcontentloaded" });
  // Asked beside the article, the latest reaches the model with it (this project's question, so the reply is this journey's).
  const offline = `Does it work offline? (${slug})`;
  await nextModelReply(JSON.stringify({ answer: "", sources: [] }), offline);
  for (const question of ["How do I install it?", offline]) {
    await late.getByRole("banner").getByRole("button", { name: /^Search or ask AI/ }).click();
    await late.getByRole("dialog", { name: "Search or ask AI" }).getByRole("combobox", { name: "Search or ask AI" }).fill(question);
    await late.getByRole("dialog", { name: "Search or ask AI" }).getByRole("combobox", { name: "Search or ask AI" }).press("Enter");
    await expect(late.getByRole("dialog", { name: "Search or ask AI" })).toBeHidden();
  }
  release();
  await expect
    .poll(async () => {
      await late.clock.runFor(200);
      return late.evaluate(() => (window as unknown as { asked: unknown[] }).asked);
    })
    .toEqual([offline]);
  // Answered before the page goes, so its reply is used.
  await expect(late.frameLocator('iframe[title="Feedback"]').getByRole("log", { name: "Conversation" }).getByText("I don't have an answer for that")).toBeVisible();
  await late.context().close();
  await visitor.setViewportSize({ width: 390, height: 844 });
  await expect(visitor.locator("body")).toHaveCSS("padding-bottom", "0px");
  await visitor.setViewportSize({ width: 1280, height: 720 });
  // Back on. Signing out on the portal loads the page afresh: the launcher and panel the loader added
  // for the signed-in reader don't stay for whoever's next.
  await api("/widget", { onPortal: true }, "PATCH");
  const ada = await signUp(browser, portalUrl(slug), "Ada");
  await ada.goto("/");
  await ada.getByRole("button", { name: "Feedback" }).click();
  await expect(ada.locator("#tuti-widget")).toBeVisible();
  await ada.evaluate(() => Object.assign(window, { beforeSignOut: true }));
  await ada.getByRole("button", { name: "Account" }).click();
  await ada.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(ada.getByRole("banner").getByRole("link", { name: "Sign in" })).toBeVisible();
  await expect.poll(() => ada.evaluate(() => "beforeSignOut" in window)).toBe(false);
  await expect(ada.locator("#tuti-widget")).toBeHidden();

  // On a private portal: its sign-in page shows nothing of it to someone who may not read it, the widget included.
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("combobox", { name: "Who can see your portal" }).click();
  await owner.getByRole("option", { name: "Private" }).click();
  await expect(owner.getByText("Portal is now private")).toBeVisible();
  const outsider = await newPerson(browser, portalUrl(slug));
  await outsider.goto("/sign-in");
  await expect(outsider.getByRole("banner")).toBeVisible();
  await expect(outsider.locator("script[data-on-portal]")).toHaveCount(0);
  // A reader signed in there gets it; signing out lands on that sign-in page without it.
  const signInReader = async () => {
    const email = `e2e-${randomUUID()}@example.com`;
    await api("/portal/readers", { emails: [email], notify: false });
    const page = await newPerson(browser, portalUrl(slug));
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByText("Check your email")).toBeVisible();
    await page.goto(linkIn(await latestEmailTo(email), `${portalUrl(slug)}/sign-in/link?`));
    await page.getByRole("main").getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("button", { name: "Account" })).toBeVisible();
    return Object.assign(page, { email });
  };
  const reader = await signInReader();
  const readerLauncher = reader.locator('body > button[aria-controls="tuti-widget"]');
  await expect(readerLauncher).toBeVisible();
  await reader.getByRole("button", { name: "Account" }).click();
  await reader.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(reader.getByText("Acme is private. Sign in to see it.")).toBeVisible();
  await expect(reader.locator("script[data-on-portal]")).toHaveCount(0);
  await expect(readerLauncher).toHaveCount(0);
  // Off on the portal, the widget is there for Ask AI alone: a reader who asked leaves nothing of it either once signed out.
  await api("/widget", { onPortal: false }, "PATCH");
  const askedAI = async (page: Page) => {
    await page.goto(`/help/${article.slug}`);
    await page.getByRole("banner").getByRole("button", { name: /^Search or ask AI/ }).click();
    await page.getByRole("dialog", { name: "Search or ask AI" }).getByRole("button", { name: "Open the assistant" }).click();
    const assistant = page.frameLocator('iframe[title="Feedback"]').getByRole("dialog", { name: "Assistant" });
    await expect(assistant.getByRole("textbox", { name: "Ask a question" })).toBeFocused();
    await finishedOpening(assistant);
    // Escape closes the assistant alone first, as a dialog; then the panel.
    await page.keyboard.press("Escape");
    await expect(assistant).toBeHidden();
    await expect(page.locator("#tuti-widget")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#tuti-widget")).toBeHidden();
  };
  const asker = await signInReader();
  await askedAI(asker);
  await asker.getByRole("button", { name: "Account" }).click();
  await asker.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(asker.getByText("Acme is private. Sign in to see it.")).toBeVisible();
  await expect(asker.locator("script[data-on-portal]")).toHaveCount(0);
  await expect(asker.locator("#tuti-widget")).toHaveCount(0);
  // Taken off the portal's readers while on it, a reader's next click in the portal (a client navigation) lands on the
  // sign-in page, loaded afresh: none of the portal's parts, nothing of the widget.
  const dropped = await signInReader();
  await askedAI(dropped);
  await api(`/portal/readers/${encodeURIComponent(dropped.email)}`, undefined, "DELETE");
  await dropped.getByRole("navigation", { name: "Portal" }).getByRole("link", { name: "Roadmap" }).click();
  await expect(dropped.getByText(`Acme is private, and ${dropped.email} doesn't have access.`, { exact: false })).toBeVisible();
  await expect(dropped.getByRole("navigation", { name: "Portal" })).toHaveCount(0);
  await expect(dropped.locator("script[data-on-portal]")).toHaveCount(0);
  await expect(dropped.locator("#tuti-widget")).toHaveCount(0);
});

test("a new message in the widget's Messages starts a conversation the AI answers in the thread, a follow-up too; Ask a person hands it to the team, who reply; turned off, it goes to the team", async ({ browser }, testInfo) => {
  // The AI's turn waits a few seconds for more messages, twice.
  test.setTimeout(150_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const question = `How do I add a colleague to Acme ${slug}?`;
  const followUp = "Can they be an admin?";
  const body = "Owners and admins send invites from the Team page.";
  await similar(question, `Inviting your team\n\n${body}`, 0.8);
  // A follow-up is searched with the question before it.
  await similar(`${question}\n${followUp}`, `Inviting your team\n\n${body}`, 0.8);
  await api("/support", { inbox: true }, "PATCH");

  // Nothing yet for the AI to answer from (sample articles are never embedded; a hidden one isn't read): a message goes
  // straight to the team.
  await owner.goto(`/app/${slug}`);
  await owner.getByRole("button", { name: "Add sample content" }).click();
  await expect(owner.getByText(/^Here to try things with, labelled Sample/)).toBeVisible();
  const hidden = await api("/articles", { title: "Internal notes", body: "Not for readers.", listing: "hidden" });
  await api(`/articles/${hidden.slug}/publish`, {});
  const early = await (await browser.newContext()).newPage();
  await early.goto(sitePage("customer.localhost", slug));
  await early.getByRole("button", { name: "Feedback" }).click();
  const earlyWidget = early.frameLocator('iframe[title="Feedback"]');
  await earlyWidget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Messages" }).click();
  await earlyWidget.getByRole("button", { name: "New message" }).click();
  await earlyWidget.getByRole("textbox", { name: "Message" }).fill("Is there a phone number?");
  await earlyWidget.getByRole("button", { name: "Send" }).click();
  await earlyWidget.getByRole("textbox", { name: "Where should we reply?" }).fill(`e2e-early-${slug}@example.com`);
  await earlyWidget.getByRole("button", { name: "Send" }).click();
  await expect(earlyWidget.getByRole("list", { name: "Messages" })).toContainText("Is there a phone number?");
  await expect(earlyWidget.getByText(/^We'll reply here/)).toBeVisible();

  const article = await api("/articles", { title: "Inviting your team", body });
  await api(`/articles/${article.slug}/publish`, {});

  // A visitor writes in Messages: the conversation is the AI's, which answers in the thread with its source and thumbs,
  // and Ask a person under it.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(sitePage("customer.localhost", slug));
  await visitor.getByRole("button", { name: "Feedback" }).click();
  const widget = visitor.frameLocator('iframe[title="Feedback"]');
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Messages" }).click();
  await nextDecision({ person: 0.05, reply: 0.9, feature: 0.05 }, question);
  // The answer held till "Answering…" is seen, so the turn can't finish first.
  const writing = `writing-${slug}`;
  await heldModelReply(JSON.stringify({ answer: "Owners and admins send invites from the Team page.", sources: ["s1"] }), question, writing);
  await widget.getByRole("button", { name: "New message" }).click();
  await widget.getByRole("textbox", { name: "Message" }).fill(question);
  await widget.getByRole("button", { name: "Send" }).click();
  await widget.getByRole("textbox", { name: "Where should we reply?" }).fill(`e2e-asker-${slug}@example.com`);
  await widget.getByRole("button", { name: "Send" }).click();
  const thread = widget.getByRole("list", { name: "Messages" });
  await expect(thread).toContainText(question);
  await expect(widget.getByText("Answering…")).toBeVisible();
  await releaseModelReply(writing);
  const answer = thread.getByRole("listitem").filter({ hasText: "Owners and admins send invites from the Team page." });
  // Once the request has answered and the turn's few seconds' wait is over.
  await expect(answer).toContainText("AI ·", { timeout: 30_000 });
  await expect(widget.getByText("Answering…")).toHaveCount(0);
  await expect(answer.getByRole("list", { name: "Sources" }).getByRole("link", { name: "Inviting your team" })).toBeVisible();
  // Ask a person under it; new messages are read out as they come.
  const askPerson = widget.getByRole("button", { name: "Ask a person" });
  await expect(askPerson).toBeVisible();
  await expect(thread).toHaveAttribute("aria-live", "polite");
  // While the AI has it, nobody promises the team's reply.
  await expect(widget.getByText(/^We'll reply here/)).toHaveCount(0);
  await answer.getByRole("button", { name: "Helpful", exact: true }).click();
  await expect(answer.getByText("Thanks for letting us know.")).toBeVisible();
  await checkpoint(visitor, "widget-messages-ai-answer");
  // Its source opens in the Help center, and the way back is to this conversation.
  await answer.getByRole("list", { name: "Sources" }).getByRole("link", { name: "Inviting your team" }).click();
  await expect(widget.getByRole("article", { name: "Inviting your team" })).toBeVisible();
  await checkpoint(visitor, "widget-article-from-messages");
  await widget.getByRole("link", { name: "Messages" }).click();
  await expect(thread).toContainText(question);
  await expect(answer).toBeVisible();

  // A follow-up in the reply box: answered in the thread too, Ask a person under it.
  await nextDecision({ person: 0.05, reply: 0.9, feature: 0.05 }, followUp);
  await nextModelReply(JSON.stringify({ answer: "Yes: pick Admin when you invite them.", sources: ["s1"] }), followUp);
  await widget.getByRole("textbox", { name: "Reply" }).fill(followUp);
  await widget.getByRole("button", { name: "Send" }).click();
  const second = thread.getByRole("listitem").filter({ hasText: "Yes: pick Admin when you invite them." });
  await expect(second).toContainText("AI ·", { timeout: 30_000 });
  await expect(askPerson).toHaveCount(1);

  // Ask a person failing (here, the request is cut off) says so, and it can be tried again.
  let cut = false;
  // Only Ask a person's request (widgetMessages.askPerson through /api/trpc).
  const asksPerson = "**/api/trpc/widgetMessages.askPerson**";
  await visitor.route(asksPerson, async (route) => {
    if (!cut) {
      cut = true;
      await route.abort();
    } else {
      await route.fallback();
    }
  });
  await askPerson.click();
  await expect(widget.getByRole("alert").filter({ hasText: "Couldn't send it. Check your connection and try again." })).toBeVisible();
  await visitor.unroute(asksPerson);

  // Ask a person: the team has it, with the AI's summary; the panel says where their reply comes, and the focus goes there.
  await nextModelReply("They want to make a colleague an admin.", followUp);
  await askPerson.click();
  const replyWhere = widget.getByText(/^We'll reply here/);
  await expect(replyWhere).toBeVisible();
  await expect(replyWhere).toBeFocused();
  await expect(askPerson).toHaveCount(0);
  // The AI says it's passed it on, above the line saying when the team replies.
  await expect(thread.getByRole("listitem").last()).toContainText("Sure, I've passed this to our team.");
  await checkpoint(visitor, "widget-messages-asked-a-person");

  await owner.goto(`/app/${slug}/inbox`);
  await owner.getByRole("main").getByRole("listitem").filter({ hasText: question }).getByRole("link").click();
  const messages = owner.getByRole("list", { name: "Messages" });
  await expect(messages).toContainText("Summary: They want to make a colleague an admin.");
  await owner.getByRole("textbox", { name: "Reply" }).fill("Hi! I've made them an admin for you.");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(owner.getByText("Sent", { exact: true })).toBeVisible();
  await expect(thread).toContainText("Hi! I've made them an admin for you.");
  await expect(thread.getByRole("listitem").filter({ hasText: "Hi! I've made them an admin for you." })).toContainText("Olive Owner ·");

  // Turned off (Settings → Tuti AI → Answers, its own journey), a new message goes straight to the team.
  await api("/ai-first", { widget: false }, "PATCH");
  await widget.getByRole("link", { name: "Messages" }).click();
  await widget.getByRole("button", { name: "New message" }).click();
  // Its box helps with a list: a copied list pastes as list lines, ⌘/Ctrl+Shift+7 numbers them, Enter on an item starts
  // the next, and the message shows it as a list.
  const box = widget.getByRole("textbox", { name: "Message" });
  await box.evaluate((textarea) => {
    const data = new DataTransfer();
    data.setData("text/html", "<ul><li>invoice</li><li>card</li></ul>");
    data.setData("text/plain", "invoice\ncard");
    textarea.focus();
    textarea.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(box).toHaveValue("- invoice\n- card");
  await box.press("ControlOrMeta+a");
  await box.press("ControlOrMeta+Shift+Digit7");
  await expect(box).toHaveValue("1. invoice\n2. card");
  await box.fill("Can I pay by:\n- invoice");
  await box.press("Enter");
  await box.pressSequentially("card?");
  await expect(box).toHaveValue("Can I pay by:\n- invoice\n- card?");
  await widget.getByRole("button", { name: "Send" }).click();
  // Their address again, filled in: Send sends it.
  await widget.getByRole("button", { name: "Send" }).click();
  await expect(thread).toContainText("Can I pay by:");
  await expect(thread.locator("ul > li")).toHaveText(["invoice", "card?"]);
  await checkpoint(visitor, "widget-messages-list");
  await expect(widget.getByText(/^We'll reply here/)).toBeVisible();
  await expect(widget.getByText("Answering…")).toHaveCount(0);
});

test("a feature request in the widget's Messages gets the AI's card: someone the page signs in adds their vote, then posts what nobody has asked for; a visitor is asked to sign in, and told once the post is gone", async ({ browser }, testInfo) => {
  // The AI's turn waits a few seconds for more messages, once per person.
  test.setTimeout(120_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/support", { inbox: true }, "PATCH");
  // Something in the docs, so the AI takes new conversations.
  const article = await api("/articles", { title: "Themes", body: "Settings → Appearance has the light theme." });
  await api(`/articles/${article.slug}/publish`, {});
  // The post their requests match, by meaning (the decision model then calls it the same).
  const visitorAsks = `Could you add a dark theme? ${slug}`;
  const samAsks = `Please add dark mode, my eyes hurt at night ${slug}`;
  const title = `Dark mode ${slug}`;
  await similar(visitorAsks, title, 0.9);
  await similar(samAsks, title, 0.9);
  await api("/posts", { board: "feature-requests", title });
  const asks = async (request: string) => {
    await nextDecision({ person: 0.05, reply: 0.9, feature: 0.9 }, request);
    await nextDecision({ duplicate_0: { duplicate: 0.9, related: 0.05, different: 0.05 } }, request);
  };
  const offer = `Someone's asked for this already: “${title}” on Feature requests. Add your vote?`;
  const open = async (page: Page, compose = true) => {
    await page.goto(sitePage("customer.localhost", slug));
    await page.getByRole("button", { name: "Feedback" }).click();
    const widget = page.frameLocator('iframe[title="Feedback"]');
    await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Messages" }).click();
    if (compose) {
      await widget.getByRole("button", { name: "New message" }).click();
    }
    return widget;
  };

  // A visitor the page doesn't sign in: the card, and pressing it asks them to sign in (guests are off).
  const visitor = await (await browser.newContext()).newPage();
  const asVisitor = await open(visitor);
  await asks(visitorAsks);
  await asVisitor.getByRole("textbox", { name: "Message" }).fill(visitorAsks);
  await asVisitor.getByRole("button", { name: "Send" }).click();
  await asVisitor.getByRole("textbox", { name: "Where should we reply?" }).fill(`e2e-visitor-${slug}@example.com`);
  await asVisitor.getByRole("button", { name: "Send" }).click();
  const visitorCard = asVisitor.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: offer });
  await expect(visitorCard).toContainText("AI ·", { timeout: 30_000 });
  await visitorCard.getByRole("button", { name: "Add my vote" }).click();
  await expect(visitorCard.getByRole("alert")).toHaveText("Sign in to add your vote.");
  // On the portal, in a new tab, coming back to the post to vote there.
  const signIn = visitorCard.getByRole("link", { name: "Sign in" });
  await expect(signIn).toHaveAttribute("target", "_blank");
  await expect(signIn).toHaveAttribute("href", new RegExp(`/sign-in\\?next=${encodeURIComponent(`/feedback/feature-requests/dark-mode-${slug}-1`)}$`));
  await expect(signIn).toBeFocused();
  await expect(visitorCard.getByRole("button", { name: "Add my vote" })).toHaveCount(0);
  await checkpoint(visitor, "widget-vote-card-sign-in");

  // Their card again, once the team has made its post theirs alone: pressed, it says the post is gone. (Public again after.)
  await api("/posts/1", { visibility: "team" }, "PATCH");
  const gone = await open(visitor, false);
  await gone.getByRole("list", { name: "Conversations" }).getByRole("button").click();
  const goneCard = gone.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: offer });
  await goneCard.getByRole("button", { name: "Add my vote" }).click();
  const unavailable = goneCard.getByText("That post isn't available any more.");
  await expect(unavailable).toBeFocused();
  await expect(goneCard.getByRole("button", { name: "Add my vote" })).toHaveCount(0);
  await expect(goneCard.getByText("Voted", { exact: true })).toHaveCount(0);
  await api("/posts/1", { visibility: "public" }, "PATCH");

  // Someone the customer's page signs in, on a phone: their card, then their vote, and the AI says so.
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  ssoSecrets.set(slug, await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText());
  const sam = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const asSam = await open(sam);
  await asks(samAsks);
  await asSam.getByRole("textbox", { name: "Message" }).fill(samAsks);
  await asSam.getByRole("button", { name: "Send" }).click();
  const thread = asSam.getByRole("list", { name: "Messages" });
  const card = thread.getByRole("listitem").filter({ hasText: offer });
  await expect(card).toContainText("AI ·", { timeout: 30_000 });
  const addVote = card.getByRole("button", { name: "Add my vote" });
  await expect(addVote).toBeInViewport();
  await checkpoint(sam, "widget-vote-card-phone");
  await addVote.click();
  const voted = card.getByText("Voted", { exact: true });
  await expect(voted).toBeVisible();
  // The focus moves from the button to what replaced it.
  await expect(voted).toBeFocused();
  await expect(addVote).toHaveCount(0);
  await expect(thread.getByRole("listitem").last()).toContainText(`Done: your vote is on “${title}”.`);
  await checkpoint(sam, "widget-vote-card-voted-phone");

  // Something nobody has asked for: a new post's card. Pressing it failing (here, the request is cut off) says so, and
  // it can be pressed again: Posted.
  const slackAsks = `Can you add a Slack integration? ${slug}`;
  const slackTitle = `Slack integration ${slug}`;
  await nextDecision({ person: 0.05, reply: 0.9, feature: 0.9 }, slackAsks);
  await nextModelReply(slackTitle, slackAsks);
  await asSam.getByRole("textbox", { name: "Reply" }).fill(slackAsks);
  await asSam.getByRole("button", { name: "Send" }).click();
  const postCard = thread.getByRole("listitem").filter({ hasText: `Nobody's asked for this yet. Add it to Feature requests as “${slackTitle}”?` });
  await expect(postCard).toContainText("AI ·", { timeout: 30_000 });
  const confirms = "**/api/trpc/widgetMessages.confirm**";
  await sam.route(confirms, (route) => route.abort());
  await postCard.getByRole("button", { name: "Post it" }).click();
  await expect(postCard.getByRole("alert")).toHaveText("Couldn't send it. Check your connection and try again.");
  await sam.unroute(confirms);
  await postCard.getByRole("button", { name: "Post it" }).click();
  await expect(postCard.getByText("Posted", { exact: true })).toBeVisible();
  await expect(thread.getByRole("listitem").last()).toContainText(`Done: “${slackTitle}” is on Feature requests.`);
});

test("someone signed in on the portal opens What's new in its widget: what's new to them stays marked while their visit is recorded", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/changelog", { title: "Calendar sync is here", body: "Your events, both ways." });
  await api("/changelog/1/publish", {});

  // On the portal's own site, its session comes along to the panel.
  const ada = await signUp(browser, portalUrl(slug), "Ada");
  await ada.goto(sitePage(`${slug}.localhost`, slug));
  await ada.getByRole("button", { name: "Feedback, new updates" }).click();
  const widget = ada.frameLocator('iframe[title="Feedback"]');
  // Her visit is recorded on the server once What's new shows (changelog.seen). Still unread for the rest of this visit:
  // that time is stored, not shown.
  const recorded = ada.waitForResponse((response) => response.url().includes("/api/trpc/changelog.seen"));
  await widget.getByRole("region", { name: "Latest update" }).getByRole("link", { name: /^See all/ }).click();
  const unread = widget.getByRole("article", { name: "Calendar sync is here" }).getByText("New", { exact: true });
  await expect(unread).toBeVisible();
  await recorded;
  await expect(unread).toHaveCount(1);
  await checkpoint(ada, "widget-whats-new-portal-session");
  // She reacts on the latest card itself, without opening it (its reactions sit above the card's link).
  const card = widget.getByRole("article", { name: "Calendar sync is here" });
  const cardSaved = ada.waitForResponse((response) => response.url().includes("/api/trpc/changelog.react"));
  await card.getByRole("button", { name: "React with 👍" }).click();
  await expect(card.getByRole("button", { name: "React with 👍 (1)" })).toHaveAttribute("aria-pressed", "true");
  expect((await cardSaved).ok()).toBe(true);
  // Home and back: Updates (read ahead while Home showed) is read again since her reaction, with it.
  const tabs = widget.getByRole("navigation", { name: "Widget" });
  await tabs.getByRole("link", { name: "Home" }).click();
  await expect(widget.getByRole("region", { name: "Latest update" })).toBeVisible();
  await tabs.getByRole("link", { name: "Updates" }).click();
  await expect(card.getByRole("button", { name: "React with 👍 (1)" })).toHaveAttribute("aria-pressed", "true");
  const panelUrl = () => ada.frames().find((frame) => frame.url().includes("/widget"))!.url();
  expect(panelUrl()).toContain("tab=whats-new");
  expect(panelUrl()).not.toContain("entry=");
  // She reacts as herself, and after a reload it's still hers.
  await widget.getByRole("link", { name: "Calendar sync is here", exact: true }).click();
  // The panel widens for it, moving its buttons: a click waits for them to get there.
  await expect.poll(async () => (await ada.locator("#tuti-widget").boundingBox())?.width).toBe(560);
  // Saved before the reload (changelog.react): the count shows at once, before the server has it.
  const saved = ada.waitForResponse((response) => response.url().includes("/api/trpc/changelog.react"));
  await widget.getByRole("button", { name: "React with ❤️" }).click();
  await expect(widget.getByRole("button", { name: "React with ❤️ (1)" })).toHaveAttribute("aria-pressed", "true");
  expect((await saved).ok()).toBe(true);
  await ada.reload();
  await ada.getByRole("button", { name: /^Feedback/ }).click();
  // On this next visit, recorded as seen: no "New" once the widget's script has said what she's seen. Her 👍 on the card
  // is still hers.
  await expect(widget.getByRole("region", { name: "Latest update" })).toBeVisible();
  const answered = await seenAnswers(ada, "whats-new");
  await widget.getByRole("region", { name: "Latest update" }).getByRole("link", { name: /^See all/ }).click();
  await expect(card.getByRole("button", { name: "React with 👍 (1)" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(answered).toBeGreaterThan(0);
  await expect(unread).toHaveCount(0);
  await widget.getByRole("link", { name: "Calendar sync is here", exact: true }).click();
  await expect(widget.getByRole("heading", { level: 1, name: "Calendar sync is here" })).toBeVisible();
  await expect(widget.getByRole("button", { name: "React with ❤️ (1)" })).toHaveAttribute("aria-pressed", "true");
  await expect(widget.getByRole("button", { name: "React with ❤️ (1)" })).toBeEnabled();
  // She comments as herself too: hers to edit and delete, the team's answer not.
  await api("/changelog/1/comments", { body: "Thanks for reading!" });
  const comments = widget.getByRole("region", { name: "Comments" });
  await comments.getByRole("textbox", { name: "Comment" }).fill("Syncs my phone too.");
  await comments.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(comments.getByRole("heading", { name: "2 comments" })).toBeVisible();
  const hers = comments.getByRole("listitem").filter({ hasText: "Syncs my phone too." });
  await expect(comments.getByRole("listitem").filter({ hasText: "Thanks for reading!" }).getByRole("button", { name: /Edit|Delete/ })).toHaveCount(0);
  await hers.getByRole("button", { name: "Edit your comment" }).click();
  await expect(comments.getByRole("textbox", { name: "Edit your comment" })).toHaveText("Syncs my phone too.");
  await replaceText(comments.getByRole("textbox", { name: "Edit your comment" }), "Syncs my phone and tablet too.");
  await comments.getByRole("button", { name: "Save" }).click();
  await expect(hers).toHaveCount(0);
  const edited = comments.getByRole("listitem").filter({ hasText: "Syncs my phone and tablet too." });
  await expect(edited).toBeVisible();
  await edited.getByRole("button", { name: "Delete your comment" }).click();
  await widget.getByRole("alertdialog", { name: "Delete this comment?" }).getByRole("button", { name: "Delete comment" }).click();
  await expect(comments.getByRole("heading", { name: "1 comment" })).toBeVisible();
  await expect(edited).toHaveCount(0);
  // A newer update opened from Home's card records her visit on the server too: with this browser's own record gone
  // (the site's storage), it still isn't new on Home.
  await api("/changelog", { title: "Faster sync", body: "Sooner, both ways." });
  await api("/changelog/2/publish", {});
  await ada.reload();
  await ada.getByRole("button", { name: /^Feedback/ }).click();
  const latest = widget.getByRole("region", { name: "Latest update" });
  await expect(latest).toContainText("1 new");
  const recordedFromHome = ada.waitForResponse((response) => response.url().includes("/api/trpc/changelog.seen"));
  await latest.getByRole("link", { name: /Faster sync/ }).click();
  expect((await recordedFromHome).ok()).toBe(true);
  await ada.evaluate(() => localStorage.clear());
  const homeAnswered = await seenAnswers(ada, "home");
  await ada.reload();
  await ada.getByRole("button", { name: /^Feedback/ }).click();
  await expect(latest).toContainText("Faster sync");
  await expect.poll(homeAnswered).toBeGreaterThan(0);
  await expect(latest).not.toContainText("1 new");
  await expect(latest.getByText("New", { exact: true })).toHaveCount(0);
  // A quiet update after an announcement is Home's latest; opening it leaves the announcement new (she hasn't seen it).
  await api("/changelog", { title: "Offline mode", body: "Works on the train." });
  await api("/changelog/3/publish", {});
  await api("/changelog", { title: "Typo fixes", body: "Small things." });
  await api("/changelog/4/publish", { announce: false });
  await ada.reload();
  await ada.getByRole("button", { name: /^Feedback/ }).click();
  await expect(latest).toContainText("Typo fixes");
  await expect(latest).toContainText("1 new");
  await latest.getByRole("link", { name: /Typo fixes/ }).click();
  await expect(widget.getByRole("heading", { level: 1, name: "Typo fixes" })).toBeVisible();
  const backAnswered = await seenAnswers(ada, "home");
  await widget.getByRole("link", { name: "Home", exact: true }).click();
  await expect.poll(backAnswered).toBeGreaterThan(0);
  await expect(latest).toContainText("1 new");
  // On the panel's own page (no site's script to answer), that announcement opened from Home records
  // her visit as the server knows it (nothing earlier unread).
  const recordedAlone = ada.waitForResponse((response) => response.url().includes("/api/trpc/changelog.seen"));
  await ada.goto(`${portalUrl(slug)}/widget?tab=whats-new&entry=offline-mode&from=home`);
  await expect(ada.getByRole("heading", { level: 1, name: "Offline mode" })).toBeVisible();
  expect((await recordedAlone).ok()).toBe(true);
  // A link to an update that isn't there (taken down, or never was): it says so, with the way back to the list.
  await ada.goto(`${portalUrl(slug)}/widget?tab=whats-new&entry=999`);
  await expect(ada.getByText("This update isn't here")).toBeVisible();
  await expect(ada.getByText("It may have been taken down.")).toBeVisible();
  await checkpoint(ada, "widget-whats-new-entry-missing");
  await ada.getByRole("link", { name: "Updates", exact: true }).click();
  await expect(ada.getByRole("article", { name: "Typo fixes" })).toBeVisible();
});

test("someone signed in on the portal opens its widget: Home greets them by their first name, unless the page signs someone in", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  const secret = await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText();

  // On the portal's own site, its session comes along to the panel; the page signs nobody in.
  const rita = await signUp(browser, portalUrl(slug), "Rita Reader");
  // Its timers run as usual until the journey moves them on.
  await rita.clock.install();
  await rita.goto(sitePage(`${slug}.localhost`, slug));
  await rita.getByRole("button", { name: "Feedback" }).click();
  const widget = rita.frameLocator('iframe[title="Feedback"]');
  const ritaGreeting = widget.getByText("Hi Rita 👋");
  await expect(ritaGreeting).toBeVisible();
  await checkpoint(rita, "widget-home-portal-reader");
  await rita.emulateMedia({ colorScheme: "dark" });
  await checkpoint(rita, "widget-home-portal-reader-dark");
  await rita.emulateMedia({ colorScheme: "light" });
  await rita.setViewportSize({ width: 390, height: 844 });
  await checkpoint(rita, "widget-home-portal-reader-phone");
  await rita.setViewportSize({ width: 1280, height: 720 });

  // While another tab is open the page signs Sam in, slowly: back on Home, nobody's named until it's done (even
  // once the panel has stopped waiting for its answer), then Sam is.
  ssoSecrets.set(slug, secret);
  const tabs = widget.getByRole("navigation", { name: "Widget" });
  await tabs.getByRole("link", { name: "Feedback" }).click();
  await expect(widget.getByRole("button", { name: "Share an idea" })).toBeVisible();
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await rita.route("**/token/**", async (route) => {
    await released;
    await route.fallback();
  });
  type Identify = { Tuti: { identify(getToken: () => Promise<string>): void } };
  await rita.evaluate((slug) => (window as unknown as Identify).Tuti.identify(() => fetch(`/token/${slug}`).then((r) => r.text())), slug);
  await tabs.getByRole("link", { name: "Home" }).click();
  await expect(widget.getByText("Hi there 👋")).toBeVisible();
  await rita.clock.fastForward(5_000);
  await expect(widget.getByText("Hi there 👋")).toBeVisible();
  await expect(ritaGreeting).toHaveCount(0);
  release();
  await expect(widget.getByText("Hi Sam 👋")).toBeVisible();
  await expect(ritaGreeting).toHaveCount(0);
});

test("a customer's site shows its docs in the widget: search, read, and open an article from the page", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const key = await createApiKey(owner, slug, "Widget help test");
  const api = async (path: string, body: object) => {
    const response = await fetch(`${APP_URL}/api/v1${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.ok).toBe(true);
    return (await response.json()) as { id: string; slug: string };
  };

  // No published articles yet: no Docs tab.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(sitePage("customer.localhost", slug));
  const launcher = visitor.getByRole("button", { name: "Feedback" });
  await launcher.click();
  const widget = visitor.frameLocator('iframe[title="Feedback"]');
  const tabs = widget.getByRole("navigation", { name: "Widget" });
  await expect(tabs.getByRole("link")).toHaveText(["Home", "Feedback", "Updates"]);
  // The panel widens for one item and narrows back, moving what's in it: a click waits for it to get there.
  const panelWidth = async () => (await visitor.locator("#tuti-widget").boundingBox())?.width;

  // The team publishes two articles, one in a collection.
  const collection = await api("/collections", { name: "Getting started", description: "The basics, in five minutes.", icon: "rocket" });
  const text = (value: string) => ({ type: "text", text: value });
  const content = {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [text("Who can invite")] },
      { type: "paragraph", content: [text("Owners and admins send invites from the Team page.")] },
    ],
  };
  const inviting = await api("/articles", { title: "Inviting your team", content, collection: collection.slug });
  await api(`/articles/${inviting.slug}/publish`, {});
  const exporting = await api("/articles", { title: "Exporting your data", body: "Download a CSV of every post from the board's menu." });
  await api(`/articles/${exporting.slug}/publish`, {});
  // Read once today: it's the most read lately.
  await query(
    `INSERT INTO article_view_day ("articleId", day, views) SELECT a.id, (now() AT TIME ZONE 'UTC')::date, 1 FROM article a JOIN project p ON p.id = a."projectId" WHERE p.slug = $1 AND a.slug = $2`,
    [slug, inviting.slug],
  );

  // Now Home has a help card: its box only looks like one (its words in the link's name), and opens Help with the
  // caret in the search, ready to type. (With a second collection, for Help's list below: the panel's tabs are read as it
  // opens, and shown as read for half a minute.)
  const billing = await api("/collections", { name: "Billing" });
  const paying = await api("/articles", { title: "Paying by card", body: "Cards are charged monthly.", collection: billing.slug });
  await api(`/articles/${paying.slug}/publish`, {});
  await visitor.reload();
  await launcher.click();
  await widget.getByRole("link", { name: "Search for help Ask a question…" }).click();
  await expect(tabs.getByRole("link", { name: "Help" })).toHaveAttribute("aria-current", "page");
  await expect(widget.getByRole("searchbox", { name: "Search the help center" })).toBeFocused();

  // And it has a Docs tab: the collections right under its header (each opens its own list), the most read articles, and
  // the articles in none. No search box until the header's Search opens it.
  await tabs.getByRole("link", { name: "Help" }).click();
  // Its header is Home's on the panel's surface: the project's name (its first letter's tile, with no logo), not the tab's
  // name; then the tab's tools as icons, as Feedback's: Ask AI and Search, before Close.
  const header = widget.locator("header");
  await expect(header.getByText("Acme", { exact: true })).toBeVisible();
  await expect(header.getByText("Help", { exact: true })).toHaveCount(0);
  await expect(header.getByRole("button", { name: "Close" })).toBeVisible();
  expect(await header.getByRole("button").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")))).toEqual(["Ask AI", "Search", "Close"]);
  const search = widget.getByRole("searchbox", { name: "Search the help center" });
  const searchTool = header.getByRole("button", { name: "Search", exact: true });
  await expect(search).toHaveCount(0);
  await expect(searchTool).toHaveAttribute("aria-expanded", "false");
  // Without the page's script Search is a link to where the server has the field open, with its own button to search.
  const noScript = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
  await noScript.goto(`${portalUrl(slug)}/widget?tab=docs`);
  await noScript.getByRole("button", { name: "Search", exact: true }).click();
  await expect(noScript.getByRole("search").getByRole("button", { name: "Search" })).toBeVisible();
  await noScript.close();
  const collections = widget.getByRole("list", { name: "Collections" });
  // One list, no card per collection: each row its name, how many articles are in it as a bare number ("1 article"
  // to a screen reader) and a chevron; the description only as the link's description, not shown in the row.
  const gettingStarted = collections.getByRole("link", { name: /Getting started/ });
  await expect(gettingStarted).toHaveAccessibleName("Getting started 1 article");
  await expect(gettingStarted).toHaveAccessibleDescription("The basics, in five minutes.");
  await expect(gettingStarted.getByText("1", { exact: true })).toBeVisible();
  await expect(collections.getByText("The basics, in five minutes.")).toBeHidden();
  await expect(gettingStarted).toHaveCSS("border-top-width", "0px");
  // With its icon, drawn on the server; one without an icon gets a book on its tile, so its name lines up with the others'.
  // No label over the list: it's the tab's.
  await expect(collections.getByRole("listitem").filter({ hasText: "Getting started" }).locator("svg.lucide-rocket")).toBeVisible();
  await expect(collections.getByRole("listitem").filter({ hasText: "Billing" }).locator("svg.lucide-book-open")).toBeVisible();
  const nameLeft = async (name: string) => (await collections.getByText(name, { exact: true }).boundingBox())!.x;
  expect(await nameLeft("Billing")).toBe(await nameLeft("Getting started"));
  await expect(widget.getByRole("heading", { name: "Collections" })).toHaveCount(0);
  await expect(widget.getByRole("region", { name: "Popular articles" }).getByRole("link")).toHaveText(["Inviting your team"]);
  await expect(widget.getByRole("region", { name: "More articles" }).getByRole("link", { name: "Exporting your data" })).toBeVisible();
  await checkpoint(visitor, "widget-docs");
  await visitor.emulateMedia({ colorScheme: "dark" });
  await checkpoint(visitor, "widget-docs-dark");
  await visitor.emulateMedia({ colorScheme: "light" });
  await collections.getByRole("link", { name: "Getting started" }).click();
  await expect(widget.getByRole("heading", { name: "Getting started", level: 1 })).toBeVisible();
  await widget.getByRole("link", { name: "Inviting your team" }).click();
  await expect.poll(panelWidth).toBe(560);
  // An article has its own header in place of the tab's: one header, without the project's name.
  await expect(widget.locator("header")).toHaveCount(1);
  await expect(widget.locator("header").getByText("Acme", { exact: true })).toHaveCount(0);
  // Back from an article: to the collection it was opened from.
  await widget.getByRole("article", { name: "Inviting your team" }).getByRole("link", { name: "Getting started" }).click();
  await expect.poll(panelWidth).toBe(400);
  await widget.getByRole("link", { name: "Help", exact: true }).click();
  await expect(collections).toBeVisible();

  // Search: the header's icon opens the field atop the list, the caret in it. Results come as the visitor types, with
  // no button to press. Cleared, the docs are back.
  await searchTool.click();
  await expect(search).toBeFocused();
  await expect(search).toHaveAttribute("placeholder", "Search…");
  await expect(searchTool).toHaveAttribute("aria-expanded", "true");
  await expect(widget.getByRole("search").getByRole("button")).toHaveCount(0);
  await checkpoint(visitor, "widget-docs-search-open");
  await visitor.emulateMedia({ colorScheme: "dark" });
  await checkpoint(visitor, "widget-docs-search-open-dark");
  await visitor.emulateMedia({ colorScheme: "light" });
  await search.pressSequentially("invi");
  const results = widget.getByRole("list", { name: "Search results" });
  await expect(results.getByRole("link", { name: "Inviting your team" })).toBeVisible();
  await expect(results.getByRole("link", { name: "Exporting your data" })).toHaveCount(0);
  await expect(collections).toBeHidden();
  await checkpoint(visitor, "widget-docs-search");
  await search.fill("");
  await expect(collections).toBeVisible();
  await expect(results).toBeHidden();
  await search.pressSequentially("billing");
  await expect(widget.getByText("No articles match “billing”", { exact: true })).toBeVisible();
  // The icon again closes the field, the docs back; opened once more, what was typed is gone.
  await searchTool.click();
  await expect(search).toHaveCount(0);
  await expect(collections).toBeVisible();
  await expect(searchTool).toBeFocused();
  await searchTool.click();
  await expect(search).toHaveValue("");
  // Escape in the field closes it, not the panel: the docs back, the focus on Search.
  await search.press("Escape");
  await expect(search).toHaveCount(0);
  await expect(collections).toBeVisible();
  await expect(searchTool).toBeFocused();
  await searchTool.click();
  await expect(search).toBeFocused();
  const panelUrl = () => visitor.frames().find((frame) => frame.url().includes("/widget"))?.url();
  // Enter searches at its own address, as without the page's script, and that counts it. Pressed while
  // the search as they typed is still on its way, which comes back before the page does, it isn't
  // counted again when they close the search.
  let searchSent!: () => void;
  const sent = new Promise<void>((resolve) => (searchSent = resolve));
  let releaseSearch!: () => void;
  const released = new Promise<void>((resolve) => (releaseSearch = resolve));
  let searchAnswered!: () => void;
  const answered = new Promise<void>((resolve) => (searchAnswered = resolve));
  const panelPages = (url: URL) => url.pathname === "/widget" || url.pathname.startsWith("/api/trpc/");
  const holdSearch = async (route: Route) => {
    const request = route.request();
    if (request.url().includes("readerDocs.search") && decodeURIComponent(request.url()).includes('"refunds"')) {
      searchSent();
      await released;
      await route.fulfill({ response: await route.fetch() });
      searchAnswered();
      return;
    }
    if (request.method() === "GET" && new URL(request.url()).searchParams.get("q") === "refunds") {
      await answered;
    }
    await route.continue();
  };
  await visitor.route(panelPages, holdSearch);
  await search.fill("refunds");
  await sent;
  // While it's on its way, a spinner in the box and skeleton rows under it: it never looks stuck.
  await expect(widget.locator("svg.lucide-loader-circle")).toBeVisible();
  await expect(widget.locator('[aria-busy="true"] [data-slot="skeleton"]')).toHaveCount(3);
  await search.press("Enter");
  releaseSearch();
  await expect.poll(panelUrl).toContain("q=refunds");
  await visitor.unroute(panelPages, holdSearch);
  await expect(widget.getByText("No articles match “refunds”", { exact: true })).toBeVisible();
  await expect(widget.locator("svg.lucide-loader-circle")).toHaveCount(0);
  // At a search's address the icon closes it too: back to the docs, the search out of the address.
  await searchTool.click();
  await expect(collections).toBeVisible();
  await expect(search).toHaveCount(0);
  expect(panelUrl()).not.toContain("q=");
  await searchTool.click();
  // What they type before the panel gets to a search's address stays, while it moves there too (the move held: React
  // hears no input as it commits one).
  const panel = visitor.frames().find((frame) => frame.url().includes("/widget"))!;
  await panel.evaluate(() => {
    const start = Document.prototype.startViewTransition;
    const held = new Promise<void>((resolve) => ((window as unknown as { releaseMove: () => void }).releaseMove = resolve));
    Document.prototype.startViewTransition = function (this: Document, options?: ViewTransitionUpdateCallback | StartViewTransitionOptions) {
      Document.prototype.startViewTransition = start;
      (window as unknown as { moving: boolean }).moving = true;
      const { update, ...rest } = typeof options === "function" ? { update: options } : (options ?? {});
      return start.call(this, { ...rest, update: () => held.then(() => update?.()) });
    } as typeof start;
  });
  await search.pressSequentially("billing");
  await search.press("Enter");
  await expect.poll(() => panel.evaluate(() => "moving" in window)).toBe(true);
  await search.fill("invite");
  await panel.evaluate(() => (window as unknown as { releaseMove: () => void }).releaseMove());
  await expect.poll(panelUrl).toContain("q=billing");
  await expect(search).toHaveValue("invite");
  // Read a result, and go back to the results: the panel widens for the article, and narrows again.
  expect(await panelWidth()).toBe(400);
  await results.getByRole("link", { name: "Inviting your team" }).click();
  const article = widget.getByRole("article", { name: "Inviting your team" });
  await expect.poll(panelWidth).toBe(560);
  await expect(article.getByRole("heading", { name: "Who can invite", level: 2 })).toBeVisible();
  await expect(article.getByText("Owners and admins send invites from the Team page.")).toBeVisible();
  await expect(tabs).toHaveCount(0);
  // Its own header (Back named after the results, its tab's name as the title, its page, Close; no tab header with a Close of its own) and no collection name: the title first.
  await expect(article.getByText("Getting started")).toHaveCount(0);
  await expect(article.locator("header p")).toHaveText("Help");
  await expect(widget.getByRole("button", { name: "Close" })).toHaveCount(1);
  // No "Updated" while nothing changed since it was published, and no writer's face in a panel without Messages (which
  // shows no team faces either): nothing under its title.
  await expect(article.locator('[data-slot="avatar"]')).toHaveCount(0);
  await expect(article.getByText(/^Updated/)).toHaveCount(0);
  const newTab = article.getByRole("link", { name: "Open in new tab" });
  await expect(newTab).toHaveAttribute("target", "_blank");
  await expect(newTab).toHaveAttribute("href", `/help/${inviting.slug}`);
  await checkpoint(visitor, "widget-docs-article");
  await article.getByRole("link", { name: "Search results" }).click();
  await expect(results.getByRole("link", { name: "Inviting your team" })).toBeVisible();
  await expect(search).toHaveValue("invite");
  await expect.poll(panelWidth).toBe(400);
  await expect(tabs).toBeVisible();
  // Reporting counts what they searched for: "billing" (typed, then the search closed), "refunds" and "billing" (Enter),
  // "invite" (typed, then a result opened) and its results again (going back); not what they typed on the way.
  await owner.goto(`/app/${slug}/reporting/searches`);
  const stat = (label: string) => owner.getByRole("group", { name: label, exact: true });
  await expect(async () => {
    await owner.reload();
    await expect(stat("Searches")).toContainText("5", { timeout: 2_000 });
    await expect(stat("Found nothing")).toContainText("3", { timeout: 2_000 });
  }).toPass();

  // The customer's page opens the widget at an article by its ID (say, from a contextual help button).
  await visitor.keyboard.press("Escape");
  await expect(visitor.locator("#tuti-widget")).toBeHidden();
  expect(exporting.id).toMatch(/^a_[a-z0-9]{8}$/);
  await visitor.evaluate(
    (article) => (window as unknown as { Tuti: { open(options: { article: string }): void } }).Tuti.open({ article }),
    exporting.id,
  );
  await expect(launcher).toHaveAttribute("aria-expanded", "true");
  await expect(widget.getByRole("heading", { name: "Exporting your data", level: 1 })).toBeVisible();
  await expect(widget.getByText("Download a CSV of every post from the board's menu.")).toBeVisible();
  await checkpoint(visitor, "widget-docs-opened-at-article");
  await expect.poll(panelWidth).toBe(560);
  await widget.getByRole("link", { name: "All articles" }).click();
  await expect(widget.getByRole("list", { name: "Collections" }).getByRole("link", { name: "Getting started" })).toBeVisible();
});

test("an API reference's operation opens in the widget's panel from a customer's site: widened, its page a tab away, locked or missing as an article would be", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const key = await createApiKey(owner, slug, "Widget help test");
  const api = async (path: string, body: object) => {
    const response = await fetch(`${APP_URL}/api/v1${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.ok).toBe(true);
    return (await response.json()) as { id: string; slug: string };
  };
  // An article, so the panel has its Help center to go back to.
  const exporting = await api("/articles", { title: "Exporting your data", body: "Download a CSV of every post from the board's menu." });
  await api(`/articles/${exporting.slug}/publish`, {});
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(sitePage("customer.localhost", slug));
  await visitor.getByRole("button", { name: "Feedback" }).click();
  const widget = visitor.frameLocator('iframe[title="Feedback"]');
  await expect(widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Help" })).toBeVisible();
  // The panel widens for one item and narrows back, moving what's in it: a click waits for it to get there.
  const panelWidth = async () => (await visitor.locator("#tuti-widget").boundingBox())?.width;

  // An API reference's operation opens in the panel too ("<reference>/<operation>", as AI answers cite it), widened, with its page a tab away.
  const paths = { "/posts": { get: { summary: "List posts", description: "Every post on the board, newest first.\n\nFilter by status to see only the open ones.", responses: { 200: { description: "OK" } } } } };
  await api("/api-references", { name: "Acme API", spec: JSON.stringify({ openapi: "3.1.0", info: { title: "Acme API", version: "1" }, paths }) });
  await visitor.evaluate(() => (window as unknown as { Tuti: { open(options: { article: string }): void } }).Tuti.open({ article: "acme-api/list-posts" }));
  await expect(widget.getByRole("heading", { name: "List posts", level: 1 })).toBeVisible();
  await expect(widget.locator("header p")).toHaveText("Help");
  await expect(widget.getByText("Every post on the board, newest first.")).toBeVisible();
  // Its description under the lead in the compact style, as an article's in the panel (docs/design.md, Type scale): 14px on
  // 22px lines in the reading grey.
  const described = widget.getByText("Filter by status to see only the open ones.");
  await expect(described).toHaveCSS("font-size", "14px");
  await expect(described).toHaveCSS("line-height", "22px");
  const greys = await described.evaluate((element) => {
    const probe = element.ownerDocument.body.appendChild(element.ownerDocument.createElement("i"));
    probe.className = "text-reading";
    const reading = getComputedStyle(probe).color;
    probe.remove();
    return { text: getComputedStyle(element).color, reading };
  });
  expect(greys.text).toBe(greys.reading);
  await expect(widget.getByRole("link", { name: "Open in new tab" })).toHaveAttribute("href", "/help/acme-api/list-posts");
  // Without the page's actions (Copy page, Open in ChatGPT), as an article in the panel: the team sets those for the portal.
  await expect(widget.getByRole("button", { name: "Copy page" })).toHaveCount(0);
  await expect.poll(panelWidth).toBe(560);
  await checkpoint(visitor, "widget-docs-api-operation");
  // On a short phone, scrolled to its end, its way back stays at the top.
  await visitor.setViewportSize({ width: 390, height: 400 });
  await backPinned(widget.getByRole("link", { name: "All articles" }));
  await visitor.setViewportSize({ width: 1280, height: 720 });
  await widget.getByRole("link", { name: "All articles" }).click();
  await expect.poll(panelWidth).toBe(400);
  // One in a tab for signed-in readers only, shown locked: its title, and how to read it.
  const { slug: privateTab } = await api("/tabs", { name: "Partners", access: "signed_in", noAccess: "lock" });
  await api("/api-references", { name: "Partner API", tab: privateTab, spec: JSON.stringify({ openapi: "3.1.0", info: { title: "Partner API", version: "1" }, paths }) });
  await visitor.evaluate(() => (window as unknown as { Tuti: { open(options: { article: string }): void } }).Tuti.open({ article: "partner-api/list-posts" }));
  await expect(widget.getByRole("heading", { name: "List posts", level: 1 })).toBeVisible();
  await expect(widget.getByText("Every post on the board, newest first.")).toHaveCount(0);
  await expect(widget.getByRole("link", { name: "Open in new tab" })).toHaveAttribute("href", "/help/partner-api/list-posts");
  await checkpoint(visitor, "widget-docs-api-operation-locked");
  await expect.poll(panelWidth).toBe(560);
  await widget.getByRole("link", { name: "All articles" }).click();
  // One without its reference (or an operation that isn't there) is a missing article, not an error.
  for (const missing of ["/list-posts", "acme-api/delete-everything"]) {
    await visitor.evaluate((article) => (window as unknown as { Tuti: { open(options: { article: string }): void } }).Tuti.open({ article }), missing);
    await expect(widget.getByText("Article not found")).toBeVisible();
    await expect(widget.locator("header p")).toHaveText("Help");
    await expect.poll(panelWidth).toBe(560);
    await widget.getByRole("link", { name: "All articles" }).click();
    await expect(widget.getByText("Article not found")).toBeHidden();
  }
});

test("an article in the widget's panel: when it last changed, and its text in the compact style (its own steps, smaller sub-headings)", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const key = await createApiKey(owner, slug, "Widget help test");
  const api = async (path: string, body: object) => {
    const response = await fetch(`${APP_URL}/api/v1${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.ok).toBe(true);
    return (await response.json()) as { id: string; slug: string };
  };
  const text = (value: string) => ({ type: "text", text: value });
  const article = await api("/articles", { title: "Inviting your team", body: "Owners and admins send invites from the Team page." });
  await api(`/articles/${article.slug}/publish`, {});
  // Changes that went live after it was published: when, on its own (no face: no Messages yet).
  await query(`UPDATE article SET "publishedAt" = now() - interval '20 days', "revisedAt" = now() - interval '8 days' WHERE slug = $1 AND "projectId" = (SELECT id FROM project WHERE slug = $2)`, [article.slug, slug]);
  const revised = await (await browser.newContext()).newPage();
  await revised.goto(`${portalUrl(slug)}/widget?tab=docs&article=${article.slug}`);
  await expect(revised.getByRole("article").locator("time")).toHaveText("Updated last week");
  // At the type scale's floor (docs/design.md: text-xs, 13px), not below it.
  await expect(revised.getByRole("article").locator("time")).toHaveCSS("font-size", "13px");
  await expect(revised.getByRole("article").locator("time")).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}T/);
  // With Messages, where the panel shows the team's faces: its writer's face beside it (an initial: they have no photo).
  await turnOnMessages(owner, slug);
  await revised.reload();
  const writerLine = revised.getByRole("article").locator("p", { has: revised.locator("time") });
  await expect(writerLine.locator('[data-slot="avatar-fallback"]')).toHaveText("O");
  await expect(writerLine.locator("time")).toHaveText("Updated last week");
  // Messages off again: the date alone.
  await query(`UPDATE project SET "supportInbox" = false WHERE slug = $1`, [slug]);
  await revised.reload();
  await expect(revised.getByRole("article").locator("time")).toHaveText("Updated last week");
  await expect(revised.getByRole("article").locator('[data-slot="avatar"]')).toHaveCount(0);
  // An article's text in the panel is in the compact style (docs/design.md, Type scale): 14px on 22px lines in the reading
  // grey, its bold in full ink. Its numbered steps keep their own look, and a sub-heading is no larger than its section's
  // heading. (Its list numbers are in the accent as everywhere: accent-colour.spec.ts.)
  const step = (lead: string, rest: string) => ({ type: "listItem", content: [{ type: "paragraph", content: [{ ...text(lead), marks: [{ type: "bold" }] }, text(rest)] }] });
  const heading = (level: number, value: string) => ({ type: "heading", attrs: { level }, content: [text(value)] });
  const stepBlock = (title: string) => ({ type: "step", content: [{ type: "stepTitle", content: [text(title)] }] });
  const steps = await api("/articles", {
    title: "Moving your posts",
    content: {
      type: "doc",
      content: [
        { type: "orderedList", content: [step("Export:", " a CSV."), step("Import:", " the CSV.")] },
        heading(2, "Before you start"),
        heading(3, "On a phone"),
        { type: "steps", content: [stepBlock("Open Settings"), stepBlock("Pick Import")] },
        { type: "blockquote", content: [{ type: "paragraph", content: [text("Then:")] }, { type: "steps", content: [stepBlock("Check the log")] }] },
      ],
    },
  });
  await api(`/articles/${steps.slug}/publish`, {});
  await revised.goto(`${portalUrl(slug)}/widget?tab=docs&article=${steps.slug}`);
  // A colour as the page resolves it, from a utility class (the reading grey is inlined into text-reading).
  const colour = (className: string) =>
    revised.evaluate((name) => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.className = name;
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    }, className);
  const said = revised.getByRole("article").locator("ol:not(.rich-steps) > li > p").first();
  await expect(said).toHaveCSS("font-size", "14px");
  await expect(said).toHaveCSS("line-height", "22px");
  await expect(said).toHaveCSS("color", await colour("text-reading"));
  await expect(said.locator("strong")).toHaveCSS("color", await colour("text-foreground"));
  await expect(revised.locator("ol.rich-steps").first()).toHaveCSS("padding-left", "0px");
  await expect(revised.locator("ol.rich-steps > li").first()).toHaveCSS("padding-left", "44px");
  // In a callout (a grey fill, as the circle's), a step's number on the card's colour, so it still shows.
  const callout = revised.getByRole("article").locator("blockquote");
  const circle = await callout.locator(".rich-steps > li").evaluate((li) => getComputedStyle(li, "::before").backgroundColor);
  expect(circle).not.toBe(await callout.evaluate((quote) => getComputedStyle(quote).backgroundColor));
  const size = (name: string) => revised.getByRole("heading", { name }).evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  expect(await size("On a phone")).toBeLessThanOrEqual(await size("Before you start"));
});

test("a collection in the widget's Help center: the shared header with its name as the heading, its description under it, its articles as rows; no icon, no search, no tab bar", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/collections", { name: "Support inbox", description: "Email and the widget, in one place.", icon: "inbox" });
  // One in it without an icon: a book on its tile.
  await api("/collections", { name: "Rules", parent: "support-inbox" });
  for (const [title, collection] of [["Set up support email", "support-inbox"], ["Messages in the widget", "support-inbox"], ["Route conversations", "rules"], ["Exporting your data", undefined], ["Deleting your account", undefined]]) {
    const article = await api("/articles", { title, body: `${title}.`, collection });
    await api(`/articles/${article.slug}/publish`, {});
  }
  const panel = await (await browser.newContext({ viewport: { width: 400, height: 640 } })).newPage();
  await panel.goto(`${portalUrl(slug)}/widget?tab=docs`);
  // In Help's list, its icon on a tile in the accent's tint.
  await expect(panel.getByRole("list", { name: "Collections" }).locator("svg.lucide-inbox")).toHaveCSS("color", await panel.evaluate(() => {
    const accent = document.createElement("span");
    accent.style.color = "var(--primary)";
    document.body.append(accent);
    const colour = getComputedStyle(accent).color;
    accent.remove();
    return colour;
  }));
  await panel.getByRole("list", { name: "Collections" }).getByRole("link", { name: /^Support inbox/ }).click();

  // Its header: Back (to Help), its name, Close; no search, no tab bar, no "All articles".
  const header = panel.locator("header");
  await expect(header).toHaveCount(1);
  await expect(header.getByRole("link", { name: "Help", exact: true })).toBeVisible();
  await expect(header.getByText("Support inbox", { exact: true })).toBeVisible();
  await expect(header.getByRole("button", { name: "Close" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Search", exact: true })).toHaveCount(0);
  await expect(panel.getByRole("navigation", { name: "Widget" })).toHaveCount(0);
  await expect(panel.getByRole("link", { name: "All articles" })).toHaveCount(0);
  // Its name is the header's, the page's heading, said once; under it its description alone, no icon.
  const heading = header.getByRole("heading", { name: "Support inbox", level: 1 });
  await expect(heading).toBeVisible();
  // (Beside what Next.js tells screen readers of the new page: its heading, when its title comes after it.)
  await expect(panel.getByText("Support inbox", { exact: true }).and(panel.locator(":not(#__next-route-announcer__)"))).toHaveCount(1);
  await expect(panel.getByText("Email and the widget, in one place.")).toBeVisible();
  await expect(panel.locator("svg.lucide-inbox")).toHaveCount(0);
  // Its articles as rows with chevrons, then the collection in it.
  const articles = panel.getByRole("list", { name: "Support inbox", exact: true });
  await expect(articles.getByRole("link")).toHaveText(["Set up support email", "Messages in the widget"]);
  await expect(articles.getByRole("listitem").first().locator("svg.lucide-chevron-right")).toBeVisible();
  const inside = panel.getByRole("list", { name: "Collections in Support inbox" });
  await expect(inside.getByRole("listitem").filter({ hasText: "Rules" }).locator("svg.lucide-book-open")).toBeVisible();
  // The pointer off the rows it opened them from: none hovered in the screenshots.
  await panel.mouse.move(0, 600);
  await checkpoint(panel, "widget-collection");
  await panel.emulateMedia({ colorScheme: "dark" });
  await checkpoint(panel, "widget-collection-dark");

  // The one in it: Back is named after the collection it's in, and goes there; from there, Help.
  await inside.getByRole("link", { name: /^Rules/ }).click();
  await expect(panel.getByRole("heading", { name: "Rules", level: 1 })).toBeVisible();
  await expect(panel.getByRole("list", { name: "Rules", exact: true }).getByRole("link")).toHaveText(["Route conversations"]);
  await header.getByRole("link", { name: "Support inbox" }).click();
  await expect(heading).toBeVisible();
  await header.getByRole("link", { name: "Help", exact: true }).click();
  await expect(panel.getByRole("navigation", { name: "Widget" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Search", exact: true })).toBeVisible();
  // It opens at its top, not at the scroll of Help's list it was opened from: on a short window, the list scrolled to
  // its end, the collection opened (clicked without scrolling to its row).
  await panel.setViewportSize({ width: 400, height: 280 });
  const scroller = panel.locator("[data-widget-scroll]");
  await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await panel.getByRole("list", { name: "Collections" }).getByRole("link", { name: /^Support inbox/ }).evaluate((link: HTMLElement) => link.click());
  await expect(heading).toBeVisible();
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(0);
  await expect(heading).toBeInViewport();
  await panel.setViewportSize({ width: 400, height: 640 });
  // A long name, the screen's only one, wraps in the header: never cut.
  const long = await api("/collections", { name: "Connecting your support inbox to Gmail and Outlook" });
  const forwarding = await api("/articles", { title: "Forward your mail", body: "Forward your mail.", collection: long.slug });
  await api(`/articles/${forwarding.slug}/publish`, {});
  await panel.goto(`${portalUrl(slug)}/widget?tab=docs&collection=${long.slug}`);
  const longHeading = panel.getByRole("heading", { name: "Connecting your support inbox to Gmail and Outlook", level: 1 });
  await expect(longHeading).toBeVisible();
  expect(await longHeading.evaluate((heading) => heading.scrollWidth <= heading.clientWidth && heading.getBoundingClientRect().height > 40)).toBe(true);
  // What's scrolled to lands under the taller header: the scroller keeps its height free.
  await expect.poll(() => panel.locator("[data-widget-scroll]").evaluate((scroller) => parseFloat(getComputedStyle(scroller).scrollPaddingTop) - scroller.querySelector("header")!.getBoundingClientRect().height)).toBeGreaterThan(0);
  // One that isn't there (deleted, or hidden from them): the Help center's list under the way back to it.
  await panel.goto(`${portalUrl(slug)}/widget?tab=docs&collection=gone`);
  await expect(panel.getByRole("list", { name: "Collections" }).getByRole("link", { name: /^Support inbox/ })).toBeVisible();
  await panel.getByRole("link", { name: "Help", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Search", exact: true })).toBeVisible();
});

test("a visitor who may read none of the docs sees an empty Help center in the widget, with Ask AI and Send us a message", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const key = await createApiKey(owner, slug, "Widget empty help test");
  const api = async (method: string, path: string, body: object) => {
    const response = await fetch(`${APP_URL}/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.ok).toBe(true);
    return (await response.json()) as { slug: string };
  };
  // The only article is for signed-in readers, hidden from others.
  const article = await api("POST", "/articles", { title: "Partner pricing", body: "Ask your account manager.", access: "signed_in", noAccess: "hide" });
  await api("POST", `/articles/${article.slug}/publish`, {});

  const visitor = await (await browser.newContext()).newPage();
  const widget = visitor.frameLocator('iframe[title="Feedback"]');
  const openHelp = async () => {
    await visitor.goto(sitePage("customer.localhost", slug));
    await visitor.getByRole("button", { name: "Feedback" }).click();
    await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Help" }).click();
    await expect(widget.getByText("No articles yet", { exact: true })).toBeVisible();
  };
  // One line and where else to ask: Ask AI (under the line, as in the header), and no Send us a message without Messages.
  await openHelp();
  await expect(widget.locator("[data-widget-scroll]").getByRole("button", { name: "Ask AI", exact: true })).toBeVisible();
  await expect(widget.getByRole("link", { name: "Send us a message" })).toHaveCount(0);
  // The header's Search opens its field here too, and finds nothing of what's hidden from them; closed, the line is back.
  const searchTool = widget.getByRole("button", { name: "Search", exact: true });
  await searchTool.click();
  const search = widget.getByRole("searchbox", { name: "Search the help center" });
  await expect(search).toBeFocused();
  await search.fill("pricing");
  await expect(widget.getByText("No articles match “pricing”", { exact: true })).toBeVisible();
  await searchTool.click();
  await expect(search).toHaveCount(0);
  await expect(widget.getByText("No articles yet", { exact: true })).toBeVisible();
  // With Messages on, Send us a message too.
  await api("PATCH", "/support", { inbox: true });
  await openHelp();
  await checkpoint(visitor, "widget-docs-empty");
  await widget.getByRole("link", { name: "Send us a message" }).click();
  await expect(widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Messages" })).toHaveAttribute("aria-current", "page");
  // At a collection's address (theirs while signed in, say), the empty Help center keeps its screen's way back and Close.
  await visitor.goto(`${portalUrl(slug)}/widget?tab=docs&collection=partners`);
  await expect(visitor.getByText("No articles yet", { exact: true })).toBeVisible();
  await expect(visitor.getByRole("button", { name: "Close" })).toBeVisible();
  await visitor.getByRole("link", { name: "Help", exact: true }).click();
  await expect(visitor.getByRole("navigation", { name: "Widget" })).toBeVisible();
});

test("a visitor asks the docs' AI in the widget's assistant: an answer with its source, asking a person after a thumbs-down, a follow-up, or “I don't know” and posting it from the widget", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  // SSO, so the customer's site signs its visitor in to the widget's Feedback tab.
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  ssoSecrets.set(slug, await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText());
  const key = await createApiKey(owner, slug, "Widget answers test");
  const api = async (path: string, body: object) => {
    const response = await fetch(`${APP_URL}/api/v1${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.ok).toBe(true);
    return (await response.json()) as { slug: string };
  };
  // A published article whose only section is close to the visitor's question.
  const question = `How do I add a colleague to Acme ${slug}?`;
  const body = "Owners and admins send invites from the Team page.";
  await similar(question, `Inviting your team\n\n${body}`, 0.8);
  const article = await api("/articles", { title: "Inviting your team", body });
  await api(`/articles/${article.slug}/publish`, {});
  // "Ask a person" starts a conversation in the inbox, so it's on with Messages.
  const set = await fetch(`${APP_URL}/api/v1/support`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ inbox: true }),
  });
  expect(set.ok).toBe(true);

  const visitor = await (await browser.newContext()).newPage();
  // A clock the journey can move: the customer's site takes longer than the panel's 3-second fallback to sign them in.
  await visitor.clock.install();
  await visitor.goto(sitePage("customer.localhost", slug));
  await visitor.getByRole("button", { name: "Feedback" }).click();
  const widget = visitor.frameLocator('iframe[title="Feedback"]');
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Help" }).click();
  await widget.getByRole("button", { name: "Search", exact: true }).click();
  const search = widget.getByRole("searchbox", { name: "Search the help center" });
  await search.fill(question);
  await search.press("Enter");
  // Asked from the search, in the assistant, which takes the panel.
  await nextModelReply(JSON.stringify({ answer: "Owners and admins send invites from the Team page.", sources: ["s1"] }), question);
  // The tab header's Close, as it is before the assistant opens over it.
  const closeNow = async (close: Locator) => ({ box: await close.boundingBox(), colour: await close.evaluate((button) => getComputedStyle(button).color) });
  const closeOnTab = await closeNow(widget.getByRole("button", { name: "Close" }));
  await widget.getByRole("button", { name: `Ask AI: ${question}` }).click();
  const assistant = widget.getByRole("dialog", { name: "Assistant" });
  const ai = assistant.getByRole("log", { name: "Conversation" });
  await expect(ai.getByText("Owners and admins send invites from the Team page.")).toBeVisible();
  // Its header is a screen's under a tab: Back, its title at the screens' weight, Clear, and one Close, the widget's, where
  // the tab's was and as it looked.
  await expect(assistant.getByRole("button", { name: "Back" })).toBeVisible();
  await expect(assistant.getByRole("heading", { name: "Assistant" })).toHaveCSS("font-weight", "600");
  await expect(assistant.getByRole("button", { name: "Clear the conversation" })).toBeEnabled();
  await expect.poll(() => closeNow(assistant.getByRole("button", { name: /^Close/ }))).toEqual(closeOnTab);
  // Sources open in the panel's Docs tab.
  const source = ai.getByRole("list", { name: "Sources" }).getByRole("link", { name: "Inviting your team" });
  await expect(source).toHaveAttribute("href", `/widget?tab=docs&article=${article.slug}`);
  await expect(source).not.toHaveAttribute("target");
  await checkpoint(visitor, "widget-docs-ai-answer");
  await visitor.emulateMedia({ colorScheme: "dark" });
  // In the dark too it's on the panel's surface, as the screens under a tab (a popover's is a shade lighter there).
  await expect
    .poll(() =>
      assistant.evaluate((sheet) => ({
        dark: document.documentElement.classList.contains("dark"),
        onThePanels: getComputedStyle(sheet).backgroundColor === getComputedStyle(document.querySelector("main")!).backgroundColor,
      })),
    )
    .toEqual({ dark: true, onThePanels: true });
  await checkpoint(visitor, "widget-docs-ai-answer-dark");
  await visitor.emulateMedia({ colorScheme: "light" });
  await ai.getByRole("button", { name: "Not helpful" }).click();
  await expect(ai.getByText("Thanks for letting us know.")).toBeVisible();

  // Not helpful: they ask a person. The customer's site is slow to sign them in, past the panel's 3 seconds: as it's
  // said it's asking, no email is asked for meanwhile, and none once it has, as the conversation is theirs.
  let tokenAsked!: () => void;
  const asked = new Promise<void>((resolve) => (tokenAsked = resolve));
  let releaseToken!: () => void;
  const released = new Promise<void>((resolve) => (releaseToken = resolve));
  await visitor.route("**/token/**", async (route) => {
    tokenAsked();
    await released;
    await route.continue();
  });
  await ai.getByRole("button", { name: "Ask a person" }).click();
  const form = ai.getByRole("form", { name: "Ask a person" });
  await asked;
  await visitor.clock.fastForward(4_000);
  await expect(form.getByRole("button", { name: "Send to the team" })).toBeDisabled();
  await expect(form.getByLabel("Your email")).toHaveCount(0);
  // The panel trades the token (a server action) once the page hands it over.
  const signedIn = visitor.waitForResponse((response) => callsTrpc(response.request(), "widgetSession.signIn"));
  releaseToken();
  await signedIn;
  await visitor.unroute("**/token/**");
  await expect(form.getByRole("button", { name: "Send to the team" })).toBeEnabled();
  await expect(form.getByLabel("Your email")).toHaveCount(0);
  await form.getByLabel("Anything to add? (optional)").fill("I'm on the free plan.");
  await checkpoint(visitor, "widget-docs-ask-a-person");
  await nextModelReply("They want to add a colleague on the free plan.", question);
  await form.getByRole("button", { name: "Send to the team" }).click();
  await expect(ai.getByText("We've passed this to the team. Their reply will show in Messages.")).toBeVisible();
  await checkpoint(visitor, "widget-docs-asked-a-person");
  // It's Sam's conversation in the team's inbox.
  await owner.goto(`/app/${slug}/inbox`);
  await expect(owner.getByRole("main").getByRole("listitem").filter({ hasText: question })).toContainText("Sam from Acme");
  // The visitor is known by a cookie the browser keeps for this site's widget (partitioned), as Lax ones aren't kept in a frame.
  expect((await visitor.context().cookies(portalUrl(slug))).map((cookie) => cookie.name)).toContain("tuti_reader");

  // A follow-up, in the panel: the AI gets the conversation so far.
  const followUp = `Can members do it too ${slug}?`;
  await similar(`${question}\n${followUp}`, `Inviting your team\n\n${body}`, 0.8);
  await nextModelReply(JSON.stringify({ answer: "Only owners and admins can send invites.", sources: ["s1"] }), followUp);
  await assistant.getByRole("textbox", { name: "Ask a follow-up" }).fill(followUp);
  await assistant.getByRole("button", { name: "Send" }).click();
  await expect(ai.getByText("Only owners and admins can send invites.")).toBeVisible();
  const followed = (await modelRequests()).find((request) => request.user.includes(followUp))!;
  expect(followed.user).toContain('"earlierInConversation"');
  await checkpoint(visitor, "widget-docs-ai-follow-up");

  // Back leaves it for the Help tab under it, the focus on what opened it; opened again, the conversation is as it was.
  await assistant.getByRole("button", { name: "Back" }).click();
  await expect(assistant).toBeHidden();
  await expect(widget.getByRole("button", { name: `Ask AI: ${question}` })).toBeFocused();
  await widget.getByRole("button", { name: "Ask AI", exact: true }).click();
  await expect(ai.getByText("Only owners and admins can send invites.")).toBeVisible();

  // A source opens the article in the panel; "Ask AI" there opens the conversation again.
  await source.first().click();
  await expect(widget.getByRole("heading", { name: "Inviting your team", level: 1 })).toBeVisible();
  await expect(assistant).toBeHidden();
  // Back once the panel has widened for the article: clicked while it grows (leftwards), the link moves out from under the click.
  await expect.poll(async () => (await visitor.locator("#tuti-widget").boundingBox())?.width).toBe(560);
  await widget.getByRole("link", { name: "All articles" }).click();
  await widget.getByRole("button", { name: "Ask AI", exact: true }).click();
  await expect(ai.getByText("Only owners and admins can send invites.")).toBeVisible();

  // Something the docs don't cover: "I don't know", and posting it from the widget's own Feedback tab.
  const unrelated = "Can I pay with crypto?";
  await assistant.getByRole("textbox", { name: "Ask a follow-up" }).fill(unrelated);
  await assistant.getByRole("button", { name: "Send" }).click();
  await expect(ai.getByText("I don't have an answer for that")).toBeVisible();
  await checkpoint(visitor, "widget-docs-ai-no-answer");
  // With Messages on, Ask the team is the first: it opens the Ask a person form in its place; Cancel brings the row back.
  const askTeam = ai.getByRole("button", { name: "Ask the team" }).last();
  await expect(askTeam).toHaveAccessibleDescription("They'll reply in Messages");
  await askTeam.click();
  const teamForm = ai.getByRole("form", { name: "Ask a person" });
  await expect(teamForm.getByRole("button", { name: "Send to the team" })).toBeVisible();
  await teamForm.getByRole("button", { name: "Cancel" }).click();
  await expect(askTeam).toBeVisible();
  await ai.getByRole("link", { name: "Post as feedback" }).click();
  await expect(widget.getByText("Posting as Sam from Acme")).toBeVisible();
  await expect(widget.getByLabel("Title")).toHaveValue(unrelated);
  await expect(assistant).toBeHidden();
  await checkpoint(visitor, "widget-docs-ai-post-as-feedback");
  await widget.getByRole("button", { name: "Post", exact: true }).click();
  await expect(widget.getByText("Feedback posted")).toBeVisible();
  await owner.goto(`${portalUrl(slug)}/feedback/feature-requests`);
  await expect(owner.getByRole("link", { name: unrelated })).toBeVisible();

  // Someone else signs in to the customer's site in the same tab: the assistant is theirs, empty.
  // The conversation is kept per person the site signs in, not per tab or browser.
  const openAssistant = async () => {
    await visitor.reload();
    await visitor.getByRole("button", { name: "Feedback" }).click();
    await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Help" }).click();
    // Opening it asks the site who's signed in, which the panel trades for a widget token.
    const signedIn = visitor.waitForResponse((response) => callsTrpc(response.request(), "widgetSession.signIn"));
    await widget.getByRole("button", { name: "Ask AI", exact: true }).click();
    await signedIn;
  };
  await visitor.route("**/token/**", (route) =>
    route.fulfill({ contentType: "text/plain", body: ssoToken(ssoSecrets.get(slug)!, { sub: "app-user-8", name: "Kim from Acme", email: `e2e-kim-${slug}@example.com` }) }),
  );
  await openAssistant();
  await expect(assistant).toBeVisible();
  await expect(ai.getByText("Only owners and admins can send invites.")).toHaveCount(0);
  await expect(ai.getByText(unrelated)).toHaveCount(0);
  // With nothing asked, there's nothing to clear.
  await expect(assistant.getByRole("button", { name: "Clear the conversation" })).toBeDisabled();
  await finishedOpening(assistant);
  await checkpoint(visitor, "widget-assistant-empty");
  await visitor.emulateMedia({ colorScheme: "dark" });
  await checkpoint(visitor, "widget-assistant-empty-dark");
  await visitor.emulateMedia({ colorScheme: "light" });
  // Sam again: theirs is still there.
  await visitor.unroute("**/token/**");
  await openAssistant();
  await expect(ai.getByText("Only owners and admins can send invites.")).toBeVisible();
  // With Feedback turned off in the widget (Customize → Widget), the assistant doesn't offer to post as feedback.
  const postAsFeedback = ai.getByRole("link", { name: "Post as feedback" });
  await expect(postAsFeedback).toHaveCount(1);
  const showFeedback = async (shown: boolean) => {
    const response = await fetch(`${APP_URL}/api/v1/widget`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ hidden: shown ? [] : ["feedback"] }),
    });
    expect(response.ok).toBe(true);
  };
  await showFeedback(false);
  await openAssistant();
  await expect(ai.getByText("Only owners and admins can send invites.")).toBeVisible();
  await expect(postAsFeedback).toHaveCount(0);
  await showFeedback(true);

  // Sam's follow-up comes back as no longer theirs (a new reader cookie) and is asked afresh, and
  // the site signs in Kim meanwhile: Kim's conversation doesn't get Sam's question.
  await visitor.context().clearCookies({ name: "tuti_reader" });
  // A question (readerDocs.ask) or the panel's sign-in (widgetSession.signIn), through /api/trpc.
  const isAction = (request: Sent) => request.method() === "POST" && (callsTrpc(request, "widgetSession.signIn") || callsTrpc(request, "readerDocs.ask"));
  let answered = 0;
  visitor.on("response", (response) => isAction(response.request()) && (answered += 1));
  let releaseFirst!: () => void;
  const firstReleased = new Promise<void>((resolve) => (releaseFirst = resolve));
  let actions = 0;
  const widgetPage = PANEL_CALLS;
  await visitor.route(widgetPage, async (route) => {
    if (isAction(route.request()) && ++actions === 1) {
      await firstReleased;
    }
    await route.continue();
  });
  // Nothing in the docs is about it: "I don't know", without asking the model.
  const guests = "Can I invite guests?";
  const firstAsked = visitor.waitForRequest(isAction);
  await assistant.getByRole("textbox", { name: "Ask a follow-up" }).fill(guests);
  await assistant.getByRole("button", { name: "Send" }).click();
  await firstAsked;
  const panel = visitor.frames().find((frame) => frame.url().includes("/widget"))!;
  type Counted = { identified: number };
  await panel.evaluate(() => {
    (window as unknown as Counted).identified = 0;
    window.addEventListener("message", (event) => {
      if ((event.data as { type?: unknown } | null)?.type === "tuti:identify") {
        (window as unknown as Counted).identified += 1;
      }
    });
  });
  await visitor.route("**/token/**", (route) =>
    route.fulfill({ contentType: "text/plain", body: ssoToken(ssoSecrets.get(slug)!, { sub: "app-user-8", name: "Kim from Acme", email: `e2e-kim-${slug}@example.com` }) }),
  );
  // The panel's "ready for a token" message (WIDGET_READY_MESSAGE).
  await panel.evaluate(() => window.parent.postMessage({ type: "tuti:ready" }, "*"));
  await panel.waitForFunction(() => (window as unknown as Counted).identified >= 1);
  releaseFirst();
  // The question, Kim's sign-in, the question asked afresh; then one of Kim's own, asked once those three have
  // answered, so by then Sam's has been and gone.
  await expect.poll(() => answered).toBeGreaterThanOrEqual(3);
  const kims = "Is there a mobile app?";
  // Kim's is empty: a first question, not a follow-up.
  await assistant.getByRole("textbox", { name: "Ask a question" }).fill(kims);
  await assistant.getByRole("button", { name: "Send" }).click();
  await expect(ai.getByText("I don't have an answer for that")).toHaveCount(1);
  await expect(ai.getByText(kims)).toBeVisible();
  await expect(ai.getByText("Only owners and admins can send invites.")).toHaveCount(0);
  await expect(ai.getByText(guests)).toHaveCount(0);

  // Asked before the site has said who's signed in, a follow-up that comes back as no longer theirs is
  // asked afresh while the sign-in lands: its answer still comes, in the conversation it moved to.
  await visitor.unroute(widgetPage);
  let releaseSignIn!: () => void;
  const signInReleased = new Promise<void>((resolve) => (releaseSignIn = resolve));
  await visitor.unroute("**/token/**");
  await visitor.route("**/token/**", async (route) => {
    await signInReleased;
    await route.fulfill({ contentType: "text/plain", body: ssoToken(ssoSecrets.get(slug)!, { sub: "app-user-7", name: "Sam from Acme", email: samEmail(slug) }) });
  });
  await visitor.reload();
  await visitor.getByRole("button", { name: "Feedback" }).click();
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Help" }).click();
  await widget.getByRole("button", { name: "Ask AI", exact: true }).click();
  const invoice = "Can I pay by invoice?";
  await assistant.getByRole("textbox", { name: "Ask a question" }).fill(invoice);
  await assistant.getByRole("button", { name: "Send" }).click();
  await expect(ai.getByText("I don't have an answer for that")).toBeVisible();
  await visitor.context().clearCookies({ name: "tuti_reader" });
  let releaseAsk!: () => void;
  const askReleased = new Promise<void>((resolve) => (releaseAsk = resolve));
  let asks = 0;
  await visitor.route(widgetPage, async (route) => {
    if (isAction(route.request()) && ++asks === 1) {
      await askReleased;
    }
    await route.continue();
  });
  const reloaded = visitor.frames().find((frame) => frame.url().includes("/widget"))!;
  await reloaded.evaluate(() => {
    (window as unknown as Counted).identified = 0;
    window.addEventListener("message", (event) => {
      if ((event.data as { type?: unknown } | null)?.type === "tuti:identify") {
        (window as unknown as Counted).identified += 1;
      }
    });
  });
  const euros = "What about in euros?";
  const held = visitor.waitForRequest(isAction);
  await assistant.getByRole("textbox", { name: "Ask a follow-up" }).fill(euros);
  await assistant.getByRole("button", { name: "Send" }).click();
  await held;
  // The panel read again for Sam (the sign-in's refresh) held until the reload below, as on a slow server: who's
  // asking doesn't wait for it.
  let releasePages!: () => void;
  const pagesReleased = new Promise<void>((resolve) => (releasePages = resolve));
  const pageRead = (url: URL) => url.pathname === "/widget" && url.searchParams.has("_rsc");
  await visitor.route(pageRead, async (route) => {
    await pagesReleased;
    await route.fallback().catch(() => {});
  });
  releaseSignIn();
  await reloaded.waitForFunction(() => (window as unknown as Counted).identified >= 1);
  releaseAsk();
  await expect(ai.getByText(euros)).toBeVisible();
  await expect(ai.getByText("I don't have an answer for that")).toHaveCount(1);
  await expect(ai.getByText("Thinking…")).toHaveCount(0);
  await expect(ai.getByText(invoice)).toHaveCount(0);
  // Sam's, nothing left as nobody's for whoever's next in this tab.
  await expect.poll(() => reloaded.evaluate((key) => window.sessionStorage.getItem(key), `tuti:docs-assistant:${slug}:anonymous`)).toBeNull();
  await visitor.unroute(pageRead);
  releasePages();

  // What an earlier reader asked in this tab before anyone was signed in isn't handed to whoever the
  // site signs in next: only what was asked on the page while it was signing them in.
  await visitor.unroute(widgetPage);
  await visitor.unroute("**/token/**");
  // Nobody signed in on the site (no token).
  await visitor.route("**/token/**", (route) => route.fulfill({ contentType: "text/plain", body: "" }));
  await visitor.reload();
  await visitor.getByRole("button", { name: "Feedback" }).click();
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Help" }).click();
  await widget.getByRole("button", { name: "Ask AI", exact: true }).click();
  const earlier = "Do you have a status page?";
  await assistant.getByRole("textbox", { name: "Ask a question" }).fill(earlier);
  await assistant.getByRole("button", { name: "Send" }).click();
  await expect(ai.getByText("I don't have an answer for that")).toHaveCount(1);
  // Then Sam, the site slow to sign them in.
  let releaseSam!: () => void;
  const samReleased = new Promise<void>((resolve) => (releaseSam = resolve));
  await visitor.unroute("**/token/**");
  await visitor.route("**/token/**", async (route) => {
    await samReleased;
    await route.fulfill({ contentType: "text/plain", body: ssoToken(ssoSecrets.get(slug)!, { sub: "app-user-7", name: "Sam from Acme", email: samEmail(slug) }) });
  });
  await visitor.reload();
  await visitor.getByRole("button", { name: "Feedback" }).click();
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Help" }).click();
  await widget.getByRole("button", { name: "Ask AI", exact: true }).click();
  await expect(ai.getByText(earlier)).toBeVisible();
  const later = "Do you have an API?";
  await assistant.getByRole("textbox", { name: "Ask a follow-up" }).fill(later);
  await assistant.getByRole("button", { name: "Send" }).click();
  await expect(ai.getByText("I don't have an answer for that")).toHaveCount(2);
  const signedInSam = visitor.waitForResponse((response) => isAction(response.request()));
  releaseSam();
  await signedInSam;
  // Once it's Sam's, nothing's left as nobody's.
  const panelNow = visitor.frames().find((frame) => frame.url().includes("/widget"))!;
  await expect.poll(() => panelNow.evaluate((key) => window.sessionStorage.getItem(key), `tuti:docs-assistant:${slug}:anonymous`)).toBeNull();
  await expect(ai.getByText(later)).toBeVisible();
  await expect(ai.getByText(earlier)).toHaveCount(0);
  // Added to Sam's own conversation in this tab, not in place of it.
  await expect(ai.getByText(euros)).toBeVisible();

  // And again on the same page: the site's next token doesn't check out, a question's asked as
  // nobody, then Sam's signed in again. That question is Sam's, and again nothing's left as nobody's.
  await visitor.unroute("**/token/**");
  await visitor.route("**/token/**", (route) => route.fulfill({ contentType: "text/plain", body: "not-a-token" }));
  const signedOut = visitor.waitForResponse((response) => isAction(response.request()));
  await panelNow.evaluate(() => window.parent.postMessage({ type: "tuti:ready" }, "*"));
  await signedOut;
  await expect(ai.getByText(later)).toHaveCount(0);
  const meanwhile = "Is there a free trial?";
  await assistant.getByRole("textbox", { name: "Ask a question" }).fill(meanwhile);
  await assistant.getByRole("button", { name: "Send" }).click();
  await expect(ai.getByText("I don't have an answer for that")).toHaveCount(1);
  await visitor.unroute("**/token/**");
  await visitor.route("**/token/**", (route) =>
    route.fulfill({ contentType: "text/plain", body: ssoToken(ssoSecrets.get(slug)!, { sub: "app-user-7", name: "Sam from Acme", email: samEmail(slug) }) }),
  );
  const samAgain = visitor.waitForResponse((response) => isAction(response.request()));
  await panelNow.evaluate(() => window.parent.postMessage({ type: "tuti:ready" }, "*"));
  await samAgain;
  await expect(ai.getByText(later)).toBeVisible();
  await expect(ai.getByText(meanwhile)).toBeVisible();
  await expect.poll(() => panelNow.evaluate((key) => window.sessionStorage.getItem(key), `tuti:docs-assistant:${slug}:anonymous`)).toBeNull();
});

type TutiSdk ={ open(options?: object): void; close(): void; on(name: string, callback: (unseen: boolean) => void): void };

test("the team sets up the launcher; a customer's site shows it, opens articles from its help links and from its own button", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const key = await createApiKey(owner, slug, "Widget launcher test");
  const api = async (path: string, body: object) => {
    const response = await fetch(`${APP_URL}/api/v1${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.ok).toBe(true);
    return (await response.json()) as { slug: string };
  };
  const article = await api("/articles", { title: "Exporting your data", body: "Download a CSV of every post from the board's menu." });
  await api(`/articles/${article.slug}/publish`, {});

  // Customize → Widget: a name, a colour, the left corner, an icon and a quick link (https only), beside a stand-in for the
  // site with the widget open above its launcher, what the team came to see (focus stays on the page).
  // The page's own scripts held back, as on a slow machine, until a panel in its HTML has said it's up (nothing here
  // listens yet): the panel still takes the settings as they're set.
  await owner.addInitScript(() =>
    addEventListener("message", (event) => {
      if (event.data?.type === "tuti:ready") {
        (window as unknown as { panelUp: boolean }).panelUp = true;
      }
    }),
  );
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const appScripts = (url: URL) => url.origin === APP_URL && url.pathname.endsWith(".js");
  await owner.route(appScripts, async (route) => {
    await released;
    await route.continue();
  });
  const settings = await owner.goto(`/app/${slug}/settings/widget`, { waitUntil: "commit" });
  if ((await settings!.text()).includes('title="Widget panel preview"')) {
    await owner.waitForFunction(() => (window as unknown as { panelUp?: boolean }).panelUp);
  }
  release();
  const previewLauncher = (name: string) => owner.getByRole("figure", { name: "Widget preview" }).getByRole("button", { name: `Launcher: ${name}` });
  await expect(previewLauncher("Feedback")).toHaveAttribute("aria-expanded", "true");
  await expect(owner.frameLocator('iframe[title="Widget panel preview"]').getByRole("link", { name: "Feedback", exact: true })).toBeVisible();
  await expect(owner.locator('iframe[title="Widget panel preview"]')).not.toBeFocused();
  await owner.unroute(appScripts);
  await checkpoint(owner, "widget-preview-open");
  // Four cards of rows, no paragraphs: what the preview can't show is behind a row's ⓘ.
  const column = owner.locator("[data-slot=portal-settings]");
  await expect(column.getByRole("heading", { level: 2 })).toHaveText(["Install", "Button", "Panel", "Tabs"]);
  await expect(column.getByText(/screen readers read its name/)).toHaveCount(0);
  await column.locator('[data-slot="setting-row"]').filter({ hasText: "Name" }).getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText("The button shows an icon: screen readers read its name, and it's the tooltip.")).toBeVisible();
  await owner.keyboard.press("Escape");
  // The script tag for the team's site, to copy.
  await expect(column.getByText("Paste before </body>.")).toBeVisible();
  await owner.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await owner.getByRole("button", { name: "Copy the widget's script tag" }).click();
  await expect(owner.getByText("Copied")).toBeVisible();
  expect(await owner.evaluate(() => navigator.clipboard.readText())).toBe(`<script src="${APP_URL}/api/widget.js" data-project="${slug}" async></script>`);
  await owner.getByLabel("Name", { exact: true }).fill("Help & ideas");
  // The colour as hex beside its swatch, kept in step: #rgb is read as #rrggbb, and what isn't a colour says so.
  const hex = owner.getByLabel("Colour", { exact: true });
  await hex.fill("#abc");
  await expect(owner.getByLabel("Colour picker")).toHaveValue("#aabbcc");
  await hex.blur();
  await expect(hex).toHaveValue("#aabbcc");
  await hex.fill("purple");
  await hex.blur();
  await expect(owner.getByText("Type a hex colour, such as #2563eb.")).toBeVisible();
  await expect(hex).toHaveAttribute("aria-invalid", "true");
  await checkpoint(owner, "widget-colour-not-hex");
  // Neither saves (the swatch's last colour would): the browser sends focus back to the field instead. Empty too.
  for (const typed of ["purple", ""]) {
    await hex.fill(typed);
    await owner.getByRole("button", { name: "Save changes" }).click();
    await expect(hex).toBeFocused();
    expect(await hex.evaluate((field) => field.matches(":invalid"))).toBe(true);
  }
  // Back to the default: its button goes, and focus is on the hex it set.
  await owner.getByRole("button", { name: "Use the default green" }).click();
  await expect(hex).toHaveValue("#12804a");
  await expect(hex).toBeFocused();
  await owner.getByLabel("Colour picker").fill("#5b21b6");
  await expect(hex).toHaveValue("#5b21b6");
  await expect(owner.getByText("Type a hex colour, such as #2563eb.")).toHaveCount(0);
  // The corner and the icon are each one control of options side by side, the icons named for screen readers.
  const position = owner.getByRole("radiogroup", { name: "Position" });
  await expect(position.getByRole("radio", { name: "Right" })).toBeChecked();
  await position.getByRole("radio", { name: "Left" }).locator("..").click();
  // The preview's launcher moves to that side.
  const side = async () => {
    const figure = (await owner.getByRole("figure", { name: "Widget preview" }).boundingBox())!;
    const button = (await previewLauncher("Help & ideas").boundingBox())!;
    return button.x + button.width / 2 < figure.x + figure.width / 2 ? "left" : "right";
  };
  await expect.poll(side).toBe("left");
  const icons = owner.getByRole("radiogroup", { name: "Icon" });
  await expect(icons.getByRole("radio")).toHaveCount(5);
  await icons.getByRole("radio", { name: "Megaphone" }).locator("..").click();
  // Quick links: how many of the five there are beside "Add"; a new one takes focus.
  const links = owner.getByRole("group", { name: "Quick links" });
  const addLink = links.getByRole("button", { name: "Add link" });
  await expect(links.getByText("0/5")).toBeVisible();
  await addLink.click();
  await expect(owner.getByLabel("Link 1 label")).toBeFocused();
  // At five "Add" is off, still focusable; a removed link's focus goes to it.
  for (let n = 2; n <= 5; n++) {
    await addLink.click();
    await expect(owner.getByLabel(`Link ${n} label`)).toBeFocused();
  }
  await expect(links.getByText("5/5")).toBeVisible();
  await expect(addLink).toBeDisabled();
  for (const n of [5, 4, 3, 2]) {
    await links.getByRole("button", { name: `Remove link ${n}` }).click();
    await expect(addLink).toBeFocused();
  }
  await expect(links.getByText("1/5")).toBeVisible();
  await expect(addLink).toBeEnabled();
  await owner.getByLabel("Link 1 label").fill("Status");
  await owner.getByLabel("Link 1 URL").fill("http://status.example.com");
  await addLink.click();
  await owner.getByLabel("Link 2 label").fill("Averyverylongquicklinklabelwithnospaces1");
  await owner.getByLabel("Link 2 URL").fill("https://example.com/long");
  // The launcher in the preview changes as it's set: a round button with the megaphone.
  await expect(previewLauncher("Help & ideas").locator("path")).toHaveCount(3);
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("Links need a full https:// address")).toBeVisible();
  const previewLinks = owner.frameLocator('iframe[title="Widget panel preview"]').getByRole("navigation", { name: "Quick links" });
  await expect(previewLinks.getByRole("link")).toHaveText(["Averyverylongquicklinklabelwithnospaces1"]);
  await owner.getByLabel("Link 1 URL").fill("https://status.example.com");
  // The open panel shows the quick links as they're set, before they're saved (https ones, as saving takes).
  await expect(previewLinks.getByRole("link")).toHaveText(["Status", "Averyverylongquicklinklabelwithnospaces1"]);
  // So do Home's greeting and heading, and the parts it shows: Feedback off, its card and tab go.
  const previewPanel = owner.frameLocator('iframe[title="Widget panel preview"]');
  await owner.getByLabel("Greeting").fill("Welcome to Acme");
  await owner.getByLabel("Heading").fill("Questions about Acme?");
  await owner.getByRole("switch", { name: "Feedback", exact: true }).click();
  await expect(previewPanel.getByText("Welcome to Acme")).toBeVisible();
  await expect(previewPanel.getByText("Questions about Acme?")).toBeVisible();
  await expect(previewPanel.getByRole("navigation", { name: "Widget" }).getByRole("link")).toHaveText(["Home", "Updates", "Help"]);
  await expect(previewPanel.getByRole("link", { name: /Share feedback/ })).toHaveCount(0);
  // Updates off: its tab goes too (back on for the rest).
  await owner.getByRole("switch", { name: "Updates", exact: true }).click();
  await expect(previewPanel.getByRole("navigation", { name: "Widget" }).getByRole("link")).toHaveText(["Home", "Help"]);
  await owner.getByRole("switch", { name: "Updates", exact: true }).click();
  await expect(previewPanel.getByRole("navigation", { name: "Widget" }).getByRole("link")).toHaveText(["Home", "Updates", "Help"]);
  await owner.getByLabel("Heading").scrollIntoViewIfNeeded();
  await checkpoint(owner, "widget-home-settings", { fullPage: false });
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("Widget saved")).toBeVisible();
  await expect(owner.frameLocator('iframe[title="Widget panel preview"]').getByRole("link", { name: "Status" })).toBeVisible();
  // Saved, the launcher in the preview is the new one.
  await expect(previewLauncher("Help & ideas").locator("path")).toHaveCount(3);
  await checkpoint(owner, "widget-settings");
  // The launcher names the panel it opens.
  const panelId = await owner.locator('iframe[title="Widget panel preview"]').getAttribute("id");
  await expect(previewLauncher("Help & ideas")).toHaveAttribute("aria-controls", panelId!);
  // Clicked again, it closes (the panel goes, so nothing runs in it unseen).
  await previewLauncher("Help & ideas").click();
  await expect(owner.locator('iframe[title="Widget panel preview"]')).toHaveCount(0);
  // The panel's own Close closes it too.
  await previewLauncher("Help & ideas").click();
  await owner.frameLocator('iframe[title="Widget panel preview"]').getByRole("button", { name: "Close" }).click();
  await expect(owner.locator('iframe[title="Widget panel preview"]')).toHaveCount(0);
  await expect(previewLauncher("Help & ideas")).toHaveAttribute("aria-expanded", "false");
  await expect(previewLauncher("Help & ideas")).toBeFocused();
  // Opened from the keyboard, focus goes into the panel.
  await owner.keyboard.press("Enter");
  await expect(owner.locator('iframe[title="Widget panel preview"]')).toBeFocused();
  // And Escape there closes it, back on the launcher (once its page has come: before then there's nothing in it to see).
  await expect(previewPanel.getByRole("button", { name: "Close" })).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(owner.locator('iframe[title="Widget panel preview"]')).toHaveCount(0);
  await expect(previewLauncher("Help & ideas")).toHaveAttribute("aria-expanded", "false");
  await expect(previewLauncher("Help & ideas")).toBeFocused();
  await owner.reload();
  await expect(owner.getByLabel("Name", { exact: true })).toHaveValue("Help & ideas");
  await expect(owner.getByRole("radio", { name: "Megaphone" })).toBeChecked();
  await expect(owner.getByLabel("Link 1 URL")).toHaveValue("https://status.example.com");

  // On the customer's site: the team's launcher, a round button with their icon, named for screen readers and its tooltip; and the quick link at the top of the panel.
  const visitor = await (await browser.newContext()).newPage();
  const site = sitePage("customer.localhost", slug);
  await visitor.goto(site);
  const launcher = visitor.getByRole("button", { name: "Help & ideas" });
  await expect(launcher).toHaveCSS("background-color", "rgb(91, 33, 182)");
  await expect(launcher).toHaveCSS("left", "20px");
  await expect(launcher).toHaveCSS("width", "56px");
  await expect(launcher).toHaveAttribute("title", "Help & ideas");
  await expect(launcher.locator("path").first()).toHaveAttribute("d", /^M11 6a13 13/);
  await checkpoint(visitor, "widget-custom-launcher");
  await launcher.click();
  // The panel is named after its button, and opens at the team's Home: their words, without Feedback.
  const widget = visitor.frameLocator('iframe[title="Help & ideas"]');
  await expect(widget.getByText("Questions about Acme?")).toBeVisible();
  await expect(widget.getByRole("navigation", { name: "Widget" }).getByRole("link")).toHaveText(["Home", "Updates", "Help"]);
  const status = widget.getByRole("navigation", { name: "Quick links" }).getByRole("link", { name: "Status" });
  await expect(status).toHaveAttribute("href", "https://status.example.com");
  await expect(status).toHaveAttribute("target", "_blank");
  await checkpoint(visitor, "widget-quick-links");
  // On a phone the panel is the whole screen, over the launcher (its own close button at the top).
  await visitor.setViewportSize({ width: 360, height: 720 });
  await expect.poll(() => visitor.locator("#tuti-widget").boundingBox()).toEqual({ x: 0, y: 0, width: 360, height: 720 });
  // There a long label wraps, its icon inside the panel (once the panel's page has laid out at its new width).
  const icon = widget.getByRole("link", { name: /Averyverylong/ }).locator("svg").last();
  await expect.poll(async () => { const box = (await icon.boundingBox())!; return box.x + box.width; }).toBeLessThanOrEqual(360);
  const button = (await launcher.boundingBox())!;
  expect(await visitor.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest("#tuti-widget") !== null, [button.x + button.width / 2, button.y + button.height / 2])).toBe(true);
  // Its page is up with its own Close: the loader's stand-in (for a page that never comes) is gone.
  await expect(visitor.locator('#tuti-widget > button[aria-label="Close"]')).toBeHidden();
  await checkpoint(visitor, "widget-phone", { fullPage: false });
  // Wide again: floating above the launcher, on its side.
  await visitor.setViewportSize({ width: 1280, height: 720 });
  await expect(visitor.locator("#tuti-widget")).toHaveCSS("left", "20px");
  await expect(visitor.locator("#tuti-widget")).toHaveCSS("width", "400px");
  await closeWithEscape(visitor, visitor.locator("#tuti-widget"));

  // A contextual help link the page adds later opens its article in the panel, not a new page.
  await visitor.evaluate((article) => {
    const link = document.createElement("a");
    link.href = "/elsewhere";
    link.textContent = "How do exports work?";
    link.dataset.tutiArticle = article;
    document.body.append(link);
  }, article.slug);
  await visitor.getByRole("link", { name: "How do exports work?" }).click();
  await expect(widget.getByRole("heading", { name: "Exporting your data", level: 1 })).toBeVisible();
  expect(visitor.url()).toBe(site);
  await checkpoint(visitor, "widget-contextual-help");

  // With data-hide-launcher, the page's own button opens the panel (at What's new) and closes it.
  await visitor.goto(`${site}?hide-launcher`);
  await visitor.waitForFunction(() => "Tuti" in window);
  // The status is known once the settings are read, which is when the launcher would appear.
  const unseen = await visitor.evaluate(
    () => new Promise((resolve) => (window as unknown as { Tuti: TutiSdk }).Tuti.on("unseen", resolve)),
  );
  expect(unseen).toBe(false);
  await expect(visitor.getByRole("button", { name: "Help & ideas" })).toHaveCount(0);
  await visitor.evaluate(() => {
    const button = document.createElement("button");
    button.textContent = "Our feedback button";
    button.onclick = () => (window as unknown as { Tuti: TutiSdk }).Tuti.open({ tab: "whats-new" });
    document.body.append(button);
  });
  await visitor.getByRole("button", { name: "Our feedback button" }).click();
  // `whats-new` is the Updates tab, lit; with no updates yet, it says so.
  await expect(widget.getByText("No updates yet")).toBeVisible();
  await expect(widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Updates" })).toHaveAttribute("aria-current", "page");
  await checkpoint(visitor, "widget-own-button");
  await visitor.evaluate(() => (window as unknown as { Tuti: TutiSdk }).Tuti.close());
  await expect(visitor.locator("#tuti-widget")).toBeHidden();
  await expect(visitor.getByRole("button", { name: "Our feedback button" })).toBeFocused();

  // The team's own icon: uploaded and saved, then removed, which picks the chat bubble again; later saves still work.
  await owner.getByRole("radio", { name: "Your own" }).locator("..").click();
  // The image is best square and see-through: said behind the row's ⓘ.
  await owner.locator('[data-slot="setting-row"]').filter({ hasText: "Your icon" }).getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText("A square image with a transparent background works best. It shows at 28 pixels.")).toBeVisible();
  await owner.keyboard.press("Escape");
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await owner.getByLabel("Your icon", { exact: true }).setInputFiles({ name: "icon.png", mimeType: "image/png", buffer: pixel });
  await expect(owner.getByRole("img", { name: "Your icon preview" })).toBeVisible();
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("Widget saved")).toBeVisible();
  // From the keyboard: the row hides as it goes, so focus moves to the chat bubble's choice.
  await owner.getByRole("button", { name: "Remove your icon" }).focus();
  await owner.keyboard.press("Enter");
  await expect(owner.getByRole("radio", { name: "Chat" })).toBeChecked();
  await expect(owner.getByRole("radio", { name: "Chat" })).toBeFocused();
  // Each save's answer before the next change (one made meanwhile would count as saved).
  const saved = () => trpcRequest(owner, "widget.update").then((request) => request.response());
  let answered = saved();
  await owner.getByRole("button", { name: "Save changes" }).click();
  await answered;
  await expect(owner.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await owner.getByLabel("Colour", { exact: true }).fill("#0f766e");
  answered = saved();
  await owner.getByRole("button", { name: "Save changes" }).click();
  await answered;
  await owner.reload();
  await expect(owner.getByRole("radio", { name: "Chat" })).toBeChecked();
  await expect(owner.getByLabel("Colour", { exact: true })).toHaveValue("#0f766e");
});

test("a customer's site shows the widget inline in its page, and as a sidebar", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const site = sitePage("customer.localhost", slug);
  const visitor = await (await browser.newContext()).newPage();

  // Inline: two mounts, each with its own panel at its tab, no launcher and nothing to close.
  await visitor.goto(`${site}?display=inline&inline=&inline=whats-new`);
  const frames = visitor.locator("[data-tuti-inline] iframe");
  await expect(frames).toHaveCount(2);
  const home = frames.nth(0).contentFrame();
  const whatsNew = frames.nth(1).contentFrame();
  await expect(home.getByText("How can we help?")).toBeVisible();
  await expect(whatsNew.getByText("No updates yet")).toBeVisible();
  await visitor.waitForFunction(() => "Tuti" in window);
  await expect(visitor.getByRole("button", { name: "Feedback" })).toHaveCount(0);
  expect((await frames.nth(0).boundingBox())!.height).toBeGreaterThanOrEqual(500);
  await checkpoint(visitor, "widget-inline");
  for (const frame of [home, whatsNew]) {
    await expect(frame.getByRole("navigation", { name: "Widget" }).getByRole("link")).toHaveText(["Home", "Feedback", "Updates"]);
    await expect(frame.getByRole("button", { name: "Close" })).toHaveCount(0);
  }
  // Still none after going to Home from Updates inside the panel.
  await whatsNew.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Home" }).click();
  await expect(whatsNew.getByText("How can we help?")).toBeVisible();
  await expect(whatsNew.getByRole("button", { name: "Close" })).toHaveCount(0);

  // Sidebar: the launcher opens a full-height drawer; Escape closes it, back to the button.
  await visitor.goto(`${site}?display=sidebar`);
  const launcher = visitor.getByRole("button", { name: "Feedback" });
  await launcher.click();
  const drawer = visitor.locator("#tuti-widget");
  const sidebar = drawer.locator("iframe").contentFrame();
  await expect(sidebar.getByText("How can we help?")).toBeVisible();
  const viewport = visitor.viewportSize()!;
  // Once it has slid in.
  await expect.poll(() => drawer.boundingBox()).toEqual({ x: viewport.width - 400, y: 0, width: 400, height: viewport.height });
  await checkpoint(visitor, "widget-sidebar");
  await closeWithEscape(visitor, drawer);
  await expect(launcher).toBeFocused();

  // On a narrow screen, over a backdrop that closes it; the close button does too.
  await visitor.setViewportSize({ width: 600, height: 800 });
  await launcher.click();
  await expect(sidebar.getByText("How can we help?")).toBeVisible();
  await checkpoint(visitor, "widget-sidebar-narrow", { fullPage: false });
  await visitor.mouse.click(100, 400);
  await expect(drawer).toBeHidden();
  await expect(launcher).toBeFocused();
  await launcher.click();
  // Once it has slid in: a click inside the frame while it moves lands where the button was.
  await expect.poll(() => drawer.boundingBox()).toEqual({ x: 600 - 400, y: 0, width: 400, height: 800 });
  await sidebar.getByRole("button", { name: "Close" }).click();
  await expect(drawer).toBeHidden();

  // A site with one look picks it (data-theme), whatever the visitor's device says (light here): inline
  // panels, still with nothing to close, and the floating one, on every page they go to.
  await visitor.setViewportSize(viewport);
  await visitor.goto(`${site}?inline=&theme=dark`);
  const themed = visitor.locator("[data-tuti-inline] iframe").contentFrame();
  await expect(themed.getByText("How can we help?")).toBeVisible();
  const html = themed.locator("html");
  await expect(html).toHaveClass(/\bdark\b/);
  await expect(themed.getByRole("button", { name: "Close" })).toHaveCount(0);
  await themed.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await expect(themed.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" })).toHaveAttribute("aria-current", "page");
  await expect(html).toHaveClass(/\bdark\b/);
  // A page it loads as a whole new one (a reload, a form) too, from its first paint: its class as its content
  // is parsed, long before React runs (at the end of the page).
  await visitor.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (document.querySelector("[data-widget-scroll]")) {
        document.documentElement.setAttribute("data-first-class", document.documentElement.className);
        observer.disconnect();
      }
    }).observe(document, { childList: true, subtree: true });
  });
  const inlineFrame = visitor.frames().find((frame) => frame.name() === "tuti-inline:dark")!;
  await inlineFrame.evaluate(() => location.reload());
  // On the page, not read with evaluate: one that runs while the old page goes throws (the panel's page navigates
  // in place as well), and a poll doesn't retry a throw. Only a page loaded after the script was added has it.
  await expect(html).toHaveAttribute("data-first-class", /\bdark\b/);
  await expect(html).toHaveClass(/\bdark\b/);
  await checkpoint(visitor, "widget-inline-dark");
  await visitor.getByRole("button", { name: "Feedback" }).click();
  const floating = visitor.locator("#tuti-widget iframe").contentFrame();
  await expect(floating.getByText("How can we help?")).toBeVisible();
  await expect(floating.locator("html")).toHaveClass(/\bdark\b/);
  await checkpoint(visitor, "widget-dark");

  // The site switches its own look without a reload (Tuti.setTheme): both panels follow at once, and keep it on the pages after.
  const setTheme = (theme: string) => visitor.evaluate((theme) => (window as unknown as { Tuti: { setTheme(theme: string): void } }).Tuti.setTheme(theme), theme);
  await setTheme("light");
  await expect(floating.locator("html")).not.toHaveClass(/\bdark\b/);
  await expect(html).not.toHaveClass(/\bdark\b/);
  const floatingFeedback = floating.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" });
  await floatingFeedback.click();
  await expect(floatingFeedback).toHaveAttribute("aria-current", "page");
  await expect(floating.locator("html")).not.toHaveClass(/\bdark\b/);
  await checkpoint(visitor, "widget-set-theme-light");
  // A whole new page in it (the panel renames its own frame: the page's renaming the iframe doesn't reach it in Chromium).
  await visitor.evaluate(() => (window as unknown as { Tuti: { open(options: object): void } }).Tuti.open({ tab: "whats-new" }));
  await expect(floating.getByText("No updates yet")).toBeVisible();
  await expect(floating.locator("html")).not.toHaveClass(/\bdark\b/);
  // Changed as the panel opens, before its page listens: it asks once it does.
  await visitor.goto(`${site}?theme=dark`);
  await visitor.waitForFunction(() => "Tuti" in window);
  await visitor.evaluate(() => {
    const tuti = (window as unknown as { Tuti: { open(): void; setTheme(theme: string): void } }).Tuti;
    tuti.open();
    tuti.setTheme("light");
  });
  await expect(floating.getByText("How can we help?")).toBeVisible();
  await expect(floating.locator("html")).not.toHaveClass(/\bdark\b/);

  // Where the site picks none, the project's colour scheme (Customize → Branding) wins over the visitor's device (light).
  const api = await apiFor(owner, slug);
  await api("/branding", { colorScheme: "dark" }, "PATCH");
  await visitor.goto(`${site}?inline=`);
  await expect(themed.getByText("How can we help?")).toBeVisible();
  await expect(html).toHaveClass(/\bdark\b/);
  // From its first paint, before React runs (data-first-class, from the init script above).
  await expect(html).toHaveAttribute("data-first-class", /\bdark\b/);
  await visitor.getByRole("button", { name: "Feedback" }).click();
  await expect(floating.getByText("How can we help?")).toBeVisible();
  await expect(floating.locator("html")).toHaveClass(/\bdark\b/);
  // The site's pick wins over it; auto is the project's again.
  await setTheme("light");
  await expect(floating.locator("html")).not.toHaveClass(/\bdark\b/);
  await setTheme("auto");
  await expect(floating.locator("html")).toHaveClass(/\bdark\b/);
  await expect(html).toHaveClass(/\bdark\b/);
  await checkpoint(visitor, "widget-project-dark");
});

test("with the support inbox on, someone the page signs in messages the team from the widget and sees the reply", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  ssoSecrets.set(slug, await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText());

  // No Messages until the team turns the inbox on.
  const before = await (await browser.newContext()).newPage();
  await before.goto(sitePage("customer.localhost", slug));
  await before.getByRole("button", { name: "Feedback" }).click();
  await before.frameLocator('iframe[title="Feedback"]').getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await before.frameLocator('iframe[title="Feedback"]').getByRole("button", { name: "Share an idea" }).click();
  await expect(before.frameLocator('iframe[title="Feedback"]').getByText("Posting as Sam from Acme")).toBeVisible();
  await before.frameLocator('iframe[title="Feedback"]').getByRole("link", { name: "Back" }).click();
  await expect(before.frameLocator('iframe[title="Feedback"]').getByRole("link", { name: "Messages" })).toHaveCount(0);

  // The Inbox says so, with the way to turn it on: Settings → Widget's Messages, chat's one switch (ST14).
  const off = owner.getByRole("note").filter({ hasText: "Messages in the widget is off" });
  await owner.goto(`/app/${slug}/inbox`);
  await expect(off).toBeVisible();
  await checkpoint(owner, "inbox-messages-off");
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(off).toBeInViewport();
  await checkpoint(owner, "inbox-messages-off-phone");
  await owner.setViewportSize({ width: 1440, height: 900 });
  await off.getByRole("link", { name: "Turn it on" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/widget#tabs`);
  const tabs = owner.locator("#tabs");
  await expect(tabs.getByRole("switch", { name: "Messages", exact: true })).not.toBeChecked();
  await expect(tabs.getByRole("switch", { name: "Messages", exact: true })).toHaveAccessibleDescription("People write to your team.");
  await checkpoint(owner, "widget-messages-off");
  await tabs.getByRole("switch", { name: "Messages", exact: true }).click();
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("Widget saved")).toBeVisible();
  await checkpoint(owner, "widget-messages-on");
  await owner.setViewportSize({ width: 390, height: 844 });
  await tabs.scrollIntoViewIfNeeded();
  await checkpoint(owner, "widget-messages-on-phone");
  await owner.setViewportSize({ width: 1440, height: 900 });
  // Saved as chat's switch: the Inbox's note is gone.
  await owner.goto(`/app/${slug}/inbox`);
  await expect(off).toHaveCount(0);

  // Sam writes to the team (in a new browser: the script reads whether the inbox is on once a minute at most).
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(sitePage("customer.localhost", slug));
  await visitor.getByRole("button", { name: "Feedback" }).click();
  const widget = visitor.frameLocator('iframe[title="Feedback"]');
  // Home's way in (no reply time yet, so nothing under it), then the tab.
  await expect(widget.getByRole("link", { name: /Send us a message/ })).not.toContainText(/repl/i);
  // Their list fails to load at first; Try again from the keyboard brings an empty one, the focus on its New message.
  // Reads fail, then wait while Try again is pressed (a live update's too), then go through.
  let passList!: () => void;
  let listReads: "fail" | Promise<void> = "fail";
  await visitor.route(
    (url) => url.pathname === "/api/trpc/widgetMessages.list",
    async (route) => {
      if (listReads === "fail") {
        await route.abort();
        return;
      }
      await listReads;
      await route.fallback();
    },
  );
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Messages" }).click();
  const retryList = widget.getByRole("button", { name: /^Try(ing)? again/ });
  await retryList.focus();
  listReads = new Promise((resolve) => (passList = resolve));
  await visitor.keyboard.press("Enter");
  await expect(retryList).toHaveText("Trying again…");
  passList();
  const newMessage = widget.getByRole("button", { name: "New message" });
  await expect(newMessage).toBeFocused();
  // None yet: "No messages yet" and the floating New message, not a form; signed in, no line to sign in; no list. The tab's
  // header on the panel's surface (the project's name and Close), not the team's colour.
  await expect(widget.getByText("No messages yet")).toBeVisible();
  await expect(widget.getByRole("textbox", { name: "Message" })).toHaveCount(0);
  await expect(widget.getByText("to see your past conversations")).toHaveCount(0);
  await expect(newMessage).toHaveCount(1);
  await expect(widget.getByRole("list", { name: "Conversations" })).toHaveCount(0);
  const tabHeader = widget.locator("main > header");
  await expect(tabHeader).toContainText("Acme");
  await expect(tabHeader).toHaveCSS("background-image", "none");
  await checkpoint(visitor, "widget-messages-empty");
  await visitor.emulateMedia({ colorScheme: "dark" });
  await checkpoint(visitor, "widget-messages-empty-dark");
  await visitor.emulateMedia({ colorScheme: "light" });
  // A new message is its own screen, as from Home: no tabs, Back to Messages.
  await newMessage.click();
  await expect(widget.getByRole("navigation", { name: "Widget" })).toHaveCount(0);
  await expect(widget.getByRole("textbox", { name: "Message" })).toBeFocused();
  // Back: the list again, the focus on its New message.
  await widget.getByRole("link", { name: "Messages" }).click();
  await expect(newMessage).toBeFocused();
  await expect(widget.getByRole("textbox", { name: "Message" })).toHaveCount(0);
  // Sam writes from Home's card: once it's sent, the conversation opens in Messages.
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Home" }).click();
  await widget.getByRole("link", { name: /^Send us a message/ }).click();
  await widget.getByRole("textbox", { name: "Message" }).fill("How do I export my data? (I tried https://example.com/help/export.)");
  // With a screenshot: it uploads as it's attached, and goes with the message.
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await widget.locator('input[type="file"]').setInputFiles({ name: "screenshot.png", mimeType: "image/png", buffer: pixel });
  await expect(widget.getByRole("list", { name: "Files to send" })).toContainText(/screenshot\.png\s*1 KB/);
  await widget.getByRole("button", { name: "Send" }).click();
  await expect(widget.getByRole("list", { name: "Messages" }).getByRole("listitem")).toHaveCount(1);
  // The conversation fills the panel, as a post or an article: Back to the list, "Messages" and Close in place of the tab's
  // header, and no tabs.
  const panelTabs = widget.getByRole("navigation", { name: "Widget" });
  const toList = widget.getByRole("link", { name: "Messages" });
  await expect(toList).toBeVisible();
  await expect(panelTabs).toHaveCount(0);
  await expect(tabHeader).toHaveCount(0);
  await expect(widget.getByRole("list", { name: "Messages" })).toContainText("You");
  await expect(widget.getByRole("img", { name: "screenshot.png" })).toBeVisible();
  // Its title was made from the message (shown in full below it): two lines at most.
  const title = widget.getByRole("heading", { level: 2, name: "How do I export my data? (I tried https://example.com/help/export.)" });
  expect(await title.evaluate((h) => [getComputedStyle(h).webkitLineClamp, h.clientHeight <= parseFloat(getComputedStyle(h).lineHeight) * 2.5])).toEqual(["2", true]);
  // Where the reply comes: here, and by email (turning Messages on gave the project its support address). No reply time yet.
  const replyWhere = widget.getByText(/^We'll reply here/);
  await expect(replyWhere).toHaveText("We'll reply here, or by email if you've left");
  // Said to screen readers as it appears: a polite live region.
  await expect(replyWhere).toHaveRole("status");
  // The reply box at the bottom of the panel, though there's one short message.
  const replyBox = (await widget.getByRole("textbox", { name: "Reply" }).boundingBox())!;
  const scroller = (await widget.locator("[data-widget-scroll]").boundingBox())!;
  expect(scroller.y + scroller.height - (replyBox.y + replyBox.height)).toBeLessThan(80);
  await checkpoint(visitor, "widget-message-sent");
  await visitor.emulateMedia({ colorScheme: "dark" });
  await checkpoint(visitor, "widget-message-sent-dark");
  await visitor.emulateMedia({ colorScheme: "light" });
  await visitor.setViewportSize({ width: 390, height: 844 });
  await checkpoint(visitor, "widget-message-sent-phone");
  await visitor.setViewportSize({ width: 1280, height: 720 });
  await owner.goto(`/app/${slug}/inbox`);
  await expect(off).toHaveCount(0);
  // A row opens by its link (who it's with), found by its subject.
  await owner.getByRole("main").getByRole("listitem").filter({ hasText: "How do I export my data?" }).getByRole("link").click();
  await expect(owner.getByRole("img", { name: "screenshot.png" })).toBeVisible();
  const meta = owner.locator(".inbox-conversation-meta");
  await expect(meta).toContainText("Sam from Acme");
  await expect(meta).toContainText("via widget");
  // A widget conversation's composer has no email line: they're emailed only if they haven't seen the reply there.
  await expect(owner.getByText(/emailed to Sam/i)).toHaveCount(0);
  await openPersonDetails(owner);
  await expect(owner.getByRole("complementary", { name: "About them" })).toContainText(samEmail(slug));
  // The address in it is a link, opening in a new tab, without the brackets and full stop around it: what customers write isn't vouched for.
  const theirs = owner.getByRole("list", { name: "Messages" }).getByRole("link", { name: "https://example.com/help/export" });
  await expect(theirs).toHaveAttribute("href", "https://example.com/help/export");
  await expect(theirs).toHaveAttribute("target", "_blank");
  await expect(theirs).toHaveAttribute("rel", "noopener noreferrer nofollow ugc");
  await checkpoint(owner, "inbox-message-link");
  // Sam has the widget open: they're online.
  await expect(owner.getByText("Online", { exact: true })).toBeVisible();
  await owner.getByRole("textbox", { name: "Reply" }).fill("Settings → Export, then Download: https://example.com/docs/export");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(owner.getByRole("list", { name: "Messages" }).getByRole("listitem")).toHaveCount(2);

  // The reply shows in the open widget as it's sent (live: well before its 10-second fallback check).
  const messages = widget.getByRole("list", { name: "Messages" }).getByRole("listitem");
  await expect(messages).toHaveCount(2, { timeout: 4_000 });
  await expect(messages.last()).toContainText("Olive Owner");
  await expect(messages.last()).toContainText("Settings → Export, then Download: https://example.com/docs/export");
  // Answered: no need to say where the reply comes.
  await expect(replyWhere).toHaveCount(0);
  // Its link opens in a new tab.
  const ours = messages.last().getByRole("link", { name: "https://example.com/docs/export" });
  await expect(ours).toHaveAttribute("href", "https://example.com/docs/export");
  await expect(ours).toHaveAttribute("target", "_blank");
  await expect(ours).toHaveAttribute("rel", "noopener noreferrer");
  await checkpoint(visitor, "widget-messages");

  // And Sam's answer shows on the team's open page without reloading it.
  await widget.getByRole("textbox", { name: "Reply" }).fill("Perfect, found it.");
  await widget.getByRole("button", { name: "Send" }).click();
  await expect(owner.getByRole("list", { name: "Messages" }).getByRole("listitem")).toHaveCount(3, { timeout: 4_000 });
  // Their reply needs the team again, reflected in the header's status pill.
  await expect(meta.locator(".inbox-conversation-state")).toHaveText("Needs reply");

  // Another reply while the panel's closed: the launcher's dot, until it's seen.
  await closeWithEscape(visitor, visitor.locator("#tuti-widget"));
  await owner.getByRole("textbox", { name: "Reply" }).fill("Did that work?");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(owner.getByRole("list", { name: "Messages" }).getByRole("listitem")).toHaveCount(4);
  // And another conversation of Sam's, which the team closed.
  const api = await apiFor(owner, slug);
  await api("/conversations", { user: { id: "app-user-7", name: "Sam from Acme", email: samEmail(slug) }, subject: "Billing question: can we move the whole team to yearly invoices from next month?", body: "Can I pay yearly?" });
  await api("/conversations/2", { status: "closed" }, "PATCH");
  // Screen readers announce a change in a live region already on the page, not one that arrives with its
  // text: every page in the panel notes each status region's text as it's added.
  await visitor.context().addInitScript(() => {
    const added: string[] = [];
    (window as unknown as { statusesAdded: string[] }).statusesAdded = added;
    new MutationObserver((records) => {
      for (const node of records.flatMap((record) => [...record.addedNodes])) {
        if (node instanceof Element) {
          for (const status of [node, ...node.querySelectorAll("*")].filter((el) => el.getAttribute("role") === "status")) {
            added.push(status.textContent ?? "");
          }
        }
      }
    }).observe(document, { childList: true, subtree: true });
  });
  // Messages loads under a skeleton shaped like its list (its answers held here, from before the page
  // loads: the panel may read it as soon as it opens). Screen readers are told.
  // Held reads go on as `release` says; reads after it as `reads` says.
  let reads: "hold" | "fail" | "pass" = "hold";
  let release!: (then: "fail" | "pass") => void;
  let released = new Promise<"fail" | "pass">((resolve) => (release = resolve));
  // Whether the list's read has started (so the list, not the wait for the page's answer, is what's loading).
  let listRead = false;
  // The widget tokens the reads carried (`Authorization: Widget <token>`), and when the latest came (its token signed by
  // then: tokens are signed to the second). The latest, not the first: a read from before the reload, or the sign-in
  // Messages asks for as it opens, can carry an earlier second's token than the one the list reads with now.
  const listTokens = new Set<string>();
  let lastTokenAt = 0;
  // Reading the list (and saying they're here), through /api/trpc: only those (a held sign-in would hold up the tab's
  // navigation behind it too).
  await visitor.route(
    (url) => /^\/api\/trpc\/widgetMessages\.(list|here)$/.test(url.pathname),
    async (route) => {
      listRead = true;
      const token = /^Widget (\S+)$/.exec(route.request().headers()["authorization"] ?? "")?.[1];
      if (token) {
        lastTokenAt = Date.now();
        listTokens.add(token);
      }
      const then = reads === "hold" ? await released : reads;
      if (then === "fail") {
        await route.abort();
        return;
      }
      await route.fallback();
    },
  );
  await visitor.reload();
  await expect(visitor.getByRole("button", { name: "Feedback, new updates" })).toBeVisible();
  await visitor.getByRole("button", { name: "Feedback, new updates" }).click();
  await widget.getByRole("link", { name: "Messages" }).click();
  const skeleton = widget.locator("[data-loading-skeleton]");
  await expect(skeleton).toBeVisible();
  await expect(widget.getByRole("status").filter({ hasText: "Loading conversations…" })).toBeAttached();
  const panel = (await (await visitor.locator('iframe[title="Feedback"]').elementHandle())!.contentFrame())!;
  const added = await panel.evaluate(() => (window as unknown as { statusesAdded: string[] }).statusesAdded);
  expect(added).toContain("");
  expect(added).not.toContain("Loading conversations…");
  await expect(widget.getByText("Loading…")).toHaveCount(0);
  await checkpoint(visitor, "widget-messages-loading");
  // What's on screen stays as the page signs the same person in again: marked now, still marked then.
  await expect.poll(() => listRead).toBe(true);
  await skeleton.evaluate((element) => element.setAttribute("data-kept", ""));
  // The page signs the same person in again, as it does whenever a view asks it for their token (Messages did as it
  // opened): a new widget token, their list read with it. Still them: the list stays. A token is signed to the second,
  // so the clock past the latest one's second first: then the new token is certainly another.
  const tokensBefore = listTokens.size;
  await expect.poll(() => Math.floor(Date.now() / 1000)).toBeGreaterThan(Math.floor(lastTokenAt / 1000));
  // The trade itself: widgetSession.signIn, with the page's token.
  const traded = visitor.waitForResponse((response) => callsTrpc(response.request(), "widgetSession.signIn"));
  await panel.evaluate(() => window.parent.postMessage({ type: "tuti:ready" }, "*"));
  await traded;
  await expect.poll(() => listTokens.size).toBeGreaterThan(tokensBefore);
  await expect(skeleton).toHaveAttribute("data-kept", "");
  // The list can't be read: not a skeleton for ever, but the error and Try again (New message still there).
  reads = "fail";
  release("fail");
  await expect(widget.getByText("Couldn't load your conversations.").and(widget.locator(":not([role=status])"))).toBeVisible();
  // Screen readers are told too.
  await expect(widget.getByRole("status").filter({ hasText: "Couldn't load your conversations." })).toBeAttached();
  await expect(skeleton).toHaveCount(0);
  await expect(widget.getByText("Loading conversations…")).toHaveCount(0);
  await expect(widget.getByRole("button", { name: "New message" })).toBeVisible();
  await checkpoint(visitor, "widget-messages-failed");
  // Try again from the keyboard, failing before the status speaks (its timers paused, so however long the
  // failure takes): it keeps its focus, and the status region says the failure, is emptied, then says it
  // again, so screen readers hear it again. Everything the region says from here on is recorded.
  const tryAgain = widget.getByRole("button", { name: /^Try(ing)? again/ });
  const status = (text: string) => widget.getByRole("status").filter({ hasText: text });
  await panel.evaluate(() => {
    const region = document.querySelector('[role="region"][aria-label="Messages"] > [role="status"]')!;
    const texts = [region.textContent ?? ""];
    (window as unknown as { statusTexts: string[] }).statusTexts = texts;
    new MutationObserver(() => texts.push(region.textContent ?? "")).observe(region, { childList: true, characterData: true, subtree: true });
  });
  await visitor.clock.pauseAt(Date.now() + 1_000);
  await tryAgain.focus();
  await visitor.keyboard.press("Enter");
  await expect(tryAgain).toHaveAttribute("aria-busy", "false");
  await expect(tryAgain).toHaveText("Try again");
  await visitor.clock.resume();
  await expect
    .poll(() => panel.evaluate(() => (window as unknown as { statusTexts: string[] }).statusTexts))
    .toEqual(["Couldn't load your conversations.", "", "Couldn't load your conversations."]);
  await expect(tryAgain).toBeFocused();
  // Held this time: it keeps its focus while it tries, says so ("Trying again…", busy, the error still
  // there, no skeleton), and screen readers hear it try.
  released = new Promise((resolve) => (release = resolve));
  reads = "hold";
  await visitor.keyboard.press("Enter");
  await expect(tryAgain).toBeFocused();
  await expect(tryAgain).toHaveText("Trying again…");
  await expect(tryAgain).toHaveAttribute("aria-busy", "true");
  await expect(status("Loading conversations…")).toBeAttached();
  await expect(status("Couldn't load your conversations.")).toHaveCount(0);
  await expect(skeleton).toHaveCount(0);
  await checkpoint(visitor, "widget-messages-retrying");
  // It loads: the error and its button go, focus moves to New message, which stays, and the status empties.
  reads = "pass";
  release("pass");
  await expect(widget.getByRole("list", { name: "Conversations" })).toBeVisible();
  await expect(widget.getByRole("button", { name: "New message" })).toBeFocused();
  await expect(tryAgain).toHaveCount(0);
  await expect(status("Loading conversations…")).toHaveCount(0);
  await expect(status("Couldn't load your conversations.")).toHaveCount(0);
  // The same retry while they've gone on to the customer's page: the list loads, and the focus stays on
  // the customer's page. (Back on the page with the list failing again, so the error is there to retry.)
  reads = "fail";
  await visitor.reload();
  await visitor.evaluate(() => document.body.insertAdjacentHTML("afterbegin", '<input aria-label="Site email">'));
  const siteField = visitor.getByRole("textbox", { name: "Site email" });
  await visitor.getByRole("button", { name: /^Feedback/ }).click();
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Messages" }).click();
  await expect(tryAgain).toHaveText("Try again");
  released = new Promise((resolve) => (release = resolve));
  reads = "hold";
  await tryAgain.focus();
  await visitor.keyboard.press("Enter");
  await expect(tryAgain).toHaveText("Trying again…");
  await siteField.focus();
  reads = "pass";
  release("pass");
  await expect(widget.getByRole("list", { name: "Conversations" })).toBeVisible();
  await expect(siteField).toBeFocused();
  // Their conversations as a list, newest first: the one the team closed, nobody's answered (the project's name), their
  // latest line; then Olive's (her face and name) with her latest line, that they replied, and the new reply's dot. Each who
  // it's with and when, then the latest line and its status.
  const row = widget.getByRole("list", { name: "Conversations" }).getByRole("listitem");
  await expect(row).toHaveCount(2);
  await expect(row.first()).toContainText(/^AAcme.*(just now|ago)You: Can I pay yearly\?Closed$/);
  await expect(row.last()).toContainText(/^OOlive Owner.*(just now|ago)Did that work\?Replied/);
  // A new reply: its line in bold, with the unread dot, read as "New reply"; a read one's line not.
  const line = (r: Locator) => r.locator("[data-line]");
  await expect(row.last().getByText("New reply")).toBeAttached();
  await expect(line(row.last())).toHaveCSS("font-weight", "500");
  await expect(row.first().getByText("New reply")).toHaveCount(0);
  await expect(line(row.first())).toHaveCSS("font-weight", "400");
  // New message floating under them, at the panel's bottom.
  const send = widget.getByRole("button", { name: "New message" });
  const bottom = async (locator: Locator) => ((await locator.boundingBox())!.y + (await locator.boundingBox())!.height);
  expect((await send.boundingBox())!.y).toBeGreaterThan(await bottom(row.last()));
  expect(await bottom(widget.locator("[data-widget-scroll]")) - (await bottom(send))).toBeLessThan(24);
  await expect(widget.getByText("Couldn't load your conversations.")).toHaveCount(0);
  // Rows on the panel, not a card (docs/design.md → Portals → Widget): no edge around the list, a hairline between rows.
  await expect(widget.getByRole("list", { name: "Conversations" })).toHaveCSS("border-top-width", "0px");
  expect(await row.last().evaluate((li) => getComputedStyle(li, "::before").height)).toBe("1px");
  await checkpoint(visitor, "widget-messages-list");
  await visitor.emulateMedia({ colorScheme: "dark" });
  await checkpoint(visitor, "widget-messages-list-dark");
  await visitor.emulateMedia({ colorScheme: "light" });
  await visitor.setViewportSize({ width: 390, height: 844 });
  await checkpoint(visitor, "widget-messages-list-phone");
  // On a short screen the rows scroll under New message: one reached from the keyboard stays clear of it.
  await visitor.setViewportSize({ width: 390, height: 300 });
  await row.first().getByRole("button").focus();
  await visitor.keyboard.press("Tab");
  await expect(row.last().getByRole("button")).toBeFocused();
  expect(await bottom(row.last())).toBeLessThanOrEqual((await send.locator("..").boundingBox())!.y);
  await visitor.setViewportSize({ width: 1280, height: 720 });
  // A subject the team wrote is the conversation's title in full, however many lines it takes.
  await row.first().getByRole("button").click();
  const subject = widget.getByRole("heading", { level: 2, name: "Billing question: can we move the whole team to yearly invoices from next month?" });
  expect(await subject.evaluate((h) => [getComputedStyle(h).webkitLineClamp, h.scrollHeight <= h.clientHeight, h.clientHeight > parseFloat(getComputedStyle(h).lineHeight) * 1.5])).toEqual(["none", true, true]);
  // Opened from the list, as one just sent: its own header, no tabs. Back: the list, under the tab's header and the tabs.
  await expect(panelTabs).toHaveCount(0);
  await expect(tabHeader).toHaveCount(0);
  await checkpoint(visitor, "widget-conversation-subject");
  await toList.click();
  await expect(row).toHaveCount(2);
  await expect(panelTabs.getByRole("link", { name: "Messages" })).toHaveAttribute("aria-current", "page");
  await expect(tabHeader).toContainText("Acme");
  await widget.getByRole("button", { name: /^Olive Owner/ }).click();
  await expect(messages).toHaveCount(4);
  await expect(visitor.getByRole("button", { name: "Feedback", exact: true })).toBeAttached();

  // A long conversation: it follows the newest message, and the reply box stays at the bottom of the
  // panel, where it is when they scroll back up.
  for (let i = 1; i <= 10; i++) {
    await api("/conversations/1/messages", { body: `Step ${i}\n\nwith a few lines\nto make it tall` });
  }
  await expect(messages).toHaveCount(14);
  await expect(messages.last()).toBeInViewport();
  const reply = widget.getByRole("textbox", { name: "Reply" });
  await expect(reply).toBeInViewport();
  await checkpoint(visitor, "widget-messages-long", { fullPage: false });
  const y = (await reply.boundingBox())!.y;
  await messages.first().scrollIntoViewIfNeeded();
  await expect(messages.first()).toBeInViewport();
  await expect(reply).toBeInViewport();
  expect((await reply.boundingBox())!.y).toBe(y);
  await checkpoint(visitor, "widget-messages-scrolled-up", { fullPage: false });

  // The team's next reply has a tall image, which loads after the panel has scrolled to it: the panel
  // follows it. As in Safari, which keeps no place as things above it grow (Chrome's scroll anchoring does).
  const panelFrame = visitor.frames().find((frame) => frame.url().includes("/widget"))!;
  await panelFrame.addStyleTag({ content: "[data-widget-scroll] { overflow-anchor: none }" });
  await visitor.route("**/*", async (route) => {
    if (route.request().resourceType() === "image") {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    await route.fallback();
  });
  await owner.goto(`/app/${slug}/inbox/1`);
  await owner.locator('input[type="file"]').setInputFiles({ name: "tall.png", mimeType: "image/png", buffer: png(100, 600) });
  await expect(owner.getByRole("list", { name: "Files to send" })).toContainText("tall.png");
  await owner.getByRole("textbox", { name: "Reply" }).fill("Here's where it is.");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(messages).toHaveCount(15);
  await expect(widget.getByRole("img", { name: "tall.png" })).toHaveJSProperty("complete", true);
  // Above the reply box, not under it.
  await expect(async () => {
    const newest = (await messages.last().boundingBox())!;
    expect(newest.y + newest.height).toBeLessThanOrEqual((await reply.boundingBox())!.y);
  }).toPass({ timeout: 5_000 });
  await visitor.unroute("**/*");

  // The page signs someone else in, but the widget can't reach Tuti to trade their token: nobody's
  // signed in, not Sam, whose messages go.
  // Their reply box had the focus: it stays with Messages, not lost to the page.
  await reply.focus();
  await visitor.route("**/*", (route) => (callsTrpc(route.request(), "widgetSession.signIn") ? route.abort() : route.fallback()));
  await visitor.evaluate(() => (window as unknown as { Tuti: { identify(getToken: () => string): void } }).Tuti.identify(() => "someone-else"));
  await expect(widget.getByText("No messages yet")).toBeVisible();
  await expect(widget.getByRole("region", { name: "Messages" })).toBeFocused();
  await expect(widget.getByText("Couldn't sign you in")).toBeVisible();
  await expect(messages).toHaveCount(0);
});

test("signed out, a visitor leaves their email to message the team, and their browser keeps the conversation", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await turnOnMessages(owner, slug);
  // Turning Messages on gave the project its support address, so the team's replies can be emailed too.
  // (Shown on Inbox › Email: on its own row, and as where replies come from.)
  await owner.goto(`/app/${slug}/settings/email`);
  await expect(owner.getByText(`support@${slug}.${SUPPORT_EMAIL_DOMAIN}`).first()).toBeVisible();
  await checkpoint(owner, "support-settings-messages-on");
  // Someone the team's app already told Tuti about.
  const kim = `e2e-kim-${slug}@example.com`;
  const api = await apiFor(owner, slug);
  await api("/users", { users: [{ id: "kim-1", name: "Kim Lee", email: kim, properties: { plan: "Business" } }] });

  // A visitor of the customer's site (it signs nobody in) writes, giving their email.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(sitePage("customer.localhost", slug));
  await visitor.getByRole("button", { name: "Feedback" }).click();
  const widget = visitor.frameLocator('iframe[title="Feedback"]');
  await widget.getByRole("link", { name: "Messages" }).click();
  // None yet: "No messages yet", the small line to sign in and see past ones, and New message floating; not a form.
  await expect(widget.getByText("No messages yet")).toBeVisible();
  await expect(widget.getByText("Sign in to see your past conversations.")).toBeVisible();
  await expect(widget.getByRole("textbox", { name: "Message" })).toHaveCount(0);
  await checkpoint(visitor, "widget-messages-signed-out");
  await visitor.emulateMedia({ colorScheme: "dark" });
  await checkpoint(visitor, "widget-messages-signed-out-dark");
  await visitor.emulateMedia({ colorScheme: "light" });
  // New message and Back: "No messages yet" again, the focus on New message. (Pressed once the tab's move has finished:
  // a press during one lands on the transition's snapshot.)
  const settled = () => expect.poll(() => widget.locator("body").evaluate(() => document.activeViewTransition === null)).toBe(true);
  await settled();
  await widget.getByRole("button", { name: "New message" }).click();
  await expect(widget.getByRole("textbox", { name: "Message" })).toBeVisible();
  await settled();
  await widget.getByRole("link", { name: "Messages" }).click();
  await expect(widget.getByRole("button", { name: "New message" })).toBeFocused();
  // The same while they've gone on to the customer's page (its search field) before the list comes: the focus stays there.
  let releaseBack!: () => void;
  const backHeld = new Promise<void>((resolve) => (releaseBack = resolve));
  const backToList = (url: URL) => url.pathname.endsWith("/widget") && url.searchParams.get("tab") === "messages" && !url.searchParams.has("new");
  await visitor.route(backToList, async (route) => {
    if (route.request().headers().rsc) {
      await backHeld;
    }
    await route.fallback();
  });
  await widget.getByRole("button", { name: "New message" }).click();
  await expect(widget.getByRole("textbox", { name: "Message" })).toBeVisible();
  await settled();
  await widget.getByRole("link", { name: "Messages" }).click();
  await visitor.evaluate(() => document.body.insertAdjacentHTML("afterbegin", '<input aria-label="Site search">'));
  const siteSearch = visitor.getByRole("textbox", { name: "Site search" });
  await siteSearch.focus();
  releaseBack();
  await expect(widget.getByText("No messages yet")).toBeVisible();
  await expect(widget.getByRole("textbox", { name: "Message" })).toHaveCount(0);
  // Once the move has settled, so Back's focus step has had its turn.
  await settled();
  await expect(siteSearch).toBeFocused();
  await visitor.unroute(backToList);
  await widget.getByRole("button", { name: "New message" }).click();
  // The message first; Send asks where to reply, in the box's place, and that sends it. One it can't send (too long)
  // brings the box back with what they wrote and why.
  const tooLong = "a".repeat(10_001);
  await widget.getByRole("textbox", { name: "Message" }).fill(tooLong);
  await widget.getByRole("button", { name: "Send" }).click();
  // An address the server won't take (it checks that first) keeps them on it, saying so aloud.
  await widget.getByRole("textbox", { name: "Where should we reply?" }).fill("kim@localhost");
  await widget.getByRole("button", { name: "Send" }).click();
  await expect(widget.getByRole("alert").filter({ hasText: "Enter a valid email address" })).toBeVisible();
  await expect(widget.getByRole("textbox", { name: "Where should we reply?" })).toHaveAccessibleDescription("Enter a valid email address");
  // The same error again is a new alert (one left in place isn't read again).
  await widget.getByRole("alert").filter({ hasText: "Enter a valid email address" }).evaluate((alert) => alert.setAttribute("data-read", ""));
  await widget.getByRole("textbox", { name: "Where should we reply?" }).fill("kim@example");
  await widget.getByRole("button", { name: "Send" }).click();
  await expect(widget.locator("[role=alert]:not([data-read])").filter({ hasText: "Enter a valid email address" })).toBeVisible();
  await widget.getByRole("textbox", { name: "Where should we reply?" }).fill(kim);
  await widget.getByRole("button", { name: "Send" }).click();
  await expect(widget.getByRole("textbox", { name: "Message" })).toHaveValue(tooLong);
  await expect(widget.getByRole("textbox", { name: "Message" })).toBeFocused();
  await expect(widget.getByRole("textbox", { name: "Message" })).toHaveAccessibleDescription("That's too long");
  await widget.getByRole("textbox", { name: "Message" }).fill("Is there a nonprofit discount?");
  await widget.getByRole("button", { name: "Send" }).click();
  await expect(widget.getByRole("textbox", { name: "Message" })).toHaveCount(0);
  await expect(widget.getByRole("textbox", { name: "Where should we reply?" })).toHaveValue(kim);
  await checkpoint(visitor, "widget-signed-out-message");
  await widget.getByRole("button", { name: "Send" }).click();
  const messages = widget.getByRole("list", { name: "Messages" }).getByRole("listitem");
  await expect(messages).toHaveCount(1);
  // Where the reply comes: here, or by email to the address they gave once they've left.
  const replyWhere = widget.getByText(/^We'll reply here/);
  await expect(replyWhere).toHaveText("We'll reply here, or by email if you've left");
  await checkpoint(visitor, "widget-message-sent-email");
  // Closed by the team, there's no reply to wait for; open again, there is.
  await api("/conversations/1", { status: "closed" }, "PATCH");
  await expect(replyWhere).toHaveCount(0);
  await api("/conversations/1", { status: "open" }, "PATCH");
  await expect(replyWhere).toBeVisible();

  // The team sees an address that isn't verified, and only a hint of who it may be.
  // Wide enough for the conversation's details beside it.
  await owner.setViewportSize({ width: 1440, height: 900 });
  await owner.goto(`/app/${slug}/inbox`);
  // A row opens by its link (who it's with), found by its subject.
  await owner.getByRole("main").getByRole("listitem").filter({ hasText: "Is there a nonprofit discount?" }).getByRole("link").click();
  const about = owner.getByRole("complementary", { name: "About them" });
  // Named as the user with their address, said not signed in, with their address and id to copy.
  await expect(about).toContainText("Kim LeeNot signed in");
  await expect(about.getByRole("button", { name: kim })).toBeVisible();
  // Each says it copies; the name breaks only between words.
  await expect(about.getByRole("button", { name: "kim-1" })).toHaveAccessibleDescription("Copies the id");
  await expect(about.getByRole("button", { name: kim })).toHaveAccessibleDescription("Copies the email address");
  await expect(about.getByText("Kim Lee", { exact: true })).toHaveCSS("word-break", "normal");
  await owner.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await about.getByRole("button", { name: "kim-1" }).click();
  await expect(owner.getByText("Copied the id")).toBeVisible();
  expect(await owner.evaluate(() => navigator.clipboard.readText())).toBe("kim-1");
  // Their properties, said as theirs, so the team can tell whether it's them.
  await expect(about.getByRole("definition")).toHaveText(["Business"]);
  await expect(about.getByLabel("Kim Lee's properties")).toBeVisible();
  await checkpoint(owner, "inbox-maybe-user");
  await owner.getByRole("textbox", { name: "Reply" }).fill("Yes: 50% off for registered charities.");
  await owner.getByRole("button", { name: "Send", exact: true }).click();

  await expect(messages).toHaveCount(2, { timeout: 15_000 });
  await expect(messages.last()).toContainText("Yes: 50% off for registered charities.");

  // The page says again that it signs nobody in (an app may, whenever its sign-in settles): the visitor
  // carries on writing while the panel acts on it (held here: the sign-out, the one action with no arguments).
  const reply = widget.getByRole("textbox", { name: "Reply" });
  await reply.fill("Thanks!");
  let signOutSent!: () => void;
  const sent = new Promise<void>((resolve) => (signOutSent = resolve));
  let releaseSignOut!: () => void;
  const released = new Promise<void>((resolve) => (releaseSignOut = resolve));
  await visitor.route(
    PANEL_CALLS,
    async (route) => {
      if (callsTrpc(route.request(), "widgetSession.signOut")) {
        signOutSent();
        await released;
      }
      await route.fallback();
    },
  );
  await visitor.evaluate(() => (window as unknown as { Tuti: { identify(getToken: () => null): void } }).Tuti.identify(() => null));
  await sent;
  await expect(reply).toBeEnabled();
  await expect(reply).toBeFocused();
  await expect(reply).toHaveValue("Thanks!");
  releaseSignOut();
  // Sent, it shows at once and the box is empty for the next, before the server has answered. The connection drops: it
  // leaves the conversation and is back in the box, above what they typed since, saying so aloud.
  const sends = "**/api/trpc/widgetMessages.send**";
  let dropSend!: () => void;
  const dropped = new Promise<void>((resolve) => (dropSend = resolve));
  await visitor.route(sends, async (route) => {
    await dropped;
    await route.abort();
  });
  await widget.getByRole("button", { name: "Send" }).click();
  await expect(messages).toHaveCount(3);
  await expect(messages.last()).toContainText("Thanks!");
  await expect(reply).toHaveValue("");
  await checkpoint(visitor, "widget-message-sending");
  await reply.fill("Bye");
  dropSend();
  await expect(reply).toHaveValue("Thanks!\n\nBye");
  await expect(messages).toHaveCount(2);
  await expect(widget.getByRole("alert").filter({ hasText: "Couldn't send it. Check your connection and try again." })).toBeVisible();
  await visitor.unroute(sends);
  await reply.fill("Thanks!");
  await widget.getByRole("button", { name: "Send" }).click();
  await expect(messages).toHaveCount(3);

  // One still on its way as they leave the page (its request never gets there), for when they're back.
  await visitor.route(sends, () => {});
  await widget.getByRole("textbox", { name: "Reply" }).fill("And for schools?");
  await widget.getByRole("button", { name: "Send" }).click();
  await expect(messages).toHaveCount(4);

  // Back later in the same browser: their conversation is still there. But not before the page says
  // who's here (this time its sign-in never answers: having said it's asking, after 10 seconds, on a clock the journey moves):
  // someone it's about to sign in mustn't write as the visitor and lose sight of it.
  await visitor.clock.install();
  await visitor.context().addInitScript(() => {
    (window as unknown as { TutiSettings: unknown }).TutiSettings = { identify: () => new Promise(() => {}) };
    // Every text a status region says, in order: what screen readers hear.
    const said: string[] = [];
    (window as unknown as { statusSaid: string[] }).statusSaid = said;
    new MutationObserver((records) => {
      for (const record of records) {
        const node = record.target;
        const status = (node instanceof Element ? node : node.parentElement)?.closest('[role="status"]');
        if (status) {
          said.push(status.textContent ?? "");
        }
      }
    }).observe(document, { childList: true, characterData: true, subtree: true });
  });
  // The list takes a moment too (held until the status has spoken).
  const slowReads = (url: URL) => url.pathname === "/api/trpc/widgetMessages.list";
  let releaseReads!: () => void;
  const readsHeld = new Promise<void>((resolve) => (releaseReads = resolve));
  await visitor.route(slowReads, async (route) => {
    await readsHeld;
    await route.fallback();
  });
  await visitor.reload();
  await visitor.getByRole("button", { name: "Feedback" }).click();
  await widget.getByRole("link", { name: "Messages" }).click();
  await expect(widget.locator("[data-loading-skeleton]")).toBeVisible();
  await expect(widget.getByRole("status").filter({ hasText: "Loading conversations…" })).toBeAttached();
  await expect(widget.getByRole("textbox")).toHaveCount(0);
  await visitor.clock.fastForward(11_000);
  releaseReads();
  await expect(widget.getByRole("list", { name: "Conversations" })).toContainText("You: Thanks!");
  // Loading was said once, through the page's answer and the list's loading.
  const panel = (await (await visitor.locator('iframe[title="Feedback"]').elementHandle())!.contentFrame())!;
  const said = await panel.evaluate(() => (window as unknown as { statusSaid: string[] }).statusSaid);
  expect(said.filter((text) => text === "Loading conversations…")).toHaveLength(1);
  await visitor.unroute(slowReads);
  // Theirs is the latest: waiting on the team.
  await expect(widget.getByRole("list", { name: "Conversations" })).toContainText("You: Thanks!");
  await expect(widget.getByRole("list", { name: "Conversations" })).toContainText("Waiting for a reply");
  // The page signs someone in after all, later than that: while their token's traded, the visitor
  // can't send (here Tuti never answers, so it stays that way), and what they'd typed stays.
  await widget.getByRole("button", { name: /You: Thanks!/ }).click();
  // What never got there is back in its box, saying so.
  await expect(widget.getByRole("textbox", { name: "Reply" })).toHaveValue("And for schools?");
  await expect(widget.getByRole("alert").filter({ hasText: "Couldn't send it. Check your connection and try again." })).toBeVisible();
  // Meanwhile they've gone on to the customer's page (its sign-in form): the panel doesn't take the focus back.
  await visitor.evaluate(() => document.body.insertAdjacentHTML("afterbegin", '<input aria-label="Site email">'));
  const siteField = visitor.getByRole("textbox", { name: "Site email" });
  await siteField.focus();
  await visitor.route("**/*", (route) => (callsTrpc(route.request(), "widgetSession.signIn") ? undefined : route.fallback()));
  await visitor.evaluate(() => (window as unknown as { Tuti: { identify(getToken: () => string): void } }).Tuti.identify(() => "late-token"));
  await expect(widget.getByText("Signing you in…")).toBeVisible();
  await expect(widget.getByRole("textbox", { name: "Reply" })).toBeDisabled();
  await expect(widget.getByRole("textbox", { name: "Reply" })).toHaveValue("And for schools?");
  // The conversation's header isn't held with it: its Close still closes the panel.
  await expect(widget.getByRole("button", { name: "Close" })).toBeEnabled();
  await expect(siteField).toBeFocused();

  // Another browser has none of it.
  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(sitePage("customer.localhost", slug));
  await stranger.getByRole("button", { name: "Feedback" }).click();
  await stranger.frameLocator('iframe[title="Feedback"]').getByRole("link", { name: "Messages" }).click();
  await expect(stranger.frameLocator('iframe[title="Feedback"]').getByText("No messages yet")).toBeVisible();
  await expect(stranger.frameLocator('iframe[title="Feedback"]').getByRole("list", { name: "Conversations" })).toHaveCount(0);

  // A browser whose storage refuses writes still opens the conversation they start (for this visit).
  const blockedContext = await browser.newContext();
  await blockedContext.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("Blocked", "SecurityError");
    };
  });
  const blocked = await blockedContext.newPage();
  await blocked.goto(sitePage("customer.localhost", slug));
  await blocked.getByRole("button", { name: "Feedback" }).click();
  const blockedWidget = blocked.frameLocator('iframe[title="Feedback"]');
  await blockedWidget.getByRole("link", { name: "Messages" }).click();
  await blockedWidget.getByRole("button", { name: "New message" }).click();
  await blockedWidget.getByRole("textbox", { name: "Message" }).fill("Storage is off here");
  await blockedWidget.getByRole("button", { name: "Send" }).click();
  await blockedWidget.getByRole("textbox", { name: "Where should we reply?" }).fill(`e2e-blocked-${slug}@example.com`);
  await blockedWidget.getByRole("button", { name: "Send" }).click();
  await expect(blockedWidget.getByRole("list", { name: "Messages" }).getByRole("listitem")).toHaveCount(1);
});


test("with the support inbox on, “Ask a person” in the widget starts a conversation the visitor finds in Messages", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  // An article close to the visitor's question, and the inbox on.
  const question = `How do I add a colleague to Acme ${slug}?`;
  const body = "Owners and admins send invites from the Team page.";
  await similar(question, `Inviting your team\n\n${body}`, 0.8);
  const article = await api("/articles", { title: "Inviting your team", body });
  await api(`/articles/${article.slug}/publish`, {});
  await api("/support", { inbox: true }, "PATCH");

  // A signed-out visitor asks the docs' AI; the answer doesn't help.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(sitePage("customer.localhost", slug));
  await visitor.getByRole("button", { name: "Feedback" }).click();
  const widget = visitor.frameLocator('iframe[title="Feedback"]');
  // With docs and the inbox on, all five tabs; the docs are the Help center here.
  await expect(widget.getByRole("navigation", { name: "Widget" }).getByRole("link")).toHaveText(["Home", "Feedback", "Updates", "Help", "Messages"]);
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Help" }).click();
  await widget.getByRole("button", { name: "Search", exact: true }).click();
  const search = widget.getByRole("searchbox", { name: "Search the help center" });
  await search.fill(question);
  await search.press("Enter");
  await nextModelReply(JSON.stringify({ answer: "Owners and admins send invites from the Team page.", sources: ["s1"] }), question);
  await widget.getByRole("button", { name: `Ask AI: ${question}` }).click();
  const ai = widget.getByRole("dialog", { name: "Assistant" }).getByRole("log", { name: "Conversation" });
  await expect(ai.getByText("Owners and admins send invites from the Team page.")).toBeVisible();
  await ai.getByRole("button", { name: "Not helpful" }).click();

  // They ask a person: it goes to the team's inbox, and the reply will be in Messages.
  await ai.getByRole("button", { name: "Ask a person" }).click();
  const form = ai.getByRole("form", { name: "Ask a person" });
  await expect(form).toContainText("They'll reply in Messages.");
  await form.getByRole("textbox", { name: "Your email" }).fill(`e2e-asker-${slug}@example.com`);
  await form.getByRole("textbox", { name: "Anything to add? (optional)" }).fill("I'm not an admin.");
  await nextModelReply("They want to invite a colleague but aren't an admin.", "not an admin");
  await form.getByRole("button", { name: "Send to the team" }).click();
  await expect(ai.getByText("We've passed this to the team. Their reply will show in Messages.")).toBeVisible();
  await ai.getByRole("link", { name: "Open Messages" }).click();
  await expect(widget.getByRole("list", { name: "Conversations" }).getByRole("listitem")).toHaveCount(1);
  // The AI's answer is the latest line, but it isn't the team's reply; the row is with the AI (its face and name).
  await expect(widget.getByRole("list", { name: "Conversations" }).getByRole("listitem")).toContainText(/^AAI/);
  await expect(widget.getByRole("list", { name: "Conversations" })).toContainText("Owners and admins send invites from the Team page.");
  await expect(widget.getByRole("list", { name: "Conversations" })).toContainText("Waiting for a reply");

  // The team sees the question, the AI's answer and, for them only, the AI's summary.
  await owner.goto(`/app/${slug}/inbox`);
  // A row opens by its link (who it's with), found by its subject.
  await owner.getByRole("main").getByRole("listitem").filter({ hasText: question }).getByRole("link").click();
  await expect(owner.getByText(/started from a Tuti AI answer/)).toBeVisible();
  const messages = owner.getByRole("list", { name: "Messages" }).getByRole("listitem");
  await expect(messages).toHaveCount(3);
  await expect(messages.nth(0)).toContainText("I'm not an admin.");
  await expect(messages.nth(1)).toContainText("Owners and admins send invites from the Team page.");
  await expect(messages.nth(2)).toContainText("Internal note · AI");
  await expect(messages.nth(2)).toContainText("Summary: They want to invite a colleague but aren't an admin.");
  await checkpoint(owner, "escalated-conversation");

  // In the widget, the note isn't there.
  await widget.getByRole("list", { name: "Conversations" }).getByRole("button").click();
  await expect(widget.getByRole("list", { name: "Messages" }).getByRole("listitem")).toHaveCount(2);
});

test("a workflow keeps Enterprise users with the AI: one asks a person in the widget, gets its set reply, and it's in With AI", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await owner.setViewportSize({ width: 1280, height: 900 });
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  ssoSecrets.set(slug, await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText());
  const question = `How do I add a colleague to Acme ${slug}?`;
  const body = "Owners and admins send invites from the Team page.";
  await similar(question, `Inviting your team\n\n${body}`, 0.8);
  const article = await api("/articles", { title: "Inviting your team", body });
  await api(`/articles/${article.slug}/publish`, {});
  await api("/support", { inbox: true }, "PATCH");
  // The page signs in Sam (app-user-7), on the Enterprise plan.
  await api("/groups", { name: "Enterprise", conditions: [{ property: "plan", op: "is", value: "enterprise" }] });
  await api("/users", { users: [{ id: "app-user-7", properties: { plan: "enterprise" } }] });

  // The owner makes the workflow in its editor: the trigger's group has Add workflow, with its two actions.
  await owner.goto(`/app/${slug}/settings/workflows`);
  const main = owner.getByRole("main");
  await owner.getByRole("link", { name: "Add workflow when a conversation is about to go to a person" }).click();
  await expect(owner.getByRole("combobox", { name: "When" })).toContainText("A conversation is about to go to a person");
  await owner.getByRole("textbox", { name: "Name" }).fill("Enterprise stays with the AI");
  // Conditions starts with the project's one group.
  await owner.getByRole("radiogroup", { name: "If" }).getByText("Conditions").click();
  await expect(owner.getByRole("combobox", { name: "Condition 1 group" })).toContainText("Enterprise");
  await owner.getByRole("button", { name: "Add action" }).click();
  await expect(owner.getByRole("menuitem")).toHaveText(["Reply with set text", "Don't hand over"]);
  await owner.getByRole("menuitem", { name: "Reply with set text" }).click();
  // It goes in the user's language unless turned off.
  await expect(owner.getByRole("switch", { name: "Translate into the user's language" })).toBeChecked();
  // The reply's text is asked for.
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(main.getByText("Write the reply")).toBeVisible();
  await owner.getByRole("textbox", { name: "Reply" }).fill("Thanks! Our Enterprise team answers within the hour.");
  await owner.getByRole("button", { name: "Add action" }).click();
  await owner.getByRole("menuitem", { name: "Don't hand over" }).click();
  await expect(main.getByRole("list", { name: "Actions" }).getByRole("listitem")).toHaveText([/^1Reply with set text/, /^2Don't hand over/]);
  await checkpoint(owner, "handover-workflow");
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("Added Enterprise stays with the AI")).toBeVisible();
  await owner.waitForURL(`**/app/${slug}/settings/workflows`);
  await expect(main.getByRole("list", { name: "When a conversation is about to go to a person" }).getByRole("listitem")).toHaveText("Enterprise stays with the AI");

  // Sam asks the docs' AI in the widget, then a person.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(sitePage("customer.localhost", slug));
  await visitor.getByRole("button", { name: "Feedback" }).click();
  const widget = visitor.frameLocator('iframe[title="Feedback"]');
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Help" }).click();
  await widget.getByRole("button", { name: "Search", exact: true }).click();
  const search = widget.getByRole("searchbox", { name: "Search the help center" });
  await search.fill(question);
  await search.press("Enter");
  await nextModelReply(JSON.stringify({ answer: body, sources: ["s1"] }), question);
  await widget.getByRole("button", { name: `Ask AI: ${question}` }).click();
  const ai = widget.getByRole("dialog", { name: "Assistant" }).getByRole("log", { name: "Conversation" });
  await expect(ai.getByText(body)).toBeVisible();
  await ai.getByRole("button", { name: "Not helpful" }).click();
  await ai.getByRole("button", { name: "Ask a person" }).click();
  const form = ai.getByRole("form", { name: "Ask a person" });
  await nextModelReply("They want to invite a colleague.", question);
  await form.getByRole("button", { name: "Send to the team" }).click();
  await ai.getByRole("link", { name: "Open Messages" }).click();
  // The set reply is in the conversation, as the AI's (its row's latest line).
  await widget.getByRole("list", { name: "Conversations" }).getByRole("button", { name: /Thanks! Our Enterprise team answers within the hour\./ }).click();
  await expect(widget.getByRole("list", { name: "Messages" })).toContainText("Thanks! Our Enterprise team answers within the hour.");
  await checkpoint(visitor, "handover-set-reply");

  // The conversation stays with the AI: in With AI, not in the team's Needs reply.
  await owner.goto(`/app/${slug}/inbox`);
  const list = owner.getByRole("main").getByRole("listitem");
  await expect(list.filter({ hasText: question })).toHaveCount(0);
  await owner.getByRole("navigation", { name: "Inbox", exact: true }).getByRole("link", { name: "With AI 1" }).click();
  await expect(owner.getByRole("heading", { level: 1 })).toHaveText(/^With AI\s*1$/);
  await expect(list.filter({ hasText: question })).toBeVisible();
  await checkpoint(owner, "handover-with-ai");
  // The set reply is the AI's, and Sam has seen it, so it isn't emailed.
  await list.filter({ hasText: question }).getByRole("link").first().click();
  const setReply = owner.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: "Thanks! Our Enterprise team answers within the hour." });
  await expect(setReply).toContainText("Seen");

  // A set reply to an address nothing proved (given over the API) is never emailed, and its conversation says so.
  await api("/workflows", { name: "Say hello", trigger: "about_to_hand_over", actions: [{ kind: "reply_text", text: "Hello! We'll be with you soon." }] });
  const unproven = await api("/conversations", { email: `e2e-unproven-${slug}@example.com`, subject: "Refund", body: "Can I get a refund?" });
  await owner.goto(`/app/${slug}/inbox/${unproven.number}`);
  await expect(owner.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: "Hello! We'll be with you soon." })).toContainText(
    "Not emailed: their address isn't verified",
  );
});

test("going Back to a visitor's conversation opens it for them, not for someone the customer's site signs in after", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await turnOnMessages(owner, slug);
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  const secret = await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText();

  // A visitor writes to the team: their conversation, number 1.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(sitePage("customer.localhost", slug));
  await visitor.getByRole("button", { name: "Feedback" }).click();
  const widget = visitor.frameLocator('iframe[title="Feedback"]');
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Messages" }).click();
  await widget.getByRole("button", { name: "New message" }).click();
  await widget.getByRole("textbox", { name: "Message" }).fill("Where's my invoice?");
  await widget.getByRole("button", { name: "Send" }).click();
  await widget.getByRole("textbox", { name: "Where should we reply?" }).fill(`e2e-visitor-${slug}@example.com`);
  await widget.getByRole("button", { name: "Send" }).click();
  const thread = widget.getByRole("list", { name: "Messages" });
  await expect(thread).toContainText("Where's my invoice?");

  // Back from an article opened from its AI answer: the address names the conversation, which opens for them.
  const panel = visitor.frames().find((frame) => frame.url().includes("/widget"))!;
  const address = new URL(panel.url());
  address.searchParams.set("tab", "messages");
  address.searchParams.set("conversation", "1");
  // As the page comes, before its script has run: the conversation's header already (Back to the list), and neither the
  // tab's header nor the tabs to swap for it.
  const noScript = await browser.newContext({ javaScriptEnabled: false });
  const bare = await noScript.newPage();
  await bare.goto(address.toString());
  await expect(bare.getByRole("link", { name: "Messages" })).toBeVisible();
  await expect(bare.getByRole("navigation", { name: "Widget" })).toHaveCount(0);
  await expect(bare.locator("main > header")).toHaveCount(0);
  await noScript.close();
  // With it, the same, and what the page drew is what the script expects (no hydration error).
  const errors: string[] = [];
  visitor.on("console", (message) => void (message.type() === "error" && errors.push(message.text())));
  // A production build reports a mismatch as an uncaught error (window.reportError), not a console message.
  visitor.on("pageerror", (error) => errors.push(error.message));
  await panel.goto(address.toString());
  await expect(thread).toContainText("Where's my invoice?");
  await expect(widget.getByRole("link", { name: "Messages" })).toBeVisible();
  await expect(widget.getByRole("navigation", { name: "Widget" })).toHaveCount(0);
  expect(errors.filter((text) => /hydrat|Minified React error/i.test(text))).toEqual([]);

  // The customer's site signs Sam in now: their own Messages, not the visitor's conversation.
  ssoSecrets.set(slug, secret);
  await visitor.evaluate((project) => (window as unknown as { Tuti: { identify(getToken: () => Promise<string>): void } }).Tuti.identify(() => fetch(`/token/${project}`).then((r) => r.text())), slug);
  await expect(widget.getByText("No messages yet")).toBeVisible();
  await expect(widget.getByText("Where's my invoice?")).toHaveCount(0);
  // No conversation open any more: the tabs are back.
  await expect(widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Messages" })).toHaveAttribute("aria-current", "page");
});

test("the widget's Home: Trending and In progress, up to three of Feedback's posts each, open in the panel with Back to Home", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  // Four open, by votes: Trending shows the top three. None in progress yet.
  const numbers: Record<string, number> = {};
  for (const title of ["Dark mode", "Offline mode", "Slack alerts", "CSV export"]) {
    numbers[title] = (await api("/posts", { board: "feature-requests", title })).number;
  }
  await query(`UPDATE post SET "voteCount" = CASE title WHEN 'Dark mode' THEN 9 WHEN 'Offline mode' THEN 7 WHEN 'Slack alerts' THEN 5 ELSE 3 END WHERE "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
  // At the floating panel's width.
  const visitor = await (await browser.newContext({ baseURL: portalUrl(slug), viewport: { width: 400, height: 720 } })).newPage();
  await visitor.goto("/widget");
  const trending = visitor.getByRole("region", { name: "Trending" });
  const rows = trending.getByRole("listitem");
  await expect(rows).toHaveCount(3);
  // Each row: the title and its votes (Open has no status line).
  await expect(rows).toHaveText([/^Dark mode\s*9/, /^Offline mode\s*7/, /^Slack alerts\s*5/]);
  // In progress has none: not there.
  await expect(visitor.getByRole("region", { name: "In progress" })).toHaveCount(0);
  await checkpoint(visitor, "widget-home-trending");

  // Two in progress (one done isn't Feedback's, nor Home's): its status over the title, in both sections.
  const numberOf = (title: string) => numbers[title];
  await api(`/posts/${numberOf("Offline mode")}`, { status: "in_progress" }, "PATCH");
  await api(`/posts/${numberOf("CSV export")}`, { status: "in_progress" }, "PATCH");
  await api(`/posts/${numberOf("Dark mode")}`, { status: "completed" }, "PATCH");
  await visitor.reload();
  await expect(rows).toHaveText([/^In progress\s*Offline mode\s*7/, /^Slack alerts\s*5/, /^In progress\s*CSV export\s*3/]);
  const inProgress = visitor.getByRole("region", { name: "In progress" });
  await expect(inProgress.getByRole("listitem")).toHaveText([/^In progress\s*Offline mode\s*7/, /^In progress\s*CSV export\s*3/]);
  // The vote box only counts: Home never says whether they voted.
  await expect(inProgress.getByRole("button")).toHaveCount(0);
  await checkpoint(visitor, "widget-home-trending-in-progress");
  await visitor.emulateMedia({ colorScheme: "dark" });
  await checkpoint(visitor, "widget-home-trending-in-progress-dark");
  await visitor.setViewportSize({ width: 390, height: 844 });
  await checkpoint(visitor, "widget-home-trending-in-progress-phone-dark");
  await visitor.emulateMedia({ colorScheme: "light" });
  await checkpoint(visitor, "widget-home-trending-in-progress-phone");
  await visitor.setViewportSize({ width: 400, height: 720 });

  // A post opens in the panel (never a new tab), Back returning to Home.
  await inProgress.getByRole("link", { name: /CSV export/ }).click();
  await expect(visitor.getByRole("heading", { name: "CSV export" })).toBeVisible();
  await visitor.getByRole("link", { name: "Home" }).click();
  await expect(visitor.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  // More in progress than three: the top three.
  for (const title of ["Webhooks", "Zapier"]) {
    await api(`/posts/${(await api("/posts", { board: "feature-requests", title })).number}`, { status: "in_progress" }, "PATCH");
  }
  await query(`UPDATE post SET "voteCount" = 1 WHERE title = 'Zapier' AND "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
  await visitor.reload();
  await expect(inProgress.getByRole("listitem")).toHaveText([/Offline mode/, /CSV export/, /Zapier/]);
  // "See all": Feedback.
  await trending.getByRole("link", { name: /See all/ }).click();
  await expect(visitor.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" })).toHaveAttribute("aria-current", "page");
  const filters = visitor.getByRole("group", { name: "Filter" });
  await expect(filters).toBeHidden();
  // In progress's "See all": Feedback on that status, every one of them (not Home's three), its filters open and saying
  // so (one board: no board to pick); another status picked there.
  await visitor.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Home" }).click();
  await inProgress.getByRole("link", { name: /See all/ }).click();
  await expect(visitor).toHaveURL(/[?&]status=in-progress/);
  await expect(filters.getByRole("button")).toHaveText(["Status In progress", "Sort Trending"]);
  const listed = visitor.getByRole("region", { name: "Ideas" }).getByRole("listitem");
  await expect(listed).toHaveText([/Offline mode/, /CSV export/, /Zapier/, /Webhooks/]);
  await checkpoint(visitor, "widget-feedback-in-progress");
  await visitor.emulateMedia({ colorScheme: "dark" });
  await checkpoint(visitor, "widget-feedback-in-progress-dark");
  await visitor.emulateMedia({ colorScheme: "light" });
  await pickFilter(visitor, "Status", /^Not done yet/);
  await expect(visitor).not.toHaveURL(/[?&]status=/);
  await expect(listed).toHaveCount(5);
  // The one it was opened for taken off: the row goes.
  await expect(filters).toBeHidden();

  // Rita, signed in on the portal, has one waiting for approval at the top: her Home lists it, saying so, and it opens in
  // the panel; the visitor's Home doesn't list it.
  const rita = await signUp(browser, portalUrl(slug), "Rita Reader");
  const held = await api("/posts", { board: "feature-requests", title: "Email digests" });
  await query(`UPDATE post SET "heldAt" = now(), "voteCount" = 20, "authorId" = (SELECT id FROM "user" WHERE email = $2) WHERE number = $3 AND "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug, rita.email, held.number]);
  await rita.goto("/widget");
  const ritas = rita.getByRole("region", { name: "Trending" }).getByRole("listitem").first();
  await expect(ritas).toContainText("Email digests");
  await expect(ritas.getByText("Waiting for approval")).toBeVisible();
  await ritas.getByRole("link").click();
  await expect(rita.getByRole("heading", { name: "Email digests" })).toBeVisible();
  await visitor.goto("/widget");
  await expect(rows).toHaveText([/Offline mode/, /Slack alerts/, /CSV export/]);

  // Feedback hidden from the widget (Customize → Widget): neither section; shown again, both back.
  await api("/widget", { hidden: ["feedback"] }, "PATCH");
  await visitor.reload();
  await expect(visitor.getByText(/Hi there/)).toBeVisible();
  await expect(visitor.getByRole("region", { name: /^(Trending|In progress)$/ })).toHaveCount(0);
  await api("/widget", { hidden: [] }, "PATCH");
  await visitor.reload();
  await expect(visitor.getByRole("region", { name: /^(Trending|In progress)$/ })).toHaveCount(2);

  // Feedback off: neither section.
  await query(`UPDATE project SET "productsOff" = '{FEEDBACK}'::"Product"[] WHERE slug = $1`, [slug]);
  await visitor.goto("/widget");
  await expect(visitor.getByText(/Hi there/)).toBeVisible();
  await expect(visitor.getByRole("region", { name: /^(Trending|In progress)$/ })).toHaveCount(0);
  await checkpoint(visitor, "widget-home-feedback-off");
});

test("the widget's Home: a help card that opens Help's search, with the most read articles, a message to the team with when it usually replies, and news of a signed-in visitor's ideas", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/support", { inbox: true }, "PATCH");
  const articles: string[] = [];
  for (const title of ["Inviting your team", "Exporting your data", "Billing", "Webhooks"]) {
    // Webhooks' runs past a phone's screen, with a heading halfway.
    const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
    const many = Array.from({ length: 20 }, () => paragraph("Each delivery is signed, retried and logged."));
    const long = {
      type: "doc",
      content: [
        paragraph("All about webhooks."),
        ...many,
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Retries" }] },
        ...many,
        paragraph("The last word on webhooks."),
      ],
    };
    const article = await api("/articles", title === "Webhooks" ? { title, content: long } : { title, body: `All about ${title.toLowerCase()}.` });
    await api(`/articles/${article.slug}/publish`, {});
    articles.push(article.slug);
  }
  // What's been read lately, and how the team's been answering (journeys can't wait days for either):
  // the first three articles read 2, 5 and 3 times; five conversations answered in 10 to 50 minutes.
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  try {
    for (const [i, views] of [2, 5, 3].entries()) {
      await db.query(
        `INSERT INTO article_view_day ("articleId", day, views) SELECT a.id, (now() AT TIME ZONE 'UTC')::date, $3 FROM article a JOIN project p ON p.id = a."projectId" WHERE p.slug = $1 AND a.slug = $2`,
        [slug, articles[i], views],
      );
    }
    for (const [i, minutes] of [10, 20, 30, 40, 50].entries()) {
      await db.query(
        `WITH c AS (
           INSERT INTO conversation (id, "projectId", number, subject, origin, "updatedAt", "createdAt")
           SELECT gen_random_uuid()::text, id, $2, 'Help', 'WIDGET', now(), now() - interval '1 day' FROM project WHERE slug = $1 RETURNING id, "projectId", "createdAt")
         INSERT INTO conversation_message (id, "projectId", "conversationId", author, channel, body, "createdAt")
         SELECT gen_random_uuid()::text, "projectId", id, 'USER'::"MessageAuthor", 'WIDGET'::"MessageChannel", 'Hi', "createdAt" FROM c
         UNION ALL SELECT gen_random_uuid()::text, "projectId", id, 'TEAM'::"MessageAuthor", 'APP'::"MessageChannel", 'Hello', "createdAt" + make_interval(mins => $3) FROM c`,
        [slug, i + 1, minutes],
      );
    }
    await db.query(`UPDATE project SET "conversationCount" = 5 WHERE slug = $1`, [slug]);
  } finally {
    await db.end();
  }

  // A visitor the page doesn't sign in: writing to the team, then the help card with the most read three under its box.
  // In UTC, as the office hours below, so their day reads the same.
  const visitor = await (await browser.newContext({ timezoneId: "UTC" })).newPage();
  await visitor.goto(sitePage("customer.localhost", slug));
  const launcher = visitor.getByRole("button", { name: "Feedback" });
  await launcher.click();
  const widget = visitor.frameLocator('iframe[title="Feedback"]');
  const tabs = widget.getByRole("navigation", { name: "Widget" });
  await expect(widget.getByText("Hi there 👋")).toBeVisible();
  // The help card's top only looks like a search box: one link, its words in its name. Under it, the most read first.
  const helpCard = widget.getByRole("link", { name: "Search for help Ask a question…" });
  await expect(widget.getByRole("searchbox")).toHaveCount(0);
  const suggested = widget.getByRole("list", { name: "Suggested articles" });
  await expect(suggested.getByRole("link")).toHaveText(["Exporting your data", "Billing", "Inviting your team"]);
  // Home's sections rise into place as the panel opens, each a moment after the one above (globals.css'
  // widget-panel-rise): measured once they're there. Mid-rise each is moved by its own fraction of a pixel, and its
  // size can read a hair off another's.
  await widget.locator("body").evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation instanceof CSSAnimation && animation.animationName === "widget-panel-rise")
        .map((animation) => animation.finished),
    ),
  );
  // The rows reach the card's sides and the last its bottom, so a hover fills it to its rounded corners.
  const [lastRow, searchCard] = await suggested.getByRole("link").last().evaluate((link) => [link.getBoundingClientRect().toJSON(), link.closest("ul")!.parentElement!.getBoundingClientRect().toJSON()]);
  expect([lastRow.left, lastRow.right, lastRow.bottom]).toEqual([searchCard.left, searchCard.right, searchCard.bottom]);
  const message = widget.getByRole("link", { name: /Send us a message/ });
  await expect(message).toContainText("Usually replies in under an hour");
  // The team's faces: Olive's, the only one.
  await expect(message.locator('[data-slot="avatar"]')).toHaveCount(1);
  const top = async (locator: Locator) => (await locator.boundingBox())!.y;
  expect(await top(message)).toBeLessThan(await top(helpCard));
  // The two boxes match: the same height, each a plain icon at its end.
  const box = (card: Locator) => card.locator("span.border-input").evaluate((element) => element.getBoundingClientRect().height);
  expect(await box(message)).toBe(await box(helpCard));
  await expect(widget.getByRole("region", { name: "Your ideas" })).toHaveCount(0);
  await checkpoint(visitor, "widget-home");
  await visitor.emulateMedia({ colorScheme: "dark" });
  await checkpoint(visitor, "widget-home-dark");
  await visitor.setViewportSize({ width: 390, height: 844 });
  await checkpoint(visitor, "widget-home-phone-dark");
  await visitor.emulateMedia({ colorScheme: "light" });
  // The greeting scrolls away with the cards: only the logo row and Close stay put.
  await visitor.setViewportSize({ width: 390, height: 480 });
  await widget.locator("[data-widget-scroll]").evaluate((panel) => panel.scrollTo(0, panel.scrollHeight));
  await expect(widget.getByText("Hi there 👋")).not.toBeInViewport();
  await expect(widget.getByRole("button", { name: "Close" })).toBeInViewport();
  await visitor.setViewportSize({ width: 1280, height: 720 });

  // A suggested article opens in the Help center.
  await suggested.getByRole("link", { name: "Billing" }).click();
  await expect(widget.getByRole("article", { name: "Billing" }).getByText("All about billing.")).toBeVisible();
  // Reading it, no tab bar: its way back is to Home, where it was opened from.
  await expect(tabs).toHaveCount(0);
  await widget.getByRole("link", { name: "Home" }).click();
  await expect(tabs.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  // The help card opens Help with the caret in its search; results come as the visitor types.
  await helpCard.click();
  const search = widget.getByRole("searchbox", { name: "Search the help center" });
  await expect(search).toBeFocused();
  await checkpoint(visitor, "widget-help-search-focused");
  await visitor.keyboard.type("webhooks");
  await widget.getByRole("list", { name: "Search results" }).getByRole("link", { name: "Webhooks" }).click();
  // On a phone, at the bottom of a long article, its way back is still in view: pinned at the top of what scrolls.
  await visitor.setViewportSize({ width: 390, height: 700 });
  const back = widget.getByRole("link", { name: "Search results" });
  await expect(widget.getByText("The last word on webhooks.")).toBeAttached();
  await backPinned(back);
  await expect(widget.getByText("The last word on webhooks.")).toBeInViewport();
  // A heading scrolled to (as from "In this article", or a link the keyboard reaches) lands below the pinned row, not under it.
  const retries = widget.getByRole("heading", { name: "Retries" });
  const clear = await retries.evaluate(
    (heading, link) => {
      heading.scrollIntoView();
      return heading.getBoundingClientRect().top - link!.parentElement!.getBoundingClientRect().bottom;
    },
    await back.elementHandle(),
  );
  expect(clear).toBeGreaterThanOrEqual(0);
  await checkpoint(visitor, "widget-article-phone-scrolled");
  await visitor.emulateMedia({ colorScheme: "dark" });
  await checkpoint(visitor, "widget-article-phone-scrolled-dark");
  await visitor.emulateMedia({ colorScheme: "light" });
  await visitor.setViewportSize({ width: 1280, height: 720 });
  await back.click();
  await tabs.getByRole("link", { name: "Home" }).click();
  // Home's message card only looks like a box: it opens a new message on a screen of its own, no tabs, the team's faces,
  // when they usually reply and the box at the bottom with the focus in it; Back goes to Home.
  // Its box's words are in its name, so voice control's "click Write a message" finds it.
  await expect(widget.getByRole("link", { name: /Write a message…/ })).toHaveAttribute("href", /tab=messages&new=1&from=home/);
  await message.click();
  const newMessage = widget.getByRole("region", { name: "What can we help you with?" });
  await expect(widget.locator("header p")).toHaveText("New message");
  await expect(newMessage).toContainText("Usually replies in under an hour");
  await expect(newMessage.locator('[data-slot="avatar"]')).toHaveCount(1);
  await expect(tabs).toHaveCount(0);
  // Someone new writes first: the focus in the box, nothing asked of them above it.
  await expect(widget.getByRole("textbox", { name: "Message" })).toBeFocused();
  expect(await top(newMessage)).toBeLessThan(await top(widget.getByRole("textbox", { name: "Message" })));
  // Under the box, one small line for someone who has written before.
  await expect(widget.getByText("to see your past conversations.")).toBeVisible();
  await checkpoint(visitor, "widget-new-message");
  await visitor.emulateMedia({ colorScheme: "dark" });
  await checkpoint(visitor, "widget-new-message-dark");
  await visitor.setViewportSize({ width: 390, height: 844 });
  await checkpoint(visitor, "widget-new-message-phone-dark");
  await visitor.emulateMedia({ colorScheme: "light" });
  await visitor.setViewportSize({ width: 1280, height: 720 });
  await widget.getByRole("link", { name: "Home" }).click();
  await expect(tabs.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  // A new message from Messages: when the team usually replies, atop it.
  await tabs.getByRole("link", { name: "Messages" }).click();
  await widget.getByRole("button", { name: "New message" }).click();
  const theTeam = widget.getByRole("region", { name: "What can we help you with?" });
  await expect(theTeam).toContainText("Usually replies in under an hour");
  // Away: office hours open only for a minute at midnight three days on (UTC), so closed now whatever the clock says;
  // Messages says when they're back, in the visitor's day and clock, in place of the usual reply time.
  const today = new Date();
  const backDay = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 3));
  const weekday = new Intl.DateTimeFormat("en", { timeZone: "UTC", weekday: "long" }).format(backDay);
  const day = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][backDay.getUTCDay()]!;
  await api("/office-hours", { hours: { timeZone: "UTC", days: { [day]: [{ start: "00:00", end: "00:01" }] } } }, "PATCH");
  // Home's "Send us a message" says so too.
  const reopenMessages = async (line: string) => {
    await widget.getByRole("link", { name: "Messages" }).click();
    await tabs.getByRole("link", { name: "Home" }).click();
    await expect(message).toContainText(line);
    await tabs.getByRole("link", { name: "Messages" }).click();
    await widget.getByRole("button", { name: "New message" }).click();
  };
  await reopenMessages(`Back ${weekday} at 12:00 AM`);
  await expect(theTeam).toContainText(`Back ${weekday} at 12:00 AM`);
  await expect(theTeam).not.toContainText("Usually replies");
  await expect(widget.locator('[data-slot="skeleton"]')).toHaveCount(0);
  await checkpoint(visitor, "widget-messages-away");
  await visitor.emulateMedia({ colorScheme: "dark" });
  await checkpoint(visitor, "widget-messages-away-dark");
  await visitor.emulateMedia({ colorScheme: "light" });
  // Always open again: the usual reply time on the next read.
  await api("/office-hours", { hours: null }, "PATCH");
  await reopenMessages("Usually replies in under an hour");
  await expect(theTeam).toContainText("Usually replies in under an hour");
  await widget.getByRole("link", { name: "Messages" }).click();

  // Their first message, written from Home's card (to the team: the AI's first answers have their own journey): once
  // it's sent, the conversation opens in Messages.
  await api("/ai-first", { widget: false }, "PATCH");
  // Back while they're asked where to reply: nothing is sent.
  const starts: string[] = [];
  const recordStart = (request: Request) => void (new URL(request.url()).pathname === "/api/trpc/widgetMessages.start" && starts.push(request.url()));
  visitor.on("request", recordStart);
  await tabs.getByRole("link", { name: "Home" }).click();
  await message.click();
  await widget.getByRole("textbox", { name: "Message" }).fill("Never sent");
  await widget.getByRole("button", { name: "Send" }).click();
  await expect(widget.getByRole("textbox", { name: "Where should we reply?" })).toBeFocused();
  await checkpoint(visitor, "widget-new-message-email");
  await visitor.emulateMedia({ colorScheme: "dark" });
  await checkpoint(visitor, "widget-new-message-email-dark");
  await visitor.emulateMedia({ colorScheme: "light" });
  await widget.getByRole("link", { name: "Home" }).click();
  await expect(tabs.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  visitor.off("request", recordStart);
  expect(starts).toEqual([]);
  await message.click();
  await widget.getByRole("textbox", { name: "Message" }).fill("Can I export to CSV?");
  await widget.getByRole("button", { name: "Send" }).click();
  await widget.getByRole("textbox", { name: "Where should we reply?" }).fill(`e2e-visitor-${slug}@example.com`);
  await widget.getByRole("button", { name: "Send" }).click();
  await expect(widget.getByRole("list", { name: "Messages" })).toContainText("Can I export to CSV?");
  // The focus stays in Messages, not dropped to the panel's body as the address catches up (its header is the
  // conversation's then: Back to Messages' list, not Home).
  const toList = widget.getByRole("link", { name: "Messages" });
  await expect(toList).toBeVisible();
  await expect(widget.getByRole("region", { name: "Messages" })).toBeFocused();
  // Back to Home while the next one is on its way: it's sent, and the panel stays at Home.
  let sendStarted!: () => void;
  const sending = new Promise<void>((resolve) => (sendStarted = resolve));
  let releaseSend!: () => void;
  const sendHeld = new Promise<void>((resolve) => (releaseSend = resolve));
  const isStart = (url: URL) => url.pathname === "/api/trpc/widgetMessages.start";
  await visitor.route(isStart, async (route) => {
    sendStarted();
    await sendHeld;
    await route.fallback();
  });
  await toList.click();
  await tabs.getByRole("link", { name: "Home" }).click();
  await message.click();
  await widget.getByRole("textbox", { name: "Message" }).fill("And to Excel?");
  // Back again, their address is the one they gave, which they may change.
  await widget.getByRole("button", { name: "Send" }).click();
  await expect(widget.getByRole("textbox", { name: "Where should we reply?" })).toHaveValue(`e2e-visitor-${slug}@example.com`);
  // Every address the panel asks for from here: a late send opening its conversation would ask for one.
  const opened: string[] = [];
  const recordOpened = (request: Request) => void (new URL(request.url()).searchParams.has("conversation") && opened.push(request.url()));
  visitor.on("request", recordOpened);
  await widget.getByRole("button", { name: "Send" }).click();
  await sending;
  await widget.getByRole("link", { name: "Home" }).click();
  await expect(tabs.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  const sent = visitor.waitForResponse((response) => isStart(new URL(response.url())));
  releaseSend();
  await sent;
  await visitor.unroute(isStart);
  await tabs.getByRole("link", { name: "Messages" }).click();
  await expect(widget.getByRole("list", { name: "Conversations" }).getByRole("listitem")).toHaveCount(2);
  visitor.off("request", recordOpened);
  expect(opened).toEqual([]);

  // Someone the page signs in posts an idea; the team plans it.
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  ssoSecrets.set(slug, await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText());
  const sam = await (await browser.newContext()).newPage();
  await sam.goto(sitePage("customer.localhost", slug));
  await sam.getByRole("button", { name: "Feedback" }).click();
  const samWidget = sam.frameLocator('iframe[title="Feedback"]');
  await expect(samWidget.getByText("Hi Sam 👋")).toBeVisible();
  // No messages yet: that, and New message (whose screen says when the team usually replies, as Home does).
  await samWidget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Messages" }).click();
  await expect(samWidget.getByText("No messages yet")).toBeVisible();
  await expect(samWidget.getByRole("button", { name: "New message" })).toBeVisible();
  await checkpoint(sam, "widget-messages-empty-replies");
  await sam.setViewportSize({ width: 390, height: 844 });
  await checkpoint(sam, "widget-messages-empty-phone");
  await sam.setViewportSize({ width: 1280, height: 720 });
  await samWidget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await samWidget.getByRole("button", { name: "Share an idea" }).click();
  await expect(samWidget.getByText("Posting as Sam from Acme")).toBeVisible();
  await samWidget.getByLabel("Title").fill("Dark mode");
  await samWidget.getByRole("button", { name: "Post", exact: true }).click();
  await expect(samWidget.getByText("Feedback posted")).toBeVisible();
  await api("/posts/1", { status: "planned" }, "PATCH");

  // Back on Home, Sam is greeted and told; the news opens the idea in the panel, Back returning to Home.
  await samWidget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Home" }).click();
  await expect(samWidget.getByText("Hi Sam 👋")).toBeVisible();
  const yours = samWidget.getByRole("region", { name: "Your ideas" });
  const news = yours.getByRole("link", { name: /Dark mode/ });
  // As Home's other ideas cards: where it stands (and since when) over the title, its votes on the right; See all opens their own.
  await expect(news).toHaveText(/^Planned.*Dark mode.*1 vote$/);
  await expect(news.locator("time")).toBeVisible();
  await expect(yours.getByRole("link", { name: "See all" })).toHaveAttribute("href", "/widget?tab=feedback&sort=mine");
  await expect(news).toHaveAttribute("href", "/widget?tab=feedback&post=1&from=home");
  await expect(news).not.toHaveAttribute("target");
  await news.scrollIntoViewIfNeeded();
  // Shot without the "Feedback posted" toast, which may still be showing.
  await checkpoint(sam, "widget-home-signed-in", { toasts: false });
  await sam.emulateMedia({ colorScheme: "dark" });
  await checkpoint(sam, "widget-home-signed-in-dark", { toasts: false });
  await sam.setViewportSize({ width: 390, height: 844 });
  await checkpoint(sam, "widget-home-signed-in-phone", { toasts: false });
  await sam.emulateMedia({ colorScheme: "light" });
  await sam.setViewportSize({ width: 1280, height: 720 });
  await news.click();
  await expect(samWidget.getByRole("heading", { name: "Dark mode", exact: true })).toBeVisible();
  await samWidget.getByRole("link", { name: "Home", exact: true }).click();
  await expect(samWidget.getByText("Hi Sam 👋")).toBeVisible();
  // Feedback's ideas say where they stand once that isn't just open: Dark mode is planned.
  await samWidget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await samWidget.getByRole("button", { name: "Share an idea" }).click();
  await expect(samWidget.getByText("Posting as Sam from Acme")).toBeVisible();
  await samWidget.getByRole("link", { name: "Back" }).click();
  const trending = samWidget.getByRole("region", { name: "Ideas", exact: true }).getByRole("listitem").filter({ hasText: "Dark mode" });
  // As the portal's board shows it: the status's icon and name in its colour, above the title.
  await expect(trending.getByText("Planned")).toHaveCSS("color", await trending.getByText("Planned").evaluate((el) => getComputedStyle(el.querySelector("svg")!).color));
  await checkpoint(sam, "widget-feedback-status", { toasts: false });
  await samWidget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Home" }).click();
  await expect(news).toBeVisible();
  // Sam opens a new message from Home's card (it takes files); Back goes to Home.
  await samWidget.getByRole("link", { name: /^Send us a message/ }).click();
  await expect(samWidget.getByRole("button", { name: "Attach files" })).toBeVisible();
  await expect(samWidget.getByRole("textbox", { name: "Message" })).toBeFocused();
  await samWidget.getByRole("link", { name: "Home" }).click();
  await expect(news).toBeVisible();

  // The page signs Sam out, or someone else in: Home never shows Sam's greeting or ideas after that,
  // not even while the panel acts on it, or while the page is slow to say who's here.
  const greeting = samWidget.getByText("Hi Sam 👋");
  const ideas = samWidget.getByRole("region", { name: "Your ideas" });
  let holding = false;
  const held: (() => void)[] = [];
  await sam.route(
    PANEL_CALLS,
    async (route) => {
      // The panel's own calls (signing out and in, its lists and news), not Messages'.
      if (holding && ["widgetSession.signIn", "widgetSession.signOut", "widgetIdeas.list", "widgetIdeas.news"].some((call) => callsTrpc(route.request(), call))) {
        await new Promise<void>((resolve) => held.push(resolve));
      }
      await route.fallback();
    },
  );
  const letGo = () => {
    holding = false;
    held.splice(0).forEach((resolve) => resolve());
  };
  type Identify = { Tuti: { identify(getToken: () => string | null | Promise<string>): void } };
  const signSamIn = () => sam.evaluate((slug) => (window as unknown as Identify).Tuti.identify(() => fetch(`/token/${slug}`).then((r) => r.text())), slug);
  // With Home open.
  holding = true;
  await sam.evaluate(() => (window as unknown as Identify).Tuti.identify(() => null));
  await expect(samWidget.getByText("Hi there 👋")).toBeVisible();
  await expect(greeting).toHaveCount(0);
  await expect(ideas).toHaveCount(0);
  letGo();
  // Signed in again, on Home.
  await signSamIn();
  await expect(greeting).toBeVisible();
  await expect(ideas).toBeVisible();
  // What Sam writes in a new message is Sam's: the page signing Sam out before it's sent leaves the next person's empty.
  await samWidget.getByRole("link", { name: /^Send us a message/ }).click();
  // Sam's own new message (it takes files), once the page's sign-in is traded.
  await expect(samWidget.getByRole("button", { name: "Attach files" })).toBeVisible();
  await samWidget.getByRole("textbox", { name: "Message" }).fill("Refund for order 1234");
  await sam.evaluate(() => (window as unknown as Identify).Tuti.identify(() => null));
  // Someone new's box now: no files before their first message.
  await expect(samWidget.getByRole("button", { name: "Attach files" })).toHaveCount(0);
  await expect(samWidget.getByRole("textbox", { name: "Message" })).toHaveValue("");
  await signSamIn();
  await samWidget.getByRole("link", { name: "Home" }).click();
  await expect(greeting).toBeVisible();
  await expect(ideas).toBeVisible();
  // While another tab is open the page signs Sam out, then its app is slow to say who's here: back on
  // Home, Sam isn't shown while it's asked again.
  await samWidget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await samWidget.getByRole("button", { name: "Share an idea" }).click();
  await expect(samWidget.getByText("Posting as Sam from Acme")).toBeVisible();
  await sam.evaluate(() => (window as unknown as Identify).Tuti.identify(() => null));
  await expect(samWidget.getByText("Posting as Sam from Acme")).toHaveCount(0);
  // The open form goes signed out: no details box, and its button says so, signing in on the portal in a new tab.
  await expect(samWidget.getByRole("textbox", { name: "Details" })).toHaveCount(0);
  const [signIn] = await Promise.all([sam.waitForEvent("popup"), samWidget.getByRole("button", { name: "Sign in to post" }).click()]);
  await signIn.waitForURL(/\/sign-in\?/);
  await signIn.close();
  await sam.evaluate(() => (window as unknown as Identify).Tuti.identify(() => new Promise<string>(() => {})));
  await samWidget.getByRole("link", { name: "Back" }).click();
  await samWidget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Home" }).click();
  await expect(samWidget.getByText("Hi there 👋")).toBeVisible();
  await expect(greeting).toHaveCount(0);
  await expect(ideas).toHaveCount(0);
});

test("an off product's tab goes from the widget, with Home's way into it, the others staying; with every product off, Home is left", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/support", { inbox: true }, "PATCH");
  const article = await api("/articles", { title: "Billing", body: "All about billing." });
  await api(`/articles/${article.slug}/publish`, {});
  const entry = await api("/changelog", { title: "Dark mode is here", body: "Switch themes from your profile menu." });
  await api(`/changelog/${entry.number}/publish`, {});

  // A new visitor each time (the launcher's own read is cached for a minute), at Home.
  let visitor: Page;
  const widget = () => visitor.frameLocator('iframe[title="Feedback"]');
  const tabs = () => widget().getByRole("navigation", { name: "Widget" });
  const open = async () => {
    visitor = await (await browser.newContext()).newPage();
    await visitor.goto(sitePage("customer.localhost", slug));
    await visitor.getByRole("button", { name: /^Feedback/ }).click();
    await expect(widget().getByText("How can we help?")).toBeVisible();
  };
  await open();
  await expect(tabs().getByRole("link")).toHaveText(["Home", "Feedback", "Updates", "Help", "Messages"]);
  // Home's cards: writing to the team, searching for help, sharing feedback, the latest update.
  const card = (name: RegExp) => widget().getByRole("link", { name });
  // Share feedback: one row, its tile, name and chevron; it reaches the card's edges, so its hover fills the card.
  await expect(card(/^Share feedback/)).toHaveText("Share feedback");
  const [row, edges] = await card(/^Share feedback/).evaluate((link) => [link.getBoundingClientRect().toJSON(), link.parentElement!.getBoundingClientRect().toJSON()]);
  expect(row).toEqual(edges);
  // Reached from the keyboard, its focus ring is inside it, where the card's rounded edge doesn't clip it.
  await card(/^Share feedback/).focus();
  await visitor!.keyboard.press("Shift+Tab");
  await visitor!.keyboard.press("Tab");
  await expect(card(/^Share feedback/)).toBeFocused();
  await expect(card(/^Share feedback/)).toHaveCSS("box-shadow", /inset/);
  const latestCard = widget().getByRole("region", { name: "Latest update" });
  await expect(latestCard).toContainText("Dark mode is here");
  await expect(latestCard).toContainText("See all");
  const top = async (locator: Locator) => (await locator.boundingBox())!.y;
  const order = [card(/^Send us a message/), card(/^Search for help/), card(/^Share feedback/), latestCard];
  for (const [i, locator] of order.slice(1).entries()) {
    expect(await top(order[i]!)).toBeLessThan(await top(locator));
  }
  await checkpoint(visitor!, "widget-home-cards");
  await card(/^Share feedback/).hover();
  await checkpoint(visitor!, "widget-home-share-feedback-hover");
  await card(/^Share feedback/).click();
  await expect(tabs().getByRole("link", { name: "Feedback" })).toHaveAttribute("aria-current", "page");
  // The open tab's label stays on one line like the others (it once wrapped only while open).
  await tabs().getByRole("link", { name: "Help" }).click();
  await expect(tabs().getByRole("link", { name: "Help" })).toHaveAttribute("aria-current", "page");
  // Its label, not the link: the bar stretches every link to its tallest.
  const heights = await tabs().getByRole("link").locator("span:last-child").evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().height));
  expect(new Set(heights).size).toBe(1);
  await checkpoint(visitor!, "widget-help-tab-open");
  await tabs().getByRole("link", { name: "Home" }).click();
  // Its See all opens Updates.
  await latestCard.getByRole("link", { name: /^See all/ }).click();
  await expect(tabs().getByRole("link", { name: "Updates" })).toHaveAttribute("aria-current", "page");
  await expect(widget().getByRole("heading", { name: "Dark mode is here" })).toBeVisible();

  // Feedback and Help center switched off (Project.productsOff; Project › General's switches come later): their tabs and
  // Home's search and "Share an idea" go; Messages and Updates stay.
  const switchOff = (products: string[]) => query(`UPDATE project SET "productsOff" = $2::"Product"[] WHERE slug = $1`, [slug, products]);
  await switchOff(["FEEDBACK", "HELP_CENTER"]);
  await open();
  await expect(tabs().getByRole("link")).toHaveText(["Home", "Updates", "Messages"]);
  await expect(widget().getByRole("region", { name: "Latest update" })).toBeVisible();
  await expect(widget().getByRole("link", { name: /Send us a message/ })).toBeVisible();
  await expect(widget().getByRole("link", { name: /^Search for help/ })).toHaveCount(0);
  await expect(widget().getByRole("link", { name: /Share feedback/ })).toHaveCount(0);
  await checkpoint(visitor!, "widget-feedback-help-center-off");

  // Messages alone: its card, then the team's quick links as rows; the changelog off takes Updates' tab too.
  await api("/widget", { links: [{ label: "Status", url: "https://status.example.com" }] }, "PATCH");
  await switchOff(["FEEDBACK", "HELP_CENTER", "CHANGELOG"]);
  await open();
  await expect(tabs().getByRole("link")).toHaveText(["Home", "Messages"]);
  await expect(widget().getByRole("region", { name: "Latest update" })).toHaveCount(0);
  const status = widget().getByRole("navigation", { name: "Quick links" }).getByRole("link", { name: "Status" });
  expect((await widget().getByRole("link", { name: /^Send us a message/ }).boundingBox())!.y).toBeLessThan((await status.boundingBox())!.y);
  await expect(widget().getByRole("link", { name: /^Send us a message/ })).toContainText("Write a message…");
  await checkpoint(visitor!, "widget-home-messages-only");

  // Every product off: Home alone, its greeting and heading.
  await switchOff(["FEEDBACK", "HELP_CENTER", "INBOX", "CHANGELOG"]);
  await open();
  await expect(tabs().getByRole("link")).toHaveText(["Home"]);
  await expect(widget().getByRole("region", { name: "Latest update" })).toHaveCount(0);
  await expect(widget().getByRole("link", { name: /^Send us a message/ })).toHaveCount(0);
  await checkpoint(visitor!, "widget-every-product-off");
});

test("someone who emailed the team sees that conversation in the widget's Messages once the customer's site signs them in, and answers it there", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  ssoSecrets.set(slug, await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText());
  await turnOnMessages(owner, slug);
  await owner.goto(`/app/${slug}/settings/support`);
  const supportAddress = `support@${slug}.${SUPPORT_EMAIL_DOMAIN}`;
  await owner.goto(`/app/${slug}/settings/email`);
  await expect(owner.getByText(supportAddress).first()).toBeVisible();

  // Sam emails the team before the customer's app has ever signed them in to the widget, and the team answers.
  await receive(supportAddress, rawEmail(`Sam <${samEmail(slug)}>`, "Invoice missing", "Where's my October invoice?"));
  await owner.goto(`/app/${slug}/inbox/1`);
  await owner.getByRole("textbox", { name: "Reply" }).fill("It's under Billing → Invoices.");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1$`));
  await expect(owner.getByRole("list", { name: "Messages" }).getByRole("listitem")).toHaveCount(2);

  // On the customer's site, which signs Sam in with that address: the emailed conversation is in Messages.
  const sam = await (await browser.newContext()).newPage();
  await sam.goto(sitePage("customer.localhost", slug));
  await sam.getByRole("button", { name: "Feedback" }).click();
  const widget = sam.frameLocator('iframe[title="Feedback"]');
  await widget.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Messages" }).click();
  const conversations = widget.getByRole("list", { name: "Conversations" });
  await expect(conversations).toContainText("Olive Owner");
  await expect(conversations).toContainText("It's under Billing → Invoices.");
  await checkpoint(sam, "widget-emailed-conversation");

  // Opened: the email and the reply; replies still go to Sam's address.
  await widget.getByRole("button", { name: /It's under Billing → Invoices\./ }).click();
  const messages = widget.getByRole("list", { name: "Messages" }).getByRole("listitem");
  await expect(messages).toHaveCount(2);
  await expect(messages.first()).toContainText("Where's my October invoice?");
  await widget.getByRole("textbox", { name: "Reply" }).fill("Found it, thanks!");
  await widget.getByRole("button", { name: "Send" }).click();
  await expect(messages).toHaveCount(3);
  await expect(widget.getByText(/^We'll reply here/)).toHaveText("We'll reply here, or by email if you've left");
  await checkpoint(sam, "widget-emailed-conversation-answered");

  // The team sees Sam's answer in the same conversation, still with the address, and its reply reaches the open widget live.
  await expect(owner.getByRole("list", { name: "Messages" }).getByRole("listitem")).toHaveCount(3, { timeout: 4_000 });
  await expect(owner.getByRole("list", { name: "Messages" }).getByRole("listitem").last()).toContainText("Found it, thanks!");
  await owner.getByRole("textbox", { name: "Reply" }).fill("Glad to help.");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(messages).toHaveCount(4, { timeout: 4_000 });
  await checkpoint(owner, "inbox-emailed-conversation-answered-in-widget");
});

test("on a public portal, an announcement for some reader groups lights the launcher for someone the customer's site signs in who's in one, not for anyone else", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/access-sign-in`);
  await owner.getByRole("switch", { name: "Single sign-on" }).click();
  ssoSecrets.set(slug, await owner.getByRole("alert").filter({ hasText: "Copy your secret key now" }).locator("code").innerText());
  const key = await createApiKey(owner, slug, "Widget groups test");
  const api = async (path: string, body: object) => {
    const response = await fetch(`${APP_URL}/api/v1${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.ok).toBe(true);
  };
  // Sam (the user the customer's site signs in) is an enterprise customer; the only announcement is for them.
  await api("/users", { users: [{ id: "app-user-7", properties: { plan: "enterprise" } }] });
  await api("/groups", { name: "Enterprise", conditions: [{ property: "plan", op: "is", value: "enterprise" }] });
  await api("/changelog", { title: "Audit log export", body: "Download your audit log as CSV.", groups: ["enterprise"] });
  await api("/changelog/1/publish", {});

  const site = sitePage("customer.localhost", slug);
  const page = await (await browser.newContext()).newPage();
  await page.goto(site);
  await expect(page.getByRole("button", { name: "Feedback" })).toHaveAttribute("aria-label", "Feedback, new updates");
  await checkpoint(page, "widget-new-for-group");

  // On another plan, Sam isn't in the group: nothing new for them.
  await api("/users", { users: [{ id: "app-user-7", properties: { plan: "free" } }] });
  // Once their own answer is back (the launcher shows before it), nothing is new.
  const other = await (await browser.newContext()).newPage();
  const asked = other.waitForResponse((response) => response.url().includes("/api/widget/seen") && response.request().method() === "GET");
  await other.goto(site);
  expect(((await (await asked).json()) as { latest: string | null }).latest).toBeNull();
  // The status the script settles on (Tuti.on("unseen") tells it once it's known, which is after that answer is applied).
  const unseen = await other.evaluate(
    () => new Promise<boolean>((done) => (window as unknown as { Tuti: { on(event: "unseen", callback: (unseen: boolean) => void): void } }).Tuti.on("unseen", done)),
  );
  expect(unseen).toBe(false);
  await expect(other.getByRole("button", { name: "Feedback" })).toHaveAttribute("aria-label", "Feedback");
});

/** A visitor nobody signed in opens the widget on the customer's site, at Feedback. */
async function openGuestFeedback(page: Page, slug: string) {
  await page.goto(sitePage("customer.localhost", slug));
  await page.getByRole("button", { name: "Feedback" }).click();
  const panel = page.frameLocator('iframe[title="Feedback"]');
  await panel.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  return panel;
}

test("with guests on, a visitor nobody signed in votes and posts from the widget as a guest, and sees their held post waiting", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await (await apiFor(owner, slug))("/posts", { board: "feature-requests", title: "Dark mode" });
  // Settings → Feedback's switch is guest-settings.spec.ts's; guests' posts are held, as by default.
  await query(`UPDATE project SET "guestsOn" = true WHERE slug = $1`, [slug]);

  // The first vote asks for a name and email, both optional (signing in instead is in a new tab).
  const visitor = await (await browser.newContext()).newPage();
  const panel = await openGuestFeedback(visitor, slug);
  const ideas = panel.getByRole("region", { name: "Ideas" });
  const darkMode = ideas.getByRole("listitem").filter({ hasText: "Dark mode" });
  await darkMode.getByRole("button", { name: "Upvote (1 vote)" }).click();
  const asking = panel.getByRole("dialog", { name: "Vote as a guest" });
  // No signing in instead: the customer's page signs people in to the widget (below).
  await expect(asking.getByRole("link", { name: "Sign in" })).toHaveCount(0);
  await asking.getByLabel("Name (optional)").fill("Sam Guest");
  await checkpoint(visitor, "widget-vote-as-guest", { fullPage: false });
  // The count shows at once; the vote's answer makes them a known guest.
  const voted = visitor.waitForResponse((response) => callsTrpc(response.request(), "votes.set"));
  await asking.getByRole("button", { name: "Upvote" }).click();
  await expect(darkMode.getByRole("button", { name: "Remove vote (2 votes)" })).toBeVisible();
  expect((await voted).ok()).toBe(true);

  // Known now: posting asks nothing more. Their post is held, and says so to them. (The search's field and the filters'
  // row open, for the toast.)
  await panel.getByRole("button", { name: "Search" }).click();
  await panel.getByRole("button", { name: "Filter" }).click();
  await panel.getByRole("button", { name: "Share an idea" }).click();
  const suggest = panel.getByRole("region", { name: "New idea" });
  await suggest.getByLabel("Title").fill("Offline mode");
  await expect(suggest.getByLabel("Name (optional)")).toBeHidden();
  await panel.getByRole("button", { name: "Post", exact: true }).click();
  await expect(panel.getByText("Sent for approval")).toBeVisible();
  // The toast shows below the panel's header and the filters' row (under the search's field here), so Filter, Close and
  // the pills take clicks meanwhile.
  const header = await panel.locator("main > header").boundingBox();
  const pills = await panel.getByRole("group", { name: "Filter" }).boundingBox();
  // (Where the toasts start: the toast itself slides in from above.)
  const toasts = await panel.locator('[data-sonner-toaster][data-y-position="top"]').boundingBox();
  expect(toasts!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
  // (Under the row once the row, back with the list, has said where it ends.)
  await expect.poll(async () => (await panel.locator('[data-sonner-toaster][data-y-position="top"]').boundingBox())?.y).toBeGreaterThanOrEqual(pills!.y + pills!.height);
  const offline = ideas.getByRole("listitem").filter({ hasText: "Offline mode" });
  await expect(offline.getByText("Waiting for approval")).toBeVisible();
  // The list is back, with nothing more to render: the row says where it ends when its size changes on its own (its
  // pills wrapping as their font comes), made taller here. (What the toasts' place is worked out from, checked above:
  // the toast itself may be gone by now.)
  const row = panel.getByRole("group", { name: "Filter" });
  await row.evaluate((element) => (element.style.minHeight = "6rem"));
  await expect
    .poll(() => row.evaluate((element) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--widget-filters-bottom")) - element.getBoundingClientRect().bottom))
    .toBe(0);
  await row.evaluate((element) => (element.style.minHeight = ""));
  // Not a link: on the portal, in a new tab, they aren't this guest, so its page isn't theirs to open.
  await expect(offline).toContainText("Offline mode");
  await expect(offline.getByRole("link")).toHaveCount(0);
  await checkpoint(visitor, "widget-held-post", { toasts: false });
  await panel.getByRole("searchbox", { name: "Search ideas" }).press("Escape");
  // Mine: what they posted and voted for.
  await pickFilter(panel, "Sort", "Mine");
  await expect(offline).toBeVisible();
  await expect(darkMode).toBeVisible();
  // On the customer's site, Escape in the search closes the search, not the widget.
  await panel.getByRole("button", { name: "Search" }).click();
  const field = panel.getByRole("searchbox", { name: "Search ideas" });
  await field.fill("offline");
  await field.press("Escape");
  await expect(field).toBeHidden();
  await expect(panel.getByRole("button", { name: "Search" })).toBeFocused();
  await expect(visitor.locator("#tuti-widget")).toBeVisible();

  // Still theirs after a reload: the panel keeps the guest's token.
  await visitor.reload();
  await visitor.getByRole("button", { name: "Feedback" }).click();
  await panel.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await expect(darkMode.getByRole("button", { name: "Remove vote (2 votes)" })).toBeVisible();
  await expect(offline.getByText("Waiting for approval")).toBeVisible();

  // The idea in the panel: their vote, by their token (the page's own read doesn't know a guest). Their comment is held, and
  // says so; the page read again, with votes cast meanwhile, still shows theirs.
  // The browser's cookies gone (the panel's guest token stays, in its storage): the post screen's read no longer knows
  // them as a guest, but the panel does.
  await visitor.context().clearCookies();
  await pickFilter(panel, "Sort", "Mine");
  await darkMode.getByRole("link", { name: "Dark mode" }).click();
  const post = panel.getByRole("article", { name: "Dark mode" });
  await expect(post.getByRole("button", { name: "Remove vote (2 votes)" })).toBeVisible();
  // A known guest here (their vote on the list): neither voting nor commenting asks their name and email again. (Once
  // the panel knows who's here: the vote box waits for that.)
  await expect(post.getByRole("button", { name: "Remove vote (2 votes)" })).toBeEnabled();
  // (Its box in use: a first-time guest's fields show only then.)
  await panel.getByRole("textbox", { name: "Comment" }).click();
  await expect(panel.getByLabel("Name (optional)")).toBeHidden();
  await post.getByRole("button", { name: "Remove vote (2 votes)" }).click();
  await post.getByRole("button", { name: "Upvote (1 vote)" }).click();
  // Saved (the box is disabled while its vote goes), before the count changes below.
  await expect(post.getByRole("button", { name: "Remove vote (2 votes)" })).toBeEnabled();
  await expect(panel.getByRole("dialog", { name: "Vote as a guest" })).toHaveCount(0);
  await query(`UPDATE post SET "voteCount" = 7 WHERE title = 'Dark mode' AND "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
  // Guests' comments held too (Settings → Feedback).
  await query(`UPDATE project SET "moderateComments" = true WHERE slug = $1`, [slug]);
  await panel.getByRole("textbox", { name: "Comment" }).fill("Me too.");
  await panel.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(panel.getByText("Sent for approval")).toBeVisible();
  await expect(post.getByRole("button", { name: "Remove vote (7 votes)" })).toBeVisible();

  // Last (every visitor of the site is then signed in): the customer's page signs Sam in (single sign-on) in the same browser: their vote and held post are the account's.
  const secret = `tsso_${randomUUID()}`;
  await query(`UPDATE project SET "ssoSecret" = $2 WHERE slug = $1`, [slug, secret]);
  ssoSecrets.set(slug, secret);
  await visitor.reload();
  await visitor.getByRole("button", { name: "Feedback" }).click();
  await panel.getByRole("navigation", { name: "Widget" }).getByRole("link", { name: "Feedback" }).click();
  await panel.getByRole("button", { name: "Share an idea" }).click();
  await expect(panel.getByText("Posting as Sam from Acme")).toBeVisible();
  // The form's Back link, to the list (Back).
  await panel.getByRole("link", { name: "Back" }).click();
  await pickFilter(panel, "Sort", "Mine");
  await expect(offline.getByText("Waiting for approval")).toBeVisible();
  await expect(darkMode.getByRole("button", { name: "Remove vote (2 votes)" })).toBeVisible();
  const [author] = await query(`SELECT u.name FROM post p JOIN "user" u ON u.id = p."authorId" WHERE p.title = 'Offline mode' AND p."projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
  expect(author).toEqual({ name: "Sam from Acme" });
  // Theirs, held: it opens in the panel for them (the page's read knows them by the panel's reader cookie).
  await offline.getByRole("link", { name: "Offline mode" }).click();
  await expect(panel.getByRole("article", { name: "Offline mode" })).toBeVisible();
  await panel.getByRole("link", { name: "Back" }).click();
  await expect(panel.getByRole("group", { name: "Filter" }).getByRole("button", { name: /^Sort/ })).toHaveText("Sort Mine");
  // Published but private, theirs: a link for them too, opening it.
  await query(`UPDATE post SET "heldAt" = NULL, visibility = 'PRIVATE' WHERE title = 'Offline mode' AND "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
  await pickFilter(panel, "Sort", "Trending");
  await pickFilter(panel, "Sort", "Mine");
  await expect(offline.getByText("Waiting for approval")).toHaveCount(0);
  await offline.getByRole("link", { name: "Offline mode" }).click();
  await expect(panel.getByRole("article", { name: "Offline mode" })).toBeVisible();
  await panel.getByRole("link", { name: "Back" }).click();

  // The page signs Sam out: their guest is the account's now, so the next vote asks again.
  await visitor.evaluate(() => (window as unknown as { Tuti: { identify(getToken: () => null): void } }).Tuti.identify(() => null));
  await darkMode.getByRole("button", { name: "Upvote (2 votes)" }).click();
  const askedAgain = panel.getByRole("dialog", { name: "Vote as a guest" });
  await expect(askedAgain).toBeVisible();
  const votedAgain = visitor.waitForResponse((response) => callsTrpc(response.request(), "votes.set"));
  await askedAgain.getByRole("button", { name: "Upvote" }).click();
  expect((await votedAgain).ok()).toBe(true);

  // Signed in and straight out again, before the signed-in list comes (held here): asked again all the same.
  let releaseLists!: () => void;
  const listsReleased = new Promise<void>((resolve) => (releaseLists = resolve));
  await visitor.route(PANEL_CALLS, async (route) => {
    if (callsTrpc(route.request(), "widgetIdeas.list")) {
      await listsReleased;
    }
    await route.fallback();
  });
  await panel.getByRole("button", { name: "Share an idea" }).click();
  await visitor.evaluate((path) => (window as unknown as { Tuti: { identify(getToken: () => Promise<string>): void } }).Tuti.identify(() => fetch(path).then((r) => r.text())), `/token/${slug}`);
  await expect(panel.getByText("Posting as Sam from Acme")).toBeVisible();
  await visitor.evaluate(() => (window as unknown as { Tuti: { identify(getToken: () => null): void } }).Tuti.identify(() => null));
  await expect(panel.getByText("Posting as Sam from Acme")).toBeHidden();
  releaseLists();
  await visitor.unroute(PANEL_CALLS);
  await panel.getByRole("link", { name: "Back" }).click();
  // A new guest again: Trending, no Mine (theirs went to the account), and the vote asks.
  const upvote = darkMode.getByRole("button", { name: /^Upvote/ });
  await expect(upvote).toBeVisible();
  await upvote.click();
  await expect(askedAgain).toBeVisible();
  await visitor.context().close();
});

test("with guests on, a first-time guest on a phone posts with their name and email in the form, their held post theirs alone; another's comment box asks for theirs once it's in use", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await (await apiFor(owner, slug))("/posts", { board: "feature-requests", title: "Dark mode" });
  await query(`UPDATE project SET "guestsOn" = true WHERE slug = $1`, [slug]);

  // A visitor on a phone: their first post asks for a name and email in the form.
  const other = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const otherPanel = await openGuestFeedback(other, slug);
  const otherIdeas = otherPanel.getByRole("region", { name: "Ideas" });
  await expect(otherIdeas.getByRole("link", { name: "Dark mode" })).toBeVisible();
  await otherPanel.getByRole("button", { name: "Share an idea" }).click();
  await otherPanel.getByLabel("Title").fill("Export to CSV");
  await otherPanel.getByLabel("Name (optional)").fill("Riley");
  await otherPanel.getByLabel("Email (optional)").fill("e2e-riley@example.com");
  await checkpoint(other, "widget-post-as-guest-phone", { fullPage: false });
  // Their guest's token can't be made (the network): nothing's sent, and it says so; the next try makes it.
  await other.route("**/api/trpc/widgetSession.guest*", (route) => route.abort());
  await otherPanel.getByRole("button", { name: "Post", exact: true }).click();
  await expect(otherPanel.getByText("Couldn't send it. Check your connection and try again.")).toBeVisible();
  await other.unroute("**/api/trpc/widgetSession.guest*");
  await otherPanel.getByRole("button", { name: "Post", exact: true }).click();
  const exported = otherIdeas.getByRole("listitem").filter({ hasText: "Export to CSV" });
  await expect(exported.getByText("Waiting for approval")).toBeVisible();
  await checkpoint(other, "widget-held-post-phone", { toasts: false });
  // Held, it's theirs alone: another visitor doesn't see it.
  const newcomer = await (await browser.newContext()).newPage();
  const newcomerPanel = await openGuestFeedback(newcomer, slug);
  const newcomerIdeas = newcomerPanel.getByRole("region", { name: "Ideas" });
  await expect(newcomerIdeas.getByRole("link", { name: "Dark mode" })).toBeVisible();
  await expect(newcomerIdeas.getByText("Export to CSV")).toBeHidden();
  // Published but private (only its author and the team see it): still no link for a guest, whom the post screen's read
  // doesn't know (their token isn't on it).
  await query(`UPDATE post SET "heldAt" = NULL, visibility = 'PRIVATE' WHERE title = 'Export to CSV' AND "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
  await pickFilter(otherPanel, "Sort", "Mine");
  await expect(exported.getByText("Waiting for approval")).toHaveCount(0);
  await expect(exported).toContainText("Export to CSV");
  await expect(exported.getByRole("link")).toHaveCount(0);

  // A first-time guest on a post: the box asks their name and email once it's in use, and keeps asking while it has their words.
  await newcomerIdeas.getByRole("link", { name: "Dark mode" }).click();
  const newcomerBox = newcomerPanel.getByRole("textbox", { name: "Comment" });
  await expect(newcomerBox).toBeVisible();
  await expect(newcomerPanel.getByLabel("Name (optional)")).toBeHidden();
  await newcomerBox.fill("Same here.");
  await newcomerPanel.getByRole("heading", { level: 1 }).click();
  await expect(newcomerPanel.getByLabel("Name (optional)")).toBeVisible();
  // On a short screen (a phone turned sideways), its box with their fields and a long draft stays under the header:
  // Back is still there to press.
  await newcomer.setViewportSize({ width: 390, height: 360 });
  await newcomerBox.fill(Array.from({ length: 10 }, (_, n) => `Line ${n + 1}`).join("\n"));
  await newcomerBox.blur();
  // At most 60% of the scroll area, however tall what's in it.
  expect(
    await newcomerPanel.locator("[data-widget-scroll]").evaluate((element) => {
      const dock = element.querySelector('[role="textbox"][aria-label="Comment"]')!.closest("form")!.parentElement!;
      return dock.getBoundingClientRect().height / element.clientHeight;
    }),
  ).toBeLessThanOrEqual(0.6);
  await newcomerPanel.locator("[data-widget-scroll]").evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await newcomerPanel.getByRole("link", { name: "Back" }).click();
  await expect(newcomerPanel.getByRole("region", { name: "Ideas" })).toBeVisible();
  await Promise.all([newcomer.context().close(), other.context().close()]);
});

/**
 * What moves in the panel, recorded in its page from the start: each view transition (its animations and
 * whether they ran to their end), the animations its elements start (Home's sections rising) and the tab pill's slides.
 */
type Moves = { moves: { animations: string[]; parts: string[]; done: string | null }[]; started: string[]; replaced: string[]; slides: number };
function recordMoves() {
  const recorded = { moves: [], started: [], replaced: [], slides: 0 } as Moves;
  (window as unknown as { recorded: Moves }).recorded = recorded;
  addEventListener("animationstart", (event) => recorded.started.push(event.animationName), true);
  // The tab pill's slides (widget-tabs.tsx): a click's, whenever its tab's screen comes.
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (this: Element, ...args: Parameters<typeof animate>) {
    recorded.slides += Number(this.classList.contains("widget-tab-pill"));
    return animate.apply(this, args);
  };
  // The addresses the router settles on (it replaces the entry as its commit lands, after any move it starts for it).
  const replace = History.prototype.replaceState;
  History.prototype.replaceState = function (this: History, ...args: Parameters<typeof replace>) {
    recorded.replaced.push(String(args[2] ?? ""));
    return replace.apply(this, args);
  };
  const start = Document.prototype.startViewTransition;
  Document.prototype.startViewTransition = function (this: Document, ...args: Parameters<typeof start>) {
    const transition = start.apply(this, args);
    const move: Moves["moves"][number] = { animations: [], parts: [], done: null };
    recorded.moves.push(move);
    transition.ready.then(
      () => {
        const animations = document.documentElement.getAnimations({ subtree: true }).filter((animation) => (animation.effect as KeyframeEffect | null)?.pseudoElement?.startsWith("::view-transition"));
        move.animations = animations.map((animation) => (animation as CSSAnimation).animationName);
        move.parts = animations.map((animation) => (animation.effect as KeyframeEffect).pseudoElement!);
        Promise.all(animations.map((animation) => animation.finished)).then(
          () => void (move.done = "finished"),
          () => void (move.done = "cut short"),
        );
      },
      () => void (move.done = "skipped"),
    );
    return transition;
  } as typeof start;
}

test("moving between the widget's screens animates: Home's sections as it opens, another tab (its pill sliding), a row's chevron on hover, a tab, a row (held at its edge, it still opens), a small icon button and a vote box held, into a collection, an article (the panel resizing from the click) or a post and Back, a new post, a conversation and a new message, the tab bar away and back; none of it with less motion, nor for what changes within a screen", async ({ browser }) => {
  test.setTimeout(90_000);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  const collection = await api("/collections", { name: "Getting started" });
  const article = await api("/articles", { title: "Inviting your team", body: "Owners send invites from the Team page.", collection: collection.slug });
  await api(`/articles/${article.slug}/publish`, {});
  await turnOnMessages(owner, slug);
  // Messages to the team, not answered by the AI first (the article would let it).
  await api("/ai-first", { widget: false }, "PATCH");
  // Guests vote (Settings → Feedback's switch is guest-settings.spec.ts's).
  await query(`UPDATE project SET "guestsOn" = true WHERE slug = $1`, [slug]);

  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    const context = await browser.newContext({ reducedMotion });
    await context.addInitScript(recordMoves);
    const page = await context.newPage();
    await page.goto(sitePage("customer.localhost", slug));
    await page.getByRole("button", { name: "Feedback" }).click();
    const widget = page.frameLocator('iframe[title="Feedback"]');
    const tabs = widget.getByRole("navigation", { name: "Widget" });
    const recorded = () => widget.locator("body").evaluate(() => (window as unknown as { recorded: Moves }).recorded);
    // The move the panel made last (the `count`th), once it's done: its animations (none with less motion), whether they
    // ran to their end.
    const lastMove = async (count: number) => {
      await expect.poll(async () => (await recorded()).moves.filter(({ done }) => done !== null).length).toBe(count);
      const { animations, done } = (await recorded()).moves.at(-1)!;
      // The screens' own (globals.css), not the browser's crossfade of the rest.
      return { animations: [...new Set(animations.filter((name) => name?.startsWith("widget-")))].sort(), done };
    };
    const moving = reducedMotion === "no-preference";
    const [crossfade, into, back] = moving ? [["widget-fade"], ["widget-fade", "widget-rise"], ["widget-drop", "widget-fade"]] : [[], [], []];
    // Into a screen without the tab bar, it sinks away; back, it rises again.
    const [away, returning] = moving ? [[...into, "widget-tabs-hide"].sort(), [...back, "widget-tabs-show"].sort()] : [[], []];
    await expect(widget.getByText("How can we help?")).toBeVisible();
    // Home's sections rise into place, one after another.
    const rises = async () => (await recorded()).started.filter((name) => name === "widget-panel-rise").length;
    if (moving) {
      await expect.poll(rises).toBeGreaterThan(0);
    }

    // A row's chevron nudges right under the pointer.
    await widget.getByRole("link", { name: /^Share feedback/ }).hover();
    await expect(widget.getByRole("link", { name: /^Share feedback/ }).locator(".lucide-chevron-right")).toHaveCSS("translate", moving ? "3px" : "none");
    // Held, a tab, a row and a small icon button give a little (the click let go of, so nothing opens or closes).
    const held = async (control: Locator, scale: string) => {
      await widget.locator("body").evaluate(() => addEventListener("click", (event) => (event.preventDefault(), event.stopPropagation()), { capture: true, once: true }));
      await control.hover();
      await page.mouse.down();
      await expect(control).toHaveCSS("scale", moving ? scale : "none");
      await page.mouse.up();
    };
    await held(tabs.getByRole("link", { name: "Feedback" }), "0.97");
    await held(widget.getByRole("link", { name: /^Share feedback/ }), "0.98");
    await held(widget.getByRole("button", { name: "Close" }), "0.92");
    await expect(widget.getByText("How can we help?")).toBeVisible();

    // Another tab: a crossfade, the open tab's pill sliding to it. Once React has the link (hydrated): before, it loads a new page.
    const helpTab = tabs.getByRole("link", { name: "Help" });
    await expect.poll(() => helpTab.evaluate((link) => Object.keys(link).some((key) => key.startsWith("__reactProps")))).toBe(true);
    await helpTab.click();
    expect(await lastMove(1)).toEqual({ animations: crossfade, done: "finished" });
    expect((await recorded()).slides).toBe(moving ? 1 : 0);
    // (Home's rise is over by now.)
    const rose = await rises();
    expect(rose > 0).toBe(moving);
    // Into a collection, a screen of its own without the tab bar: as into a post, and Back (its header's, to Help) as out of one.
    await widget.getByRole("link", { name: /Getting started/ }).click();
    await expect(widget.getByRole("heading", { name: "Getting started", level: 1 })).toBeVisible();
    expect(await lastMove(2)).toEqual({ animations: away, done: "finished" });
    // The pill, out of view transitions while it slid, leaves as its own layer again.
    expect((await recorded()).moves[1]!.parts.includes("::view-transition-old(widget-tab-pill)")).toBe(moving);
    // Into one of its articles: the panel starts widening as it's clicked, the collection still shown while the article is on
    // its way, and the article, arriving once the panel is wide, rises in all the way (the panel changing size would skip the
    // move). Back out of it likewise: narrowing at once, the collection dropping in all the way.
    const panelWidth = async () => (await page.locator("#tuti-widget").boundingBox())!.width;
    const inCollection = widget.getByRole("heading", { name: "Getting started", level: 1 });
    const inArticle = widget.getByRole("heading", { name: "Inviting your team", level: 1 });
    let release = await holdNavigations(page, /[?&]article=/);
    await widget.getByRole("link", { name: /Inviting your team/ }).click();
    await expect.poll(panelWidth).toBeGreaterThan(400);
    await expect(inCollection).toBeVisible();
    await release();
    await expect(inArticle).toBeVisible();
    expect(await lastMove(3)).toEqual({ animations: into, done: "finished" });
    expect(await panelWidth()).toBe(560);
    // (Its collection's address: the article's has the article after it.)
    release = await holdNavigations(page, /[?&]collection=[\w-]+&_rsc=/);
    await widget.getByRole("link", { name: "Getting started", exact: true }).click();
    await expect.poll(panelWidth).toBeLessThan(560);
    await expect(inArticle).toBeVisible();
    await release();
    await expect(inCollection).toBeVisible();
    expect(await lastMove(4)).toEqual({ animations: back, done: "finished" });
    expect(await panelWidth()).toBe(400);
    await widget.getByRole("link", { name: "Help", exact: true }).click();
    await expect(tabs).toBeVisible();
    expect(await lastMove(5)).toEqual({ animations: returning, done: "finished" });
    // From Help, another tab is still a crossfade.
    await tabs.getByRole("link", { name: "Feedback" }).click();
    expect(await lastMove(6)).toEqual({ animations: crossfade, done: "finished" });
    // Nor a guest's vote. Its box shrinks a little while held.
    const darkMode = widget.getByRole("region", { name: "Ideas" }).getByRole("listitem").filter({ hasText: "Dark mode" });
    const upvote = darkMode.getByRole("button", { name: /^Upvote/ });
    await upvote.hover();
    await page.mouse.down();
    await expect(upvote).toHaveCSS("scale", moving ? "0.97" : "none");
    await page.mouse.up();
    // A dialog's button gives too (it opens outside the panel's <main>).
    await held(widget.getByRole("dialog", { name: "Vote as a guest" }).getByRole("button", { name: "Upvote" }), "0.97");
    await widget.getByRole("dialog", { name: "Vote as a guest" }).getByRole("button", { name: "Upvote" }).click();
    await expect(darkMode.getByRole("button", { name: /^Remove vote/ })).toBeVisible();
    expect((await recorded()).moves).toHaveLength(6);
    // Into a post: the list fades out, the post rises in, the panel at the list's width (it never asks to widen).
    await page.evaluate(() => {
      const said: unknown[] = [];
      (window as unknown as { wide: unknown[] }).wide = said;
      addEventListener("message", (event) => event.data?.type === "tuti:wide" && said.push(event.data.wide));
    });
    await widget.getByRole("region", { name: "Ideas" }).getByRole("link", { name: "Dark mode" }).click();
    await expect(widget.getByRole("article", { name: "Dark mode" })).toBeVisible();
    expect(await lastMove(7)).toEqual({ animations: away, done: "finished" });
    // The header's Back, a link drawn as a small icon button, gives as Close does.
    await held(widget.getByRole("link", { name: "Back" }), "0.92");
    // Back: the list fades in, dropping into place.
    await widget.getByRole("link", { name: "Back" }).click();
    await expect(widget.getByRole("region", { name: "Ideas" })).toBeVisible();
    expect(await lastMove(8)).toEqual({ animations: returning, done: "finished" });
    expect(await page.evaluate(() => (window as unknown as { wide: unknown[] }).wide)).toEqual([]);
    // A new post's form, in the panel's own state: as into a post, and back.
    await widget.getByRole("button", { name: "Share an idea" }).click();
    await expect(widget.getByLabel("Title")).toBeFocused();
    expect(await lastMove(9)).toEqual({ animations: away, done: "finished" });
    await widget.getByRole("link", { name: "Back" }).click();
    await expect(widget.getByRole("region", { name: "Ideas" })).toBeVisible();
    expect(await lastMove(10)).toEqual({ animations: returning, done: "finished" });
    // Back on Home, its sections are just there.
    await tabs.getByRole("link", { name: "Home" }).click();
    await expect(widget.getByText("How can we help?")).toBeVisible();
    expect(await lastMove(11)).toEqual({ animations: crossfade, done: "finished" });
    expect(await rises()).toBe(rose);
    // Messages: New message into a first message, which opens its conversation. Back to the list and into the conversation
    // again, and into a new message's screen and back out, move as Back and Into do, the tab bar back and away with them.
    await tabs.getByRole("link", { name: "Messages" }).click();
    expect(await lastMove(12)).toEqual({ animations: crossfade, done: "finished" });
    const newMessage = widget.getByRole("button", { name: "New message" });
    await newMessage.click();
    expect(await lastMove(13)).toEqual({ animations: away, done: "finished" });
    await widget.getByRole("textbox", { name: "Message" }).fill("Is there a nonprofit discount?");
    await widget.getByRole("button", { name: "Send" }).click();
    await widget.getByRole("textbox", { name: "Where should we reply?" }).fill(`e2e-motion-${reducedMotion}-${slug}@example.com`);
    let sentAt = (await recorded()).replaced.length;
    await widget.getByRole("button", { name: "Send" }).click();
    // (Exactly: "Where should we reply?" is still there while it sends.)
    const reply = widget.getByRole("textbox", { name: "Reply", exact: true });
    await expect(reply).toBeVisible();
    // It opens in place, a screen without the tab bar as the new message's was: nothing moves as the address catches up
    // (the router settling on it), nor for what changes within the screen in a transition of its own (the message sending).
    // Replaced since its Send: an earlier conversation's address, replaced before, isn't this one caught up.
    const caughtUp = () => expect.poll(async () => (await recorded()).replaced.slice(sentAt).some((url) => url.includes("conversation="))).toBe(true);
    await caughtUp();
    expect((await recorded()).moves).toHaveLength(13);
    let count = 13;
    // Its header's Back, and the list's row into it again.
    const backToList = widget.getByRole("link", { name: "Messages" });
    await backToList.click();
    await expect(newMessage).toBeVisible();
    expect(await lastMove(++count)).toEqual({ animations: returning, done: "finished" });
    await widget.getByRole("button", { name: /Is there a nonprofit discount\?/ }).click();
    await expect(reply).toBeVisible();
    expect(await lastMove(++count)).toEqual({ animations: away, done: "finished" });
    await backToList.click();
    expect(await lastMove(++count)).toEqual({ animations: returning, done: "finished" });
    await newMessage.click();
    const message = widget.getByRole("textbox", { name: "Message" });
    await expect(message).toBeVisible();
    expect(await lastMove(++count)).toEqual({ animations: away, done: "finished" });
    // Its Back, in the header.
    await widget.getByRole("link", { name: "Messages" }).click();
    await expect(newMessage).toBeVisible();
    expect(await lastMove(++count)).toEqual({ animations: returning, done: "finished" });
    // Sending a new conversation opens it at once, in the commit that empties its box (the box never shown emptied), and
    // in place: nothing moves as the address catches up.
    await newMessage.click();
    expect(await lastMove(++count)).toEqual({ animations: away, done: "finished" });
    await message.fill("And one about invoices");
    await widget.getByRole("button", { name: "Send" }).click();
    // Their address, filled in: no screen move.
    await expect(widget.getByRole("textbox", { name: "Where should we reply?" })).toBeVisible();
    sentAt = (await recorded()).replaced.length;
    await widget.getByRole("button", { name: "Send" }).click();
    await expect(reply).toBeVisible();
    await caughtUp();
    expect((await recorded()).moves).toHaveLength(count);
    // Back from it (in place), then a new message again: into it, as from the list, the page having signed nobody in
    // meanwhile (the panel's pages read again: the router settles on the address once more).
    await backToList.click();
    await expect(newMessage).toBeVisible();
    expect(await lastMove(++count)).toEqual({ animations: returning, done: "finished" });
    const settled = (await recorded()).replaced.length;
    await page.evaluate(() => (window as unknown as { Tuti: { identify(getToken: () => null): void } }).Tuti.identify(() => null));
    await expect.poll(async () => (await recorded()).replaced.length).toBeGreaterThan(settled);
    expect((await recorded()).moves).toHaveLength(count);
    await newMessage.click();
    await expect(message).toBeVisible();
    expect(await lastMove(++count)).toEqual({ animations: away, done: "finished" });
    await widget.getByRole("link", { name: "Messages" }).click();
    await expect(newMessage).toBeVisible();
    expect(await lastMove(++count)).toEqual({ animations: returning, done: "finished" });
    // Home's message card opens a new message's screen as Messages' does, and its Back (to Home) mirrors it.
    await tabs.getByRole("link", { name: "Home" }).click();
    expect(await lastMove(++count)).toEqual({ animations: crossfade, done: "finished" });
    await widget.getByRole("link", { name: /Write a message…/ }).click();
    await expect(message).toBeVisible();
    expect(await lastMove(++count)).toEqual({ animations: away, done: "finished" });
    await widget.getByRole("link", { name: "Home" }).click();
    await expect(widget.getByText("How can we help?")).toBeVisible();
    expect(await lastMove(++count)).toEqual({ animations: returning, done: "finished" });
    // Pressed 2px inside a row's edge and held until it has shrunk, it still opens: its hit area stays where it was.
    const shareFeedback = widget.getByRole("link", { name: /^Share feedback/ });
    const edge = (await shareFeedback.boundingBox())!;
    await page.mouse.move(edge.x + 2, edge.y + edge.height / 2);
    await page.mouse.down();
    await expect(shareFeedback).toHaveCSS("scale", moving ? "0.98" : "none");
    await page.mouse.up();
    await expect(tabs.getByRole("link", { name: "Feedback" })).toHaveAttribute("aria-current", "page");
    expect(await lastMove(++count)).toEqual({ animations: crossfade, done: "finished" });
    // The last tab held: its wider hit area stays inside the panel, so the page doesn't scroll sideways.
    const lastTab = tabs.getByRole("link", { name: "Messages" });
    const tab = (await lastTab.boundingBox())!;
    await page.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2);
    await page.mouse.down();
    await expect(lastTab).toHaveCSS("scale", moving ? "0.97" : "none");
    expect(await lastTab.evaluate((link) => link.ownerDocument.documentElement.scrollWidth - link.ownerDocument.documentElement.clientWidth)).toBe(0);
    await page.mouse.up();
    await context.close();
  }
});

test("reaching for the launcher loads the panel's page, the panel still closed, so the click grows it in at once, Home's sections rising then", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const context = await browser.newContext();
  await context.addInitScript(recordMoves);
  const page = await context.newPage();
  await page.goto(sitePage("customer.localhost", slug));
  const launcher = page.getByRole("button", { name: "Feedback" });
  const panel = page.locator("#tuti-widget");
  const frame = page.locator('iframe[title="Feedback"]');
  await expect(launcher).toBeVisible();
  // Nothing loads on its own.
  await expect(frame).toHaveCount(0);

  // The pointer over the launcher: its page loads, the panel closed (hidden, focus left where it was).
  await launcher.hover();
  await expect(frame).toHaveCount(1);
  await (await (await frame.elementHandle())!.contentFrame())!.waitForLoadState("load");
  const home = page.frameLocator('iframe[title="Feedback"]');
  await expect(home.getByText("How can we help?")).toBeAttached();
  await expect(panel).toBeHidden();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  const rises = () => home.locator("body").evaluate(() => (window as unknown as { recorded: Moves }).recorded.started.filter((name) => name === "widget-panel-rise").length);
  // Home's sections wait to rise till it shows.
  expect(await rises()).toBe(0);
  await checkpoint(page, "widget-warmed-closed");

  // The click: the panel grows in there and then, not held hidden for its page.
  await page.evaluate(() =>
    document.addEventListener("click", () => {
      const element = document.getElementById("tuti-widget")!;
      (window as unknown as { onClick: object }).onClick = { hidden: element.style.visibility === "hidden", growing: element.getAnimations().length > 0 };
    }),
  );
  await launcher.click();
  expect(await page.evaluate(() => (window as unknown as { onClick: object }).onClick)).toEqual({ hidden: false, growing: true });
  await expect(home.getByText("How can we help?")).toBeVisible();
  await expect.poll(rises).toBeGreaterThan(0);
  await expect(frame).toHaveCount(1);
  await checkpoint(page, "widget-warmed-open");
  await context.close();
});

/** A tab read in full (a click's, a refresh's or a link's full prefetch), not a link's prefetch of its tree or shell. */
const readsInFull = (request: Request) => request.url().includes("_rsc=") && !request.headers()["next-router-prefetch"] && !request.headers()["next-router-segment-prefetch"];

/**
 * The screens' fades (globals.css) in each view transition the panel makes, recorded in its page from the start: how long
 * each runs. And as each ends, in `pills`: whether the tab bar's pill was sliding as it began, `stray`, where the
 * pill, moved in it as its own layer, ended (its left edge) when that isn't where the pill then rests (else null), and
 * `barBefore`, whether the bar's picture from before it showed (its display), over the live bar.
 */
type Fades = { old: number[]; new: number[] }[];
type Pills = { sliding: boolean; stray: number | null; barBefore: string }[];
function recordFades() {
  const fades: Fades = [];
  const pills: Pills = [];
  Object.assign(window, { fades, pills });
  const start = Document.prototype.startViewTransition;
  Document.prototype.startViewTransition = function (this: Document, ...args: Parameters<typeof start>) {
    const transition = start.apply(this, args);
    transition.ready.then(() => {
      const fade = { old: [] as number[], new: [] as number[] };
      let pillEnd: number | undefined;
      const sliding = (document.querySelector(".widget-tab-pill")?.getAnimations().length ?? 0) > 0;
      const barBefore = getComputedStyle(document.documentElement, "::view-transition-old(widget-tabs)").display;
      for (const animation of document.documentElement.getAnimations({ subtree: true })) {
        const effect = animation.effect as KeyframeEffect;
        if (effect.pseudoElement === "::view-transition-group(widget-tab-pill)") {
          pillEnd = new DOMMatrix(String(effect.getKeyframes().at(-1)?.transform)).e;
        }
        const name = (animation as CSSAnimation).animationName;
        // A screen's (not the tab bar's, nor the browser's crossfade of the rest, nor Home's sections rising).
        const part = effect.pseudoElement?.match(/^::view-transition-(old|new)\((?!widget-tab)/)?.[1] as "old" | "new" | undefined;
        if (part && name?.startsWith("widget-")) {
          fade[part].push(Number(effect.getTiming().duration));
        }
      }
      fades.push(fade);
      transition.finished.then(() => {
        const rest = document.querySelector(".widget-tab-pill")?.getBoundingClientRect().left;
        pills.push({ sliding, stray: pillEnd !== undefined && rest !== undefined && Math.abs(rest - pillEnd) > 1 ? pillEnd : null, barBefore });
      });
    });
    return transition;
  } as typeof start;
}

test("the widget's tabs open without waiting on the server: each prefetched while the bar shows, the clicked one lit at once, one prefetched a while ago read again as it shows", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/posts", { board: "feature-requests", title: "Dark mode" });
  await api("/changelog", { title: "Calendar sync is here", body: "Your events, both ways." });
  await api("/changelog/1/publish", {});
  const context = await browser.newContext({ baseURL: portalUrl(slug), viewport: { width: 400, height: 720 } });
  await context.addInitScript(recordFades);
  const visitor = await context.newPage();
  const lastFade = async (count: number) => {
    const fades = () => visitor.evaluate(() => (window as unknown as { fades: Fades }).fades);
    await expect.poll(async () => (await fades()).length).toBe(count);
    return (await fades()).at(-1);
  };
  // The clock the panel reads, moved forward below (its timers run as they do).
  await visitor.clock.install();
  // Updates' tab, held (its prefetch too) until let go.
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  await visitor.route(/[?&]tab=whats-new&_rsc=/, async (route) => (await held, route.fallback()));
  const reads: string[] = [];
  visitor.on("request", (request) => readsInFull(request) && reads.push(new URL(request.url()).searchParams.get("tab") ?? "home"));
  const feedbackRead = visitor.waitForResponse((response) => /[?&]tab=feedback&_rsc=/.test(response.url()) && readsInFull(response.request()));
  await visitor.goto("/widget");
  const tabs = visitor.getByRole("navigation", { name: "Widget" });
  const lit = (name: string) => tabs.getByRole("link", { name }).locator(".widget-tab-pill");
  await expect(visitor.getByText("How can we help?")).toBeVisible();
  // Feedback, read while the bar shows: its click asks the server nothing.
  await feedbackRead;
  const readsBefore = reads.length;
  // Its animations at a tenth of their speed, so Feedback comes while the pill is still sliding, however slow the machine.
  const devtools = await context.newCDPSession(visitor);
  await devtools.send("Animation.setPlaybackRate", { playbackRate: 0.1 });
  await tabs.getByRole("link", { name: "Feedback" }).click();
  await expect(visitor.getByRole("region", { name: "Ideas" }).getByRole("link", { name: "Dark mode" })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Feedback" })).toHaveAttribute("aria-current", "page");
  expect(reads.slice(readsBefore)).toEqual([]);
  // Home fades out in 90ms while Feedback fades in over 180ms (UserJot's), both at once.
  expect(await lastFade(1)).toEqual({ old: [90], new: [180] });
  // The pill slid from Home to Feedback without stopping on the way, though Feedback came while it moved, and only once:
  // no picture of it from the click's moment over the live bar.
  await expect.poll(() => visitor.evaluate(() => (window as unknown as { pills: Pills }).pills)).toEqual([{ sliding: true, stray: null, barBefore: "none" }]);
  await devtools.send("Animation.setPlaybackRate", { playbackRate: 1 });

  // Updates, not here yet: it lights as it's clicked, Feedback still shown (and still the address's tab) until it comes.
  await tabs.getByRole("link", { name: "Updates" }).click();
  await expect(lit("Updates")).toBeVisible();
  await expect(lit("Feedback")).toHaveCount(0);
  await expect(tabs.getByRole("link", { name: "Feedback" })).toHaveAttribute("aria-current", "page");
  await expect(visitor.getByRole("region", { name: "Ideas" })).toBeVisible();
  release();
  await expect(tabs.getByRole("link", { name: "Updates" })).toHaveAttribute("aria-current", "page");
  await expect(visitor.getByRole("region", { name: "Ideas" })).toHaveCount(0);
  // Back lights the tab it goes back to.
  await visitor.goBack();
  await expect(tabs.getByRole("link", { name: "Feedback" })).toHaveAttribute("aria-current", "page");
  await expect(lit("Feedback")).toBeVisible();
  await expect(lit("Updates")).toHaveCount(0);

  // A post someone adds meanwhile: Home, prefetched more than half a minute ago, shows it once read again.
  await api("/posts", { board: "feature-requests", title: "Offline mode" });
  await visitor.clock.fastForward(31_000);
  const homeReads = () => reads.filter((tab) => tab === "home").length;
  const homeReadBefore = homeReads();
  await tabs.getByRole("link", { name: "Home" }).click();
  await expect(visitor.getByText("How can we help?")).toBeVisible();
  const trending = visitor.getByRole("region", { name: "Trending" });
  await expect(trending.getByRole("listitem").filter({ hasText: "Offline mode" })).toBeVisible();
  // Into a post, not another tab: Home leaves as before, in 150ms, the post rising in over 200ms.
  // (Home's own move is over first: still starting, it would be counted after this.)
  await visitor.waitForFunction(() => !document.activeViewTransition);
  const moved = (await visitor.evaluate(() => (window as unknown as { fades: Fades }).fades)).length;
  await trending.getByRole("link", { name: "Dark mode" }).click();
  await expect(visitor.getByRole("article", { name: "Dark mode" })).toBeVisible();
  expect(await lastFade(moved + 1)).toEqual({ old: [150], new: [200] });
  // Home was read again once by then, though the panel's clock is now ahead of the server's: not over and over.
  expect(homeReads() - homeReadBefore).toBe(1);
  // Read for more than half a minute: its Back brings Home as it was read, then reads it again (another post since).
  await api("/posts", { board: "feature-requests", title: "Slack alerts" });
  await visitor.clock.fastForward(31_000);
  // (Its Back is named for where it goes.)
  await visitor.getByRole("link", { name: "Home" }).click();
  await expect(trending.getByRole("listitem").filter({ hasText: "Slack alerts" })).toBeVisible();
  // Someone reacts to the update meanwhile: Updates, shown from its prefetch more than half a minute later, gets their 👍.
  await query(
    `INSERT INTO changelog_reaction ("entryId", "userId", kind) SELECT e.id, (SELECT id FROM "user" ORDER BY "createdAt" DESC LIMIT 1), 'THUMBS_UP' FROM changelog_entry e JOIN project p ON p.id = e."projectId" WHERE p.slug = $1`,
    [slug],
  );
  await visitor.clock.fastForward(31_000);
  await tabs.getByRole("link", { name: "Updates" }).click();
  await expect(visitor.getByRole("article", { name: "Calendar sync is here" }).getByRole("button", { name: "React with 👍 (1)" })).toBeVisible();
  await context.close();
});

test("a panel in the customer's page reads none of its tabs ahead until the visitor comes to it", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const context = await browser.newContext({ baseURL: portalUrl(slug), viewport: { width: 400, height: 720 } });
  const visitor = await context.newPage();
  const reads: string[] = [];
  visitor.on("request", (request) => readsInFull(request) && reads.push(new URL(request.url()).searchParams.get("tab") ?? "home"));
  await visitor.goto("/widget?display=inline");
  await expect(visitor.getByText("How can we help?")).toBeVisible();
  // Next.js adds its announcer in an effect of the page's hydration, as the panel starts listening for the visitor in one.
  await expect(visitor.locator("next-route-announcer")).toBeAttached();
  // A pointer resting where the panel is laid out or scrolled to (Playwright's rests at the page's corner, the panel's) is
  // told it's over it without moving: not the visitor coming to it.
  await visitor.getByRole("navigation", { name: "Widget" }).dispatchEvent("pointerover");
  // Nothing else on its way.
  await visitor.waitForLoadState("networkidle");
  expect(reads).toEqual([]);
  // The pointer onto it: its tabs are read ahead.
  await visitor.getByRole("navigation", { name: "Widget" }).hover();
  // (Home too: the panel's own address has display=inline, so Home's link is another.)
  await expect.poll(() => [...new Set(reads)].sort()).toEqual(["feedback", "home", "whats-new"]);
  await context.close();
});
