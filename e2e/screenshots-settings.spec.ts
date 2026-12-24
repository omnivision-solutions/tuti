import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { Browser, Route } from "@playwright/test";
import { FAKE_CANT_SIGN_IN, FAKE_SIGN_IN_REFUSED } from "@tuti/testkit";

import { checkpoints } from "./checkpoint";
import { APP_URL } from "./env";
import { expect, test } from "./fixtures";
import { callsTrpc, createProject, holdNavigations, nextToast, signUp, trpcRequest } from "./helpers";

test("an owner sets up screenshots of their app, signing in with a password kept secret, and tests it: the screen it lands on, or why it couldn't sign in", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const password = `pw-${randomUUID()}`;

  // In Settings, under AI. Nothing to test before the app's address is saved.
  await owner.goto(`/app/${slug}/settings/general`);
  await owner.getByRole("link", { name: "Screenshots" }).click();
  await expect(owner).toHaveURL(`/app/${slug}/settings/screenshots`);
  const testButton = owner.getByRole("button", { name: "Test", exact: true });
  await expect(testButton).toBeDisabled();
  const save = owner.getByRole("button", { name: "Save changes" });

  // The app, signing in with a demo account's password, and what the agent should know.
  await owner.getByLabel("App address").fill("https://app.example.com");
  const signIn = owner.getByRole("radiogroup", { name: "Sign in" });
  // The field, not the sign-in's radio of the same name.
  const passwordField = owner.getByLabel("Password", { exact: true }).and(owner.locator('input[type="password"]'));
  await expect(signIn.getByRole("radio", { name: "None" })).toBeChecked();
  await expect(passwordField).toBeHidden();
  // Something typed in a sign-in left behind (no https://) doesn't stop the save.
  await signIn.getByText("Sign-in link", { exact: true }).click();
  await owner.getByRole("textbox", { name: "Sign-in link" }).fill("app.example.com/magic");
  await signIn.getByText("Password", { exact: true }).click();
  await expect(owner.getByRole("textbox", { name: "Sign-in link" })).toBeHidden();
  await owner.getByLabel("Username").fill("e2e-demo@example.com");
  await passwordField.fill(password);
  // The residential proxy stays off unless the app blocks cloud servers.
  await expect(owner.getByRole("switch", { name: "Use a residential proxy" })).not.toBeChecked();
  await owner.getByLabel("About your app").fill("After signing in, pick the Acme workspace. Close the welcome tour.");
  // The browser opens only the app's own domain unless told of others (a sign-in elsewhere, a CDN).
  // Each a chip, once a space, comma or Enter ends it; one typed without is saved too.
  const domains = owner.getByLabel("Other domains");
  await domains.fill("acme.auth0.com,");
  await expect(owner.getByRole("button", { name: "Remove acme.auth0.com" })).toBeVisible();
  await domains.fill("cdn.example.net");
  // Saved through tRPC (screenshotSettings.update), not a server action.
  const saved = owner.waitForRequest((request) => new URL(request.url()).pathname.endsWith("/api/trpc/screenshotSettings.update"));
  await save.click();
  await saved;
  await expect(owner.getByText("Screenshot settings saved")).toBeVisible();

  // Saved, the field is emptied at once: moving the app to another site and saving doesn't send it again for there.
  await expect(passwordField).toHaveValue("");
  await expect(save).toBeDisabled();
  await owner.getByLabel("App address").fill("https://other.example.net");
  await save.click();
  await expect(owner.getByText("Enter the password again: the app's address changed")).toBeVisible();
  await owner.getByLabel("App address").fill("https://app.example.com");
  // Saved, the password is never shown again, nor in the page.
  await owner.reload();
  await expect(passwordField).toHaveValue("");
  await expect(owner.getByText("Saved. Enter a new one to replace it.")).toBeVisible();
  expect(await owner.content()).not.toContain(password);
  await expect(owner.getByLabel("Username")).toHaveValue("e2e-demo@example.com");
  await expect(owner.getByRole("button", { name: "Remove acme.auth0.com" })).toBeVisible();
  await expect(owner.getByRole("button", { name: "Remove cdn.example.net" })).toBeVisible();

  // The Test: the agent signs in and shows the screen it lands on (screenshotSettings.test, through tRPC).
  const tested = owner.waitForRequest((request) => new URL(request.url()).pathname.endsWith("/api/trpc/screenshotSettings.test"));
  await testButton.click();
  await tested;
  const landed = owner.getByRole("img", { name: /^The screen: The screen you're on right after opening the app and signing in/ });
  await expect(landed).toBeVisible();
  await expect(owner.getByText("https://app.example.com/dashboard")).toBeVisible();
  // Said to screen readers too.
  const status = owner.locator('p[role="status"]');
  await expect(status).toHaveText(/^Test done: The screen: /);
  await expect(testButton).toBeEnabled();
  await owner.setViewportSize({ width: 1440, height: 900 });
  await checkpoint(owner, "team-settings-screenshots-desktop");
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "team-settings-screenshots-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });

  // A password the app refuses (Browser Use's fake can't sign in when the notes say so): the Test says why, instead of a screen.
  // Test clicked while that save is on its way waits for it, so it tests what's being saved: the update is held, and
  // no Test request goes out until it's let through.
  await owner.getByLabel("About your app").fill(FAKE_CANT_SIGN_IN);
  let letThrough!: () => void;
  const held = new Promise<void>((resolve) => (letThrough = resolve));
  let updateHeld = false;
  let testWhileHeld = false;
  // By procedure name: a call may be batched with another (the sign-in domains read again after a save).
  const calls = (procedure: string) => (url: URL) => url.pathname.split("/").at(-1)!.split(",").includes(procedure);
  await owner.route(calls("screenshotSettings.update"), async (route) => {
    updateHeld = true;
    await held;
    updateHeld = false;
    await route.continue();
  });
  await owner.route(calls("screenshotSettings.test"), async (route) => {
    testWhileHeld ||= updateHeld;
    await route.continue();
  });
  const updating = owner.waitForRequest((request) => calls("screenshotSettings.update")(new URL(request.url())));
  const testing = owner.waitForRequest((request) => calls("screenshotSettings.test")(new URL(request.url())));
  await save.click();
  await updating;
  await testButton.click();
  await expect(owner.getByRole("button", { name: "Testing…" })).toBeVisible();
  letThrough();
  await testing;
  expect(testWhileHeld).toBe(false);
  await expect(owner.getByText("Screenshot settings saved")).toBeVisible();
  await owner.unrouteAll();
  const refused = owner.getByText(`The agent couldn't sign in: ${FAKE_SIGN_IN_REFUSED}`, { exact: true });
  await expect(refused).toBeVisible();
  await refused.scrollIntoViewIfNeeded();
  await expect(status).toHaveText(`Test failed: The agent couldn't sign in: ${FAKE_SIGN_IN_REFUSED}`);
  await expect(landed).toBeHidden();
  await checkpoint(owner, "team-settings-screenshots-sign-in-failed");
});

// The team's app, on this machine: its script calls Firebase Auth (at /plain, nothing is found).
let firebaseApp: Server;
test.beforeAll(async () => {
  firebaseApp = createServer((request, response) => {
    if (request.url === "/plain") {
      response.writeHead(200, { "content-type": "text/html" }).end("<html></html>");
    } else if (request.url === "/main.js") {
      response.writeHead(200, { "content-type": "text/javascript" }).end('const a="identitytoolkit.googleapis.com",b="securetoken.googleapis.com";');
    } else {
      response.writeHead(200, { "content-type": "text/html" }).end('<html><script src="/main.js"></script></html>');
    }
  });
  await new Promise<void>((resolve) => firebaseApp.listen(0, "127.0.0.1", resolve));
});
test.afterAll(() => new Promise<void>((resolve) => firebaseApp.close(() => resolve())));

/** An owner's own project, its Screenshots settings filled in for the Firebase app with a password, not yet saved. */
async function firebaseSettings(browser: Browser) {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Fran Firebase");
  await createProject(owner, "Acme", slug);
  const password = `pw-${randomUUID()}`;
  const base = `http://localhost:${(firebaseApp.address() as AddressInfo).port}`;
  await owner.goto(`/app/${slug}/settings/screenshots`);
  const appAddress = owner.getByLabel("App address");
  await appAddress.fill(base);
  await owner.getByRole("radiogroup", { name: "Sign in" }).getByText("Password", { exact: true }).click();
  await owner.getByLabel("Username").fill("e2e-demo@example.com");
  const passwordField = owner.getByLabel("Password", { exact: true }).and(owner.locator('input[type="password"]'));
  await passwordField.fill(password);
  return {
    owner,
    password,
    base,
    appAddress,
    passwordField,
    save: owner.getByRole("button", { name: "Save changes" }),
    identity: owner.getByRole("button", { name: "Remove identitytoolkit.googleapis.com" }),
    token: owner.getByRole("button", { name: "Remove securetoken.googleapis.com" }),
  };
}

/** Saved, and the app's sign-in hosts found. */
async function firebaseSaved(browser: Browser) {
  const settings = await firebaseSettings(browser);
  await settings.save.click();
  await expect(settings.identity).toBeVisible();
  await expect(settings.token).toBeVisible();
  await expect(settings.save).toBeDisabled();
  return settings;
}

test("an app that signs in through Firebase: its hosts are found and allowed by themselves, found again for its address, and one removed without the password", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const { owner, password, base, appAddress, passwordField, save, identity, token } = await firebaseSettings(browser);
  // The page's next ask, held while the checking chip is looked at (inline jobs have the answer by then).
  const isPoll = (url: URL) => url.pathname.endsWith("/api/trpc/screenshotSettings.signInDomains");
  let poll: Route | undefined;
  await owner.route(isPoll, (route) => {
    poll = route;
  });
  await save.click();
  await expect(owner.getByText("Screenshot settings saved")).toBeVisible();

  // The app's sign-in service, found in its script: read in the background while the field says so, then its hosts
  // in the field, marked Auto, with nothing to add or save.
  const checking = owner.getByText("Checking sign-in", { exact: true });
  await expect(checking).toBeVisible();
  await expect(owner.locator('[data-domains][aria-busy="true"]')).toBeAttached();
  await checking.scrollIntoViewIfNeeded();
  await checkpoint(owner, "team-settings-screenshots-checking");
  await expect.poll(() => poll).toBeDefined();
  await poll!.continue();
  await owner.unroute(isPoll);
  await expect(identity).toBeVisible();
  await expect(token).toBeVisible();
  await expect(checking).toBeHidden();
  await expect(save).toBeDisabled();
  // Why, on the label.
  await owner.getByRole("button", { name: "Auto: why identitytoolkit.googleapis.com was added" }).hover();
  await expect(owner.getByText("Added for Firebase sign-in", { exact: true })).toBeVisible();
  await checkpoint(owner, "team-settings-screenshots-found");
  await owner.mouse.move(0, 0);

  // Another address on the same site, where nothing is found: the last one's are gone. (Any change of address asks
  // for the password again.)
  await appAddress.fill(new URL("plain", base).href);
  await passwordField.fill(password);
  await save.click();
  // Saved, then read for the new address. The form is locked while it saves (typed into then, nothing lands): until
  // the save and its refresh are in, the button reads "Saving…", so "Save changes" off means it's done.
  await expect(save).toBeDisabled();
  await expect(owner.locator('[data-domains][aria-busy="false"]')).toBeAttached();
  await expect(identity).toBeHidden();
  // Back: found again.
  await appAddress.fill(base);
  await passwordField.fill(password);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(identity).toBeVisible();

  // One removed, saved without the password; focus stays in the field, and screen readers are told.
  const said = owner.locator("[data-domains-said]");
  await expect(said).toHaveText("Added for Firebase sign-in: identitytoolkit.googleapis.com, securetoken.googleapis.com.");
  await token.click();
  await expect(token).toBeHidden();
  await expect(owner.getByLabel("Other domains")).toBeFocused();
  await expect(said).toHaveText("Removed securetoken.googleapis.com.");
  const saved = await nextToast(owner, "Screenshot settings saved");
  await save.click();
  await expect(saved).toBeVisible();
  await expect(save).toBeDisabled();
});

test("an app's found sign-in hosts: a domain typed asks for the password, a removed host typed again doesn't, and one also listed by hand is removed for good", async ({ browser }) => {
  const { owner, password, save, identity, token } = await firebaseSaved(browser);
  await token.click();
  await save.click();
  await expect(save).toBeDisabled();

  // A domain typed while a password is saved asks for it, in a box under the field.
  await owner.getByLabel("Other domains").fill("cdn.example.net,");
  const again = owner.getByLabel("Enter the password again to add a domain.");
  await expect(again).toBeVisible();
  await again.fill(password);
  await save.click();
  await expect(again).toBeHidden();
  await expect(save).toBeDisabled();

  await owner.reload();
  await expect(owner.getByRole("button", { name: "Remove cdn.example.net" })).toBeVisible();
  await expect(identity).toBeVisible();
  await expect(owner.locator('[data-domains][aria-busy="false"]')).toBeAttached();
  await expect(token).toBeHidden();
  // Typed again, it's found again (no password asked).
  await owner.getByLabel("Other domains").fill("securetoken.googleapis.com ");
  await expect(token).toBeVisible();
  await expect(owner.getByLabel("Enter the password again to add a domain.")).toBeHidden();
  await save.click();
  await expect(save).toBeDisabled();
  // A domain typed but not ended is a change by itself: Save takes it (and asks for the password).
  await owner.getByLabel("Other domains").fill("api.example.net");
  await expect(save).toBeEnabled();
  await save.click();
  await expect(owner.getByText("Enter the password again to add another domain: it can be typed there")).toBeVisible();
  await again.fill(password);
  await save.click();
  await expect(again).toBeHidden();
  await owner.reload();
  await expect(owner.getByRole("button", { name: "Remove api.example.net" })).toBeVisible();

  // A found host also listed by hand (before it was found): removing it removes it, not back as Auto.
  await expect(owner.locator('[data-domains][aria-busy="false"]')).toBeAttached();
  await owner.getByLabel("Other domains").fill("identitytoolkit.googleapis.com ");
  await expect(owner.getByRole("button", { name: "Auto: why identitytoolkit.googleapis.com was added" })).toBeHidden();
  await identity.click();
  await expect(identity).toBeHidden();
  await save.click();
  await expect(save).toBeDisabled();
  await owner.reload();
  await expect(owner.locator('[data-domains][aria-busy="false"]')).toBeAttached();
  await expect(identity).toBeHidden();
});

test("an app's sign-in hosts removed are kept per address: found again away and back, and an edit undone or another save leaves them", async ({ browser }) => {
  const { owner, password, base, appAddress, passwordField, save, identity, token } = await firebaseSaved(browser);
  await identity.click();
  await save.click();
  await expect(save).toBeDisabled();

  // What's removed is per address: away and back, both are found again.
  for (const address of [new URL("plain", base).href, base]) {
    await appAddress.fill(address);
    await passwordField.fill(password);
    await save.click();
    await expect(passwordField).toHaveValue("");
    await expect(save).toBeDisabled();
    await expect(appAddress).toHaveValue(address);
  }
  await expect(identity).toBeVisible();
  await expect(token).toBeVisible();
  // Nothing left to save, and an edit undone is none.
  await expect(save).toBeDisabled();
  await owner.getByLabel("About your app").fill("x");
  await owner.getByLabel("About your app").fill("");
  await expect(save).toBeDisabled();
  // Another save keeps them: the removals before the address changed aren't sent back.
  await owner.getByLabel("About your app").fill("Close the welcome tour.");
  await save.click();
  await expect(save).toBeDisabled();
  await owner.reload();
  await expect(identity).toBeVisible();
  await expect(token).toBeVisible();
});

test("an app's sign-in hosts removed are left alone by a refused save, an address typed before the page's scripts ran, and another field's save", async ({ browser }) => {
  const { owner, base, appAddress, save, identity, token } = await firebaseSaved(browser);

  // A save with another address that's refused (no password) leaves what's removed alone for the next one.
  await token.click();
  await appAddress.fill(new URL("plain", base).href);
  await save.click();
  await expect(owner.getByText("Enter the password again: the app's address changed")).toBeVisible();
  await appAddress.fill(base);
  await save.click();
  await expect(save).toBeDisabled();
  await owner.reload();
  await expect(identity).toBeVisible();
  await expect(owner.locator('[data-domains][aria-busy="false"]')).toBeAttached();
  await expect(token).toBeHidden();

  // Another address typed before the page's scripts ran, then the saved one again: nothing to save (what's removed
  // for it is still what's saved).
  let load!: () => void;
  const loaded = new Promise<void>((resolve) => (load = resolve));
  await owner.route("**/_next/static/chunks/**/*.js", async (route) => {
    await loaded;
    await route.fallback();
  });
  await owner.reload({ waitUntil: "commit" });
  await appAddress.fill(new URL("plain", base).href);
  load();
  await expect(save).toBeEnabled();
  await appAddress.fill(base);
  await expect(save).toBeDisabled();
  await owner.unroute("**/_next/static/chunks/**/*.js");

  // Both removed, then another field saved: both stay removed.
  await identity.click();
  await expect(identity).toBeHidden();
  await save.click();
  await expect(save).toBeDisabled();
  await owner.getByLabel("About your app").fill("Pick the Acme workspace.");
  await save.click();
  await expect(save).toBeDisabled();
  await owner.reload();
  await expect(owner.getByLabel("About your app")).toHaveValue("Pick the Acme workspace.");
  await expect(owner.locator('[data-domains][aria-busy="false"]')).toBeAttached();
  await expect(identity).toBeHidden();
  await expect(token).toBeHidden();
});

test("while the app is read again, the page keeps asking for as long as a read can take", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Rhea Recheck");
  await createProject(owner, "Acme", slug);
  // An answer read again (over a week old, say), on a busy worker: the server's answers, faked, so nothing is read.
  const firebase = { host: "identitytoolkit.googleapis.com", provider: "Firebase" };
  const auth0 = { host: "acme.auth0.com", provider: "Auth0" };
  let done = false;
  let fail = false;
  // The page's looks again (the query; its first look is the scan), counted.
  let asks = 0;
  await owner.route(/\/api\/trpc\/screenshotSettings\.(scan|signInDomains)\b/, (route) => {
    asks += new URL(route.request().url()).pathname.endsWith(".signInDomains") ? 1 : 0;
    // tRPC's batch answer (superjson): one result.
    const answer = (json: unknown) => route.fulfill({ json: [{ result: { data: { json } } }] });
    return fail ? route.fulfill({ status: 502 }) : answer(done ? { domains: [firebase, auth0], checking: false } : { domains: [firebase], checking: true });
  });
  // The clock moved a little at a time until the page asks again (it sets its next ask only once an answer is in).
  const nextAsk = async () => {
    const after = asks;
    await expect(async () => {
      await owner.clock.runFor(500);
      expect(asks).toBeGreaterThan(after);
    }).toPass();
  };
  await owner.goto(`/app/${slug}/settings/screenshots`);
  await owner.getByLabel("App address").fill("https://app.example.com");
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("Screenshot settings saved")).toBeVisible();
  await owner.clock.install();
  await owner.reload();
  const checking = owner.getByText("Checking sign-in", { exact: true });
  await expect(checking).toBeVisible();
  // What's kept shows while it's read again.
  await expect(owner.getByRole("button", { name: "Remove identitytoolkit.googleapis.com" })).toBeVisible();

  // Each next ask, 2 seconds after the last answer: still checking, well past half a minute (a read may wait its turn
  // on a busy worker).
  while (asks < 20) {
    await nextAsk();
    await expect(checking).toBeVisible();
  }
  // A look again that fails (the server restarting for a deploy, say) changes nothing, and the page asks again.
  fail = true;
  const failed = owner.waitForResponse((response) => response.status() === 502);
  await nextAsk();
  await failed;
  await expect(checking).toBeVisible();
  fail = false;
  // Its answer then shows.
  done = true;
  await nextAsk();
  await expect(owner.getByRole("button", { name: "Remove acme.auth0.com" })).toBeVisible();
  await expect(checking).toBeHidden();
});

test("a save that changes the app's address starts one read of its sign-in, not another when the address arrives", async ({ browser }) => {
  // The team's app, on this machine: its first page's script calls Firebase Auth, /plain has nothing to find.
  const app = createServer((request, response) => {
    if (request.url === "/main.js") {
      response.writeHead(200, { "content-type": "text/javascript" }).end('const a="identitytoolkit.googleapis.com";');
    } else {
      response.writeHead(200, { "content-type": "text/html" }).end(request.url === "/plain" ? "<html></html>" : '<html><script src="/main.js"></script></html>');
    }
  });
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  try {
    const slug = `e2e-${randomUUID().slice(0, 8)}`;
    const owner = await signUp(browser, APP_URL, "Sam Scan");
    await createProject(owner, "Acme", slug);
    await owner.goto(`/app/${slug}/settings/screenshots`);
    const save = owner.getByRole("button", { name: "Save changes" });
    const appAddress = owner.getByLabel("App address");
    const identity = owner.getByRole("button", { name: "Remove identitytoolkit.googleapis.com" });
    await appAddress.fill(`http://localhost:${(app.address() as AddressInfo).port}`);
    await save.click();
    await expect(identity).toBeVisible();

    // The page's reads (screenshotSettings.scan) from here on, counted and held, as is the save's refresh: the saved
    // address arrives while the read is still on its way.
    let scans = 0;
    let hold = true;
    const held: Route[] = [];
    await owner.route(/\/api\/trpc\/[^?]*screenshotSettings\.scan/, (route) => {
      scans += 1;
      return hold ? void held.push(route) : route.fallback();
    });
    const release = await holdNavigations(owner, /\/settings\/screenshots/);
    await appAddress.fill(new URL("plain", await appAddress.inputValue()).href);
    // The save's own answer, not its toast: the first save's toast can still be on screen.
    const saved = owner.waitForResponse((response) => callsTrpc(response.request(), "screenshotSettings.update"));
    await save.click();
    expect((await saved).ok()).toBe(true);
    await release();
    // The saved address in (the field checks for it), then the read answered: read once.
    await expect(owner.locator('[data-domains][aria-busy="true"]')).toBeAttached();
    hold = false;
    await Promise.all(held.map((route) => route.fallback()));
    await expect(owner.locator('[data-domains][aria-busy="false"]')).toBeAttached();
    await expect(identity).toBeHidden();
    expect(scans).toBe(1);
  } finally {
    await new Promise((resolve) => app.close(resolve));
  }
});

test("a save's read for an address changed elsewhere before its refresh lands isn't kept: that address read again when it arrives, or is saved", async ({ browser }) => {
  // The team's app, on this machine: its first page's script calls Firebase Auth, /plain has nothing to find.
  const app = createServer((request, response) => {
    if (request.url === "/main.js") {
      response.writeHead(200, { "content-type": "text/javascript" }).end('const a="identitytoolkit.googleapis.com";');
    } else {
      response.writeHead(200, { "content-type": "text/html" }).end(request.url === "/plain" ? "<html></html>" : '<html><script src="/main.js"></script></html>');
    }
  });
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  try {
    const slug = `e2e-${randomUUID().slice(0, 8)}`;
    const owner = await signUp(browser, APP_URL, "Rita Race");
    await createProject(owner, "Acme", slug);
    await owner.goto(`/app/${slug}/settings/screenshots`);
    const identity = owner.getByRole("button", { name: "Remove identitytoolkit.googleapis.com" });
    const appAddress = owner.getByLabel("App address");
    const save = owner.getByRole("button", { name: "Save changes" });
    const root = `http://localhost:${(app.address() as AddressInfo).port}/`;
    const plain = `${root}plain`;
    await appAddress.fill(root);
    await save.click();
    await expect(identity).toBeVisible();

    let scans = 0;
    owner.on("request", (request) => void (callsTrpc(request, "screenshotSettings.scan") && (scans += 1)));
    // The owner moves the app to /plain: the save starts its read, its refresh held.
    const release = await holdNavigations(owner, /\/settings\/screenshots/);
    let read = trpcRequest(owner, "screenshotSettings.scan");
    await appAddress.fill(plain);
    await save.click();
    await read;
    // Before it lands, another tab moves the app back: the refresh brings the address the page already shows.
    const other = await owner.context().newPage();
    await other.goto(`/app/${slug}/settings/screenshots`);
    const changeElsewhere = async (address: string) => {
      await other.getByLabel("App address").fill(address);
      const updated = other.waitForResponse((response) => callsTrpc(response.request(), "screenshotSettings.update"));
      const saveElsewhere = other.getByRole("button", { name: "Save changes" });
      await saveElsewhere.click();
      await updated;
      // Its save done there too (the button's name back, nothing left to save): the form is locked while it saves, and
      // an address filled in then would be dropped.
      await expect(saveElsewhere).toBeDisabled();
    };
    await changeElsewhere(root);
    await expect(owner.getByRole("button", { name: "Saving…" })).toBeVisible();
    await release();
    // The save done once its refresh is in (the button says so).
    await expect(save).toBeVisible();
    await expect(identity).toBeVisible();
    // The other tab moves the app to /plain, brought here by a refresh (a running Test's): read as it arrives, not
    // the first save's answer.
    await changeElsewhere(plain);
    read = trpcRequest(owner, "screenshotSettings.scan");
    await owner.evaluate(() => (window as unknown as { next: { router: { refresh(): void } } }).next.router.refresh());
    await read;
    await expect(identity).toBeHidden();
    // And back.
    await changeElsewhere(root);
    read = trpcRequest(owner, "screenshotSettings.scan");
    await owner.evaluate(() => (window as unknown as { next: { router: { refresh(): void } } }).next.router.refresh());
    await read;
    await expect(identity).toBeVisible();
    // The owner saves /plain again (with a note: the form counts /plain as saved, what it last sent): read for this
    // save, not the first one's answer.
    read = trpcRequest(owner, "screenshotSettings.scan");
    await appAddress.fill(plain);
    await owner.getByLabel("About your app").fill("Close the welcome tour.");
    await save.click();
    await read;
    await expect(identity).toBeHidden();
    expect(scans).toBe(4);
  } finally {
    await new Promise((resolve) => app.close(resolve));
  }
});
