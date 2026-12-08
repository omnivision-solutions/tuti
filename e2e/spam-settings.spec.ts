import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL, SUPPORT_EMAIL_DOMAIN } from "./env";
import { apiFor, createProject, expectMoreView, moreView, signUp, trpcRequest } from "./helpers";
import { rawEmail, receive } from "./inbound";
import { nextDecision } from "./model";

// Wide enough for the Inbox's four panes: its views, the list, the conversation and its details.
test.use({ viewport: { width: 1440, height: 900 } });

test("an owner adds block rules of a few kinds in Settings → Spam filter, tries a message, and the next emails are filed by them; a rule removed lets its sender in again", async ({ browser }, testInfo) => {
  // Four emails and as many page loads.
  test.setTimeout(120_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/email`);
  await owner.getByRole("button", { name: "Get a support address" }).click();
  await expect(owner.getByRole("button", { name: "Copy support address" })).toBeVisible();
  const address = `support@${slug}.${SUPPORT_EMAIL_DOMAIN}`;

  // Settings → Inbox › Spam filter, in the menu and opened by Workflows' step's Edit, which counts the rules; its old address under Workflows opens it too.
  await owner.goto(`/app/${slug}/settings/workflows`);
  const step = owner.locator("li#spam");
  await expect(step).toContainText("No rules");
  await step.getByRole("link", { name: "Edit spam filter" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/spam`);
  await expect(owner.getByRole("heading", { name: "Spam filter", level: 1 })).toBeVisible();
  await expect(owner.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Spam filter", exact: true })).toHaveAttribute("aria-current", "page");
  await owner.goto(`/app/${slug}/settings/workflows/spam`);
  await owner.waitForURL(`**/app/${slug}/settings/spam`);
  const main = owner.getByRole("main");
  const card = (title: string) => main.locator("section:not(:has(section))").filter({ has: owner.getByRole("heading", { name: new RegExp(`^${title}`), level: 2 }) });
  const rules = card("Block rules");
  // In Settings a card's title is its small capitals (docs/design.md → Settings label).
  await expect(rules.getByRole("heading", { level: 2 })).toHaveCSS("font-size", "11px");
  /** Adds a rule: the field, matcher and who it applies to picked where given (Sender domain, "is", Everyone to start), then the value. */
  const add = async (value: string, field?: string, matcher?: string, appliesTo?: string) => {
    for (const [label, option] of [["Field", field], ["Matcher", matcher], ["Applies to", appliesTo]] as const) {
      if (option) {
        await rules.getByRole("combobox", { name: label }).click();
        await owner.getByRole("option", { name: option, exact: true }).click();
      }
    }
    await rules.getByLabel("Value").fill(value);
    await rules.getByRole("button", { name: "Add rule" }).click();
  };

  // No allowed list while it's empty.
  await expect(rules.getByRole("listitem")).toHaveCount(0);
  await expect(owner.getByRole("heading", { name: /^Allowed/ })).toHaveCount(0);
  await expect(rules.getByRole("combobox", { name: "Field" })).toContainText("Sender domain");
  await expect(rules.getByRole("combobox", { name: "Matcher" })).toContainText("is");
  await expect(rules.getByRole("combobox", { name: "Applies to" })).toContainText("Everyone");

  // What can't be a domain is refused, and stays in the field; a domain is for its subdomains.
  await add("not a domain");
  await expect(rules).toContainText("Enter a domain, like acme.example");
  await expect(rules.getByLabel("Value")).toHaveValue("not a domain");
  // Added through tRPC (spam.update), not a server action.
  const ruleSaved = trpcRequest(owner, "spam.update");
  await add("Spam-Corp.example");
  await ruleSaved;
  await expect(owner.getByText("Rule added")).toBeVisible();
  await expect(rules.getByRole("listitem")).toHaveText(["Sender domain · is · spam-corp.example"]);
  await expect(rules.getByLabel("Value")).toHaveValue("");
  // Narrower, so the page's column (lined up under its title) reaches the window's middle, under the top-centre toasts.
  await owner.setViewportSize({ width: 1100, height: 900 });
  await add("Facebook Admin", "Subject or body", "contains");
  // Field's list opens over its field, up to the pane's top, where the rules' toasts are: the list draws over a toast, so
  // the option under it can be picked. Looked at as soon as a toast is over an option, whichever of the two came first.
  // The rules' form scrolled to the pane's top first: under the page's header, its list wouldn't reach the toasts.
  await rules.getByRole("combobox", { name: "Field" }).evaluate((field) => field.scrollIntoView({ block: "start" }));
  await rules.getByRole("combobox", { name: "Field" }).click();
  const drawn = await owner.waitForFunction(() => {
    const toasts = [...document.querySelectorAll("[data-sonner-toast]")].map((toast) => toast.getBoundingClientRect());
    for (const option of document.querySelectorAll('[role="option"]')) {
      const { left, top, width, height } = option.getBoundingClientRect();
      const [x, y] = [left + width / 2, top + height / 2];
      if (toasts.some((box) => box.left <= x && x <= box.right && box.top <= y && y <= box.bottom)) {
        return { optionOnTop: option.contains(document.elementFromPoint(x, y)) };
      }
    }
    return null;
  });
  expect(await drawn.jsonValue()).toEqual({ optionOnTop: true });
  // No groups: no "User in group" to pick.
  await expect(owner.getByRole("option", { name: "User in group" })).toHaveCount(0);
  await owner.keyboard.press("Escape");
  await owner.setViewportSize({ width: 1440, height: 900 });
  await add("*giveaway*", "Sender name", "matches pattern", "Strangers only");
  // With the lists closed again, that rule's toast is on top, where toasts are (sonner's own layer).
  await expect(owner.locator("[data-sonner-toaster]")).toHaveCSS("z-index", "999999999");
  await expect(rules.getByRole("listitem")).toHaveText([
    "Sender name · matches pattern · *giveaway* · strangers only",
    "Subject or body · contains · Facebook Admin",
    "Sender domain · is · spam-corp.example",
  ]);
  await expect(rules.getByRole("heading", { level: 2 })).toHaveText("Block rules 3");
  // One that's there already, however it's written, says so.
  await add("facebook-admin", "Subject or body", "contains", "Everyone");
  await expect(rules).toContainText("That rule is already there");
  await add("@SPAM-corp.example", "Sender domain", "is");
  await expect(rules).toContainText("That rule is already there");
  await rules.getByLabel("Value").fill("");

  // The AI spam check: Off till it's described, saved with the page's Save changes, and On on the next visit.
  const check = card("AI spam check");
  await expect(check.getByRole("heading", { level: 2 })).toHaveText("AI spam check Off");
  await expect(check).toContainText("Tuti AI checks what the rules miss.");
  await check.getByLabel("Describe your spam").fill("Agencies offering SEO work are spam");
  await owner.getByRole("button", { name: "Save changes" }).click();
  await expect(owner.getByText("Guidance saved")).toBeVisible();
  await owner.reload();
  await expect(card("AI spam check").getByLabel("Describe your spam")).toHaveValue("Agencies offering SEO work are spam");
  await expect(card("AI spam check").getByRole("heading", { level: 2 })).toHaveText("AI spam check On");

  // Test a message: in the page's header, beside Save changes (no row under the cards), it opens a dialog listing the newest emails, the Inbox's or Spam's (none yet), or
  // Write your own: the form, focus in it. What the filter would do with it, and which rule. What was typed stays, to
  // change and try again.
  const open = owner.locator("header").getByRole("button", { name: "Test a message" });
  await expect(open).toHaveText("Test a message");
  await open.click();
  const attempt = owner.getByRole("dialog", { name: "Test a message" });
  await expect(attempt.getByRole("radiogroup", { name: "Folder" }).getByRole("radio")).toHaveCount(2);
  await expect(attempt.getByRole("searchbox", { name: "Search messages" })).toBeFocused();
  await expect(attempt.getByRole("status")).toHaveText("No emails in the Inbox yet");
  await attempt.getByRole("button", { name: "Write your own" }).click();
  await expect(attempt).toContainText("Nothing is saved; Tuti AI may read it.");
  await expect(attempt.getByLabel("From")).toBeFocused();
  // To starts as the project's support address.
  await expect(attempt.getByLabel("To")).toHaveValue(address);
  await attempt.getByLabel("From").fill("Kim Lee <e2e-kim@strangers.example>");
  await attempt.getByLabel("Subject").fill("A notice");
  await attempt.getByLabel("Message").fill("This is the facebook admin: your page will be disabled.");
  const tried = trpcRequest(owner, "spam.try");
  await attempt.getByRole("button", { name: "Test" }).click();
  await tried;
  await expect(attempt.getByRole("status")).toHaveText("Spam detected. Your rule “subject or body contains Facebook Admin”.");
  await attempt.getByLabel("From").fill("e2e-lee@mail.spam-corp.example");
  await attempt.getByLabel("Message").fill("Buy 10,000 followers today.");
  await attempt.getByRole("button", { name: "Test" }).click();
  await expect(attempt.getByRole("status")).toHaveText("Spam detected. Your rule “sender domain is spam-corp.example”.");
  await expect(attempt.getByLabel("Subject")).toHaveValue("A notice");
  // The name in From, for rules on the sender's name.
  await attempt.getByLabel("From").fill("Big GIVEAWAY team <e2e-win@prizes.example>");
  await attempt.getByLabel("Message").fill("Claim your prize.");
  await attempt.getByRole("button", { name: "Test" }).click();
  await expect(attempt.getByRole("status")).toHaveText("Spam detected. Your rule “sender name matches pattern *giveaway* (strangers only)”.");
  // The screen and the dialog with its result in one picture: the window is made tall enough for both.
  await owner.setViewportSize({ width: 1440, height: 1300 });
  await checkpoint(owner, "spam-settings", { fullPage: false });
  await owner.setViewportSize({ width: 1440, height: 900 });
  // With the guidance written, a stranger's message no rule decides is the AI check's to judge: it's asked.
  const stranger = `e2e-kim-${slug}@example.com`;
  await nextDecision({ spam: 0.12 }, stranger);
  await attempt.getByLabel("From").fill(stranger);
  await attempt.getByLabel("Message").fill("Can I export to CSV?");
  await attempt.getByRole("button", { name: "Test" }).click();
  await expect(attempt.getByRole("status")).toHaveText("Goes to Inbox. The AI check was 12% sure it's spam.");
  // On a phone nothing is wider than the screen.
  const desktop = owner.viewportSize()!;
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // A message of one long line wraps in the dialog: it stays the screen's width (Test in view).
  const message = attempt.getByLabel("Message");
  await message.fill(`Visit https://prizes.example/${"claim".repeat(40)} now`);
  expect(await attempt.evaluate((dialog) => dialog.scrollWidth - dialog.clientWidth)).toBeLessThanOrEqual(0);
  // A long email scrolls inside its box. In a short window the email scrolls above the bar with Test: in view from the
  // top of the form, and a field tabbed to is never left behind it.
  await message.fill("Hi,\n\nWe would like to place a banner on your website.\n".repeat(30));
  await owner.setViewportSize({ width: 390, height: 420 });
  await attempt.getByLabel("From").focus();
  // Once laid out again at the new height.
  const email = attempt.locator("form > div").first();
  await expect.poll(() => email.evaluate((area) => area.scrollHeight - area.clientHeight)).toBeGreaterThan(0);
  const testButton = attempt.getByRole("button", { name: "Test" });
  await expect(testButton).toBeInViewport({ ratio: 1 });
  for (const field of ["To", "Subject"]) {
    await owner.keyboard.press("Tab");
    await expect(attempt.getByLabel(field)).toBeFocused();
    const box = (await attempt.getByLabel(field).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual((await testButton.locator("xpath=..").boundingBox())!.y);
  }
  // In a tiny window (a laptop's at 400% zoom) the email keeps room for a field or two; the dialog scrolls instead.
  await owner.setViewportSize({ width: 320, height: 256 });
  await expect.poll(() => email.evaluate((area) => area.getBoundingClientRect().height)).toBeGreaterThanOrEqual(128);
  await owner.setViewportSize({ width: 390, height: 844 });
  await message.fill("Can I export to CSV?");
  await checkpoint(owner, "spam-settings-phone");
  // Closed, focus is back on Test a message; opened again, what was typed and said is still there.
  await owner.keyboard.press("Escape");
  await expect(attempt).toBeHidden();
  await expect(open).toBeFocused();
  // On a phone the header's button is its flask alone, leaving the title its room: whole, not cut short with an ellipsis.
  expect(await owner.getByRole("heading", { level: 1, name: "Spam filter" }).evaluate((title) => title.scrollWidth <= title.clientWidth)).toBe(true);
  await checkpoint(owner, "spam-settings-phone-closed");
  await owner.setViewportSize(desktop);
  await open.click();
  await expect(attempt.getByLabel("From")).toBeFocused();
  await expect(attempt.getByRole("status")).toHaveText("Goes to Inbox. The AI check was 12% sure it's spam.");
  await expect(attempt.getByLabel("From")).toHaveValue(stranger);
  await expect(attempt.getByLabel("Message")).toHaveValue("Can I export to CSV?");
  await owner.keyboard.press("Escape");
  await expect(attempt).toBeHidden();

  // Testing changed nothing. Now the emails: the blocked domain's, a stranger's with the phrase and a "giveaway" name go
  // to Spam; one with none of them reaches the inbox.
  await receive(address, rawEmail("Lee Roe <e2e-lee@mail.spam-corp.example>", "Cheap followers", "Buy 10,000 followers today."));
  await receive(address, rawEmail("Kim Lee <e2e-kim@strangers.example>", "A notice", "This is the FACEBOOK ADMIN: your page will be disabled."));
  await receive(address, rawEmail("Big Giveaway Team <e2e-win@prizes.example>", "You won", "Claim your prize."));
  await receive(address, rawEmail("Acme forms <e2e-forms@relay.example>", "Contact form", "Someone wrote: how do I export my data?"));
  // The last is held while the AI check (the guidance is written) judges it, then released: a reload till it's in.
  await expect(async () => {
    await owner.goto(`/app/${slug}/inbox`);
    await expectMoreView(owner, "Needs reply 1");
  }).toPass({ timeout: 30_000 });
  await (await moreView(owner, "Spam 3")).click();
  const rows = owner.getByRole("main").getByRole("listitem");
  await expect(rows).toHaveCount(3);
  // The conversation says which rule.
  await rows.filter({ hasText: "A notice" }).getByRole("link").click();
  await expect(owner.locator(".inbox-spam-notice")).toContainText("Marked as spam: it matches your rule “Subject or body contains Facebook Admin”");
  // An owner may take it out with the rule that filed it.
  await expect(owner.locator(".inbox-spam-notice").getByRole("button", { name: "Not spam, and remove the rule" })).toBeVisible();
  await checkpoint(owner, "filed-by-a-rule", { fullPage: false });

  // Removed (under its ⋯), the domain's next email arrives. Workflows' step counts the rules there are.
  await owner.goto(`/app/${slug}/settings/workflows`);
  await expect(step).toContainText("3 rules");
  await step.getByRole("link", { name: "Edit spam filter" }).click();
  await rules.getByRole("button", { name: "Actions for Sender domain is spam-corp.example" }).click();
  await owner.getByRole("menuitem", { name: "Remove" }).click();
  await expect(owner.getByText("Rule removed")).toBeVisible();
  await expect(rules.getByRole("listitem")).toHaveCount(2);
  // Its row and menu are gone: the keyboard's focus is in the value field.
  await expect(rules.getByLabel("Value")).toBeFocused();
  await receive(address, rawEmail("Lee Roe <e2e-lee@mail.spam-corp.example>", "Followers, again", "Last chance."));
  // Held while the AI check judges it, then released.
  await expect(async () => {
    await owner.goto(`/app/${slug}/inbox`);
    await expectMoreView(owner, "Needs reply 2");
  }).toPass({ timeout: 30_000 });
  await expectMoreView(owner, "Spam 3");

  // An address allowed before (or over the API) is listed while it lets its sender through, so it can be removed; none
  // is added here.
  const api = await apiFor(owner, slug);
  await api("/spam", { allow: ["e2e-forms@relay.example"] }, "PATCH");
  await owner.goto(`/app/${slug}/settings/spam`);

  // Test a message offers the emails that came, newest first: Spam's three; one picked fills the form, to test as it is.
  await owner.getByRole("button", { name: "Test a message" }).click();
  const picker = owner.getByRole("dialog", { name: "Test a message" });
  await expect(picker.getByRole("list", { name: "Messages" }).getByRole("listitem")).toHaveCount(2);
  // The folder switch as a person uses it: its label, not the 1px radio inside, whose point can fall outside the window.
  await picker.getByRole("radiogroup", { name: "Folder" }).getByText("Spam", { exact: true }).click();
  const messages = picker.getByRole("list", { name: "Messages" }).getByRole("listitem");
  await expect(messages).toHaveCount(3);
  await expect(messages.nth(0)).toContainText("You won");
  await messages.filter({ hasText: "A notice" }).getByRole("button").click();
  await expect(picker).toContainText("Picked from Spam");
  await expect(picker.getByLabel("From")).toHaveValue("Kim Lee <e2e-kim@strangers.example>");
  // These emails named no To or Cc (rawEmail): none, as the filter read them, not the team's address.
  await expect(picker.getByLabel("To")).toHaveValue("");
  await expect(picker.getByLabel("Subject")).toHaveValue("A notice");
  await expect(picker.getByLabel("Message")).toHaveValue("This is the FACEBOOK ADMIN: your page will be disabled.");
  await picker.getByRole("button", { name: "Test" }).click();
  await expect(picker.getByRole("status")).toHaveText("Spam detected. Your rule “subject or body contains Facebook Admin”.");
  await checkpoint(owner, "spam-test-picked", { fullPage: false });
  // Change goes back to the list, to search it.
  await picker.getByRole("button", { name: "Change" }).click();
  await picker.getByRole("searchbox", { name: "Search messages" }).fill("won");
  await expect(messages).toHaveCount(1);
  await expect(messages).toContainText("You won");
  await checkpoint(owner, "spam-test-list", { fullPage: false });
  await owner.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(card("Allowed")).toContainText("Rules on their domain don't apply to them.");
  await expect(card("Allowed").getByRole("listitem")).toHaveText(["e2e-forms@relay.example"]);
  await expect(card("Allowed").getByRole("textbox")).toHaveCount(0);
  await card("Allowed").getByRole("button", { name: "Actions for e2e-forms@relay.example" }).click();
  await owner.getByRole("menuitem", { name: "Remove" }).click();
  await expect(owner.getByText("e2e-forms@relay.example removed")).toBeVisible();
  // The card stays for this visit, with the keyboard's focus in it; on the next it's gone.
  await expect(card("Allowed")).toContainText("Nobody is allowed by name");
  await expect(card("Allowed").getByText("Nobody is allowed by name")).toBeFocused();
  await owner.reload();
  await expect(rules).toBeVisible();
  await expect(owner.getByRole("heading", { name: /^Allowed/ })).toHaveCount(0);
});

test("an owner blocks a reader group in Settings → Spam filter: picked by name, read by name, and shown as deleted once the group is", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/groups", { name: "Trial abusers", conditions: [{ property: "plan", op: "is", value: "abuse" }] });
  await owner.goto(`/app/${slug}/settings/spam`);
  const rules = owner.getByRole("main").locator("section:not(:has(section))").filter({ has: owner.getByRole("heading", { name: /^Block rules/, level: 2 }) });

  // "User in group" makes the matcher "is" alone, and the value a list of the groups.
  await rules.getByRole("combobox", { name: "Matcher" }).click();
  await owner.getByRole("option", { name: "contains", exact: true }).click();
  await rules.getByRole("combobox", { name: "Field" }).click();
  await owner.getByRole("option", { name: "User in group", exact: true }).click();
  await expect(rules.getByRole("combobox", { name: "Matcher" })).toContainText("is");
  await rules.getByRole("combobox", { name: "Matcher" }).click();
  await expect(owner.getByRole("option")).toHaveText(["is"]);
  await owner.keyboard.press("Escape");
  // A group's users are the project's own: never strangers.
  await rules.getByRole("combobox", { name: "Applies to" }).click();
  await expect(owner.getByRole("option")).toHaveText(["Everyone"]);
  await owner.keyboard.press("Escape");
  await expect(rules.getByLabel("Value")).toHaveCount(0);
  // None picked yet: said, nothing sent.
  await rules.getByRole("button", { name: "Add rule" }).click();
  await expect(rules.locator("#spam-rule-error")).toHaveText("Pick a group");
  await expect(rules.getByRole("listitem")).toHaveCount(0);
  await rules.getByRole("combobox", { name: "Group" }).click();
  await owner.getByRole("option", { name: "Trial abusers", exact: true }).click();
  const saved = trpcRequest(owner, "spam.update");
  await rules.getByRole("button", { name: "Add rule" }).click();
  await saved;
  await expect(owner.getByText("Rule added")).toBeVisible();
  await expect(rules.getByRole("listitem")).toHaveText(["User in group · is · Trial abusers"]);
  await expect(rules.getByRole("combobox", { name: "Group" })).toContainText("Pick a group");
  await checkpoint(owner, "spam-in-group", { fullPage: false });
  // On a phone nothing is wider than the screen.
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(owner, "spam-in-group-phone", { fullPage: false });

  // Removed: the group, which the rule kept, can go.
  await rules.getByRole("button", { name: "Actions for User in group is Trial abusers" }).click();
  await owner.getByRole("menuitem", { name: "Remove" }).click();
  await expect(owner.getByText("Rule removed")).toBeVisible();
  await expect(rules.getByRole("listitem")).toHaveCount(0);
  await api("/groups/trial-abusers", undefined, "DELETE");
});

test("past 10 rules the spam filter lists the newest 8 with Show all, and Find a rule narrows them; down to 10, Find goes", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  // 11 rules, one at a time so each is newer than the last: the last 3 at gmail.
  const values = Array.from({ length: 11 }, (_, i) => (i < 8 ? `e2e-${i}.example` : `e2e-${i}-gmail.example`));
  const api = await apiFor(owner, slug);
  for (const value of values) {
    await api("/spam", { addRules: [{ field: "sender_domain", matcher: "is", value, appliesTo: "everyone" }] }, "PATCH");
  }
  await owner.goto(`/app/${slug}/settings/spam`);
  const rules = owner.getByRole("main").locator("section:not(:has(section))").filter({ has: owner.getByRole("heading", { name: /^Block rules/, level: 2 }) });
  const listed = rules.getByRole("list", { name: "Block rules" }).getByRole("listitem");
  await expect(listed).toHaveText(values.toReversed().slice(0, 8).map((value) => `Sender domain · is · ${value}`));
  const find = rules.getByRole("searchbox", { name: "Find a rule" });
  await find.fill("gmail");
  await expect(rules.getByRole("status")).toHaveText("3 of 11");
  await expect(listed).toHaveCount(3);
  // A rule added clears Find: the new rule is listed, on top.
  await rules.getByLabel("Value").fill("e2e-new.example");
  await rules.getByRole("button", { name: "Add rule" }).click();
  await expect(owner.getByText("Rule added")).toBeVisible();
  await expect(find).toHaveValue("");
  await expect(rules.getByRole("status")).toHaveText("");
  await expect(listed.first()).toHaveText("Sender domain · is · e2e-new.example");
  // Show all goes; focus is on the first rule it brought.
  await rules.getByRole("button", { name: "Show all 12" }).click();
  await expect(listed).toHaveCount(12);
  await expect(rules.getByRole("button", { name: "Actions for Sender domain is e2e-3.example" })).toBeFocused();
  // Two removed, down to 10: Find goes.
  // Each removal waited for by the count left (the menu hides the list from role queries while it's open: a check for
  // none could pass early).
  for (const [value, left] of [["e2e-3.example", 11], ["e2e-2.example", 10]] as const) {
    await rules.getByRole("button", { name: `Actions for Sender domain is ${value}` }).click();
    await owner.getByRole("menuitem", { name: "Remove" }).click();
    await expect(listed).toHaveCount(left);
  }
  await expect(find).toHaveCount(0);
});
