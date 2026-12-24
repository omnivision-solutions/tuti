import { randomUUID } from "node:crypto";
import pg from "pg";
import { expect, test } from "./fixtures";
import { checkpoints } from "./checkpoint";
import { APP_URL } from "./env";
import { apiFor, createProject, signUp } from "./helpers";

test.use({ timezoneId: "UTC" });

test("inbox cards keep triage in details, context folded, and phone details in a sheet", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const capture = checkpoints(testInfo);
  const checkpoint = async (...args: Parameters<typeof capture>) => {
    await args[0].mouse.move(0, 0);
    await args[0].evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await capture(...args);
  };
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme Calendar", slug);
  const api = await apiFor(owner, slug);
  await owner.setViewportSize({ width: 1440, height: 900 });
  await owner.goto(`/app/${slug}/inbox`);
  await expect(owner.getByRole("note").locator("p")).toHaveCSS("font-size", "13px");
  const firstReply = owner.locator(".inbox-overview-stats dl > div").nth(1);
  await expect(firstReply).toContainText("—");
  await expect(firstReply).toContainText("Not enough yet");
  await checkpoint(owner, "empty-laptop-light", { fullPage: false });
  await owner.getByRole("link", { name: "See waiting conversations" }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox\\?view=waiting$`));
  await owner.getByRole("navigation", { name: "Inbox", exact: true }).getByRole("link", { name: "Needs reply 0" }).click();
  // The list's own search is in its header; the project's is ⌘K, as everywhere.
  await expect(owner.getByRole("searchbox", { name: "Search conversations" })).toBeVisible();
  await owner.keyboard.press("ControlOrMeta+k");
  await expect(owner.getByRole("dialog", { name: "Go to or do" })).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(owner.getByRole("dialog", { name: "Go to or do" })).toBeHidden();
  await api("/conversations", {
    user: { id: "demo-sam", name: "Sam Smith", email: "e2e-sam@example.com" },
    subject: "Can I export my reports?",
    body: "Can I export reports for our weekly planning?",
  });
  await api("/users", { users: [{ id: "demo-sam", properties: { company: "Northwind", plan: "Business", seats: 12 } }] });
  await api("/conversations/1/messages", { body: "Hi Sam! Would a CSV work, or do you need a PDF?" });
  await api("/conversations/1/messages", { body: "A CSV like this would be great.", author: { id: "demo-sam" } });
  await api("/conversations/1/messages", { body: "Checking the export options with Sam.", note: true });
  await api("/conversations/1/messages", { body: "Got it. Do you need one calendar or your whole team?" });
  await api("/conversations", {
    user: { id: "demo-alex", email: "e2e-alex@example.com", name: "Alex Park" },
    subject: "Calendar won’t connect",
    body: "It keeps asking me to sign in again.",
  });
  await api("/conversations", {
    user: { id: "demo-jamie", email: "e2e-jamie@example.com", name: "Jamie Lee" },
    subject: "A different time zone per event",
    body: "Our team is in two time zones.",
  });
  await api("/conversations", {
    user: { id: "demo-sam", name: "Sam Smith", email: "e2e-sam@example.com" },
    subject: "Inviting a teammate",
    body: "Thanks, that worked. We’re all set!",
  });
  await api("/conversations/4", { status: "closed" }, "PATCH");
  for (const [id, name, company, subject, body] of [
    ["demo-robin", "Robin Chen", "Northwind", "Invite link has expired", "Could you send a fresh link?"],
    ["demo-casey", "Casey Morgan", "Paperplane", "Move a recurring meeting", "Just this Friday, not the whole series."],
    ["demo-taylor", "Taylor Reed", "Luma Studio", "Where can I find my invoice?", "Thanks for taking a look."],
  ]) {
    await api("/conversations", { user: { id, name, email: `e2e-${id}@example.com` }, subject, body });
    await api("/users", { users: [{ id, properties: { company } }] });
  }
  await api("/users", {
    users: [
      { id: "demo-alex", properties: { company: "Luma Studio" } },
      { id: "demo-jamie", properties: { company: "Fieldwork" } },
    ],
  });
  // One unbroken token for a title: it breaks inside its column, never under the vote box (checked on a phone below).
  await api("/posts", { board: "feature-requests", author: { id: "demo-sam" }, title: "ERR_CONNECTION_RESET_WHILE_UPLOADING_LARGE_ATTACHMENT_FILES" });
  const { number: post } = await api("/posts", {
    board: "feature-requests",
    author: { id: "demo-sam" },
    title: "Shared team calendars",
    body: "Share calendars with the whole team.",
  });
  await api(`/posts/${post}`, { status: "planned" }, "PATCH");
  await api("/conversations/1/posts", { post });
  await api("/posts", { board: "feature-requests", author: { id: "demo-sam" }, title: "Export reports to CSV", body: "Export reports for weekly planning." });
  await api("/conversations/1/messages", { body: "The whole team. The CSV option would be perfect.", author: { id: "demo-sam" } });
  await owner.goto(`/app/${slug}/inbox/1`);
  // Beside the list, no way back to it: it would open an empty pane.
  const header = owner.locator('[data-inbox-conversation] [data-slot="pane-header"]');
  await expect(header.getByRole("heading", { name: "Can I export my reports?" })).toBeVisible();
  await expect(header.getByRole("link", { name: "Inbox" })).toBeHidden();
  // A pane title again, as it is with nothing before it.
  await expect(header.getByRole("heading", { name: "Can I export my reports?" }).locator("span")).toHaveCSS("font-size", "20px");
  const details = owner.getByRole("complementary", { name: "Conversation details", exact: true });
  const assertTeamAtRight = async () => {
    const messages = owner.getByRole("list", { name: "Messages" });
    await expect(messages.locator(".team:not(.note) .inbox-chat-avatar")).toHaveCount(2);
    const messageBox = (await messages.boundingBox())!;
    for (const avatar of await messages.locator(".team:not(.note) .inbox-chat-avatar").all()) {
      const box = (await avatar.boundingBox())!;
      expect(box.x + box.width).toBeCloseTo(messageBox.x + messageBox.width, 0);
    }
  };
  await expect(details).toBeVisible();
  // A run across midnight can make the first message yesterday by the time it opens.
  await expect(owner.locator(".inbox-day")).toHaveText(/^(Today|Yesterday) · /);
  // Who they are in a card (their company on its own line, plan a property like any other); then the sections in one card:
  // their feedback open once they have some, what happened to it (Activity) open, Attributes & links open once posts are
  // linked or look related; Other conversations folded.
  // Every heading the same height, a line between each.
  const sectionNamed = (within: typeof details, name: string) => within.locator(".inbox-detail-sections > details").filter({ has: owner.locator("summary", { hasText: name }) });
  await expect(details.locator("summary > span")).toHaveText(["Other conversations", "Feedback", "Activity", "Attributes & links"]);
  await expect(sectionNamed(details, "Other conversations")).not.toHaveAttribute("open");
  await expect(sectionNamed(details, "Other conversations").locator("summary small")).toHaveText("1");
  for (const name of ["Feedback", "Activity", "Attributes & links"]) await expect(sectionNamed(details, name)).toHaveAttribute("open");
  // Their posts as the portal's board and the widget's rows: the status (none for Open) over the title, nothing else (no
  // Posted or Voted), the votes in a box on the right of the title, centred on the row.
  const feedbackRows = details.getByRole("region", { name: "Feedback" }).getByRole("listitem");
  await expect(feedbackRows).toHaveText([/^Export reports to CSV\d+\d+ votes?$/, /^PlannedShared team calendars\d+\d+ votes?$/, /^ERR_CONNECTION_RESET_WHILE_UPLOADING_LARGE_ATTACHMENT_FILES\d+\d+ votes?$/]);
  for (const row of await feedbackRows.all()) {
    const title = (await row.locator("a > span").first().boundingBox())!;
    const votes = (await row.locator("a > span").last().boundingBox())!;
    expect(votes.x).toBeGreaterThan(title.x + title.width);
    expect(votes.y + votes.height / 2).toBeCloseTo(title.y + title.height / 2, 0);
  }
  const customer = details.getByRole("complementary", { name: "About them" });
  await expect(customer.getByRole("group", { name: "Company" })).toHaveText("Northwind");
  await expect(customer.getByRole("definition")).toContainText(["Business", "12"]);
  const heights = await details.locator(".inbox-detail-sections > details > summary").evaluateAll((summaries) => summaries.map((summary) => summary.getBoundingClientRect().height));
  expect(new Set(heights).size).toBe(1);
  await expect(details.locator("details").first()).toHaveCSS("border-bottom-width", "1px");
  await expect(owner.locator('[data-inbox-conversation] [data-slot="pane-header"]').getByRole("button", { name: "Unassigned, assign conversation", exact: true })).toHaveCount(0);
  await details.getByRole("button", { name: "Unassigned, assign conversation", exact: true }).click();
  await owner.getByRole("menuitem", { name: "Assign to me" }).click();
  await expect(details.getByRole("button", { name: "Assigned to Olive Owner" })).toBeVisible();
  await owner.reload();
  await expect(details).toBeVisible();
  await assertTeamAtRight();
  await details.getByRole("button", { name: "Link a post to this conversation" }).click();
  const linkDialog = owner.getByRole("dialog", { name: "Link a post" });
  await expect(linkDialog).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(linkDialog).toBeHidden();
  await expect(details.getByRole("button", { name: "Link a post to this conversation" })).toBeFocused();
  await checkpoint(owner, "laptop-light", { fullPage: false });
  await owner.emulateMedia({ colorScheme: "dark" });
  await checkpoint(owner, "laptop-dark", { fullPage: false });
  await details.locator("summary", { hasText: "Other conversations" }).click();
  await expect(details.getByRole("link", { name: "Inviting a teammate" })).toBeVisible();
  const other = details.getByRole("region", { name: "Other conversations", exact: true }).getByRole("listitem");
  await expect(other).toContainText(/Closed · \d+ \w+/);
  await expect(other.locator(".bg-status-closed")).toBeVisible();
  await checkpoint(owner, "section-expanded-dark", { fullPage: false });
  // On a short window their posts are below the details' fold, and the page itself still doesn't scroll (each vote box's
  // label for screen readers stays inside the pane).
  await owner.setViewportSize({ width: 1440, height: 560 });
  await expect.poll(() => owner.evaluate(() => document.documentElement.scrollHeight)).toBe(560);
  // At 1280px the views' pane leaves no room for the details beside the conversation: they're in a sheet.
  await owner.setViewportSize({ width: 1280, height: 900 });
  await expect(details).toBeHidden();
  await expect(owner.getByRole("button", { name: "Show details" })).toBeVisible();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBe(1280);
  await checkpoint(owner, "laptop-1280-dark", { fullPage: false });
  // On a desktop that sheet is a panel from the right, never the phone's bottom sheet.
  await owner.getByRole("button", { name: "Show details" }).click();
  const deskSheet = owner.getByRole("dialog", { name: "Conversation details" });
  await expect(deskSheet).toHaveAttribute("data-side", "right");
  await checkpoint(owner, "laptop-1280-details-dark", { fullPage: false });
  await deskSheet.getByRole("button", { name: "Close", exact: true }).click();
  await expect(deskSheet).toBeHidden();
  // With the sidebar open at 1280px, folding it wouldn't make room either: the sheet opens and the sidebar stays open.
  const sidebar = owner.locator('[data-slot="sidebar"][data-state]');
  await owner.getByRole("button", { name: "Toggle Sidebar" }).first().click();
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await owner.getByRole("button", { name: "Show details" }).click();
  await expect(deskSheet).toHaveAttribute("data-side", "right");
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await deskSheet.getByRole("button", { name: "Close", exact: true }).click();
  await expect(deskSheet).toBeHidden();
  // With larger text, folding the sidebar brings back the section pane and still leaves no room: the sheet opens on the same click.
  await owner.setViewportSize({ width: 1480, height: 900 });
  await owner.locator("html").evaluate((element) => { element.style.fontSize = "24px"; });
  // (The sidebar's width, in the text's size, is animated: until it's there, the section pane still takes the room.)
  await expect.poll(() => owner.locator("[data-slot=sidebar-gap]").evaluate((gap) => gap.getAnimations().length)).toBe(0);
  await owner.getByRole("button", { name: "Show details" }).click();
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await expect(deskSheet).toHaveAttribute("data-side", "right");
  await deskSheet.getByRole("button", { name: "Close", exact: true }).click();
  await expect(deskSheet).toBeHidden();
  await owner.locator("html").evaluate((element) => { element.style.fontSize = ""; });
  await owner.getByRole("button", { name: "Toggle Sidebar" }).first().click();
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  // At 1440px with the sidebar open there's no room beside: Show details folds the sidebar and opens them beside, as before.
  await owner.setViewportSize({ width: 1440, height: 900 });
  await expect(details).toBeHidden();
  await owner.getByRole("button", { name: "Show details" }).click();
  await expect(details).toBeVisible();
  await expect(deskSheet).toBeHidden();
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await owner.getByRole("button", { name: "Hide details" }).click();
  await expect(details).toBeHidden();
  await assertTeamAtRight();
  await checkpoint(owner, "panel-collapsed-dark", { fullPage: false });
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.emulateMedia({ colorScheme: "light" });
  await owner.reload();
  const title = owner.locator('[data-inbox-conversation] [data-slot="pane-header"]');
  await expect(title.getByRole("button", { name: "Close", exact: true })).toBeVisible();
  await title.getByRole("button", { name: "Show details" }).click();
  const sheet = owner.getByRole("dialog", { name: "Conversation details" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Assigned to Olive Owner" })).toBeVisible();
  // As this browser left them: Other conversations was opened above, so it opens here too, after a reload.
  await expect(sectionNamed(sheet, "Other conversations")).toHaveAttribute("open");
  await expect(sectionNamed(sheet, "Feedback")).toHaveAttribute("open");
  // The long token wraps left of its vote box, and the list doesn't scroll sideways.
  const longRow = sheet.getByRole("region", { name: "Feedback" }).getByRole("listitem").filter({ hasText: "ERR_CONNECTION_RESET" });
  const longTitle = (await longRow.getByText(/^ERR_CONNECTION_RESET/).boundingBox())!;
  const longVotes = (await longRow.locator("a > span").last().boundingBox())!;
  expect(longTitle.x + longTitle.width).toBeLessThanOrEqual(longVotes.x);
  expect(await sheet.getByRole("region", { name: "Feedback" }).getByRole("list").evaluate((list) => list.scrollWidth - list.clientWidth)).toBe(0);
  await checkpoint(owner, "phone-details-light", { fullPage: false });
  await owner.emulateMedia({ colorScheme: "dark" });
  await checkpoint(owner, "phone-details-dark", { fullPage: false });
  await owner.emulateMedia({ colorScheme: "light" });
  await sheet.getByRole("button", { name: "Link a post to this conversation" }).click();
  await expect(linkDialog).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(linkDialog).toBeHidden();
  await expect(sheet.getByRole("button", { name: "Link a post to this conversation" })).toBeFocused();
  // The dense 32px close target.
  await expect(sheet.getByRole("button", { name: "Close", exact: true })).toHaveCSS("height", "32px");
  await expect(sheet.getByRole("button", { name: "Close", exact: true })).toHaveCSS("width", "32px");
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(title.getByRole("button", { name: "Show details" })).toBeFocused();
  await expect(owner.getByRole("region", { name: "Conversations", exact: true })).toBeHidden();
  await expect(owner.getByRole("textbox", { name: "Reply" })).toBeInViewport();
  await checkpoint(owner, "phone-conversation-light", { fullPage: false });
  await owner.emulateMedia({ colorScheme: "dark" });
  await checkpoint(owner, "phone-conversation-dark", { fullPage: false });
  await owner.emulateMedia({ colorScheme: "light" });
  await owner.getByRole("textbox", { name: "Reply" }).fill("Thanks, Sam! We’ll check this for you.");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(owner.getByRole("list", { name: "Messages" })).toContainText("Thanks, Sam!");
  await title.getByRole("button", { name: "Show details" }).click();
  await sheet.getByRole("button", { name: "Waiting on user, change status" }).click();
  await owner.getByRole("menuitem", { name: "Needs reply", exact: true }).click();
  await expect(sheet.getByRole("button", { name: "Needs reply, change status" })).toContainText("Needs reply");
  await sheet.getByRole("link", { name: "Inviting a teammate" }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/4$`));
  await expect(sheet).toBeHidden();
  await expect(title.getByRole("heading", { name: "Inviting a teammate" })).toBeVisible();
  await owner.locator('[data-inbox-conversation] [data-slot="pane-header"]').getByRole("link", { name: "Inbox" }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox$`));
  await expect(owner.getByRole("region", { name: "Conversations", exact: true })).toBeVisible();
  await expect(owner.getByRole("note").locator("p")).toHaveCSS("font-size", "13px");
  await checkpoint(owner, "phone-list-light", { fullPage: false });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test("long names and subjects fit both laptop widths with wrapping details labels", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const teammate = "Olive Owner with a very long name that still fits the assignment control";
  const person = "Sam Smith with a very long customer name that stays inside the list";
  const subject = "Can I export all calendars across the entire company, including archived calendars and the complete history, so we can review every team together at our weekly planning meeting?";
  const owner = await signUp(browser, APP_URL, teammate);
  await createProject(owner, "Acme Calendar", slug);
  const api = await apiFor(owner, slug);
  await api("/conversations", { user: { id: "long-name", name: person, email: "e2e-long-name@example.com" }, subject, body: "Please keep the full report." });
  await api("/conversations", { user: { id: "long-name", name: person, email: "e2e-long-name@example.com" }, subject: `${subject} The previous question.`, body: "Thanks, the previous export worked." });
  await api("/conversations/2", { status: "closed" }, "PATCH");
  for (const width of [1440, 1600]) {
    await owner.setViewportSize({ width, height: 900 });
    await owner.goto(`/app/${slug}/inbox/1`);
    const details = owner.getByRole("complementary", { name: "Conversation details", exact: true });
    if (width === 1440) {
      await details.getByRole("button", { name: "Unassigned, assign conversation", exact: true }).click();
      await owner.getByRole("menuitem", { name: "Assign to me" }).click();
    }
    await expect(details.getByRole("button", { name: `Assigned to ${teammate}` })).toBeVisible();
    // Opened once, it stays open at the next width (this browser remembers).
    if (width === 1440) await details.locator("summary", { hasText: "Other conversations" }).click();
    await expect(details.getByRole("link", { name: `${subject} The previous question.` })).toBeVisible();
    const title = owner.locator('[data-inbox-conversation] [data-slot="pane-header"]');
    const heading = title.getByRole("heading", { name: subject, exact: true });
    await expect(heading).toBeVisible();
    await expect(heading.locator("[title]")).toHaveAttribute("title", subject);
    expect(await heading.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
    await expect(title.getByRole("button", { name: "Close", exact: true })).toBeInViewport();
    expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    for (const box of [title, details, details.locator("summary", { hasText: "Other conversations" })]) {
      expect(await box.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    }
    // Capture the layout after transient assignment feedback has cleared the heading.
    await owner.mouse.move(0, 0);
    await owner.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await expect(owner.locator("[data-sonner-toast]")).toHaveCount(0);
    await checkpoint(owner, `long-content-${width}`, { fullPage: false });
  }
});

test("messages read as chat bubbles, a run from one sender under one name, and the reply box lights up as one", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme Calendar", slug);
  const api = await apiFor(owner, slug);
  await api("/conversations", {
    user: { id: "demo-sam", name: "Sam Smith", email: "e2e-sam@example.com" },
    subject: "Can I export my reports?",
    body: "Can I export reports for our weekly planning? We plan every Monday and would love to share them with the whole team.",
  });
  await api("/conversations/1/messages", { body: "Hi Sam! Yes, from Reports → Export: https://docs.example.com/export" });
  await api("/conversations/1/messages", { body: "Would a CSV work, or do you need a PDF?" });
  await api("/conversations/1/messages", { body: "thanks!!", author: { id: "demo-sam" } });
  await owner.setViewportSize({ width: 1440, height: 900 });
  await owner.goto(`/app/${slug}/inbox/1`);
  const messages = owner.getByRole("list", { name: "Messages" });
  const bubbles = messages.locator(".inbox-bubble");
  await expect(bubbles).toHaveCount(4);

  // The team's two replies are a run: one avatar shown, their name and time once, under the second (the first's line is
  // there for screen readers only).
  const lines = messages.locator(".team .inbox-message-by");
  await expect(lines).toHaveCount(2);
  await expect(lines.first()).toHaveCSS("height", "0px");
  await expect(lines.last()).not.toHaveCSS("height", "0px");
  // The shown avatar's foot is level with its bubble's.
  const avatar = (await messages.locator(".team .inbox-chat-avatar").last().boundingBox())!;
  const bubble = (await bubbles.nth(2).boundingBox())!;
  expect(Math.abs(avatar.y + avatar.height - (bubble.y + bubble.height))).toBeLessThanOrEqual(2);
  // Said to screen readers from a copy: the folded line itself is hidden from them.
  await expect(lines.first()).toHaveAttribute("aria-hidden", "true");
  await expect(messages.getByRole("listitem").nth(1).locator("p.sr-only")).toContainText("Olive Owner · ");
  await expect(messages.locator(".team .inbox-chat-avatar").first()).toHaveCSS("visibility", "hidden");
  await expect(messages.locator(".team .inbox-chat-avatar").last()).toHaveCSS("visibility", "visible");
  // The team's in the primary colour; the customer's long message stays well short of the pane's width.
  const primary = await owner.evaluate(() => {
    const probe = document.createElement("div");
    probe.className = "bg-primary";
    document.body.append(probe);
    const colour = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return colour;
  });
  await expect(bubbles.nth(1)).toHaveCSS("background-color", primary);
  const list = (await messages.boundingBox())!;
  expect((await bubbles.first().boundingBox())!.width).toBeLessThanOrEqual(list.width * 0.72);
  // A link in the team's colour shows its keyboard focus: an outline in the bubble's text colour, not primary on primary.
  const link = bubbles.nth(1).getByRole("link", { name: "https://docs.example.com/export" });
  await link.focus();
  await expect(link).not.toHaveCSS("outline-style", "none");
  await expect(link).toHaveCSS("outline-color", await bubbles.nth(1).evaluate((bubble) => getComputedStyle(bubble).color));
  // A short one stays short.
  expect((await bubbles.last().boundingBox())!.width).toBeLessThan(120);

  // The reply box, not its text field, lights up while it's written in.
  const composer = owner.locator("form.inbox-composer");
  const reply = owner.getByRole("textbox", { name: "Reply" });
  await reply.click();
  expect(await reply.evaluate((field) => getComputedStyle(field).boxShadow)).not.toMatch(/0px 0px 0px [1-9]/);
  // Its 3px ring, once the transition has run.
  await expect.poll(() => composer.evaluate((form) => getComputedStyle(form).boxShadow)).toMatch(/0px 0px 0px 3px/);
  await reply.fill("Thanks for flagging this, I’ve refunded the charge");
  await checkpoint(owner, "laptop-reply-focused", { fullPage: false });
  // A failed send (nothing written) marks the box, not a ring of the field's own inside it.
  await reply.fill("");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(reply).toHaveAttribute("aria-invalid", "true");
  expect(await reply.evaluate((field) => getComputedStyle(field).boxShadow)).not.toMatch(/0px 0px 0px [1-9]/);
  const destructive = await owner.evaluate(() => {
    const probe = document.createElement("div");
    probe.className = "border border-destructive";
    document.body.append(probe);
    const colour = getComputedStyle(probe).borderTopColor;
    probe.remove();
    return colour;
  });
  await expect.poll(() => composer.evaluate((form) => getComputedStyle(form).borderTopColor)).toBe(destructive);
  // Reply and Note keep their focus ring and full underline: the tab list doesn't clip them.
  await expect(owner.getByRole("tablist")).toHaveCSS("overflow-x", "visible");
  // On Note the whole box takes the note's colours.
  const card = await composer.evaluate((form) => getComputedStyle(form).backgroundColor);
  await owner.getByRole("tab", { name: "Internal note" }).click();
  await expect(composer).not.toHaveCSS("background-color", card);
  await owner.getByRole("textbox", { name: "Internal note" }).fill("Refunded in Stripe, check again Friday");
  await checkpoint(owner, "laptop-note-focused", { fullPage: false });

  // A file sent in the team's colour stays readable: its card's name in the card's own text colour.
  await owner.getByRole("tab", { name: "Reply" }).click();
  await reply.fill("Here it is.");
  await owner.getByLabel("Files to attach").setInputFiles({ name: "report.csv", mimeType: "text/csv", buffer: Buffer.from("week,hours\n1,40") });
  await expect(composer.getByText("report.csv")).toBeVisible();
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  const file = messages.getByRole("list", { name: "Attachments" }).getByRole("link", { name: /report\.csv/ });
  await expect(file).toBeVisible();
  const cardText = await owner.evaluate(() => {
    const probe = document.createElement("div");
    probe.className = "text-card-foreground";
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  });
  await expect(file).toHaveCSS("color", cardText);
  // Its focus outline is the ring's, seen on the card, not the bubble's text colour.
  // From the keyboard (after the Send click, the browser would only show focus for keys).
  await owner.keyboard.press("Shift");
  await file.focus();
  // Focus shows (the browser draws an outline only for :focus-visible), so the colour below is the focused one.
  await expect(file).not.toHaveCSS("outline-style", "none");
  await expect(file).not.toHaveCSS("outline-color", await file.locator("xpath=ancestor::*[contains(@class,'inbox-bubble')]").evaluate((bubble) => getComputedStyle(bubble).color));

  await owner.setViewportSize({ width: 390, height: 844 });
  await reply.click();
  await checkpoint(owner, "phone-bubbles", { fullPage: false });
  expect((await bubbles.first().boundingBox())!.width).toBeLessThanOrEqual((await messages.boundingBox())!.width * 0.82 + 1);
  await owner.emulateMedia({ colorScheme: "dark" });
  await checkpoint(owner, "phone-bubbles-dark", { fullPage: false });
  await owner.emulateMedia({ colorScheme: "light" });

  // Two replies minutes apart either side of midnight are two days, not a run: each keeps its avatar and line.
  await api("/conversations", { user: { id: "demo-sam" }, subject: "Late night", body: "Still up?" });
  await api("/conversations/2/messages", { body: "Yes, still here." });
  await api("/conversations/2/messages", { body: "What can I do?" });
  // Midnight in the browser's own time zone (its sessions don't all take the file's), three days back.
  const midnight = await owner.evaluate(() => {
    const day = new Date();
    day.setDate(day.getDate() - 3);
    day.setHours(0, 0, 0, 0);
    return day.toISOString();
  });
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  await db.query(
    `UPDATE conversation_message m SET "createdAt" = ($2::timestamptz AT TIME ZONE 'UTC') + (CASE m.body WHEN 'Still up?' THEN interval '-10 minutes' WHEN 'Yes, still here.' THEN interval '-2 minutes' ELSE interval '2 minutes' END)
     FROM conversation c JOIN project p ON p.id = c."projectId" WHERE c.id = m."conversationId" AND c.number = 2 AND p.slug = $1`,
    [slug, midnight],
  );
  // And two teammates of one name, a minute apart, are two senders.
  await api("/conversations", { user: { id: "demo-sam" }, subject: "Two Olives", body: "Hello?" });
  await api("/conversations/3/messages", { body: "Hi from one Olive." });
  await api("/conversations/3/messages", { body: "Hi from the other." });
  const twin = `e2e-${randomUUID()}`;
  await db.query(`INSERT INTO "user" (id, name, email, "updatedAt") VALUES ($1, 'Olive Owner', $2, now())`, [twin, `${twin}@example.com`]);
  await db.query(
    `UPDATE conversation_message m SET "authorId" = $2 FROM conversation c JOIN project p ON p.id = c."projectId"
     WHERE c.id = m."conversationId" AND c.number = 3 AND p.slug = $1 AND m.body = 'Hi from the other.'`,
    [slug, twin],
  );
  // And the customer's messages a minute apart, one from the widget and one by email, are two lines: each its icon.
  await api("/conversations", { user: { id: "demo-sam" }, subject: "Two ways", body: "From the widget." });
  await api("/conversations/4/messages", { body: "And by email.", author: { id: "demo-sam" } });
  await db.query(
    `UPDATE conversation_message m SET channel = (CASE m.body WHEN 'From the widget.' THEN 'WIDGET' ELSE 'EMAIL' END)::"MessageChannel"
     FROM conversation c JOIN project p ON p.id = c."projectId" WHERE c.id = m."conversationId" AND c.number = 4 AND p.slug = $1`,
    [slug],
  );
  await db.end();
  await owner.setViewportSize({ width: 1440, height: 900 });
  await owner.goto(`/app/${slug}/inbox/3`);
  await expect(messages.locator(".team .inbox-message-by")).toHaveCount(2);
  for (const line of await messages.locator(".team .inbox-message-by").all()) {
    // Back with its spacing: a line's height and the gap under it.
    await expect(line).not.toHaveCSS("height", "0px");
    await expect(line).toHaveCSS("padding-top", "3px");
    await expect(line).toHaveCSS("margin-bottom", "8px");
  }
  await owner.goto(`/app/${slug}/inbox/2`);
  await expect(messages.locator(".inbox-day")).toHaveCount(2);
  for (const line of await messages.locator(".team .inbox-message-by").all()) {
    // Back with its spacing: a line's height and the gap under it.
    await expect(line).not.toHaveCSS("height", "0px");
    await expect(line).toHaveCSS("padding-top", "3px");
    await expect(line).toHaveCSS("margin-bottom", "8px");
  }
  await expect(messages.locator(".team .inbox-chat-avatar").first()).toHaveCSS("visibility", "visible");
  // And each its tail: the corner by the avatar as small on both.
  const tails = await messages.locator(".team .inbox-bubble").evaluateAll((all) => all.map((bubble) => getComputedStyle(bubble).borderBottomRightRadius));
  expect(tails[0]).toBe(tails[1]);
  await owner.goto(`/app/${slug}/inbox/4`);
  const theirs = messages.locator(".inbox-message:not(.team) .inbox-message-by");
  await expect(theirs).toHaveCount(2);
  for (const line of await theirs.all()) await expect(line).not.toHaveCSS("height", "0px");
  await expect(theirs.first()).toContainText("Sam Smith in the widget · ");
  await expect(theirs.last()).toContainText("Sam Smith by email · ");
  // The name, no longer shown under the message, is the avatar's tooltip.
  await expect(messages.locator(".inbox-chat-avatar [title]").first()).toHaveAttribute("title", "Sam Smith");
});
