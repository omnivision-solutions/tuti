import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { issueCertificate, publishTxt } from "./dns";
import { APP_URL, portalUrl } from "./env";
import { apiFor, backToPortal, callsTrpc, createProject, fillSignUp, holdActions, newPerson, signUp, trpcRequest } from "./helpers";

test("the team puts the portal on its own domain: adds it, verifies it with a TXT record, and people sign up and post there", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  // *.localhost reaches this machine in Chromium, like a domain pointed at Tuti.
  const domain = `help.${slug}.localhost`;
  const domainUrl = `http://${domain}:${new URL(APP_URL).port}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  await owner.goto(`/app/${slug}/settings/address`);
  // Settings → Address: three ways to go live, side by side, the Tuti address picked: its address is one row, to open or copy.
  await expect(owner.getByRole("heading", { level: 2, name: "Portal address" })).toBeVisible();
  const tutiOption = owner.getByRole("radio", { name: /Tuti address/ });
  const domainOption = owner.getByRole("radio", { name: /Custom domain/ });
  await expect(tutiOption).toHaveAttribute("aria-checked", "true");
  const desktop = owner.viewportSize()!;
  await owner.setViewportSize({ width: 1440, height: 900 });
  expect((await domainOption.boundingBox())!.y).toBe((await tutiOption.boundingBox())!.y);
  const address = owner.locator('[data-slot="setting-row"]', { hasText: "Your Tuti address" });
  await expect(address).toContainText("Always works, also beside a domain.");
  await expect(address.getByRole("link", { name: portalUrl(slug) })).toHaveAttribute("href", portalUrl(slug));
  await checkpoint(owner, "settings-domain");
  // The page's column is centred in its sheet, wide enough that the examples of a domain and a sub-folder aren't cut short.
  const body = owner.locator('[data-slot="pane-body"]').last();
  const column = (await body.locator(".settings-cards").boundingBox())!;
  const sheet = (await body.boundingBox())!;
  expect(Math.abs(column.x - sheet.x - (sheet.x + sheet.width - column.x - column.width))).toBeLessThanOrEqual(2);
  for (const option of [domainOption, owner.getByRole("radio", { name: /Sub-folder/ })]) {
    expect(await option.locator(".truncate").evaluateAll((spans) => spans.filter((span) => span.scrollWidth > span.clientWidth).length)).toBe(0);
  }
  // Scrolled past its height, the header shrinks to the title alone, and what's on the page stays where the scroll put
  // it (a click on what was just scrolled to lands there); a shorter scroll keeps the header. Back at the top, the
  // group's over the title again.
  await owner.setViewportSize({ width: 1440, height: 320 });
  // Room to scroll past the header, and further, however tall the page's own content is.
  await body.evaluate((box) => {
    const room = document.createElement("div");
    room.dataset.testRoom = "";
    room.style.height = "300px";
    box.append(room);
  });
  await expect.poll(() => body.evaluate((box) => box.scrollHeight - box.clientHeight)).toBeGreaterThan(200);
  const header = owner.getByRole("region", { name: "Address" }).locator('[data-slot="pane-header"]');
  const tall = (await header.boundingBox())!.height;
  // Where the page is scrolled each time the header shrinks.
  await header.evaluate((element) => {
    const body = element.parentElement!.querySelector('[data-slot="pane-body"]')!;
    const shrunk: number[] = ((window as unknown as { shrunk: number[] }).shrunk = []);
    new MutationObserver(() => element.hasAttribute("data-compact") && shrunk.push(body.scrollTop)).observe(element, { attributes: true, attributeFilter: ["data-compact"] });
  });
  // Each scroll's event handled before the next step (the header's listener came first).
  const scrollBody = (top: number) => body.evaluate((box, y) => new Promise((done) => {
    document.addEventListener("scroll", done, { capture: true, once: true });
    const from = box.scrollTop;
    box.scrollTo(0, y);
    // Already there (at the bottom): no scroll, no event.
    if (box.scrollTop === from) done(undefined);
  }), top);
  const top = (await address.boundingBox())!.y;
  await scrollBody(50);
  await scrollBody(150);
  await expect(header).toHaveAttribute("data-compact", "true");
  expect(await owner.evaluate(() => (window as unknown as { shrunk: number[] }).shrunk[0])).toBeGreaterThan(50);
  expect(Math.abs((await address.boundingBox())!.y - (top - 150))).toBeLessThanOrEqual(1);
  // The group's still there for screen readers, taking no room.
  expect((await header.getByText("Portal & widget").boundingBox())!.height).toBeLessThanOrEqual(1);
  await expect(header.getByRole("heading", { level: 1, name: "Address" })).toBeVisible();
  expect((await header.boundingBox())!.height).toBeLessThan(tall - 30);
  await checkpoint(owner, "settings-header-compact");
  await scrollBody(0);
  await expect.poll(async () => (await header.getByText("Portal & widget").boundingBox())!.height).toBeGreaterThan(1);
  // Shrinking at the very bottom leaves the page at its bottom.
  await scrollBody(10_000);
  await expect(header).toHaveAttribute("data-compact", "true");
  expect(await body.evaluate((box) => box.scrollHeight - box.clientHeight - box.scrollTop)).toBeLessThanOrEqual(1);
  await scrollBody(0);
  await expect(header).not.toHaveAttribute("data-compact");
  // A smooth scroll (Page Down, End) goes all the way, shrinking the header on its way rather than stopping there.
  await body.evaluate((box) => box.scrollTo({ top: 10_000, behavior: "smooth" }));
  await expect(header).toHaveAttribute("data-compact", "true");
  await expect.poll(() => body.evaluate((box) => box.scrollHeight - box.clientHeight - box.scrollTop)).toBeLessThanOrEqual(1);
  await scrollBody(0);
  // On a page that overflows only a little past the header's height too: shrinking near its bottom doesn't stop it.
  const room = await body.evaluate((box) => box.scrollHeight - box.clientHeight);
  await owner.setViewportSize({ width: 1440, height: Math.round(320 + room - tall - 20) });
  await expect.poll(() => body.evaluate((box) => box.scrollHeight - box.clientHeight)).toBeLessThanOrEqual(tall + 21);
  await body.evaluate((box) => box.scrollTo({ top: 10_000, behavior: "smooth" }));
  await expect(header).toHaveAttribute("data-compact", "true");
  await expect.poll(() => body.evaluate((box) => box.scrollHeight - box.clientHeight - box.scrollTop)).toBeLessThanOrEqual(1);
  await scrollBody(0);
  await body.evaluate((box) => box.querySelector("[data-test-room]")!.remove());
  await owner.setViewportSize({ width: 1440, height: 900 });
  // On a phone the options go one under another and the address under its label; nothing runs off the side.
  await owner.setViewportSize({ width: 390, height: 844 });
  const tutiBox = (await tutiOption.boundingBox())!;
  expect((await domainOption.boundingBox())!.y).toBeGreaterThanOrEqual(tutiBox.y + tutiBox.height);
  const addressLabel = (await address.getByText("Always works, also beside a domain.").boundingBox())!;
  expect((await address.getByRole("link").boundingBox())!.y).toBeGreaterThanOrEqual(addressLabel.y + addressLabel.height);
  expect(await owner.locator('[data-slot="pane-body"]').last().evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await checkpoint(owner, "settings-domain-phone");
  await owner.setViewportSize(desktop);
  await owner.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await address.getByRole("button", { name: "Copy your portal's address" }).click();
  await expect(owner.getByText("Copied")).toBeVisible();
  expect(await owner.evaluate(() => navigator.clipboard.readText())).toBe(portalUrl(slug));

  // They pick a domain of their own. While it's connected the button is off, and keeps focus.
  await domainOption.click();
  await owner.getByRole("textbox", { name: "Custom domain" }).fill(domain);
  let release = await holdActions(owner);
  // Saved through tRPC (domain.set), not a server action.
  const connecting = trpcRequest(owner, "domain.set");
  await owner.getByRole("button", { name: "Connect domain" }).click();
  await connecting;
  await expect(owner.getByRole("button", { name: "Connecting…" })).toHaveAttribute("aria-disabled", "true");
  await expect(owner.getByRole("button", { name: "Connecting…" })).toBeFocused();
  await release();
  // In steps: the domain's done, its DNS records are next.
  const domainStep = owner.getByRole("region", { name: "Domain", exact: true });
  await expect(domainStep.getByText("Waiting for DNS")).toBeVisible();
  await expect(owner.getByRole("listitem").filter({ has: owner.getByRole("heading", { name: "DNS records" }) })).toHaveAttribute("aria-current", "step");
  // The records to add in a table, each part selectable, with its Copy button; neither found yet.
  const records = owner.getByRole("table", { name: `DNS records for ${domain}` });
  const txt = records.getByRole("row").filter({ hasText: "TXT" });
  await expect(txt).toContainText(`_tuti.${domain}`);
  await expect(txt).toContainText("Pending");
  await expect(records.getByRole("row").filter({ hasText: "CNAME" })).toContainText("customers.example.com");
  await expect(txt.getByRole("button", { name: "Copy TXT content" })).toBeVisible();
  // On a phone each record is a block, its parts labelled; nothing runs off the side.
  await owner.setViewportSize({ width: 1440, height: 900 });
  await checkpoint(owner, "settings-custom-domain-pending-wide", { toasts: false });
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.locator('[data-slot="pane-body"]').last().evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await checkpoint(owner, "settings-custom-domain-pending-phone", { toasts: false });
  await owner.setViewportSize(desktop);
  // While it's connected, switching waits for it to be removed (the others are aria-disabled, and say why when clicked).
  await owner.getByRole("radio", { name: /Sub-folder/ }).click({ force: true });
  await expect(owner.getByText(`Remove ${domain} before switching.`)).toBeVisible();
  await expect(owner.getByRole("radio", { name: /Custom domain/ })).toHaveAttribute("aria-checked", "true");
  await checkpoint(owner, "settings-custom-domain-pending");

  // Before the record is there, it says what's missing; nobody can reach the portal there yet.
  const visitor = await newPerson(browser, domainUrl);
  expect((await visitor.request.get("/")).status()).toBe(404);
  // While it checks, the button is off and keeps focus.
  release = await holdActions(owner);
  await owner.getByRole("button", { name: "Check DNS" }).click();
  await expect(owner.getByRole("button", { name: "Checking…" })).toHaveAttribute("aria-disabled", "true");
  await expect(owner.getByRole("button", { name: "Checking…" })).toBeFocused();
  await release();
  await expect(owner.getByText(`We couldn't find the TXT record _tuti.${domain}`, { exact: false })).toBeVisible();

  await publishTxt(`_tuti.${domain}`, await txt.locator("code").nth(1).innerText());
  // Copying a part puts it on the clipboard.
  // (Read till it's there, not by its toast: the first "Copied" may still be showing.)
  await txt.getByRole("button", { name: "Copy TXT name" }).click();
  await expect.poll(() => owner.evaluate(() => navigator.clipboard.readText())).toBe(`_tuti.${domain}`);
  // Back from their DNS provider's one-click flow ("Add with Cloudflare") having cancelled it: nothing's checked. Its
  // "Copied" means the page has hydrated and run its effects, so a check it made would have been asked by then
  // (counted below). Clicked once React has the button: before then a click does nothing.
  let checks = 0;
  owner.on("request", (request) => {
    if (callsTrpc(request, "domain.verify")) checks++;
  });
  await owner.goto(`/app/${slug}/settings/address?dns=added&error=access_denied`);
  const copyName = txt.getByRole("button", { name: "Copy TXT name" });
  await owner.waitForFunction((button) => Object.keys(button!).some((key) => key.startsWith("__reactFiber")), await copyName.elementHandle());
  await copyName.click();
  await expect(owner.getByText("Copied")).toBeVisible();
  await expect(domainStep.getByText("Waiting for DNS")).toBeVisible();
  // Back with the records added: checked at once, without Check DNS, and only the once.
  await owner.goto(`/app/${slug}/settings/address?dns=added`);
  await expect(owner.getByText(`${domain} is verified`)).toBeVisible();
  expect(checks).toBe(1);
  // The page drops `?dns=added` once it has checked (waited for: it's replaced after the check renders).
  await expect.poll(() => new URL(owner.url()).search).toBe("");
  // Cloudflare gets its certificate once the CNAME points at Tuti.
  await expect(domainStep.getByText("Certificate pending", { exact: true })).toBeVisible();
  // The TXT record's found; the CNAME waits for the certificate.
  await expect(txt).toContainText("Verified");
  await expect(records.getByRole("row").filter({ hasText: "CNAME" })).toContainText("Pending");
  await checkpoint(owner, "settings-custom-domain-certificate-pending");
  await issueCertificate(domain);
  // Check again asks for the page afresh. A render still on its way from the check above may get there first (asked after
  // the certificate came), and the button's gone: either way the page shows it.
  const verifiedBadge = domainStep.locator('[data-slot="badge"]', { hasText: /^Verified$/ });
  await expect(async () => {
    const checkAgain = owner.getByRole("button", { name: "Check again" });
    if (await checkAgain.isVisible()) {
      await checkAgain.click({ timeout: 1_000 });
    }
    // The domain's own badge: the records below say Verified too.
    await expect(verifiedBadge).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await expect(records.getByRole("row").filter({ hasText: "CNAME" })).toContainText("Verified");
  await expect(owner.getByRole("region", { name: "Live" })).toContainText(`Your portal answers at ${domain}`);
  await checkpoint(owner, "settings-custom-domain-verified");

  // From now on its Tuti address sends people to the domain.
  const elsewhere = await newPerson(browser, portalUrl(slug));
  await expect(async () => {
    await elsewhere.goto("/roadmap?from=old");
    expect(elsewhere.url()).toBe(`${domainUrl}/roadmap?from=old`);
  }).toPass({ timeout: 20_000 });

  // The portal answers there (within seconds: servers keep lookups briefly), and its forms work there.
  await expect(async () => {
    await visitor.goto("/feedback/feature-requests");
    await expect(visitor.getByRole("heading", { name: "Feature requests" })).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });

  // The project's own widget (Customize → Widget, on by default): its panel is on this domain, where the reader's session is.
  await expect(visitor.locator("script[data-on-portal]")).toHaveCount(1);
  await visitor.getByRole("button", { name: "Feedback" }).click();
  await expect(visitor.locator('iframe[title="Feedback"]')).toHaveAttribute("src", `${domainUrl}/widget`);

  // The team's own HTML (Branding → Custom code) runs on their domain, scripts too, and never on a Tuti address.
  await owner.goto(`/app/${slug}/settings/branding#custom-code`);
  await expect(owner.getByText(new RegExp(`^Runs on ${domain}(:\\d+)?, not in this preview\\.$`))).toBeVisible();
  // An external script, then one that needs it: they run in that order, as on a page of their own.
  await owner
    .getByLabel("Custom HTML")
    .fill(
      // A script that isn't JavaScript (and so never loads) holds nothing up.
      // In an element too.
      '<p id="team-html">From the team</p><script type="text/plain" src="data:text/plain,x"></script><div><script src="data:text/javascript,window.teamLib={ready:\'ran\'}"></script><script>document.body.dataset.teamScript = window.teamLib.ready</script></div>',
    );
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("Custom code saved")).toBeVisible();
  await visitor.goto("/feedback/feature-requests");
  await expect(visitor.locator("#team-html")).toHaveText("From the team");
  await expect(visitor.locator("body")).toHaveAttribute("data-team-script", "ran");
  const onTuti = await newPerson(browser, portalUrl(slug));
  await onTuti.goto("/feedback/feature-requests?customize=1");
  await expect(onTuti.getByRole("heading", { name: "Feature requests" })).toBeVisible();
  await expect(onTuti.locator("#team-html")).toHaveCount(0);
  await expect(onTuti.locator("body")).not.toHaveAttribute("data-team-script", "ran");

  // Another tool's widget.js (here only named, in a comment) isn't Tuti's: the portal keeps its own.
  await owner.getByLabel("Custom HTML").fill("<!-- https://chat.example.com/js/widget.js -->");
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await visitor.goto("/feedback/feature-requests");
  await expect(visitor.locator("script[data-on-portal]")).toHaveCount(1);

  // Custom code that adds the widget its own way (here without its launcher): it gives way to the portal's own, which Ask AI
  // and the reader's sign-in here need. One launcher, the portal's. On the Tuti address, where their code doesn't run, the
  // portal's is there too.
  await owner.getByLabel("Custom HTML").fill(`<script src="${APP_URL}/api/widget.js" data-project="${slug}" data-hide-launcher async></script>`);
  await owner.getByRole("button", { name: "Save changes" }).click();
  // Saved once it has nothing left to save (the first save's toast may still be up).
  await expect(owner.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await visitor.goto("/feedback/feature-requests");
  await expect(visitor.locator('script[src$="/widget.js"]')).toHaveCount(1);
  await expect(visitor.locator("script[data-on-portal]")).toHaveCount(1);
  await expect(visitor.getByRole("button", { name: "Feedback" })).toHaveCount(1);
  await onTuti.reload();
  await expect(onTuti.locator("script[data-on-portal]")).toHaveCount(1);
  // With the portal's own turned off, Custom code's still gives way (Ask AI and sign-in need the portal's), and brings the
  // portal's launcher back.
  const api = await apiFor(owner, slug);
  await api("/widget", { onPortal: false }, "PATCH");
  await owner.goto(`/app/${slug}/settings/branding#custom-code`);
  // Filled once the form has hydrated (its "Save changes" is there): hydrating midway through the fill drops its
  // select-all, and the new code goes in front of the saved one instead of replacing it.
  await expect(owner.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await owner.getByLabel("Custom HTML").fill(`<script src="${APP_URL}/api/widget.js" data-project="${slug}" async></script>`);
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await visitor.goto("/feedback/feature-requests");
  await expect(visitor.locator("script[data-on-portal]")).not.toHaveAttribute("data-hide-launcher");
  await expect(visitor.getByRole("button", { name: "Feedback" })).toHaveCount(1);
  // Its panel is the portal's, on this domain.
  await visitor.getByRole("button", { name: "Feedback" }).click();
  await expect(visitor.locator('iframe[title="Feedback"]')).toHaveAttribute("src", `${domainUrl}/widget`);
  // Added without its launcher (data-hide-launcher), it brings none back.
  await owner.getByLabel("Custom HTML").fill(`<script src="${APP_URL}/api/widget.js" data-project="${slug}" data-hide-launcher async></script>`);
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await visitor.goto("/feedback/feature-requests");
  await expect(visitor.locator("script[data-on-portal]")).toHaveAttribute("data-hide-launcher", "");
  await expect(visitor.getByRole("button", { name: "Feedback" })).toHaveCount(0);
  // Nor hidden through TutiSettings.
  await owner
    .getByLabel("Custom HTML")
    .fill(`<script>window.TutiSettings = { hideLauncher: true };</script><script src="${APP_URL}/api/widget.js" data-project="${slug}" async></script>`);
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await visitor.goto("/feedback/feature-requests");
  await expect(visitor.locator("script[data-on-portal]")).toHaveAttribute("data-hide-launcher", "");
  await expect(visitor.getByRole("button", { name: "Feedback" })).toHaveCount(0);
  await api("/widget", { onPortal: true }, "PATCH");

  await visitor.getByRole("banner").getByRole("link", { name: "Sign in" }).click();
  await expect(visitor).toHaveURL(`${domainUrl}/sign-in?next=%2Ffeedback%2Ffeature-requests`);
  // The account is made on the app (a password is never typed on the team's domain), and back.
  await visitor.getByRole("link", { name: "Create an account" }).click();
  // The portal's sign-up (its sign-in has a "Use a password instead" too), then the app's.
  await visitor.waitForURL((url) => url.pathname === "/sign-up");
  await visitor.getByRole("link", { name: "Use a password instead" }).click();
  await visitor.waitForURL((url) => url.origin === APP_URL && url.pathname === "/app/auth/sign-up");
  await fillSignUp(visitor, "Ada", `e2e-${randomUUID()}@example.com`);
  await visitor.waitForURL((url) => url.pathname === "/app/auth/continue");
  await backToPortal(visitor);
  await expect(visitor).toHaveURL(`${domainUrl}/feedback/feature-requests`);
  await expect(visitor.getByRole("button", { name: "Account" })).toBeVisible();
  await visitor.goto("/feedback/feature-requests");
  await visitor.getByRole("button", { name: "New post" }).click();
  await visitor.getByLabel("Title").fill("Dark mode on our own domain");
  await visitor.getByRole("button", { name: "Submit post" }).click();
  await visitor.getByRole("link", { name: "Dark mode on our own domain" }).click();
  // Its page is on that domain too.
  await visitor.waitForURL((url) => url.origin === domainUrl && url.pathname.startsWith("/feedback/feature-requests/"));
  await expect(visitor.getByRole("heading", { name: "Dark mode on our own domain" })).toBeVisible();
  await checkpoint(visitor, "portal-on-custom-domain");

  // Removed, it stops answering there.
  await owner.goto(`/app/${slug}/settings/address`);
  // A destructive button, hovered: its text reads on the tint (colours.test.ts holds the contrast).
  await owner.getByRole("button", { name: "Remove domain" }).hover();
  await checkpoint(owner, "settings-custom-domain-remove");
  await owner.getByRole("button", { name: "Remove domain" }).click();
  await owner.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(owner.getByText(`${domain} removed`)).toBeVisible();
  await expect(owner.getByRole("textbox", { name: "Custom domain" })).toBeVisible();
  // Its Remove button went with it: focus is on the option still picked.
  await expect(domainOption).toBeFocused();
  await expect(owner.getByRole("radio", { name: /Sub-folder/ })).toHaveAttribute("aria-disabled", "false");
  await expect(async () => expect((await visitor.request.get("/")).status()).toBe(404)).toPass({ timeout: 20_000 });
  // And the Tuti address is the portal's again.
  await expect(async () => {
    await elsewhere.goto("/roadmap");
    expect(elsewhere.url()).toBe(`${portalUrl(slug)}/roadmap`);
  }).toPass({ timeout: 20_000 });
});
