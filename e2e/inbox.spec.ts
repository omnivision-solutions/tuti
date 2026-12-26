import { randomUUID } from "node:crypto";

import { type Browser, expect, type Locator, type Page, test } from "./fixtures";
import pg from "pg";

import { checkpoints } from "./checkpoint";
import { spendCredits } from "./credits";
import { publishCname, publishMx } from "./dns";
import { setThisMonthsEmails, setTodaysEmails } from "./email-days";
import { APP_PORTAL_OWNER, APP_URL, CLOUD_URL, portalUrl, SUPPORT_EMAIL_DOMAIN } from "./env";
import { apiFor, callsTrpc, createProject, expectMoreView, holdActions, holdNavigations, isSave, moreView, openPersonDetails, png, signUp, tokenFill, trpcRequest, turnOnMessages } from "./helpers";
import { rawEmail, receive } from "./inbound";
import { countEmailsTo, latestEmailTo, linkIn } from "./mail";
import { nextModelReply } from "./model";
import { sesBounce, verifySesDomain } from "./ses";

/** A conversation's meta line, its status first: "Waiting on user · #1 · Sam Smith …". */
// Wide enough for the Inbox's four panes: its views, the list, the conversation and its details.
test.use({ viewport: { width: 1440, height: 900 } });

const meta = (page: Page) => page.locator(".inbox-conversation-meta");

/** The team's next messages in a project's first conversation, `count` of them ("Message 4", "Message 5", … from `first`), or notes: many at once, where a request each takes seconds. */
async function addTeamMessages(slug: string, text: string, first: number, count: number, note = false) {
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  try {
    await db.query(
      `INSERT INTO conversation_message (id, "projectId", "conversationId", author, channel, body, note, "createdAt")
       SELECT gen_random_uuid()::text, c."projectId", c.id, 'TEAM', 'APP', $2 || ' ' || n, $5, now() + (n - $3) * interval '1 millisecond'
       FROM conversation c, generate_series($3::int, $4::int) n WHERE c.number = 1 AND c."projectId" = (SELECT id FROM project WHERE slug = $1)`,
      [slug, text, first, first + count - 1, note],
    );
  } finally {
    await db.end();
  }
}

/** Sends the reply and closes the conversation: Send and close, in Send's menu. */
async function sendAndClose(page: Page) {
  await page.getByRole("button", { name: "More ways to send" }).click();
  await page.getByRole("menuitem", { name: "Send and close" }).click();
}

test("conversations from the API land in the inbox, where the team replies, assigns, closes and marks spam", async ({ browser }, testInfo) => {
  // The whole flow visits dozens of pages and captures each stage on a shared runner.
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  // Empty to start with.
  await owner.goto(`/app/${slug}`);
  await owner.getByRole("link", { name: "Inbox", exact: true }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox$`));
  await expect(owner.getByText("No replies waiting")).toBeVisible();

  // Someone from the team's app, and someone known only by their email address, write in.
  const api = await apiFor(owner, slug);
  const emailed = countEmailsTo(owner.email);
  await api("/conversations", {
    user: { id: "user-42", name: "Sam Smith", email: "e2e-sam@example.com" },
    subject: "Can't export to CSV",
    body: "The export button does nothing on the reports page.",
  });
  await api("/conversations", { email: "e2e-asker@example.com", body: "Do you have a discount for nonprofits?" });
  // What the team's app says about Sam, and a group for its enterprise customers.
  await api("/users", { users: [{ id: "user-42", properties: { plan: "enterprise", seats: 40, company: "Initech", averyveryveryverylongpropertynamewithoutanyspacesatallinit: "x" } }] });
  // A user with the asker's address, which the asker never verified: their company isn't the asker's.
  await api("/users", { users: [{ id: "user-7", name: "Someone else", email: "e2e-asker@example.com", properties: { company: "Globex" } }] });
  await api("/groups", { name: "Enterprise", conditions: [{ property: "plan", op: "is", value: "enterprise" }] });

  // The team hears of each by email.
  const notice = await latestEmailTo(owner.email, { after: emailed + 1 });
  expect(notice.subject).toBe("New conversation: Do you have a discount for nonprofits?");
  expect(notice.text).toContain(`/app/${slug}/inbox/2`);

  const views = owner.getByRole("navigation", { name: "Inbox", exact: true });
  await owner.goto(`/app/${slug}/inbox`);
  // The sidebar and the tab's title count what's open.
  await expect(owner.getByRole("link", { name: "Inbox", exact: true }).locator("..")).toContainText("2 open");
  await expect(owner).toHaveTitle(/^\(2\) /);
  await expect(views.getByRole("link", { name: "Needs reply 2" })).toHaveAttribute("aria-current", "page");
  // What needs the team first: Needs reply, Mine, Unassigned; then the rest, Waiting on user first.
  await expect(views.getByRole("link")).toHaveText([/^Needs reply/, /^Mine/, /^Unassigned/, /^Waiting on user/, /^With AI/, /^Likely automated/, /^Snoozed/, /^Closed/, /^Spam/]);
  await checkpoint(owner, "inbox-views");
  await expect(views.getByRole("link", { name: "Unassigned 2" })).toBeVisible();
  const rows = owner.getByRole("main").getByRole("listitem");
  await expect(rows).toHaveCount(2);
  // The latest message first, as in every view.
  // Each row: who (and their company), the subject, the latest message's first line, and how long ago.
  await expect(rows.first().getByRole("link")).toHaveText("e2e-asker@example.com");
  await expect(rows.first()).not.toContainText("Globex");
  await expect(rows.first()).toContainText("Do you have a discount for nonprofits?");
  await expect(rows.last().getByRole("link")).toHaveText("Sam Smith Initech");
  await expect(rows.last()).toContainText("Can't export to CSV · The export button does nothing on the reports page.");
  // Its number to the ear (and in the conversation), not a line of its own.
  await expect(rows.last().getByRole("link").first()).toHaveAccessibleName(/\(#1\)$/);
  // Waiting on the team says so where not all of them are (not in Needs reply, where it would be every row);
  // "Waiting on user" is the view of those the team answered.
  await expect(rows.getByText("Needs reply", { exact: true })).toHaveCount(0);
  await expectMoreView(owner, "Waiting on user 0");
  await views.getByRole("link", { name: "Unassigned 2" }).click();
  await expect(rows.getByText("Needs reply", { exact: true })).toHaveCount(2);
  // In words, on the message's line (not only a colour or a hover), where it fits on that one line.
  await expect(rows.first().getByText("Needs reply", { exact: true })).toBeVisible();
  expect((await rows.first().getByText("Needs reply", { exact: true }).boundingBox())!.height).toBeLessThanOrEqual(17);
  await checkpoint(owner, "inbox-unassigned");
  await views.getByRole("link", { name: "Needs reply 2" }).click();
  await expect(views.getByRole("link", { name: "Needs reply 2" })).toHaveAttribute("aria-current", "page");
  // The age once, short (in words to screen readers and on hover): not again in the badge.
  const age = rows.first().locator("time");
  await expect(age).toHaveText(/^\d+m$/);
  await expect(age).toHaveAttribute("title", /^Waiting \d+ minutes?$/);
  await expect(rows.filter({ hasText: /Needs reply ·/ })).toHaveCount(0);
  await checkpoint(owner, "inbox");

  // Wide enough to read at laptop widths: who on one line, the subject and its first line in two at most.
  const rowsRead = async (width: number) => {
    const list = (await owner.getByRole("region", { name: "Conversations", exact: true }).boundingBox())!;
    const who = (await rows.first().getByRole("link").boundingBox())!;
    expect(who.height).toBeLessThan(30);
    // Who, subject and preview use three lines.
    expect((await rows.first().boundingBox())!.height).toBeLessThanOrEqual(100);
    expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    return list.width;
  };
  await owner.setViewportSize({ width: 1440, height: 900 });
  expect(await rowsRead(1440)).toBeGreaterThanOrEqual(350);
  await checkpoint(owner, "inbox-1440", { fullPage: false });
  await owner.setViewportSize({ width: 390, height: 844 });
  await rowsRead(390);
  await checkpoint(owner, "inbox-phone-rows", { fullPage: false });
  // The phone list scrolls within its pane, leaving its views' menu and the tab bar in reach.
  await expect(owner.getByRole("button", { name: "Open the menu" })).toBeInViewport();
  await expect(owner.getByRole("navigation", { name: "Main" })).toBeInViewport();
  await owner.setViewportSize({ width: 1440, height: 900 });

  // j and k open the next and the previous conversation beside the list, the open one marked in it.
  await owner.keyboard.press("j");
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/2$`));
  await owner.keyboard.press("j");
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1$`));
  await owner.keyboard.press("k");
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/2$`));
  await owner.keyboard.press("j");
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1$`));
  const list = owner.getByRole("region", { name: "Conversations", exact: true });
  await expect(list.getByRole("link", { name: /Can't export to CSV/ })).toHaveAttribute("aria-current", "page");
  await expect(list.getByRole("link", { name: /discount for nonprofits/ })).toBeVisible();
  await expect(owner.getByRole("heading", { name: "Can't export to CSV" })).toBeVisible();
  await expect(meta(owner)).toContainText("#1 · Sam Smith");
  // A click anywhere in a row opens it, not only on the name: its middle (the message), or its age (in words on hover).
  const rowAt = list.getByRole("listitem");
  await rowAt.first().click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/2$`));
  await rowAt.last().locator("time").click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1$`));
  await expect(rowAt.last().getByRole("link")).toBeFocused();
  await rowAt.last().locator("time").click();
  await expect(rowAt.last().getByRole("link")).toBeFocused();
  // The name and the age in full on hover: over the link's cover, not under it.
  for (const hovered of [rowAt.last().locator("span[title]"), rowAt.last().locator("time")]) {
    const onTop = await hovered.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.x + 2, box.y + box.height / 2));
    });
    expect(onTop).toBe(true);
  }

  // Beside it, who Sam is, open from the start: their app's id, all their properties (company, plan and seats among
  // them) and groups, and nothing else from them yet.
  const about = owner.getByRole("complementary", { name: "About them" });
  await expect(about).toContainText("Sam Smith");
  await expect(about).toContainText("e2e-sam@example.com");
  await expect(about.getByRole("button", { name: "user-42" })).toBeVisible();
  await expect(about).toContainText("Enterprise");
  // Their company on its own line, opening its page, rather than again among the properties.
  await expect(about.getByRole("group", { name: "Company" }).getByRole("link")).toHaveText(["Initech"]);
  await expect(about.getByRole("definition")).toHaveText(["enterprise", "40", "x"]);
  // Long names wrap inside the panel, never past it.
  const panel = (await about.boundingBox())!;
  const name = (await about.getByText("averyveryveryverylongpropertynamewithoutanyspacesatallinit").boundingBox())!;
  expect(name.x + name.width).toBeLessThanOrEqual(panel.x + panel.width);
  // And they leave the values room: "enterprise" stays on one line, as tall as the email above it.
  const line = (await about.getByText("e2e-sam@example.com", { exact: true }).boundingBox())!.height;
  expect((await about.getByRole("definition").filter({ hasText: "enterprise" }).boundingBox())!.height).toBeLessThan(line * 1.5);
  await openPersonDetails(owner);
  await expect(owner.getByRole("region", { name: "Other conversations" })).toContainText("None.");

  // The team replies (⌘/Ctrl+Enter sends): it's waiting on the user now, out of Needs reply, and stays open (only Send
  // and close moves on). The messages themselves (a message's attachments are a list of their own).
  const messages = owner.getByRole("list", { name: "Messages" }).locator(":scope > li");
  await owner.getByRole("textbox", { name: "Reply" }).fill("Thanks, Sam! A fix is on its way.");
  await owner.getByRole("textbox", { name: "Reply" }).press("ControlOrMeta+Enter");
  await expect(list.getByRole("link", { name: /Can't export to CSV/ })).toHaveCount(0);
  await expect(messages.last()).toContainText("Thanks, Sam! A fix is on its way.");
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1$`));
  // In the view it's in now: Waiting on user.
  await (await moreView(owner, "Waiting on user 1")).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox\\?view=waiting$`));
  await list.getByRole("link", { name: /Can't export to CSV/ }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1\\?view=waiting$`));
  await expect(messages).toHaveCount(2);
  await expect(messages.last()).toContainText("Olive Owner");
  await expect(messages.last()).toContainText("Thanks, Sam! A fix is on its way.");
  await expect(owner.getByRole("textbox", { name: "Reply" })).toHaveValue("");
  await expect(meta(owner)).toContainText("Waiting on user");

  // A file that can't start uploading (the server unreachable) says so, and can be removed.
  await owner.route("**/*", (route) => (isSave(route.request()) ? route.abort() : route.fallback()));
  await owner.locator('input[type="file"]').setInputFiles({ name: "broken.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") });
  await expect(owner.getByRole("list", { name: "Files to send" })).toContainText(/broken\.pdf\s*Couldn't upload it/);
  await owner.unroute("**/*");
  await owner.getByRole("button", { name: "Remove broken.pdf" }).click();
  await expect(owner.getByRole("list", { name: "Files to send" })).toHaveCount(0);

  // A reply with a file: it uploads as it's attached, then goes with the reply.
  const uploading = trpcRequest(owner, "conversations.upload");
  await owner.locator('input[type="file"]').setInputFiles({ name: "steps.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 the steps") });
  await uploading;
  await expect(owner.getByRole("list", { name: "Files to send" })).toContainText(/steps\.pdf\s*1 KB/);
  // A copied list pastes as list lines, and ⌘/Ctrl+Shift+7 or 8 makes lines a list. Typing one, Enter on an item starts
  // the next and on an empty one ends the list; its "1. " lines are a numbered list once sent (as the AI's and a
  // workflow's set reply are), the reply still plain text.
  const replyBox = owner.getByRole("textbox", { name: "Reply" });
  await replyBox.evaluate((box) => {
    const data = new DataTransfer();
    data.setData("text/html", "<ul><li>Reports</li><li><b>Export</b></li></ul>");
    data.setData("text/plain", "Reports\nExport");
    box.focus();
    box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(replyBox).toHaveValue("- Reports\n- Export");
  await replyBox.press("ControlOrMeta+a");
  await replyBox.press("ControlOrMeta+Shift+Digit7");
  await expect(replyBox).toHaveValue("1. Reports\n2. Export");
  await replyBox.fill("These are the steps:\n1. Open Reports");
  await replyBox.press("Enter");
  await replyBox.pressSequentially("Pick Export");
  await replyBox.press("Enter");
  await expect(replyBox).toHaveValue("These are the steps:\n1. Open Reports\n2. Pick Export\n3. ");
  await replyBox.press("Enter");
  await expect(replyBox).toHaveValue("These are the steps:\n1. Open Reports\n2. Pick Export\n");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(messages).toHaveCount(3);
  await expect(messages.last().locator("ol > li")).toHaveText(["Open Reports", "Pick Export"]);
  await expect(messages.last().getByRole("link", { name: "steps.pdf" })).toBeVisible();
  await expect(owner.getByRole("list", { name: "Files to send" })).toHaveCount(0);

  // A note for the team: shown apart, never sent, and it leaves the status alone.
  await owner.getByRole("tab", { name: "Internal note" }).click();
  await owner.getByRole("textbox", { name: "Internal note" }).fill("Sam is on the old plan: check with billing.");
  await owner.getByRole("button", { name: "Add note" }).click();
  await expect(messages).toHaveCount(4);
  await expect(messages.last()).toContainText("Internal note · Olive Owner");
  await expect(messages.last()).toContainText("Sam is on the old plan: check with billing.");
  await expect(meta(owner)).toContainText("Waiting on user");
  await checkpoint(owner, "conversation-note");
  await owner.getByRole("tab", { name: "Reply" }).click();

  // The AI: a reply drafted from the docs is offered, and a summary of the conversation is added as its note.
  await expect(owner.getByRole("button", { name: "Draft with AI" })).toBeVisible();
  await nextModelReply("Sam's CSV export fails; a fix is on its way, and billing needs checking.", "Can't export to CSV");
  await owner.getByRole("button", { name: "More actions" }).click();
  const summarizing = trpcRequest(owner, "conversations.summarize");
  await owner.getByRole("menuitem", { name: "Summarize with AI" }).click();
  await summarizing;
  await expect(owner.getByText("Summary added as a note")).toBeVisible();
  await expect(messages).toHaveCount(5);
  await expect(messages.last()).toContainText("Internal note · AI");
  await expect(messages.last()).toContainText("Summary: Sam's CSV export fails");

  // Assigned from its button: "Assign to me" first, then the rest of the team. To a teammate first.
  const tara = await signUp(browser, APP_URL, "Tara Teammate");
  const team = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await team.connect();
  await team.query(
    `INSERT INTO team_member (id, "projectId", "userId") SELECT gen_random_uuid()::text, p.id, u.id FROM project p, "user" u WHERE p.slug = $1 AND u.email = $2`,
    [slug, tara.email],
  );
  await team.end();
  await tara.close();
  await owner.reload();
  await owner.getByRole("button", { name: "Unassigned, assign conversation", exact: true }).click();
  await expect(owner.getByRole("menuitem")).toHaveText(["Assign to me", /Tara Teammate$/]);
  await checkpoint(owner, "conversation-assign-menu");
  await owner.getByRole("menuitem", { name: "Tara Teammate" }).click();
  await expect(owner.getByText("Assigned to Tara Teammate")).toBeVisible();
  // The button shows who has it, and keeps the focus.
  await expect(owner.getByRole("button", { name: "Assigned to Tara Teammate" })).toBeFocused();
  await expect(owner.getByRole("button", { name: "Assigned to Tara Teammate" })).toContainText("Tara Teammate");
  // Tara's off the team, but the assignment stayed (as one racing her removal can): it says so, and can be undone.
  const off = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await off.connect();
  await off.query(`DELETE FROM team_member WHERE "userId" = (SELECT id FROM "user" WHERE email = $1)`, [tara.email]);
  await off.end();
  await owner.reload();
  await owner.getByRole("button", { name: "Former teammate, assign conversation" }).click();
  await expect(owner.getByRole("menuitem")).toHaveText(["Assign to me", "Unassign"]);
  await owner.getByRole("menuitem", { name: "Unassign" }).click();
  await expect(owner.getByRole("region", { name: /Notifications/ }).getByText("Unassigned", { exact: true })).toBeVisible();
  await expect(owner.getByRole("button", { name: "Unassigned, assign conversation", exact: true })).toBeFocused();
  // Then to themselves, from the keyboard.
  await owner.keyboard.press("Enter");
  await expect(owner.getByRole("menuitem")).toHaveText(["Assign to me"]);
  await owner.getByRole("menuitem", { name: "Assign to me" }).press("Enter");
  await expect(owner.getByRole("region", { name: /Notifications/ }).getByText("Assigned to Olive Owner")).toBeVisible();
  // Its row in the list beside it shows who has it: their face, their name on hover (reached over the row's link, a click
  // there opening it as anywhere in the row) and in the row's name to the ear.
  const assigned = list.getByRole("link", { name: /, assigned to Olive Owner$/ });
  await expect(assigned).toHaveCount(1);
  const face = assigned.locator("xpath=ancestor::li").locator("[data-assignee]");
  await expect(face).toHaveAttribute("title", "Olive Owner");
  expect(await face.evaluate((face) => {
    const box = face.getBoundingClientRect();
    return face.closest("a")!.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })).toBe(true);
  await expect(owner.getByRole("button", { name: "Assigned to Olive Owner" })).toBeFocused();
  // Nothing linked yet, so no linked posts beside it: linking is in the top bar's menu.
  await expect(owner.getByRole("region", { name: "Linked posts" })).toHaveCount(0);
  await checkpoint(owner, "conversation");

  // Its row shows the latest message, not a note: the team's "These are the steps:", not the AI's summary after it, said
  // as theirs ("You: "), not the person's.
  await owner.goto(`/app/${slug}/inbox?view=mine`);
  const samRow = rows.filter({ hasText: "Can't export to CSV" });
  await expect(samRow).toContainText("Can't export to CSV · You: These are the steps:");
  await checkpoint(owner, "inbox-row-your-reply");
  await expect(samRow).not.toContainText("Summary");
  await owner.goto(`/app/${slug}/inbox/1`);

  // Snoozed for a few hours: out of Open, in Snoozed, till then; woken by hand.
  await owner.getByRole("button", { name: "Not snoozed" }).click();
  await owner.getByRole("menuitem", { name: "In 3 hours" }).click();
  await expect(owner.getByText(/^Snoozed till /).first()).toBeVisible();
  await owner.goto(`/app/${slug}/inbox?view=snoozed`);
  await expect(views.getByRole("link", { name: "Snoozed 1" })).toHaveAttribute("aria-current", "page");
  // Out of Mine (it's assigned to Olive) while it's snoozed.
  await expect(views.getByRole("link", { name: "Mine 0" })).toBeVisible();
  await expect(owner.getByRole("main").getByRole("listitem")).toContainText(["Can't export to CSV"]);
  await expect(owner.getByRole("main").getByRole("listitem")).toContainText(/Back in [23] hours · Can't export to CSV/);
  // Waiting on Sam, not the team: its age is since the latest message, and nothing says it needs a reply.
  await expect(owner.getByRole("main").getByRole("listitem").locator("time")).toHaveAttribute("title", /^Latest message \d+ minutes? ago$/);
  await expect(owner.getByRole("main").getByRole("listitem").getByText("Needs reply", { exact: true })).toHaveCount(0);
  await checkpoint(owner, "inbox-snoozed");
  // Woken from the keyboard while it's snoozed: the keyboard's focus stays on its button, Snooze again. (Opened from
  // Snoozed, waking takes it out of that view, so the next one there opens instead, as Close does.)
  await owner.goto(`/app/${slug}/inbox/1`);
  await owner.getByRole("button", { name: /^Snoozed till / }).focus();
  await owner.keyboard.press("Enter");
  await owner.getByRole("menuitem", { name: "Wake now" }).press("Enter");
  await expect(owner.getByText("Back in the inbox")).toBeVisible();
  await expect(owner.getByRole("button", { name: "Not snoozed", exact: true })).toBeFocused();
  await expect(views.getByRole("link", { name: "Mine 1" })).toBeVisible();

  // Sam writes again from the team's app: it's open again.
  await api("/conversations/1/messages", { body: "Thanks! Any idea when?", author: { id: "user-42" } });
  await owner.reload();
  await expect(messages).toHaveCount(6);
  await expect(meta(owner)).toContainText("Needs reply");

  // (Waiting on user isn't theirs to pick while Sam's message is the latest: replying sets it.)
  await owner.getByRole("button", { name: "More actions" }).click();
  await expect(owner.getByRole("menuitem", { name: "Mark as waiting on user" })).toHaveCount(0);
  await owner.keyboard.press("Escape");

  // Closed and reopened from its button, which keeps the focus; closed, it can't be snoozed. Opened in Closed, which it
  // joins as it closes (in Needs reply, it would leave it, and the next one there would open).
  await owner.goto(`/app/${slug}/inbox/1?view=closed`);
  const close = owner.getByRole("button", { name: "Close", exact: true });
  // While it saves (its answer held here), it's disabled and looks it, yet keeps the focus.
  let releaseClose!: () => void;
  const closeHeld = new Promise<void>((resolve) => (releaseClose = resolve));
  await owner.route("**/*", async (route) => {
    if (!isSave(route.request())) {
      return route.fallback();
    }
    const response = await route.fetch();
    await closeHeld;
    await route.fulfill({ response });
  });
  const closing = trpcRequest(owner, "conversations.update");
  await close.click();
  await closing;
  await expect(close).toHaveAttribute("data-disabled");
  await expect(close).toHaveCSS("opacity", "0.5");
  await expect(close).toBeFocused();
  await checkpoint(owner, "conversation-closing");
  releaseClose();
  await expect(meta(owner)).toContainText("Closed");
  await owner.unroute("**/*");
  await expect(owner.getByRole("button", { name: "Reopen" })).toBeFocused();
  await expect(owner.getByRole("button", { name: "Not snoozed" })).toHaveCount(0);
  await checkpoint(owner, "conversation-closed");
  await owner.keyboard.press("Enter");
  await expect(owner.getByText("Reopened", { exact: true })).toBeVisible();
  // Reopened, it leaves Closed, the only one there: back to Closed's list, nothing open.
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox\\?view=closed$`));
  await owner.goto(`/app/${slug}/inbox/1`);

  // Answered and done with: Send and close. Closed, it moves to Closed (the next one in Needs reply opens); Mine has
  // nothing left.
  await owner.getByRole("textbox", { name: "Reply" }).fill("It ships on Monday. Closing this for now.");
  await sendAndClose(owner);
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/2$`));
  // (A view name the page doesn't know, even one every object has, is Needs reply.)
  await owner.goto(`/app/${slug}/inbox?view=constructor`);
  await expect(views.getByRole("link", { name: "Needs reply 1" })).toHaveAttribute("aria-current", "page");
  await expect(views.getByRole("link", { name: "Mine 0" })).toBeVisible();
  await (await moreView(owner, "Closed 1")).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Can't export to CSV · You: It ships on Monday.");
  // A snooze left on it while closed (as a release from before could leave one) doesn't take it out of Closed.
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  await db.query(`UPDATE conversation SET "snoozedUntil" = now() + interval '30 days' WHERE number = 1 AND "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
  await db.end();
  await owner.reload();
  await expect(rows).toContainText("Can't export to CSV");
  await expectMoreView(owner, "Snoozed 0");

  // Nobody's waiting now but the one about to be marked as spam; and the owner turns the emails off: the Inbox's options
  // open Account's notifications at this project's row.
  await expect(owner).toHaveTitle(/^\(1\) /);
  await owner.getByRole("button", { name: "Inbox options" }).click();
  await owner.getByRole("menuitem", { name: "Notification settings" }).click();
  await expect(owner).toHaveURL(`${APP_URL}/app/account#new-conversations-${slug}`);
  const newConversations = owner.getByRole("switch", { name: "Acme", exact: true });
  // Focused, so the keyboard goes on from it, and said what it's for.
  await expect(newConversations).toBeFocused();
  await expect(newConversations).toBeInViewport();
  await expect(newConversations).toHaveAccessibleDescription("By email and on your phone, while nobody's assigned.");
  await expect(newConversations).toBeChecked();
  await newConversations.click();
  await expect(owner.getByText("Saved", { exact: true })).toBeVisible();
  await owner.reload();
  await expect(newConversations).not.toBeChecked();

  // The other one is spam: marked from More actions, it leaves the inbox for Spam.
  await owner.goto(`/app/${slug}/inbox/2`);
  // Someone known only by their address.
  await expect(meta(owner)).toContainText("(not verified)");
  // The project's user with that address, said not signed in once (never "(not verified)" again beside the address).
  const asker = owner.getByRole("complementary", { name: "About them" });
  await expect(asker).toContainText("Someone elseNot signed in");
  await expect(asker.getByRole("button", { name: "e2e-asker@example.com" })).toBeVisible();
  await expect(asker).not.toContainText("(not verified)");
  // Linked to a post (through the API): the post lists it until it's spam.
  await api("/posts", { board: "feature-requests", title: "Export reports to CSV", author: { id: "user-42" } });
  await api("/conversations/2/posts", { post: 1 });
  await owner.goto(`/app/${slug}/p/1`);
  const conversations = owner.getByRole("complementary", { name: "Properties" }).getByRole("list", { name: "Conversations" });
  await expect(conversations).toContainText("Do you have a discount for nonprofits?");
  await owner.goto(`/app/${slug}/inbox/2`);
  await owner.getByRole("button", { name: "More actions" }).click();
  await owner.getByRole("menuitem", { name: "Report spam", exact: true }).click();
  // The toast, word for word: the conversation's Spam line ("Marked as spam: a teammate marked it") starts the same.
  await expect(owner.getByText("Marked as spam", { exact: true })).toBeVisible();
  await owner.goto(`/app/${slug}/p/1`);
  await expect(owner.getByRole("complementary", { name: "Properties" })).toContainText("Voters");
  await expect(conversations).toHaveCount(0);
  await owner.goto(`/app/${slug}/inbox`);
  await expect(views.getByRole("link", { name: "Needs reply 0" })).toBeVisible();
  await (await moreView(owner, "Spam 1")).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Do you have a discount for nonprofits?");
  // Still open, but not a reply the team owes.
  await expect(rows.getByText("Needs reply", { exact: true })).toHaveCount(0);
});

test("unlinking a post moves the keyboard's focus to the next one's Unlink, and after the last to Link a post beside it; not once they've moved on; one that looks related is linked beside it, and lists the conversation", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/conversations", { email: "e2e-asker@example.com", subject: "A question", body: "Hello there" });
  // Posts with none of the subject's words, so none looks related once unlinked.
  for (const title of ["Dark mode", "Shared calendars"]) {
    await api("/posts", { board: "feature-requests", title, author: { id: "user-42" } });
  }
  await api("/conversations/1/posts", { post: 1 });
  await api("/conversations/1/posts", { post: 2 });
  await owner.goto(`/app/${slug}/inbox/1`);
  const linkedPosts = owner.getByRole("region", { name: "Linked posts" });
  const more = owner.getByRole("button", { name: "More actions" });
  await linkedPosts.getByRole("button", { name: "Unlink “Dark mode”" }).focus();
  await owner.keyboard.press("Enter");
  await expect(owner.getByText("Unlinked #1")).toBeVisible();
  await expect(linkedPosts.getByRole("link")).toHaveText(["Shared calendars"]);
  await expect(linkedPosts.getByRole("button", { name: "Unlink “Shared calendars”" })).toBeFocused();
  // The last one: the focus is on Link a post, beside where the posts were.
  await owner.keyboard.press("Enter");
  await expect(owner.getByText("Unlinked #2")).toBeVisible();
  await expect(linkedPosts).toHaveCount(0);
  await expect(owner.getByRole("button", { name: "Link a post to this conversation" })).toBeFocused();
  await more.focus();
  await owner.keyboard.press("Enter");
  // Link a post… closes More actions as its dialog opens: closed, or once it links, the focus is back on More actions.
  const dialog = owner.getByRole("dialog", { name: "Link a post" });
  await owner.getByRole("menuitem", { name: "Link a post…" }).click();
  await expect(dialog).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(more).toBeFocused();
  await owner.keyboard.press("Enter");
  await owner.getByRole("menuitem", { name: "Link a post…" }).click();
  await dialog.getByRole("textbox", { name: "Search posts" }).fill("dark");
  await dialog.getByRole("button", { name: /Dark mode/ }).click();
  await expect(owner.getByText("Linked to #1")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(more).toBeFocused();

  // While an Unlink saves (its answer held here), they hide the details: the focus stays on the toggle, not moved to
  // More actions as the card goes.
  let release!: () => void;
  const hold = async () => {
    const held = new Promise<void>((resolve) => (release = resolve));
    await owner.route("**/*", async (route) => {
      if (!isSave(route.request())) {
        return route.fallback();
      }
      const response = await route.fetch();
      await held;
      // One the page gave up on meanwhile (a refresh replacing it) is gone: nothing to answer.
      await route.fulfill({ response }).catch(() => undefined);
    });
  };
  await hold();
  await linkedPosts.getByRole("button", { name: "Unlink “Dark mode”" }).press("Enter");
  await owner.getByRole("button", { name: "Hide details" }).click();
  release();
  await expect(owner.getByText("Unlinked #1").last()).toBeVisible();
  await owner.unrouteAll({ behavior: "ignoreErrors" });
  // Once the refreshed page has it: its Unlink gone (the card's hidden, so looked for in the page itself).
  await expect(owner.locator("[data-unlink]")).toHaveCount(0);
  await expect(owner.getByRole("button", { name: "Show details" })).toBeFocused();

  // While an Unlink saves they Tab on to another post in the card: the focus stays where they went.
  await owner.getByRole("button", { name: "Show details" }).click();
  await api("/conversations/1/posts", { post: 1 });
  await api("/conversations/1/posts", { post: 2 });
  await owner.reload();
  await expect(linkedPosts.getByRole("link")).toHaveCount(2);
  await hold();
  await linkedPosts.getByRole("button", { name: "Unlink “Dark mode”" }).press("Enter");
  const other = linkedPosts.getByRole("link", { name: "Shared calendars" });
  await other.focus();
  release();
  await expect(owner.getByText("Unlinked #1").last()).toBeVisible();
  await owner.unrouteAll({ behavior: "ignoreErrors" });
  await expect(linkedPosts.getByRole("link")).toHaveText(["Shared calendars"]);
  await expect(other).toBeFocused();

  // An open post with the subject's words looks related, with a Link beside it. One that fails says so and keeps the
  // keyboard's focus, to try again.
  await api("/conversations", { user: { id: "user-42", name: "Sam Smith" }, subject: "Can't export to CSV", body: "The export button does nothing." });
  await api("/posts", { board: "feature-requests", title: "Export reports to CSV", author: { id: "user-42" } });
  await owner.goto(`/app/${slug}/inbox/2`);
  const related = owner.getByRole("region", { name: "Looks related" });
  const link = related.getByRole("button", { name: "Link “Export reports to CSV”" });
  const unlink = linkedPosts.getByRole("button", { name: "Unlink “Export reports to CSV”" });
  await expect(related.getByRole("link", { name: "Export reports to CSV" })).toBeVisible();
  await checkpoint(owner, "conversation-looks-related");
  await owner.route("**/*", (route) => (isSave(route.request()) ? route.abort() : route.fallback()));
  await link.press("Enter");
  await expect(owner.getByText("Couldn't reach Tuti. Try again.")).toBeVisible();
  await expect(link).toBeEnabled();
  await expect(link).toBeFocused();
  await owner.unroute("**/*");
  // Linked, it moves to the linked posts, and the focus follows it.
  await link.click();
  await expect(unlink).toBeFocused();
  await expect(related.getByRole("link")).toHaveCount(0);
  // The post lists the conversation, a click back to it.
  await linkedPosts.getByRole("link", { name: "Export reports to CSV" }).click();
  await owner.waitForURL(`**/app/${slug}/p/3`);
  const conversations = owner.getByRole("complementary", { name: "Properties" }).getByRole("list", { name: "Conversations" });
  await expect(conversations.getByRole("listitem")).toHaveText([/^Can't export to CSVSam Smith · /]);
  await checkpoint(owner, "post-linked-conversation");
  await conversations.getByRole("link", { name: "Can't export to CSV" }).click();
  await owner.waitForURL(`**/app/${slug}/inbox/2`);
  // While Unlink saves (held here) it waits, keeping the focus; unlinked, the post looks related again, the focus on its Link.
  await hold();
  await unlink.click();
  await expect(unlink).toBeDisabled();
  await expect(unlink).toBeFocused();
  release();
  await expect(owner.getByText("Unlinked #3")).toBeVisible();
  await owner.unrouteAll({ behavior: "ignoreErrors" });
  await expect(linkedPosts).toHaveCount(0);
  await expect(link).toBeFocused();
});

test("composer tools keep accessible names and tooltips, AI draft is labelled on laptops, and triage values are in details", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/conversations", { email: "e2e-asker@example.com", subject: "A question", body: "Hello there" });
  // A published article, so Insert article is there.
  const { slug: article } = await api("/articles", { title: "Exporting reports", body: "Reports → Export." });
  await api(`/articles/${article}/publish`, {});
  const tooltip = owner.locator('[data-slot="tooltip-content"]');
  // Only an icon shows: no words, or words only screen readers get (a 1px box).
  const wordless = (button: Locator) =>
    button.evaluate((element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const box = walker.currentNode.parentElement!.getBoundingClientRect();
        if (walker.currentNode.textContent!.trim() && box.width > 1) return false;
      }
      return true;
    });
  const icons = [
    ["Attach files", "Attach files"],
    ["Insert article", /^Insert article \((⌘|Ctrl) ?K\)$/],
    ["Draft with AI", "Draft with AI"],
    ["More ways to send", "More ways to send"],
  ] as const;
  for (const width of [1440, 390]) {
    await owner.setViewportSize({ width, height: 900 });
    await owner.goto(`/app/${slug}/inbox/1`);
    // On phones the composer tools use icons; laptop AI drafting also has a visible label.
    for (const [name, tip] of icons) {
      const button = owner.getByRole("button", { name, exact: true }).first();
      expect(await wordless(button)).toBe(name !== "Draft with AI" || width < 1200);
      // The keyboard reaches it (Shift first, so the focus is the keyboard's): its tooltip shows.
      await owner.keyboard.press("Shift");
      await button.focus();
      await expect(tooltip).toHaveText(tip);
      await button.blur();
      await expect(tooltip).toHaveCount(0);
    }
  }
  await owner.getByRole("button", { name: "Show details" }).click();
  const detailsSheet = owner.getByRole("dialog", { name: "Conversation details" });
  await expect(detailsSheet.getByRole("button", { name: "Unassigned, assign conversation", exact: true })).toContainText("Unassigned");
  await expect(detailsSheet.getByRole("button", { name: "Not snoozed", exact: true })).toContainText("Not snoozed");
  await owner.keyboard.press("Escape");
  // What the tooltips add, screen readers hear too: Insert article's shortcut, and why Draft with AI is off once the
  // project is out of credits.
  await owner.setViewportSize({ width: 1440, height: 900 });
  await expect.soft(owner.getByRole("button", { name: "Insert article" })).toHaveAccessibleDescription(/^(⌘K|Ctrl K)$/);
  await expect(owner.getByRole("button", { name: "Draft with AI" })).toHaveAccessibleDescription("");
  await spendCredits(slug);
  await owner.reload();
  const draft = owner.getByRole("button", { name: "Draft with AI" });
  await expect(draft).toBeDisabled();
  await expect.soft(draft).toHaveAccessibleDescription("This project is out of credits");
  await owner.keyboard.press("Shift");
  await draft.focus();
  await expect(tooltip).toHaveText("Draft with AI: this project is out of credits");
});

test("on a phone the title keeps Close and details, and the sheet's assignment menu wraps a long teammate name", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const address = "e2e-a-rather-long-address-for-the-details-on-phones@example.com";
  await (await apiFor(owner, slug))("/conversations", { email: address, body: "Hello from a phone" });
  const longName = "Maximilianaalexandrinafeatherstonehaughcholmondeleyworthingtonsmythe";
  const teammate = await signUp(browser, APP_URL, longName);
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  await db.query(`INSERT INTO team_member (id, "projectId", "userId") SELECT gen_random_uuid()::text, p.id, u.id FROM project p, "user" u WHERE p.slug = $1 AND u.email = $2`, [slug, teammate.email]);
  await db.end();
  await teammate.close();
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(`/app/${slug}/inbox/1?view=closed`);
  const title = owner.locator('[data-inbox-conversation] [data-slot="pane-header"]');
  for (const name of ["Close", "More actions", "Show details"]) await expect(title.getByRole("button", { name, exact: true })).toBeVisible();
  await title.getByRole("button", { name: "Show details" }).click();
  const sheet = owner.getByRole("dialog", { name: "Conversation details" });
  await sheet.getByRole("button", { name: "Unassigned, assign conversation", exact: true }).click();
  const menu = owner.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: longName })).toBeVisible();
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await checkpoint(owner, "phone-assignment", { fullPage: false });
  await menu.getByRole("menuitem", { name: "Assign to me" }).click();
  await expect(sheet.getByRole("button", { name: "Assigned to Olive Owner" })).toBeVisible();
  // Open from the start.
  await expect(sheet).toContainText(address);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(owner, "phone-customer-details", { fullPage: false });
  await owner.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(title.getByRole("button", { name: "Show details" })).toBeFocused();
  await title.getByRole("button", { name: "Close", exact: true }).click();
  await expect(meta(owner)).toContainText("Closed");
});

test("beside a conversation, the companies its person is at, each opening its page, and the post they voted for through the AI; on a phone in the details sheet", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/conversations", { user: { id: "ada", name: "Ada Lovelace", email: "e2e-ada@example.com" }, subject: "Invoices", body: "Where are our invoices?" });
  await api("/users", { users: [{ id: "ada", properties: { company: "Initech" } }] });
  // At two companies the team's app keeps (which replace the text's), read once the project's text companies are records.
  for (const [externalId, name] of [["hooli", "Hooli"], ["globex", "Globex Corporation"]]) {
    const { id } = await api("/companies", { externalId, name, domain: `${externalId}.com` });
    await api(`/companies/${id}/members`, { users: ["ada"] });
  }
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  await db.query(`UPDATE project SET "textCompaniesMovedAt" = now() WHERE slug = $1`, [slug]);
  // Ada voted for a post through the AI's card in the chat (chat-votes.ts: done, her vote, the conversation linked).
  await api("/posts", { board: "feature-requests", title: "Dark mode", author: { id: "user-42" } });
  await api("/conversations/1/posts", { post: 1 });
  await db.query(
    `INSERT INTO conversation_message (id, "projectId", "conversationId", author, channel, body, "aiCard")
     SELECT 'e2e-card-' || c.id, c."projectId", c.id, 'AI', 'WIDGET', 'Add your vote?',
       jsonb_build_object('kind', 'vote', 'postId', p.id, 'title', p.title, 'board', 'Feature requests', 'done', jsonb_build_object('postId', p.id), 'told', true)
     FROM conversation c JOIN project pr ON pr.id = c."projectId" JOIN post p ON p."projectId" = pr.id AND p.number = 1
     WHERE pr.slug = $1 AND c.number = 1`,
    [slug],
  );
  await db.query(
    `INSERT INTO vote ("postId", "userId", "projectId")
     SELECT p.id, c."userId", c."projectId" FROM conversation c JOIN project pr ON pr.id = c."projectId" JOIN post p ON p."projectId" = pr.id AND p.number = 1
     WHERE pr.slug = $1 AND c.number = 1`,
    [slug],
  );
  await db.end();
  await owner.goto(`/app/${slug}/inbox/1`);
  await expect(owner.getByRole("region", { name: "Linked posts" }).getByRole("listitem")).toHaveText([/^Dark mode.*Voted by Ada Lovelace via the AI$/]);
  await checkpoint(owner, "ai-linked-post", { fullPage: false });
  const company = owner.getByRole("complementary", { name: "About them" }).getByRole("group", { name: "Company" });
  await expect(company.getByRole("link")).toHaveText(["Hooli", "Globex Corporation"]);
  await expect(company).toHaveText("Hooli, Globex Corporation");
  // Their `company` property names neither of them (the API's companies replaced it): it stays a property.
  await expect(owner.getByRole("complementary", { name: "About them" }).getByRole("definition")).toHaveText(["Initech"]);
  await checkpoint(owner, "person-companies", { fullPage: false });
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.reload();
  await owner.locator('[data-inbox-conversation] [data-slot="pane-header"]').getByRole("button", { name: "Show details" }).click();
  const sheet = owner.getByRole("dialog", { name: "Conversation details" });
  await expect(sheet.getByRole("group", { name: "Company" }).getByRole("link")).toHaveText(["Hooli", "Globex Corporation"]);
  await expect(sheet.getByRole("region", { name: "Linked posts" })).toContainText("Voted by Ada Lovelace via the AI");
  await sheet.getByRole("region", { name: "Linked posts" }).scrollIntoViewIfNeeded();
  await checkpoint(owner, "phone-ai-linked-post", { fullPage: false });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(owner, "phone-person-companies", { fullPage: false });
  await sheet.getByRole("link", { name: "Globex Corporation" }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/users/companies/Globex%20Corporation$`));
  await expect(owner.getByRole("heading", { name: "Globex Corporation", exact: true })).toBeVisible();
  await expect(owner.getByRole("region", { name: "People" }).getByRole("listitem")).toHaveText([/^Ada Lovelace/]);
});

test("the views, the list and the open conversation side by side, each scrolling on its own; on a phone one at a time", async ({ browser }, testInfo) => {
  // Some thirty conversations and messages made first, then the whole layout at two widths: near 30 seconds on a busy runner.
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  // A long conversation (#1), then enough others for the list to scroll.
  await api("/conversations", { user: { id: "user-42", name: "Sam Smith", email: "e2e-sam@example.com" }, subject: "Can't export to CSV", body: "Message 1" });
  for (let i = 2; i <= 15; i++) {
    await api("/conversations/1/messages", { body: `Message ${i}\n\nwith a few lines\nto make it tall`, author: { id: "user-42" } });
  }
  for (let i = 2; i <= 20; i++) {
    await api("/conversations", { email: `e2e-asker-${i}@example.com`, body: `Question number ${i}` });
  }
  // One in the middle, out of the pictures below, with a badge: a line taller than the others.
  await api("/conversations/10", { priority: true }, "PATCH");
  await owner.setViewportSize({ width: 1440, height: 900 });
  await owner.goto(`/app/${slug}/inbox`);
  const views = owner.getByRole("navigation", { name: "Inbox", exact: true });
  const list = owner.getByRole("region", { name: "Conversations", exact: true });
  const conversation = owner.getByRole("region", { name: "Conversation", exact: true });
  await expect(conversation.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  // The open view is filled (marked the page here, the current one beside a conversation below).
  const fill = (name: RegExp) => views.getByRole("link", { name }).evaluate((link) => getComputedStyle(link).backgroundColor);
  expect(await fill(/^Needs reply/)).not.toBe(await fill(/^Spam/));

  // Opened from the list, it's beside it, the list still there, the views beside the list.
  await list.getByRole("link", { name: /Can't export to CSV/ }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1$`));
  const messages = owner.getByRole("list", { name: "Messages" }).locator(":scope > li");
  await expect(messages).toHaveCount(15);
  await expect(list.getByRole("link", { name: /Can't export to CSV/ })).toHaveAttribute("aria-current", "page");
  // The view the list shows is still the current one, for screen readers too.
  await expect(views.getByRole("link", { name: "Needs reply 20" })).toHaveAttribute("aria-current", "true");
  expect(await fill(/^Needs reply/)).not.toBe(await fill(/^Spam/));
  await expect(owner.getByRole("complementary", { name: "About them" })).toBeVisible();
  const listPane = owner.locator(".inbox-list-body");
  const [v, l, c] = [(await views.boundingBox())!, (await listPane.boundingBox())!, (await conversation.boundingBox())!];
  expect(v.x + v.width).toBeLessThanOrEqual(l.x);
  expect(l.x + l.width).toBeLessThanOrEqual(c.x + 1);
  expect(c.x + c.width).toBeLessThanOrEqual(1440);
  // The messages beside who they're from, with room to read.
  expect((await owner.getByRole("list", { name: "Messages" }).boundingBox())!.width).toBeGreaterThan(400);
  // The list and the conversation side by side, the rest of the window's height (under the banner asking to verify the
  // email), 8px in from its edge; the page itself doesn't scroll.
  expect(c.y).toBe(l.y);
  for (const pane of [l, c]) {
    expect(pane.y + pane.height).toBe(892);
  }
  // Between the list's header and the list, the note that the widget's Messages is off.
  const note = (await owner.getByRole("note").boundingBox())!;
  const header = (await listPane.locator('[data-slot="pane-header"]').boundingBox())!;
  expect(note.y).toBeGreaterThanOrEqual(header.y + header.height - 1);
  expect(note.y + note.height).toBeLessThanOrEqual((await list.boundingBox())!.y);
  expect(await owner.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(900);
  await checkpoint(owner, "inbox-panes", { fullPage: false });
  // A reply started here is still here after another conversation opens beside the list.
  await owner.getByRole("textbox", { name: "Reply" }).fill("Half a reply, kept as another conversation opens.");

  // Each pane scrolls on its own: the conversation opens at its newest message, and scrolling the list leaves it there.
  const scrollTop = (pane: typeof list) => pane.evaluate((element) => element.scrollTop);
  // What scrolls in the conversation's pane: the messages and what's beside them, under its meta line.
  const thread = conversation.locator("#conversation");
  await expect(messages.last()).toBeInViewport();
  const at = await scrollTop(thread);
  expect(at).toBeGreaterThan(0);
  // Rows out of sight are skipped (skip-out-of-sight), each held as tall as it is drawn, the one with a badge too: the list
  // doesn't move as they come into sight. Each is drawn, then skipped, here: the browser draws all of a list this short.
  const heights = await list.getByRole("listitem").evaluateAll((rows: HTMLElement[]) =>
    rows.map((row) => {
      const rule = getComputedStyle(row).contentVisibility;
      const height = (as: string) => {
        row.style.contentVisibility = as;
        return row.offsetHeight;
      };
      const [drawn, held] = [height("visible"), height("hidden")];
      row.style.removeProperty("content-visibility");
      return { rule, drawn, held };
    }),
  );
  expect(heights).toEqual(heights.map(({ drawn }) => ({ rule: "auto", drawn, held: drawn })));
  await list.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
  await expect.poll(() => scrollTop(list)).toBeGreaterThan(0);
  expect(await scrollTop(thread)).toBe(at);
  await expect(messages.last()).toBeInViewport();
  // Held beside the messages, what's about the conversation starts in the pane, not cut off above it.
  expect((await owner.getByRole("complementary", { name: "Conversation details", exact: true }).boundingBox())!.y).toBeGreaterThanOrEqual((await conversation.boundingBox())!.y);
  // A conversation near the bottom of the list (the oldest but #1) opens beside it, the list where it was.
  const listAt = await scrollTop(list);
  // What's pressed last looks open at once, and only it, while its page is still on its way; to the ear, #1 is still the open one.
  const release = await holdNavigations(owner, /[?&]_rsc=/);
  const row = (name: RegExp) => list.getByRole("listitem").filter({ has: owner.getByRole("link", { name }) });
  const [first, second] = [row(/Can't export to CSV/), row(/Question number 2 /)];
  const part = (name: RegExp) => owner.locator('[data-slot="sidebar"][data-state]').getByRole("link", { name });
  const [open, closed] = [await tokenFill(owner, "--secondary"), "rgba(0, 0, 0, 0)"];
  await second.getByRole("link", { name: /Question number 2 / }).click();
  await expect(second).toHaveCSS("background-color", open);
  await expect(first).toHaveCSS("background-color", closed);
  await expect(first.locator('[aria-current="page"]')).toHaveCount(1);
  await part(/^Feedback/).click();
  await expect(part(/^Feedback/)).toHaveCSS("font-weight", "600");
  await expect(part(/^Inbox/)).toHaveCSS("font-weight", "400");
  await expect(first).toHaveCSS("background-color", open);
  await expect(second).toHaveCSS("background-color", closed);
  await second.getByRole("link", { name: /Question number 2 / }).click();
  await expect(part(/^Inbox/)).toHaveCSS("font-weight", "600");
  await expect(part(/^Feedback/)).toHaveCSS("font-weight", "400");
  await release();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/2$`));
  await expect(list.getByRole("link", { name: /Question number 2 / })).toHaveAttribute("aria-current", "page");
  expect(await scrollTop(list)).toBe(listAt);
  await expect(list.getByRole("link", { name: /Question number 2 / })).toBeInViewport();
  // Focus is back on its row, for the keyboard and screen readers, not at the top of the page.
  await expect(list.getByRole("link", { name: /Question number 2 / })).toBeFocused();

  // Closed by someone else (here through the API), a conversation leaves Needs reply but stays open: the live refresh
  // doesn't move on from what's being read. J goes on from where it stood in the list, not from its top.
  await list.getByRole("link", { name: /Question number 5 / }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/5$`));
  await api("/conversations/5", { status: "closed" }, "PATCH");
  await expect(list.getByRole("link", { name: /Question number 5 / })).toHaveCount(0);
  await expect(meta(owner)).toContainText("Closed");
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/5$`));
  await owner.keyboard.press("j");
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/4$`));
  // Closed here, the next one down opens by itself, its row focused.
  await owner.getByRole("button", { name: "Close", exact: true }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/3$`));
  await expect(list.getByRole("link", { name: /Question number 3 / })).toBeFocused();

  // Back on the first, the reply started there is as it was left.
  await list.getByRole("link", { name: /Can't export to CSV/ }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1$`));
  await expect(owner.getByRole("textbox", { name: "Reply" })).toHaveValue("Half a reply, kept as another conversation opens.");

  // Narrowed past laptop width, the page scrolls instead of the pane: it's at the newest message too.
  await owner.setViewportSize({ width: 900, height: 900 });
  await expect(messages.last()).toBeInViewport();

  // At tablet width details use the same sheet as phones, leaving the thread readable.
  await owner.setViewportSize({ width: 1000, height: 800 });
  await owner.getByRole("button", { name: "Show details" }).click();
  await expect(owner.getByRole("dialog", { name: "Conversation details" })).toBeVisible();
  await checkpoint(owner, "inbox-tablet-details-sheet", { fullPage: false });
  await owner.keyboard.press("Escape");

  // On a phone, one at a time: the conversation, its way back to the list, then the list.
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(`/app/${slug}/inbox/1`);
  await expect(messages).toHaveCount(15);
  await expect(list).toBeHidden();
  await expect(views).toBeHidden();
  await checkpoint(owner, "inbox-phone-conversation", { fullPage: false });
  await owner.getByRole("link", { name: "Inbox", exact: true }).first().click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox$`));
  await expect(list).toBeVisible();
  await expect(conversation).toBeHidden();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(owner, "inbox-phone-list", { fullPage: false });
});

test("the team member's own action taking the open conversation out of its view opens the next one there, or the view's numbers after the last; one keeping it there stays", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const { slug, owner, api, list, reply } = await twoConversations(browser);
  await api("/conversations", { email: "e2e-third@example.com", body: "A third question" });
  const views = owner.getByRole("navigation", { name: "Inbox", exact: true });
  const row = (number: number) => list.getByRole("link", { name: new RegExp(`\\(#${number}\\)$`) });

  // Needs reply, the latest first: #3, #2, #1. Closed in the middle, the next one down opens, its row focused.
  await owner.goto(`/app/${slug}/inbox/2`);
  await owner.getByRole("button", { name: "Close", exact: true }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1$`));
  await expect(row(1)).toBeFocused();
  await expect(row(2)).toHaveCount(0);
  await checkpoint(owner, "closed-the-next-opens", { fullPage: false });

  // Assigned, it's still in Needs reply: it stays open.
  await owner.getByRole("button", { name: "Unassigned, assign conversation", exact: true }).click();
  await owner.getByRole("menuitem", { name: "Assign to me" }).click();
  await expect(owner.getByRole("button", { name: "Assigned to Olive Owner" })).toBeVisible();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1$`));

  // Only answered (Send, not Send and close), it leaves the list (waiting on the user) but stays open, the reply there to
  // read. K goes on up the list from where it stood.
  await reply.fill("Thanks, on it.");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(owner.getByRole("region", { name: /Notifications/ })).toContainText("Sent");
  await expect(row(1)).toHaveCount(0);
  await expect(owner.getByRole("list", { name: "Messages" })).toContainText("Thanks, on it.");
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1$`));
  await owner.keyboard.press("k");
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/3$`));
  await expect(row(3)).toBeFocused();

  // In Unassigned, taken: it leaves Unassigned, the only one there, so the view's numbers show, nothing open.
  await views.getByRole("link", { name: "Unassigned 1" }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox\\?view=unassigned$`));
  await row(3).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/3\\?view=unassigned$`));
  await owner.getByRole("button", { name: "Unassigned, assign conversation", exact: true }).click();
  await owner.getByRole("menuitem", { name: "Assign to me" }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox\\?view=unassigned$`));
  await expect(owner.getByText("Every open conversation has someone on it")).toBeVisible();
  await expect(owner.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  // The keyboard's focus on the view's tab, rather than lost with the button that had it.
  await expect(views.getByRole("link", { name: "Unassigned 0" })).toBeFocused();
  await checkpoint(owner, "unassigned-none-left", { fullPage: false });

  // Reopened in Closed, it leaves Closed: the same.
  await (await moreView(owner, "Closed 1")).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox\\?view=closed$`));
  await row(2).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/2\\?view=closed$`));
  await owner.getByRole("button", { name: "Reopen" }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox\\?view=closed$`));
  await expect(owner.getByText("No closed conversations yet")).toBeVisible();
  await expect(views.getByRole("link", { name: "Closed 0" })).toBeFocused();

  // Closed, but the team went to another page (Reporting) through ⌘K before it was done (its answer held here): they stay there,
  // and back on it, it stays open.
  await owner.goto(`/app/${slug}/inbox/3`);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await owner.route("**/*", async (route) => {
    if (!isSave(route.request())) {
      return route.fallback();
    }
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  // Every address the app goes to from here: a move to #2 queued behind the way to Reporting would land after it, and
  // replace its entry, so Reporting's address alone can't show it.
  await owner.evaluate(() => {
    const went: string[] = ((window as unknown as { went: string[] }).went = []);
    for (const name of ["pushState", "replaceState"] as const) {
      const original = history[name].bind(history);
      history[name] = (data, unused, url) => {
        went.push(String(url));
        original(data, unused, url);
      };
    }
  });
  await owner.getByRole("button", { name: "Close", exact: true }).click();
  // Off Close, which keeps the keyboard's focus while it saves and takes keys meanwhile.
  await owner.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await owner.keyboard.press("ControlOrMeta+k");
  const search = owner.getByRole("dialog", { name: "Go to or do" }).getByRole("combobox", { name: "Search the project" });
  await search.fill("reporting");
  await search.press("Enter");
  release();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/reporting$`));
  // Read acknowledgements may also be in flight: let their released handlers finish before removing the route.
  await owner.unrouteAll({ behavior: "wait" });
  await expect(owner.getByRole("heading", { name: "Help center", level: 1 })).toBeVisible();
  await owner.goBack();
  await expect(meta(owner)).toContainText("#3");
  // A later change shows in the list: a move to the next one, had it started on the way back, would have landed first.
  await api("/conversations", { email: "e2e-later@example.com", body: "A later question" });
  await expect(row(4)).toBeVisible();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/3$`));
  // The way to Reporting is there (the record sees the app's own moves); none to #2.
  const went = await owner.evaluate(() => (window as unknown as { went: string[] }).went);
  expect(went.some((url) => url.endsWith("/reporting"))).toBe(true);
  expect(went.filter((url) => /\/inbox\/2\b/.test(url))).toEqual([]);

  // On a phone, where the list is hidden beside the conversation, focus goes to the title of the one that opens.
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(`/app/${slug}/inbox/2`);
  await owner.getByRole("button", { name: "Close", exact: true }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/4$`));
  await expect(owner.getByRole("heading", { level: 1, name: "A later question" })).toBeFocused();

  // Another one picked while their action saves (its answer held here): that's where they stay, not the next one down.
  await owner.setViewportSize({ width: 1440, height: 900 });
  await api("/conversations", { email: "e2e-fifth@example.com", body: "A fifth question" });
  await api("/conversations", { email: "e2e-sixth@example.com", body: "A sixth question" });
  await owner.goto(`/app/${slug}/inbox/4`);
  let answer!: () => void;
  const saved = new Promise<void>((resolve) => (answer = resolve));
  await owner.route("**/*", async (route) => {
    if (!isSave(route.request())) {
      return route.fallback();
    }
    const response = await route.fetch();
    await saved;
    await route.fulfill({ response });
  });
  await owner.getByRole("button", { name: "Close", exact: true }).click();
  // Not the first (#6), where the move would go: #4 is the last one.
  await row(5).click();
  answer();
  await expect(row(4)).toHaveCount(0);
  // Read acknowledgements may also be in flight: let their released handlers finish before removing the route.
  await owner.unrouteAll({ behavior: "wait" });
  await api("/conversations", { email: "e2e-seventh@example.com", body: "A seventh question" });
  await expect(row(7)).toBeVisible();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/5$`));

  // Kept in the view by their own action (assigned, it still waits for a reply), then closed by a teammate: it stays open.
  await owner.getByRole("button", { name: "Unassigned, assign conversation", exact: true }).click();
  await owner.getByRole("menuitem", { name: "Assign to me" }).click();
  await expect(owner.getByRole("button", { name: "Assigned to Olive Owner" })).toBeVisible();
  await api("/conversations/5", { status: "closed" }, "PATCH");
  await expect(row(5)).toHaveCount(0);
  await api("/conversations", { email: "e2e-eighth@example.com", body: "An eighth question" });
  await expect(row(8)).toBeVisible();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/5$`));
});

test("the details beside a conversation hide for every conversation, after a reload too, the messages taking their room; on a phone its toggle opens a sheet", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/conversations", { user: { id: "user-42", name: "Sam Smith", email: "e2e-sam@example.com" }, subject: "Can't export to CSV", body: "The export button does nothing." });
  await api("/conversations", { email: "e2e-asker@example.com", body: "Do you have a discount for nonprofits?" });
  await owner.setViewportSize({ width: 1440, height: 900 });
  await owner.goto(`/app/${slug}/inbox/1`);
  const about = owner.getByRole("complementary", { name: "About them" });
  const messages = owner.getByRole("list", { name: "Messages" });
  const hide = owner.getByRole("button", { name: "Hide details" });
  const show = owner.getByRole("button", { name: "Show details" });

  // Shown to start with, its toggle at the end of the header's actions.
  await expect(about).toBeVisible();
  await expect(hide).toHaveAttribute("aria-expanded", "true");
  const close = (await owner.getByRole("button", { name: "Close", exact: true }).boundingBox())!;
  expect((await hide.boundingBox())!.x).toBeGreaterThan(close.x);
  const width = (await messages.boundingBox())!.width;
  await checkpoint(owner, "inbox-details-shown", { fullPage: false });

  // Hidden: the messages and the reply box take the pane's whole width.
  await hide.click();
  await expect(about).toBeHidden();
  await expect(show).toHaveAttribute("aria-expanded", "false");
  expect((await messages.boundingBox())!.width).toBeGreaterThan(width + 250);
  await checkpoint(owner, "inbox-details-hidden", { fullPage: false });

  // Still hidden in another conversation, and after a reload.
  await owner.getByRole("region", { name: "Conversations", exact: true }).getByRole("link", { name: /discount for nonprofits/ }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/2$`));
  await expect(show).toBeVisible();
  await expect(about).toBeHidden();
  await owner.reload();
  await expect(show).toBeVisible();
  // Hidden as the server sends it, before any script runs: no flash of the column on load.
  const html = await (await owner.request.get(`/app/${slug}/inbox/2`)).text();
  expect(html).toContain('data-details="hidden"');
  // Its toggle is in that page too, so Assign, Snooze and Close don't move as the page's scripts start.
  expect(html).toMatch(/<button[^>]*aria-label="Show details"/);
  await expect(about).toBeHidden();

  // Shown again, as it was.
  await show.click();
  await expect(about).toBeVisible();
  await expect(hide).toBeVisible();
  expect((await messages.boundingBox())!.width).toBeCloseTo(width, 0);
});

test("the Inbox's views are its section pane's links with their counts, where they stay as a conversation opens; on a phone its menu opens them", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  // Twelve waiting for the team (Needs reply 12, Unassigned 12), then twelve waiting on the user.
  for (let i = 1; i <= 24; i++) {
    await api("/conversations", { email: `e2e-asker-${i}@example.com`, body: `Question ${i}` });
  }
  for (let i = 13; i <= 24; i++) {
    await api(`/conversations/${i}/messages`, { body: "Here's how." });
  }
  const views = owner.getByRole("navigation", { name: "Inbox", exact: true });
  const list = owner.getByRole("region", { name: "Conversations", exact: true });
  await owner.setViewportSize({ width: 1440, height: 900 });
  await owner.goto(`/app/${slug}/inbox`);
  await expect(views.getByRole("link")).toHaveText([/^Needs reply\s*12$/, /^Mine\s*0$/, /^Unassigned\s*12$/, /^Waiting on user\s*12$/, /^With AI\s*0$/, /^Likely automated\s*0$/, /^Snoozed\s*0$/, /^Closed\s*0$/, /^Spam\s*0$/]);
  await expect(views.getByRole("link", { name: "Needs reply 12" })).toHaveAttribute("aria-current", "page");
  // The list's pane is titled by its view, with its count.
  await expect(owner.getByRole("heading", { level: 1 })).toHaveText(/^Needs reply\s*12$/);
  // Beside the list, which is beside the conversation.
  const before = (await views.boundingBox())!;
  const placed = () => expect.poll(() => views.boundingBox()).toEqual(before);
  expect(before.x + before.width).toBeLessThan((await list.boundingBox())!.x);
  await checkpoint(owner, "inbox-section-pane", { fullPage: false });

  // Opening a conversation and closing it again doesn't move the views; the one the list shows stays the open one.
  await list.getByRole("link", { name: /Question 12 / }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/12$`));
  await expect(views.getByRole("link", { name: "Needs reply 12" })).toHaveAttribute("aria-current", "true");
  await placed();
  // Only the conversation's title is the page's heading.
  await expect(owner.getByRole("heading", { level: 1 })).toHaveText("Question 12");
  await owner.goBack();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox$`));
  await placed();

  // Another view: its link is the open one.
  await views.getByRole("link", { name: "Waiting on user 12" }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox\\?view=waiting$`));
  await expect(views.getByRole("link", { name: "Waiting on user 12" })).toHaveAttribute("aria-current", "page");
  await expect(owner.getByRole("heading", { level: 1 })).toHaveText(/^Waiting on user\s*12$/);

  // On a phone the pane is a menu, opened from the list's header and closed as a view opens.
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(views).toBeHidden();
  await owner.getByRole("button", { name: "Open the menu" }).click();
  const menu = owner.getByRole("dialog", { name: "Inbox" });
  await menu.getByRole("link", { name: "Closed 0" }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox\\?view=closed$`));
  await expect(menu).toBeHidden();
  await expect(owner.getByRole("heading", { level: 1 })).toHaveText(/^Closed\s*0$/);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(owner, "inbox-390", { fullPage: false });
});

test("until a conversation opens, the pane beside the list has the Inbox's numbers; on a phone the list is alone", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const pane = owner.getByRole("region", { name: "Conversation", exact: true });
  const list = owner.getByRole("region", { name: "Conversations", exact: true });
  const tile = (label: string) => pane.locator(".inbox-overview-stats dl > div").filter({ hasText: label });
  const shots = async (name: string) => {
    for (const [width, height] of [
      [1280, 800],
      [1440, 900],
    ]) {
      await owner.setViewportSize({ width, height });
      for (const colorScheme of ["light", "dark"] as const) {
        await owner.emulateMedia({ colorScheme });
        await checkpoint(owner, `${name}-${width}-${colorScheme}`, { fullPage: false });
      }
    }
    await owner.emulateMedia({ colorScheme: "light" });
    await owner.setViewportSize({ width: 1280, height: 800 });
  };

  // An empty Inbox: its numbers at zero and that new ones show up here, beside the list (not said twice).
  await owner.setViewportSize({ width: 1280, height: 800 });
  await owner.goto(`/app/${slug}/inbox`);
  await expect(pane.getByRole("heading", { level: 2, name: "Overview", exact: true })).toBeVisible();
  await expect(tile("Needs reply")).toHaveText(/^Needs reply\s*Nobody's waiting\s*0$/);
  await expect(tile("First reply")).toContainText("Not enough yet");
  await expect(tile("New this week")).toHaveText(/^New this week\s*0$/);
  await expect(pane.getByText("Nothing needs a reply. New conversations from your widget, email and API will appear here.")).toBeVisible();
  await expect(list.getByText("New conversations show up here as they come in.")).toBeHidden();
  await shots("inbox-stats-empty");
  // The list's foot: J and K's keys alone, named, beside the pane they open conversations in; with the list alone, nothing.
  const foot = owner.locator(".inbox-list-footer");
  await expect(foot).toHaveText(/^\s*J\s*K\s*: next and previous conversation\s*$/);
  await owner.setViewportSize({ width: 1024, height: 800 });
  await expect(foot).toBeHidden();

  // Kept across a change of view, the numbers' pane keeps its place on Back to a view it was never scrolled in.
  await owner.setViewportSize({ width: 1280, height: 420 });
  const numbers = pane.locator('[data-slot="pane-body"]');
  await numbers.evaluate((body) => (body.scrollTop = 120));
  const kept = await numbers.evaluate((body) => body.scrollTop);
  expect(kept).toBeGreaterThan(0);
  const views = owner.getByRole("navigation", { name: "Inbox", exact: true });
  await views.getByRole("link", { name: /^Closed/ }).click();
  await expect(owner).toHaveURL(/view=closed/);
  await views.getByRole("link", { name: /^Spam/ }).click();
  await expect(owner).toHaveURL(/view=spam/);
  // Moved on the later view: Back to Closed returns to where Closed was, not to this.
  await numbers.evaluate((body) => (body.scrollTop = 0));
  await expect.poll(() => numbers.evaluate((body) => body.scrollTop)).toBe(0);
  await owner.goBack();
  await expect(owner).toHaveURL(/view=closed/);
  await expect.poll(() => numbers.evaluate((body) => body.scrollTop)).toBe(kept);
  await owner.setViewportSize({ width: 1280, height: 800 });

  // Another view says it in the list: hidden only while the numbers are beside it, and said where they aren't.
  await owner.goto(`/app/${slug}/inbox?view=closed`);
  await expect(pane.getByText("Nothing needs a reply. New conversations from your widget, email and API will appear here.")).toBeVisible();
  await expect(list.getByText("New conversations show up here as they come in.")).toBeHidden();
  await owner.setViewportSize({ width: 1024, height: 800 });
  await expect(list.getByText("New conversations show up here as they come in.")).toBeVisible();
  // With AI and Spam, where new conversations don't land, say only what's empty.
  await owner.goto(`/app/${slug}/inbox?view=spam`);
  await expect(list.getByText("No spam", { exact: true })).toBeVisible();
  await expect(list.getByText("New conversations show up here as they come in.")).toHaveCount(0);
  await owner.setViewportSize({ width: 1280, height: 800 });

  // Three come in: one is closed (still new this week), one is spam (in neither number).
  const api = await apiFor(owner, slug);
  await api("/conversations", { email: "e2e-asker@example.com", body: "Do you have a discount for nonprofits?" });
  await api("/conversations", { email: "e2e-closed@example.com", body: "Never mind, found it" });
  await api("/conversations", { email: "e2e-spam@example.com", body: "Buy cheap followers" });
  await api("/conversations/2", { status: "closed" }, "PATCH");
  await api("/conversations/3", { spam: true }, "PATCH");
  await owner.goto(`/app/${slug}/inbox`);
  await expect(tile("Needs reply")).toHaveText(/^Needs reply\s*Longest \d+ minutes?\s*1$/);
  await expect(tile("New this week")).toHaveText(/^New this week\s*2$/);
  await expect(pane).not.toContainText("Open a conversation");
  // People wait on the team: Needs reply's number with its dot, as on Home.
  await expect(tile("Needs reply").locator("dd span[aria-hidden]")).toHaveCount(1);
  await expect(tile("First reply").locator("dd span[aria-hidden]")).toHaveCount(0);
  // One card, the numbers side by side, with the list as wide as it goes (the pane at its narrowest).
  await owner.locator(".inbox-workspace").evaluate((workspace: HTMLElement) => workspace.style.setProperty("--inbox-list-width", "100vw"));
  await expect.poll(async () => new Set(await pane.locator(".inbox-overview-stats dl > div").evaluateAll((tiles) => tiles.map((t) => Math.round(t.getBoundingClientRect().top)))).size).toBe(1);
  // Waiting is the Needs reply view's: it opens it, from another view.
  await owner.goto(`/app/${slug}/inbox?view=closed`);
  await expect(tile("Needs reply").getByRole("link", { name: "Needs reply: 1" })).toHaveAttribute("href", `/app/${slug}/inbox`);
  // The whole number opens it, its label too.
  const label = (await tile("Needs reply").locator("dt").boundingBox())!;
  await owner.mouse.click(label.x + 10, label.y + label.height / 2);
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox$`));
  await shots("inbox-stats");

  // Opening a conversation puts it in their place.
  await list.getByRole("link", { name: /discount for nonprofits/ }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1$`));
  await expect(pane.locator(".inbox-overview-stats")).toHaveCount(0);

  // On a phone, the list alone: no numbers.
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(`/app/${slug}/inbox`);
  await expect(list.getByRole("link", { name: /discount for nonprofits/ })).toBeVisible();
  await expect(pane).toBeHidden();
});

test("the overview's First reply, once five are answered, fits its number's one line beside the others", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  for (let i = 1; i <= 5; i++) {
    await api("/conversations", { email: `e2e-asker-${i}@example.com`, body: `Question number ${i}` });
    await api(`/conversations/${i}/messages`, { body: "Answered." });
  }
  await owner.setViewportSize({ width: 1280, height: 800 });
  await owner.goto(`/app/${slug}/inbox`);
  const value = (label: string) => owner.locator(".inbox-overview-stats dl > div").filter({ hasText: label }).locator("dd");
  // Short, the longest it gets ("< 5 min"), in a third of the pane at its default width: as tall as a single digit.
  await expect(value("First reply").locator("span[aria-hidden]")).toHaveText("< 5 min");
  // Heard in words, not "less than 5 min".
  await expect(value("First reply").locator(".sr-only")).toHaveText("a few minutes");
  const height = async (label: string) => (await value(label).boundingBox())!.height;
  expect(await height("First reply")).toBe(await height("New this week"));
});

test("an Inbox row keeps who, subject and message on separate lines, each cut short", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const name = "Maximilian Alexander Featherstonehaugh-Worthington";
  await api("/conversations", {
    user: { id: "user-1", name, email: "e2e-max@example.com" },
    subject: "Exports stopped working",
    body: "Since the update last week none of our scheduled exports have arrived, and the reports page shows an error for every one of them. We rely on these for our month end close, so we need them working again before Friday.",
  });
  await api("/users", { users: [{ id: "user-1", properties: { company: "Vandelay Industries International Holdings" } }] });
  const row = owner.getByRole("main").getByRole("listitem");
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    await owner.setViewportSize({ width, height });
    await owner.goto(`/app/${slug}/inbox`);
    // Who on one line (in full on hover), however long.
    const who = row.getByRole("link");
    await expect(who.locator("[title]")).toHaveAttribute("title", `${name} · Vandelay Industries International Holdings`);
    expect((await who.boundingBox())!.height).toBeLessThan(30);
    // The subject and the first line: one line of small text.
    expect((await row.getByText("Exports stopped working").boundingBox())!.height).toBeLessThanOrEqual(22 + 1);
    // So the row is those two lines (and its padding): about twice as many fit on the screen as before.
    expect((await row.boundingBox())!.height).toBeLessThanOrEqual(100);
    expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test("on a phone a long conversation keeps its title and Close in view while messages scroll", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const { owner, api, messages } = await twoConversations(browser);
  for (let i = 1; i <= 8; i++) await api("/conversations/1/messages", { body: `Follow-up ${i}: does the export cover last year's reports too?`, author: { id: "user-42" } });
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.reload();
  await expect(messages).toHaveCount(9);
  await expect(messages.last()).toBeInViewport();
  // The subject under its pane's header ("‹ Inbox", with the conversation's buttons), which stay as the messages scroll.
  const subject = owner.locator(".inbox-conversation-subject");
  await expect(subject).toHaveText("Can I export?");
  // A long one wraps in full: a phone has no hover to show the rest.
  await api("/conversations", { email: "e2e-long@example.com", subject: "Can I export every report from last year, including the archived ones, as one spreadsheet?", body: "Thanks" });
  await owner.goto(owner.url().replace(/\/inbox\/1$/, "/inbox/3"));
  await expect(subject).toHaveText("Can I export every report from last year, including the archived ones, as one spreadsheet?");
  expect(await subject.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  expect((await subject.boundingBox())!.height).toBeGreaterThan(30);
  await owner.goBack();
  await expect(messages).toHaveCount(9);
  await expect(subject).toBeInViewport();
  await expect(owner.getByRole("button", { name: "Close", exact: true })).toBeInViewport();
  await messages.first().scrollIntoViewIfNeeded();
  await expect(subject).toBeInViewport();
  await expect(owner.getByRole("link", { name: "Inbox", exact: true })).toBeInViewport();
  await checkpoint(owner, "phone-title-kept", { fullPage: false });
});

test("on a phone, the last conversation leaving its view by the team's own action leaves the focus on the list's heading", async ({ browser }) => {
  const { slug, owner, api } = await twoConversations(browser);
  await api("/conversations/2", { status: "closed" }, "PATCH");
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(`/app/${slug}/inbox/2?view=closed`);
  await owner.getByRole("button", { name: "Reopen", exact: true }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox\\?view=closed$`));
  // The view's link is in the menu, hidden here: the list's heading has the focus, not the page.
  await expect(owner.getByRole("heading", { level: 1 })).toHaveText(/^Closed\s*0$/);
  await expect(owner.getByRole("heading", { level: 1 })).toBeFocused();
});

/** A project whose inbox has Sam's conversation (#1) and another (#2), its owner on it at 1440px, and its API. */
async function twoConversations(browser: Browser) {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/conversations", { user: { id: "user-42", name: "Sam Smith", email: "e2e-sam@example.com" }, subject: "Can I export?", body: "Can I export my reports?" });
  await api("/conversations", { email: "e2e-asker@example.com", body: "Another question" });
  await owner.setViewportSize({ width: 1440, height: 900 });
  await owner.goto(`/app/${slug}/inbox/1`);
  const list = owner.getByRole("region", { name: "Conversations", exact: true });
  return {
    slug,
    owner,
    api,
    list,
    sam: list.getByRole("link", { name: /Can I export\?/ }),
    other: list.getByRole("link", { name: /Another question/ }),
    reply: owner.getByRole("textbox", { name: "Reply" }),
    messages: owner.getByRole("list", { name: "Messages" }).locator(":scope > li"),
  };
}

test("a reply kept while another conversation was open holds what the team had seen: Sam writing meanwhile keeps it open", async ({ browser }) => {
  const { owner, api, sam, other, reply, messages } = await twoConversations(browser);
  await reply.fill("Reports, then Export.");
  await other.click();
  await expect(owner).toHaveURL(/\/inbox\/2$/);
  // Sam writes again while the team is on the other one.
  await api("/conversations/1/messages", { body: "Also, as a PDF?", author: { id: "user-42" } });
  await sam.click();
  await expect(owner).toHaveURL(/\/inbox\/1$/);
  await expect(messages).toHaveCount(2);
  await expect(reply).toHaveValue("Reports, then Export.");
  await sendAndClose(owner);
  await expect(owner.getByText("Sent, and kept open: they wrote again since")).toBeVisible();
  await expect(meta(owner)).toContainText("Needs reply");
});

test("a reply sent as another conversation opens isn't kept as unsent", async ({ browser }) => {
  const { owner, sam, other, reply, messages } = await twoConversations(browser);
  await reply.fill("On its way.");
  // The reply is held on its way until the test lets it go: the team moves on while it's still sending.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const replying = (url: string) => new URL(url).pathname.split("/api/trpc/")[1]?.split(",").includes("conversations.reply") ?? false;
  await owner.route("**/*", async (route) => {
    if (replying(route.request().url())) {
      await held;
    }
    await route.fallback();
  });
  const sending = trpcRequest(owner, "conversations.reply");
  const sent = owner.waitForResponse((response) => replying(response.url()));
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await sending;
  await expect(owner.getByRole("button", { name: "Sending…" })).toBeVisible();
  // It shows in the conversation at once, out of the box.
  await expect(messages.last()).toContainText("On its way.");
  await expect(reply).toHaveValue("");
  await other.click();
  // Still sending: the other conversation opens only once the reply has gone (the router's navigation waits for it).
  await expect(owner.getByRole("button", { name: "Sending…" })).toBeVisible();
  release();
  await sent;
  await expect(owner).toHaveURL(/\/inbox\/2$/);
  await owner.unroute("**/*");
  // Back on it (answered, it waits on Sam now), the reply is in the conversation and the box is empty: Send again
  // wouldn't send it twice.
  await (await moreView(owner, "Waiting on user 1")).click();
  await expect(owner).toHaveURL(/\/inbox\?view=waiting$/);
  await sam.click();
  await expect(owner).toHaveURL(/\/inbox\/1\?view=waiting$/);
  await expect(messages.last()).toContainText("On its way.");
  await expect(reply).toHaveValue("");
});

test("a reply shows in the conversation as it's sent; one that couldn't be is back in the box, and they hear of it wherever they've gone on to", async ({ browser }) => {
  const { owner, other, reply, messages } = await twoConversations(browser);
  // Replies are held on their way till the connection drops.
  const holdReplies = async () => {
    let drop!: () => void;
    const held = new Promise<void>((resolve) => (drop = resolve));
    await owner.route("**/*", async (route) => {
      if (!callsTrpc(route.request(), "conversations.reply")) {
        return route.fallback();
      }
      await held;
      await route.abort();
    });
    return drop;
  };
  let drop = await holdReplies();
  await reply.fill("On its way.");
  // ⌘Enter twice sends it once.
  await reply.press("ControlOrMeta+Enter");
  await reply.press("ControlOrMeta+Enter");
  await expect(messages).toHaveCount(2);
  await expect(messages.last()).toContainText("On its way.");
  await expect(reply).toHaveValue("");
  await expect(owner.getByRole("button", { name: "Sending…" })).toBeVisible();
  await expect(owner.getByText("Sent", { exact: true })).toHaveCount(0);
  await expect(reply).toBeFocused();
  await reply.pressSequentially("As a PDF too.");
  // They go to the note's tab, and the connection drops: what they're writing stays a note, and says where the reply is.
  await owner.getByRole("tab", { name: "Internal note" }).click();
  await owner.getByRole("textbox", { name: "Internal note" }).fill("Ask billing.");
  drop();
  await expect(owner.getByText("Not sent: it's back in the Reply tab")).toBeVisible();
  await expect(messages).toHaveCount(1);
  await expect(owner.getByRole("textbox", { name: "Internal note" })).toHaveValue("Ask billing.");
  await owner.getByRole("tab", { name: "Reply" }).click();
  await expect(reply).toHaveValue("On its way.\n\nAs a PDF too.");

  // Sent again, they go on to another conversation, and it drops again: said there, the reply back in its box.
  drop = await holdReplies();
  await reply.press("ControlOrMeta+Enter");
  // As the two messages they were.
  await expect(messages).toHaveCount(3);
  await other.click();
  drop();
  await expect(owner.getByText("Not sent: it's back in #1's Reply tab")).toBeVisible();
  await expect(owner).toHaveURL(/\/inbox\/2$/);
  await owner.goBack();
  await expect(owner).toHaveURL(/\/inbox\/1$/);
  await expect(reply).toHaveValue("On its way.\n\nAs a PDF too.");
});

test("a reply kept in the tab is its writer's: a teammate signing in after them there doesn't get it", async ({ browser }) => {
  const { slug, owner, list, reply } = await twoConversations(browser);
  await reply.fill("Olive's half-written reply.");
  // A teammate, who signs in on the same tab once Olive signs out (the page never reloads).
  const tara = await signUp(browser, APP_URL, "Tara Teammate");
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  await db.query(
    `INSERT INTO team_member (id, "projectId", "userId") SELECT gen_random_uuid()::text, p.id, u.id FROM project p, "user" u WHERE p.slug = $1 AND u.email = $2`,
    [slug, tara.email],
  );
  await db.end();
  await owner.evaluate(() => Object.assign(window, { sameTab: true }));
  await owner.getByRole("button", { name: /Olive Owner/ }).click();
  await owner.getByRole("menuitem", { name: "Sign out" }).press("Enter");
  await owner.waitForURL("**/app/auth/sign-in");
  await owner.getByLabel("Email").fill(tara.email);
  await owner.getByLabel("Password").fill("correct horse battery staple");
  await owner.getByRole("button", { name: "Sign in" }).click();
  await owner.waitForURL(`**/app/${slug}`);
  await owner.getByRole("link", { name: "Inbox", exact: true }).click();
  await list.getByRole("link", { name: /Can I export\?/ }).click();
  await expect(owner).toHaveURL(/\/inbox\/1$/);
  expect(await owner.evaluate(() => "sameTab" in window)).toBe(true);
  await expect(reply).toHaveValue("");
});

test("a conversation opened beside the list is at its newest message when it's first shown, never at its top", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const { owner, api, sam, other, messages } = await twoConversations(browser);
  for (let i = 2; i <= 15; i++) {
    await api("/conversations/1/messages", { body: `Message ${i}\n\nwith a few lines\nto make it tall`, author: { id: "user-42" } });
  }
  await other.click();
  await expect(owner).toHaveURL(/\/inbox\/2$/);
  // Where Sam's conversation is scrolled to as it goes into the page: right after React puts it there, before the
  // browser can paint it.
  await owner.evaluate(() => {
    const old = document.getElementById("conversation");
    new MutationObserver(() => {
      const pane = document.getElementById("conversation");
      if (pane && pane !== old && !("shownAt" in window)) {
        // How far its end is below what shows: nothing, at its newest message.
        Object.assign(window, { shownAt: pane.scrollHeight - pane.scrollTop - pane.clientHeight });
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await sam.click();
  await expect(owner).toHaveURL(/\/inbox\/1$/);
  expect(await owner.evaluate(() => (window as unknown as { shownAt?: number }).shownAt)).toBeLessThanOrEqual(1);
  await expect(messages.last()).toBeInViewport();
  await checkpoint(owner, "inbox-conversation-opened-beside-list", { fullPage: false });
});

test("Needs reply lists the latest message first, as every view does: a new message takes its conversation to the top", async ({ browser }) => {
  const { slug, owner, api, list } = await twoConversations(browser);
  // The live stream opens only once Sam has written again, after the page rendered: opening, it refreshes the list.
  let open!: () => void;
  const opened = new Promise<void>((done) => (open = done));
  await owner.route(/\/api\/live\?/, async (route) => {
    await opened;
    await route.fallback();
  });
  await owner.goto(`/app/${slug}/inbox`);
  await expect(list.getByRole("link")).toHaveText([/e2e-asker/, /Sam Smith/]);
  // Sam, who wrote first, writes again: the list's live refresh puts Sam at the top.
  await api("/conversations/1/messages", { body: "Any news on the export?", author: { id: "user-42" } });
  open();
  await expect(list.getByRole("link")).toHaveText([/Sam Smith/, /e2e-asker/]);
});

test("a view lists a hundred conversations, and a hundred more with each Load more: they stay listed as one of them opens", async ({ browser }, testInfo) => {
  // A hundred and two conversations made through the API first.
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  // The first one, waiting longest, is the one past the first hundred; who asked it writes again last, at the top.
  await api("/conversations", { email: "e2e-first@example.com", subject: "The oldest question", body: "Still there?" });
  for (let batch = 0; batch < 10; batch++) {
    await Promise.all(Array.from({ length: 10 }, (_, i) => api("/conversations", { email: `e2e-asker-${batch * 10 + i}@example.com`, body: "A question" })));
  }
  await api("/conversations", { email: "e2e-first@example.com", subject: "The newest question", body: "And another thing" });
  await owner.setViewportSize({ width: 1440, height: 720 });
  await owner.goto(`/app/${slug}/inbox`);
  const list = owner.getByRole("region", { name: "Conversations" });
  const rows = list.locator("a[data-row-link]");
  const more = list.getByRole("link", { name: "Load more" });
  await expect(owner.getByRole("navigation", { name: "Inbox", exact: true }).getByRole("link", { name: "Needs reply 102" })).toBeVisible();
  await expect(rows).toHaveCount(100);
  await expect(list).not.toContainText("The oldest question");
  await more.scrollIntoViewIfNeeded();
  await checkpoint(owner, "inbox-load-more", { fullPage: false });

  // The rest: the first of them has focus, the button gone with the last of them.
  await more.click();
  await expect(rows).toHaveCount(102);
  await expect(more).toHaveCount(0);
  await expect(rows.nth(100)).toBeFocused();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox\\?page=2$`));
  await checkpoint(owner, "inbox-loaded-more", { fullPage: false });

  // Opened, from its row or from who asked it, the one loaded last is still in the list, beside it.
  await rows.first().click();
  await expect(owner.getByRole("heading", { level: 1, name: "The newest question" })).toBeVisible();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/102\\?page=2$`));
  await openPersonDetails(owner);
  await owner.getByRole("region", { name: "Other conversations", exact: true }).getByRole("link", { name: "The oldest question" }).click();
  await expect(owner.getByRole("heading", { level: 1, name: "The oldest question" })).toBeVisible();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1\\?page=2$`));
  await expect(rows).toHaveCount(102);
  await expect(rows.last()).toHaveAttribute("aria-current", "page");

  // Another view starts at its first hundred again; Load more there keeps the open conversation's earlier messages. Gone
  // on to the reply box while they load, focus stays there.
  await owner.goto(`/app/${slug}/inbox/1?messages=2`);
  await expect(rows).toHaveCount(100);
  const reply = owner.getByRole("textbox", { name: "Reply" });
  const release = await holdNavigations(owner, /[?&]page=2/);
  await more.click();
  await reply.focus();
  await expect(rows).toHaveCount(100);
  await release();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1\\?page=2&messages=2$`));
  await expect(rows).toHaveCount(102);
  await expect(reply).toBeFocused();
  await expect(rows.last()).toHaveAttribute("aria-current", "page");

  // Back to the list from a conversation, it's as long as it was (the way back shows where the list isn't beside it).
  const size = owner.viewportSize()!;
  await owner.setViewportSize({ width: 390, height: size.height });
  await owner.locator('[data-inbox-conversation] [data-slot="pane-header"]').getByRole("link", { name: "Inbox" }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox\\?page=2$`));
  await owner.setViewportSize(size);
  await expect(rows).toHaveCount(102);

  // The last one leaving its view opens none there, the list still as long.
  await api("/conversations/1", { spam: true }, "PATCH");
  await owner.goto(`/app/${slug}/inbox/1?view=spam&page=2`);
  await owner.getByRole("button", { name: "More actions" }).click();
  await owner.getByRole("menuitem", { name: "Not spam", exact: true }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox\\?view=spam&page=2$`));

  // A search's results load more the same way, the search kept; with no more than a page of them, there's no button.
  await owner.goto(`/app/${slug}/inbox?q=question`);
  await expect(owner.getByRole("heading", { name: "Results 102" })).toBeVisible();
  await expect(rows).toHaveCount(100);
  await more.click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox\\?q=question&page=2$`));
  await expect(rows).toHaveCount(102);
  await expect(more).toHaveCount(0);
  await owner.goto(`/app/${slug}/inbox?q=oldest`);
  await expect(rows).toHaveCount(1);
  await expect(more).toHaveCount(0);
});

test("a long conversation opens at its latest fifty messages; Show earlier messages loads the ones before, where they were read stays in view", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/conversations", { email: "e2e-long@example.com", body: "Message 1" });
  await api("/conversations/1/messages", { body: "Message 2" });
  // The third, a reply with a tall image (from a view it isn't in: sending doesn't move on from it).
  await owner.setViewportSize({ width: 1280, height: 720 });
  await owner.goto(`/app/${slug}/inbox/1?view=spam`);
  const messages = owner.getByRole("list", { name: "Messages" }).locator(":scope > li");
  await owner.locator('input[type="file"]').setInputFiles({ name: "tall.png", mimeType: "image/png", buffer: png(100, 600) });
  await expect(owner.getByRole("list", { name: "Files to send" })).toContainText("tall.png");
  await owner.getByRole("textbox", { name: "Reply" }).fill("Message 3");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(messages).toHaveCount(3);
  await addTeamMessages(slug, "Message", 4, 52);
  await owner.goto(`/app/${slug}/inbox/1`);
  const earlier = owner.getByRole("link", { name: "Show earlier messages" });
  await expect(messages).toHaveCount(50);
  await expect(messages.first()).toContainText("Message 6");
  await expect(messages.last()).toContainText("Message 55");
  await expect(messages.last()).toBeInViewport();

  // Scrolled up to it, the first message shown where it is on the screen. As in Safari, which keeps no place as what's
  // above grows (Chrome's scroll anchoring does); the earlier ones' image still loading as they come.
  await owner.addStyleTag({ content: "* { overflow-anchor: none }" });
  let imagesIn!: () => void;
  const images = new Promise<void>((done) => (imagesIn = done));
  await owner.route("**/*", async (route) => {
    if (route.request().resourceType() === "image") {
      await images;
    }
    await route.fallback();
  });
  await earlier.scrollIntoViewIfNeeded();
  const y = (await messages.first().boundingBox())!.y;
  await checkpoint(owner, "conversation-show-earlier", { fullPage: false });
  await earlier.click();
  await expect(messages).toHaveCount(55);
  await expect(messages.first()).toContainText("Message 1");
  await expect(earlier).toHaveCount(0);
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1\\?messages=2$`));
  // Where they were: the earlier ones came in above it, and it hasn't moved (neither to the top of them, nor to the end).
  await expect(messages.nth(5)).toContainText("Message 6");
  expect(Math.abs((await messages.nth(5).boundingBox())!.y - y)).toBeLessThanOrEqual(1);
  await expect(messages.first()).not.toBeInViewport();
  // The one loaded just above it has focus (not the first, out of view), the button gone with the last of them.
  await expect(messages.nth(4)).toContainText("Message 5");
  await expect(messages.nth(4)).toBeFocused();
  await checkpoint(owner, "conversation-earlier-messages", { fullPage: false });
  // The image loading in a message above it (with no size till then) doesn't move it either.
  imagesIn();
  await expect(messages.nth(2).getByRole("img", { name: "tall.png" })).toHaveJSProperty("complete", true);
  expect((await messages.nth(2).boundingBox())!.height).toBeGreaterThanOrEqual(150);
  expect(Math.abs((await messages.nth(5).boundingBox())!.y - y)).toBeLessThanOrEqual(1);
  await owner.unroute("**/*");
  // Once it's in, the place isn't held any more: scrolled some other way (a screen reader's, say) and an image loading
  // again above (as a refresh signs its link anew), nothing scrolls back.
  const pane = owner.locator("#conversation");
  await pane.evaluate((pane) => pane.scrollBy({ top: -100, behavior: "instant" }));
  const scrolled = await pane.evaluate((pane) => pane.scrollTop);
  await messages.nth(1).evaluate((message, src) => message.append(Object.assign(document.createElement("img"), { src })), `data:image/png;base64,${png(100, 600).toString("base64")}`);
  await expect(messages.nth(1).locator("img")).toHaveJSProperty("complete", true);
  expect(await pane.evaluate((pane) => pane.scrollTop)).toBe(scrolled);
  // Nor once they've pressed a key (or a wheel, a touch, a click) while it came in, before any scroll of theirs is seen.
  await owner.goto(`/app/${slug}/inbox/1`);
  await expect(messages).toHaveCount(50);
  await owner.addStyleTag({ content: "* { overflow-anchor: none }" });
  let imagesAgain!: () => void;
  const again = new Promise<void>((done) => (imagesAgain = done));
  await owner.route("**/*", async (route) => {
    if (route.request().resourceType() === "image") {
      await again;
    }
    await route.fallback();
  });
  await earlier.click();
  await expect(messages).toHaveCount(55);
  await expect(messages.nth(4)).toBeFocused();
  await owner.keyboard.press("Shift");
  const pressed = await pane.evaluate((pane) => pane.scrollTop);
  imagesAgain();
  await expect(messages.nth(2).getByRole("img", { name: "tall.png" })).toHaveJSProperty("complete", true);
  expect(await pane.evaluate((pane) => pane.scrollTop)).toBe(pressed);
  await owner.unroute("**/*");

  // A new message still takes it to the end.
  await api("/conversations/1/messages", { body: "Message 56" });
  await expect(messages.last()).toContainText("Message 56");
  await expect(messages.last()).toBeInViewport();

  // Notes filling the latest fifty: the team still wrote last, so it can still be marked as waiting on the user.
  await api("/conversations/1", { status: "open" }, "PATCH");
  await addTeamMessages(slug, "Note", 1, 50, true);
  await owner.goto(`/app/${slug}/inbox/1`);
  await expect(messages.last()).toContainText("Note 50");
  await expect(messages.first()).toContainText("Note 1");
  await owner.getByRole("button", { name: "More actions" }).click();
  await expect(owner.getByRole("menuitem", { name: "Mark as waiting on user" })).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(owner.getByRole("menuitem", { name: "Mark as waiting on user" })).toBeHidden();
  // Gone on to the reply box while the earlier ones load, focus stays there; scrolled meanwhile, they stay where that left them.
  const reply = owner.getByRole("textbox", { name: "Reply" });
  const release = await holdNavigations(owner, /[?&]messages=2/);
  await earlier.click();
  await reply.focus();
  await owner.locator("#conversation").evaluate((pane) => pane.scrollBy({ top: 150, behavior: "instant" }));
  await expect(messages).toHaveCount(50);
  const scrolledTo = (await messages.first().boundingBox())!.y;
  await release();
  await expect(messages).toHaveCount(100);
  await expect(reply).toBeFocused();
  await expect(messages.nth(50)).toContainText("Note 1");
  expect(Math.abs((await messages.nth(50).boundingBox())!.y - scrolledTo)).toBeLessThanOrEqual(1);
});

test("answered with Send, a conversation stays open though it's left Needs reply; only closing it then opens the next one down", async ({ browser }) => {
  const { slug, owner, api, list, reply } = await twoConversations(browser);
  await api("/conversations", { email: "e2e-third@example.com", body: "A third question" });
  const row = (number: number) => list.getByRole("link", { name: new RegExp(`\\(#${number}\\)$`) });
  const send = async (text: string) => {
    await reply.fill(text);
    await owner.getByRole("button", { name: "Send", exact: true }).focus();
    await owner.keyboard.press("Enter");
    await expect(row(2)).toHaveCount(0);
    await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/2$`));
    // The keyboard's focus stays on Send (nothing else opens to take it), not back at the top of the page.
    await expect(owner.getByRole("button", { name: "Send", exact: true })).toBeFocused();
  };
  // Needs reply, the latest first: #3, #2, #1.
  await owner.goto(`/app/${slug}/inbox/2`);
  await expect(row(3)).toBeVisible();
  await send("Looking into it.");
  // Marked as open again, it's back in the list: it stays.
  await owner.getByRole("button", { name: "More actions" }).click();
  await owner.getByRole("menuitem", { name: "Mark as open" }).click();
  await expect(row(2)).toBeVisible();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/2$`));
  // Answered again, then taken: still being worked on, it stays.
  await send("Found it.");
  await owner.getByRole("button", { name: "Unassigned, assign conversation", exact: true }).click();
  await owner.getByRole("menuitem", { name: "Assign to me" }).click();
  await expect(owner.getByRole("button", { name: "Assigned to Olive Owner" })).toBeVisible();
  await api("/conversations", { email: "e2e-fourth@example.com", body: "A fourth question" });
  await expect(row(4)).toBeVisible();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/2$`));
  // Closed, it's done with: the next one down from where it stood opens.
  await owner.getByRole("button", { name: "Close", exact: true }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1$`));
  await expect(row(1)).toBeFocused();
  // The last one in the list, answered and closed at once: with none below it, the first opens.
  await reply.fill("All sorted.");
  await sendAndClose(owner);
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/4$`));
  await expect(row(4)).toBeFocused();
});

test("after a Send that kept it open, Snooze and Report spam are done with it too: the next one down opens", async ({ browser }) => {
  const { slug, owner, api, list, reply } = await twoConversations(browser);
  await api("/conversations", { email: "e2e-third@example.com", body: "A third question" });
  await api("/conversations", { email: "e2e-fourth@example.com", body: "A fourth question" });
  const row = (number: number) => list.getByRole("link", { name: new RegExp(`\\(#${number}\\)$`) });
  const send = async (number: number, text: string) => {
    await reply.fill(text);
    await owner.getByRole("button", { name: "Send", exact: true }).click();
    await expect(row(number)).toHaveCount(0);
    await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/${number}$`));
  };
  // Needs reply, the latest first: #4, #3, #2, #1.
  await owner.goto(`/app/${slug}/inbox/3`);
  await expect(row(4)).toBeVisible();
  await send(3, "Looking into it.");
  // Snoozed till later, it's done with for now: the next one down opens.
  await owner.getByRole("button", { name: "Not snoozed", exact: true }).click();
  await owner.getByRole("menuitem", { name: "In 3 hours" }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/2$`));
  await expect(row(2)).toBeFocused();
  // Answered, then marked as spam: the same.
  await send(2, "Is this about the export?");
  await owner.getByRole("button", { name: "More actions" }).click();
  await owner.getByRole("menuitem", { name: "Report spam", exact: true }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1$`));
  await expect(row(1)).toBeFocused();
});

test("J goes on down the list after a reply, though the one answered moves to its top", async ({ browser }) => {
  const { slug, owner, api, list, reply } = await twoConversations(browser);
  await api("/conversations", { email: "e2e-third@example.com", body: "A third question" });
  // All three Olive's: answered, they stay in Mine (waiting on the user), at its top.
  for (const number of [1, 2, 3]) {
    await api(`/conversations/${number}`, { assignee: owner.email }, "PATCH");
  }
  await owner.goto(`/app/${slug}/inbox?view=mine`);
  const rows = list.getByRole("link");
  await expect(rows).toHaveText([/e2e-third/, /e2e-asker/, /Sam Smith/]);
  const answer = async (text: string) => {
    await reply.fill(text);
    await owner.getByRole("button", { name: "Send", exact: true }).click();
    await expect(reply).toHaveValue("");
    await expect(meta(owner)).toContainText("Waiting on user");
  };
  await rows.first().click();
  await expect(owner).toHaveURL(/\/inbox\/3\?view=mine$/);
  await answer("Thanks, on it.");
  await owner.keyboard.press("j");
  await expect(owner).toHaveURL(/\/inbox\/2\?view=mine$/);
  await answer("Yes, there is.");
  // Answered, #2 is at the top now, above #3: J opens #1, the next one down as the list was.
  await expect(rows).toHaveText([/e2e-asker/, /e2e-third/, /Sam Smith/]);
  await owner.keyboard.press("j");
  await expect(owner).toHaveURL(/\/inbox\/1\?view=mine$/);
});

test("a reply kept while another conversation was open keeps its files", async ({ browser }) => {
  const { owner, sam, other, reply, messages } = await twoConversations(browser);
  await reply.fill("Here's the invoice, attached.");
  await owner.locator('input[type="file"]').setInputFiles({ name: "invoice.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 the invoice") });
  const files = owner.getByRole("list", { name: "Files to send" });
  await expect(files).toContainText(/invoice\.pdf\s*1 KB/);
  await other.click();
  await expect(owner).toHaveURL(/\/inbox\/2$/);
  await sam.click();
  await expect(owner).toHaveURL(/\/inbox\/1$/);
  await expect(reply).toHaveValue("Here's the invoice, attached.");
  await expect(files).toContainText(/invoice\.pdf\s*1 KB/);
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  // Answered, it's waiting on Sam, and stays open: the file went with the reply.
  await expect(messages.last().getByRole("link", { name: "invoice.pdf" })).toBeVisible();
  await expect(owner).toHaveURL(/\/inbox\/1$/);
  await expect(files).toHaveCount(0);
});

test("a kept draft's file attached too long ago to send isn't kept: the reply box says so", async ({ browser }) => {
  const { owner, sam, other, reply } = await twoConversations(browser);
  // The page's clock, to move it on a day.
  await owner.clock.install();
  await owner.reload();
  await reply.fill("Here's the invoice, attached.");
  await owner.locator('input[type="file"]').setInputFiles({ name: "invoice.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 the invoice") });
  const files = owner.getByRole("list", { name: "Files to send" });
  await expect(files).toContainText(/invoice\.pdf\s*1 KB/);
  await other.click();
  await expect(owner).toHaveURL(/\/inbox\/2$/);
  // Most of a day later (an unsent file is deleted a day after its upload): the text is kept, the file isn't.
  await owner.clock.fastForward("23:30:00");
  await sam.click();
  await expect(owner).toHaveURL(/\/inbox\/1$/);
  await expect(reply).toHaveValue("Here's the invoice, attached.");
  await expect(files).toHaveCount(0);
  await expect(owner.getByText("invoice.pdf attached too long ago to send: attach it again.")).toBeVisible();
});

test("a kept draft's file that hadn't finished uploading isn't kept: the reply box says so", async ({ browser }) => {
  const { owner, sam, other, reply } = await twoConversations(browser);
  // The file's upload to the media storage is held till the test lets it go.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await owner.route("**/*", async (route) => {
    if (route.request().method() === "PUT") {
      await held;
    }
    await route.fallback();
  });
  await reply.fill("Here's the invoice, attached.");
  await owner.locator('input[type="file"]').setInputFiles({ name: "invoice.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 the invoice") });
  const files = owner.getByRole("list", { name: "Files to send" });
  await expect(files).toContainText(/invoice\.pdf\s*Uploading…/);
  await other.click();
  await expect(owner).toHaveURL(/\/inbox\/2$/);
  release();
  await owner.unroute("**/*");
  await sam.click();
  await expect(owner).toHaveURL(/\/inbox\/1$/);
  await expect(reply).toHaveValue("Here's the invoice, attached.");
  await expect(files).toHaveCount(0);
  await expect(owner.getByText("invoice.pdf didn't finish uploading: attach it again.")).toBeVisible();
});

test("only a conversation the list opens gets its row focused: not after a click on the row already open; one opened from who they are stays in the view", async ({ browser }) => {
  const { owner, api, list, sam } = await twoConversations(browser);
  await api("/conversations", { user: { id: "user-42" }, subject: "And invoices?", body: "Where are my invoices?" });
  // And one Olive has taken: it needs a reply, but isn't in Unassigned.
  await api("/conversations", { user: { id: "user-42" }, subject: "And refunds?", body: "Can I get a refund?" });
  await api("/conversations/4", { assignee: owner.email }, "PATCH");
  // In a view of its own: Unassigned.
  await owner.goto(owner.url().replace(/\/inbox\/1$/, "/inbox/1?view=unassigned"));
  // The open row again: nothing opens.
  await sam.click();
  await expect(owner).toHaveURL(/\/inbox\/1\?view=unassigned$/);
  // Sam's other conversation, opened from who they are, not from the list: beside the same view.
  await openPersonDetails(owner);
  await owner.getByRole("region", { name: "Other conversations", exact: true }).getByRole("link", { name: /And invoices\?/ }).click();
  await expect(owner).toHaveURL(/\/inbox\/3\?view=unassigned$/);
  await expect(owner.getByRole("navigation", { name: "Inbox", exact: true }).getByRole("link", { name: "Unassigned 3" })).toHaveAttribute("aria-current", "true");
  await expect(list.getByRole("link", { name: /And invoices\?/ })).toHaveAttribute("aria-current", "page");
  await expect(list.getByRole("link", { name: /And invoices\?/ })).not.toBeFocused();
  // One that isn't in Unassigned opens in the first view, where it has its row.
  await openPersonDetails(owner);
  await owner.getByRole("region", { name: "Other conversations", exact: true }).getByRole("link", { name: /And refunds\?/ }).click();
  await expect(owner).toHaveURL(/\/inbox\/4$/);
  await expect(list.getByRole("link", { name: /And refunds\?/ })).toHaveAttribute("aria-current", "page");
});

test("a reply started before the user wrote again doesn't close it: what the team saw is held from the first file attached", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/conversations", { user: { id: "user-42", name: "Sam Smith", email: "e2e-sam@example.com" }, body: "Can I export my reports?" });
  // In Mine, where it stays open or waiting on Sam (out of Needs reply, the page would move on).
  await api("/conversations/1", { assignee: owner.email }, "PATCH");
  await owner.goto(`/app/${slug}/inbox/1?view=mine`);
  const messages = owner.getByRole("list", { name: "Messages" }).locator(":scope > li");
  await expect(messages).toHaveCount(1);

  // The reply starts with a file; Sam writes again meanwhile, and the page shows it as it comes.
  await owner.locator('input[type="file"]').setInputFiles({ name: "steps.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 the steps") });
  await expect(owner.getByRole("list", { name: "Files to send" })).toContainText(/steps\.pdf\s*1 KB/);
  await api("/conversations/1/messages", { body: "Also, can it be a PDF?", author: { id: "user-42" } });
  await expect(messages).toHaveCount(2);
  await owner.getByRole("textbox", { name: "Reply" }).fill("Reports, then Export: these are the steps.");
  await sendAndClose(owner);
  await expect(owner.getByText("Sent, and kept open: they wrote again since")).toBeVisible();
  await expect(meta(owner)).toContainText("Needs reply");
  await checkpoint(owner, "inbox-kept-open");
  // The reply answered the follow-up too: the team spoke last, so they set it waiting on Sam themselves.
  await owner.getByRole("button", { name: "More actions" }).click();
  await owner.getByRole("menuitem", { name: "Mark as waiting on user" }).click();
  await expect(owner.getByText("Marked as waiting on user")).toBeVisible();
  await expect(meta(owner)).toContainText("Waiting on user");
  // Picked from More actions, which closes: the keyboard's focus is back on its button.
  await expect(owner.getByRole("button", { name: "More actions" })).toBeFocused();

  // A file that couldn't upload, left in the list, isn't a reply started: Sam writing again is seen, and the next reply closes.
  await owner.route("**/*", (route) => (isSave(route.request()) ? route.abort() : route.fallback()));
  await owner.locator('input[type="file"]').setInputFiles({ name: "broken.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") });
  await expect(owner.getByRole("list", { name: "Files to send" })).toContainText(/broken\.pdf\s*Couldn't upload it/);
  await owner.unroute("**/*");
  await api("/conversations/1/messages", { body: "Thanks, and the PDF?", author: { id: "user-42" } });
  await expect(messages).toHaveCount(4);
  await owner.getByRole("textbox", { name: "Reply" }).fill("Yes: pick PDF in the export menu.");
  await sendAndClose(owner);
  // Closed, it leaves Mine, the only one there: back to Mine's list.
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox\\?view=mine$`));
  await expectMoreView(owner, "Closed 1");
});

test("the reply box stays at the bottom of the screen, and a long conversation opens at its newest message", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/conversations", { email: "e2e-short@example.com", body: "Just one line" });
  await api("/conversations", { email: "e2e-long@example.com", body: "Message 1" });
  for (let i = 2; i <= 20; i++) {
    await api("/conversations/2/messages", { body: `Message ${i}\n\nwith a few lines\nto make it tall` });
  }
  // Someone the team's app knows a lot about: the panel beside the conversation is taller than the screen.
  const properties = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`property${i}`, `value ${i}`]));
  await api("/users", { users: [{ id: "user-7", properties }] });
  await api("/conversations", { user: { id: "user-7", name: "Pat Props", email: "e2e-pat@example.com" }, body: "A short question" });
  await owner.setViewportSize({ width: 1440, height: 720 });
  const reply = owner.getByRole("textbox", { name: "Reply" });
  const send = owner.getByRole("button", { name: "Send", exact: true });

  // One message: the reply box is at the bottom of the screen all the same, not under the message.
  await owner.goto(`/app/${slug}/inbox/1`);
  await expect(reply).toBeVisible();
  expect((await send.boundingBox())!.y).toBeGreaterThan(720 - 110);

  // Many: it opens at the newest, with the reply box under it.
  await owner.goto(`/app/${slug}/inbox/2`);
  const messages = owner.getByRole("list", { name: "Messages" }).locator(":scope > li");
  await expect(messages.last()).toBeInViewport();
  await expect(messages.first()).not.toBeInViewport();
  await expect(reply).toBeInViewport();
  // What's beside it stays in view too: who it's with.
  await expect(owner.getByRole("complementary", { name: "About them" })).toBeInViewport();
  await checkpoint(owner, "conversation-newest", { fullPage: false });
  // Scrolled back to the first message, the reply box is where it was.
  const y = (await send.boundingBox())!.y;
  await messages.first().scrollIntoViewIfNeeded();
  await expect(messages.first()).toBeInViewport();
  await expect(reply).toBeInViewport();
  expect(Math.abs((await send.boundingBox())!.y - y)).toBeLessThanOrEqual(1);
  await checkpoint(owner, "conversation-scrolled-up", { fullPage: false });

  // A tall image in the newest reply loads after the page has scrolled to it: the page follows it.
  await owner.locator('input[type="file"]').setInputFiles({ name: "tall.png", mimeType: "image/png", buffer: png(100, 600) });
  await expect(owner.getByRole("list", { name: "Files to send" })).toContainText("tall.png");
  await reply.fill("Here's where it is.");
  await send.click();
  await expect(messages).toHaveCount(21);
  // As in Safari, which keeps no place in the page (or the pane) as things above it grow (Chrome's scroll anchoring does).
  await owner.addInitScript(() =>
    document.addEventListener("DOMContentLoaded", () => document.head.append(Object.assign(document.createElement("style"), { textContent: "* { overflow-anchor: none }" }))),
  );
  // And without the browser putting the reloaded page back where it was before (Chrome does, once its images
  // are in): when that lands against the page's own scroll varies run to run, which made this step flaky.
  await owner.addInitScript(() => {
    history.scrollRestoration = "manual";
  });
  await owner.route("**/*", async (route) => {
    if (route.request().resourceType() === "image") {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    await route.fallback();
  });
  // Not waiting for the page's load event, which waits for its images.
  await owner.reload({ waitUntil: "domcontentloaded" });
  await expect(owner.getByRole("img", { name: "tall.png" })).toHaveJSProperty("complete", true);
  // Above the reply box, not under it.
  await expect(async () => {
    const newest = (await messages.last().boundingBox())!;
    expect(newest.y + newest.height).toBeLessThanOrEqual((await owner.getByRole("tab", { name: "Reply" }).boundingBox())!.y);
  }).toPass({ timeout: 5_000 });
  await owner.unroute("**/*");

  // The tall panel scrolls on its own: the conversation opens at its message, not past it.
  await owner.goto(`/app/${slug}/inbox/3`);
  await openPersonDetails(owner);
  await expect(owner.getByRole("complementary", { name: "About them" })).toContainText("Property49");
  await expect(messages.first()).toBeInViewport();
  await expect(reply).toBeInViewport();
});

test("a letter typed in a reply redraws the reply box, not the page, whatever was opened before it", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/conversations", { email: "e2e-asker@example.com", subject: "Export to CSV", body: "Can I export my data?" });
  // How many elements' style the browser works out for a letter: the least of five letters, as a live update may land in one.
  const restyled = async () => {
    const box = owner.getByRole("textbox", { name: "Reply", exact: true });
    await box.fill("Hello ");
    const perLetter: number[] = [];
    for (const letter of "there") {
      await browser.startTracing(owner, { categories: ["devtools.timeline"] });
      await box.press(letter);
      await owner.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const { traceEvents } = JSON.parse((await browser.stopTracing()).toString()) as { traceEvents: { name: string; args?: { elementCount?: number } }[] };
      perLetter.push(Math.max(0, ...traceEvents.filter(({ name }) => name === "UpdateLayoutTree").map(({ args }) => args?.elementCount ?? 0)));
    }
    // A letter the trace says nothing of doesn't count; with none left it's Infinity, and fails.
    return Math.min(...perLetter.filter((elements) => elements > 0));
  };
  // From the list by its link, a menu opened and a reply sent first: what the browser learned of each lasts until a reload.
  await owner.goto(`/app/${slug}/inbox`);
  await owner.getByRole("main").getByRole("link", { name: /Export to CSV/ }).click();
  await owner.getByRole("textbox", { name: "Reply", exact: true }).fill("Yes, from Settings.");
  await owner.getByRole("button", { name: "More ways to send" }).click();
  await expect(owner.getByRole("menu")).toBeVisible();
  await owner.keyboard.press("Escape");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(owner.getByRole("list", { name: "Messages" }).getByText("Yes, from Settings.")).toBeVisible();
  // The page has hundreds.
  expect(await restyled()).toBeLessThan(50);
});

test("with an address for the project, an email to it lands in the inbox without the part it quotes", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  await owner.goto(`/app/${slug}/settings/support`);
  // A row a setting, a line each. Chat's switch isn't here: it's the widget's Messages (ST14).
  const row = (label: string) => owner.locator('[data-slot="setting-row"]').filter({ hasText: label });
  await expect(owner.getByRole("switch", { name: /Messages/ })).toHaveCount(0);
  // The support address is on Inbox › Email, its own page in the menu.
  await expect(owner.getByText("Your project gets one of its own, for good.")).toHaveCount(0);
  await owner.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Email", exact: true }).click();
  await owner.waitForURL(`**/app/${slug}/settings/email`);
  await expect(owner.getByRole("heading", { name: "Email", level: 1 })).toBeVisible();
  await expect(owner.getByText("Where people email your team, and the address your replies come from.")).toBeVisible();
  await expect(row("Support address")).toContainText("Your project gets one of its own, for good.");
  await owner.getByRole("button", { name: "Get a support address" }).click();
  const address = `support@${slug}.${SUPPORT_EMAIL_DOMAIN}`;
  await expect(row("Support address").getByText(address)).toBeVisible();
  // Until an email comes the row says what the address is for, not that none came. Its own address is one row too.
  await expect(row("Support address")).toContainText("Forward your own address here.");
  await expect(owner.getByText("No email received yet")).toHaveCount(0);
  await expect(owner.getByRole("button", { name: "Copy support address" })).toBeVisible();
  // Its heading alone: no line under it.
  await expect(row("Domains").locator("p")).toHaveCount(0);
  await expect(row("Domains").getByRole("button", { name: "Add domain" })).toBeVisible();
  const desktop = owner.viewportSize()!;
  await owner.setViewportSize({ width: 1440, height: 900 });
  // On a wide screen the address is beside its label.
  const labelBox = async () => (await row("Support address").getByText("Support address", { exact: true }).boundingBox())!;
  const addressBox = async () => (await row("Support address").getByText(address).boundingBox())!;
  expect((await addressBox()).x).toBeGreaterThan((await labelBox()).x + (await labelBox()).width);
  await checkpoint(owner, "support-email-settings");
  // On a phone it goes under its label (nothing wider than the screen: the long slug's journey below).
  await owner.setViewportSize({ width: 390, height: 844 });
  expect((await addressBox()).y).toBeGreaterThanOrEqual((await labelBox()).y + (await labelBox()).height);
  await checkpoint(owner, "support-email-settings-phone");
  await owner.setViewportSize(desktop);
  await row("Support address").getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText("your provider may ask you to confirm it, and that email lands in the Inbox too.", { exact: false })).toBeVisible();
  await owner.keyboard.press("Escape");

  // A customer writes to the team's own support address, which forwards it here.
  await receive(address, rawEmail("Kim Lee <e2e-kim@example.com>", "Invoice missing", "I can't find my October invoice.\r\n\r\nOn Mon, someone wrote:\r\n> earlier"));
  // Kim's address, verified by the email, is a user's the team's app synced: the row says their company. Its link is
  // named for who (the name their email came from), what and which, for screen readers.
  await (await apiFor(owner, slug))("/users", { users: [{ id: "kim-1", name: "Kim Lee", email: "e2e-kim@example.com", properties: { company: "Hooli" } }] });
  await owner.goto(`/app/${slug}/inbox`);
  const kimLink = owner.getByRole("link", { name: "Kim Lee, Hooli: Invoice missing (#1)" });
  await expect(kimLink).toHaveText("Kim Lee Hooli");
  await checkpoint(owner, "inbox-row-email-name");
  await kimLink.click();
  await expect(meta(owner)).toContainText("Kim Lee");
  await openPersonDetails(owner);
  await expect(owner.getByRole("complementary", { name: "About them" })).toContainText("e2e-kim@example.com");
  const messages = owner.getByRole("list", { name: "Messages" }).getByRole("listitem");
  await expect(messages).toHaveText([/I can't find my October invoice\.\s*Show the whole email/]);
  await owner.getByText("Show the whole email").click();
  await expect(messages.first()).toContainText("> earlier");

  // Another email with a screenshot and a PDF: the image shows, the PDF downloads under its name.
  await receive(address, emailWithAttachments("Kim Lee <e2e-kim@example.com>", "Screenshot of the billing page"));
  await owner.goto(`/app/${slug}/inbox`);
  // A row opens by its link (who it's with), found by its subject.
  await owner.getByRole("main").getByRole("listitem").filter({ hasText: "Screenshot of the billing page" }).getByRole("link").click();
  await expect(owner.getByRole("img", { name: "screenshot.png" })).toBeVisible();
  const pdf = owner.getByRole("list", { name: "Attachments" }).getByRole("link", { name: "Invoice Oct.pdf" });
  await expect(pdf).toBeVisible();
  expect(new URL((await pdf.getAttribute("href"))!).searchParams.get("response-content-disposition")).toBe("attachment; filename*=UTF-8''Invoice%20Oct.pdf");
  const download = await owner.request.get((await pdf.getAttribute("href"))!);
  expect(await download.text()).toBe("%PDF-1.4 the invoice");
  await checkpoint(owner, "email-attachments");

  // Once one came, the row says when.
  await owner.goto(`/app/${slug}/settings/email`);
  await expect(owner.locator('[data-slot="setting-row"]').filter({ hasText: "Support address" }).getByText(/^Last email received .+\.$/)).toBeVisible();
  await expect(owner.getByText("Forward your own address here.")).toHaveCount(0);
});

test("a long project slug's support address wraps beside its label, which stays on one line", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  // 40 characters, cut to the longest mail name (31): its address is wider than the room beside the label on a tablet
  // with the sidebar open.
  const slug = `e2e-${randomUUID().slice(0, 8)}-a-rather-long-project-slugs`;
  expect(slug).toHaveLength(40);
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/email`);
  await owner.getByRole("button", { name: "Get a support address" }).click();
  const address = `support@${slug.slice(0, 31)}.${SUPPORT_EMAIL_DOMAIN}`;
  const row = owner.locator('[data-slot="setting-row"]').filter({ hasText: "Support address" });
  await expect(row.getByText(address)).toBeVisible();
  const label = row.getByText("Support address", { exact: true });
  for (const width of [1440, 1024, 768, 390]) {
    await owner.setViewportSize({ width, height: 900 });
    await expect(async () => {
      // The label is one line (its line height is 24px), whatever the address does; the address is all there to copy.
      expect((await label.boundingBox())!.height).toBeLessThan(30);
      await expect(row.getByText(address)).toBeVisible();
      expect(await owner.locator('[data-slot="pane-body"]').last().evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
      expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }).toPass({ timeout: 5_000 });
    await checkpoint(owner, `support-address-long-slug-${width}`);
  }
  await expect(row.getByRole("button", { name: "Copy support address" })).toBeVisible();
});

/** A raw email as a mail provider delivers it. */
/** A small PNG (160×90, a gradient), so the screenshot shows a real image. */
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAKAAAABaCAIAAACwpMoFAAAJvUlEQVR42u3RWRKCgGEA0BysKiIgggoqoCguyHWa7m3SvU3SJl2SNlvbc3Ci/jnvDA4z7wbvB3/wh+PHDHMsEGCJECtEiJFgjRQbZMixxQ57FChxwBEnVKjR4IwLWlxxQ4c7HnjihR5vDPjBFPztwT8cP2aYY4EAS4RYIUKMBGuk2CBDji122KNAiQOOOKFCjQZnXNDiihs63PHAEy/0eGPAFPz1wX80fswwxwIBlgixQoQYCdZIsUGGHFvssEeBEgcccUKFGg3OuKDFFTd0uOOBJ17o8caAKfjrg/94/JhhjgUCLBFihQgxEqyRYoMMObbYYY8CJQ444oQKNRqccUGLK27ocMcDT7zQ440BU/DXB//J+DHDHAsEWCLEChFiJFgjxQYZcmyxwx4FShxwxAkVajQ444IWV9zQ4Y4HnnihxxsDpuCvD/7T8WOGORYIsESIFSLESLBGig0y5Nhihz0KlDjgiBMq1GhwxgUtrrihwx0PPPFCjzcGTMFfH/xn48cMcywQYIkQK0SIkWCNFBtkyLHFDnsUKHHAESdUqNHgjAtaXHFDhzseeOKFHm8MmIK/PvjPx48Z5lggwBIhVogQI8EaKTbIkGOLHfYoUOKAI06oUKPBGRe0uOKGDnc88MQLPd4YMAV/ffBfjB8zzLFAgCVCrBAhRoI1UmyQIccWO+xRoMQBR5xQoUaDMy5occUNHe544IkXerwxYAr++uC/HD9mmGOBAEuEWCFCjARrpNggQ44tdtijQIkDjjihQo0GZ1zQ4oobOtzxwBMv9HhjwBT89cF/NX7MMMcCAZYIsUKEGAnWSLFBhhxb7LBHgRIHHHFChRoNzrigxRU3dLjjgSde6PHGgCn464N/NH7MMMcCAZYIsUKEGAnWSLFBhhxb7LBHgRIHHHFChRoNzrigxRU3dLjjgSde6PHGgCn464N/PH7MMMcCAZYIsUKEGAnWSLFBhhxb7LBHgRIHHHFChRoNzrigxRU3dLjjgSde6PHGgCn464P/evyYYY4FAiwRYoUIMRKskWKDDDm22GGPAiUOOOKECjUanHFBiytu6HDHA0+80OONAVPw1wf/zfgxwxwLBFgixAoRYiRYI8UGGXJsscMeBUoccMQJFWo0OOOCFlfc0OGOB554occbA6bgrw/+2/FjhjkWCLBEiBUixEiwRooNMuTYYoc9CpQ44IgTKtRocMYFLa64ocMdDzzxQo83BkzBXx/8d+PHDHMsEGCJECtEiJFgjRQbZMixxQ57FChxwBEnVKjR4IwLWlxxQ4c7HnjihR5vDJiCvz7478ePGeZYIMASIVaIECPBGik2yJBjix32KFDigCNOqFCjwRkXtLjihg53PPDECz3eGDAFf33wP4wfM8yxQIAlQqwQIUaCNVJskCHHFjvsUaDEAUecUKFGgzMuaHHFDR3ueOCJF3q8MWAK/vrgfxw/ZphjgQBLhFghQowEa6TYIEOOLXbYo0CJA444oUKNBmdc0OKKGzrc8cATL/R4Y8AU/PXB/zR+zDDHAgGWCLFChBgJ1kixQYYcW+ywR4ESBxxxQoUaDc64oMUVN3S444EnXujxxoAp+OuD/3n8mGGOBQIsEWKFCDESrJFigww5tthhjwIlDjjihAo1GpxxQYsrbuhwxwNPvNDjjQFT8NcH/2T8mGGOBQIsEWKFCDESrJFigww5tthhjwIlDjjihAo1GpxxQYsrbuhwxwNPvNDjjQFT8NcH/3T8mGGOBQIsEWKFCDESrJFigww5tthhjwIlDjjihAo1GpxxQYsrbuhwxwNPvNDjjQFT8NcH/2z8mGGOBQIsEWKFCDESrJFigww5tthhjwIlDjjihAo1GpxxQYsrbuhwxwNPvNDjjQFT8NcH/8v4McMcCwRYIsQKEWIkWCPFBhlybLHDHgVKHHDECRVqNDjjghZX3NDhjgeeeKHHGwOm4K8P/tfxY4Y5FgiwRIgVIsRIsEaKDTLk2GKHPQqUOOCIEyrUaHDGBS2uuKHDHQ888UKPNwZMwV8f/PPxY4Y5FgiwRIgVIsRIsEaKDTLk2GKHPQqUOOCIEyrUaHDGBS2uuKHDHQ888UKPNwZMwV8f/IvxY4Y5FgiwRIgVIsRIsEaKDTLk2GKHPQqUOOCIEyrUaHDGBS2uuKHDHQ888UKPNwZMwV8f/G/jxwxzLBBgiRArRIiRYI0UG2TIscUOexQoccARJ1So0eCMC1pccUOHOx544oUebwyYgr8++N/HjxnmWCDAEiFWiBAjwRopNsiQY4sd9ihQ4oAjTqhQo8EZF7S44oYOdzzwxAs93hgwBX998H+MHzPMsUCAJUKsECFGgjVSbJAhxxY77FGgxAFHnFChRoMzLmhxxQ0d7njgiRd6vDFgCv764P8cP2aYY4EAS4RYIUKMBGuk2CBDji122KNAiQOOOKFCjQZnXNDiihs63PHAEy/0eGPAFPz1wb8cP2aYY4EAS4RYIUKMBGuk2CBDji122KNAiQOOOKFCjQZnXNDiihs63PHAEy/0eGPAFPz1wb8aP2aYY4EAS4RYIUKMBGuk2CBDji122KNAiQOOOKFCjQZnXNDiihs63PHAEy/0eGPAFPz1wf81fswwxwIBlgixQoQYCdZIsUGGHFvssEeBEgcccUKFGg3OuKDFFTd0uOOBJ17o8caAKfjrg/97/JhhjgUCLBFihQgxEqyRYoMMObbYYY8CJQ444oQKNRqccUGLK27ocMcDT7zQ440BU/DXB/96/JhhjgUCLBFihQgxEqyRYoMMObbYYY8CJQ444oQKNRqccUGLK27ocMcDT7zQ440BU/DXB/9m/JhhjgUCLBFihQgxEqyRYoMMObbYYY8CJQ444oQKNRqccUGLK27ocMcDT7zQ440BU/DXB/92/JhhjgUCLBFihQgxEqyRYoMMObbYYY8CJQ444oQKNRqccUGLK27ocMcDT7zQ440BU/DXB/9u/JhhjgUCLBFihQgxEqyRYoMMObbYYY8CJQ444oQKNRqccUGLK27ocMcDT7zQ440BU/DXB/9+/JhhjgUCLBFihQgxEqyRYoMMObbYYY8CJQ444oQKNRqccUGLK27ocMcDT7zQ440BU/DXB//P+DHDHAsEWCLEChFiJFgjxQYZcmyxwx4FShxwxAkVajQ444IWV9zQ4Y4HnnihxxsDpuCvD/7f8WOGORYIsESIFSLESLBGig0y5Nhihz0KlDjgiBMq1GhwxgUtrrihwx0PPPFCjzcGTMFfH/x/48cMcywQYIkQK0SIkWCNFBtkyLHFDnsUKHHAESdUqNHgjAtaXHFDhzseeOKFHm8MmIK/PPj/AV4JOq5KOkoPAAAAAElFTkSuQmCC";

/** An email with a screenshot and a PDF attached. */
function emailWithAttachments(from: string, subject: string) {
  return [
    `From: ${from}`,
    `Subject: ${subject}`,
    `Message-ID: <${randomUUID()}@mail.example.com>`,
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="mixed"',
    "",
    "--mixed",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Here's what I see, and the invoice I do have.",
    "--mixed",
    'Content-Type: image/png; name="screenshot.png"',
    'Content-Disposition: attachment; filename="screenshot.png"',
    "Content-Transfer-Encoding: base64",
    "",
    PIXEL,
    "--mixed",
    'Content-Type: application/pdf; name="Invoice Oct.pdf"',
    'Content-Disposition: attachment; filename="Invoice Oct.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from("%PDF-1.4 the invoice").toString("base64"),
    "--mixed--",
    "",
  ].join("\r\n");
}

test("on a server selling plans, a new project's email is capped in its first week and by its plan's month: a reply past either says when it's emailed", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, CLOUD_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/email`);
  await owner.getByRole("button", { name: "Get a support address" }).click();
  await expect(owner.getByRole("button", { name: "Copy support address" })).toBeVisible();

  // In its first week, a project sends up to 200 emails a day: past that, a reply waits for tomorrow.
  await receive(`support@${slug}.${SUPPORT_EMAIL_DOMAIN}`, rawEmail("Kim Lee <e2e-kim@example.com>", "Invoice missing", "Where's my October invoice?"));
  await setTodaysEmails(slug, { claimed: 200 });
  await owner.goto(`/app/${slug}/inbox/1`);
  // Said over the reply box before Send.
  const waits = owner.locator(".inbox-email-waits");
  await expect(waits).toHaveText("Today's emails are used (a project's first week sends up to 200 a day): replies are emailed tomorrow.");
  await owner.getByRole("textbox", { name: "Reply" }).fill("It's under Billing.");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  // Said as it's sent.
  await expect(owner.getByRole("region", { name: /Notifications/ })).toContainText("Emailed tomorrow: in its first week, a project sends up to 200 emails a day");
  // Answered, it leaves Needs reply for Waiting on user, and stays open.
  await expectMoreView(owner, /^Waiting on user 1/);
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1$`));
  await owner.goto(`/app/${slug}/inbox/1?view=waiting`);
  // Under the reply, in short (the whole reason as its title), on a line of its own where the author's doesn't fit.
  // Shown short; the full reason is its tooltip and what screen readers hear.
  await expect(owner.getByTitle("Emailed tomorrow: in its first week, a project sends up to 200 emails a day").locator("[aria-hidden]")).toHaveText("Emailed tomorrow");
  await expect(owner.getByTitle("Emailed tomorrow: in its first week, a project sends up to 200 emails a day").locator(".sr-only")).toHaveText("Emailed tomorrow: in its first week, a project sends up to 200 emails a day");
  await checkpoint(owner, "reply-waits-for-daily-cap");
  // Its plan's emails for the month used up too (Free: 1,000): it waits for next month, which the notice says over tomorrow.
  await setThisMonthsEmails(slug, 1000);
  await owner.reload();
  // Shown short; the full reason is its tooltip and what screen readers hear.
  await expect(owner.getByTitle("Emailed next month: your plan's emails for this month are used (Settings → Billing)").locator("[aria-hidden]")).toHaveText("Emailed next month");
  await expect(owner.getByTitle("Emailed next month: your plan's emails for this month are used (Settings → Billing)").locator(".sr-only")).toHaveText("Emailed next month: your plan's emails for this month are used (Settings → Billing)");
  await expect(owner.getByText("Emailed tomorrow")).toHaveCount(0);
  // Before the next Send, the reply box says so, and where to see the plan.
  await expect(waits).toHaveText("This month's emails are used: replies are emailed next month. Billing");
  await expect(waits.getByRole("link", { name: "Billing" })).toHaveAttribute("href", `/app/${slug}/settings/billing`);
  await expect(owner.getByRole("textbox", { name: "Reply" })).toHaveAccessibleDescription(/^This month's emails are used: replies are emailed next month\./);
  // A note isn't emailed: nothing to say on Note.
  await owner.getByRole("tab", { name: "Internal note" }).click();
  await expect(waits).toHaveCount(0);
  await owner.getByRole("tab", { name: "Reply" }).click();
  await checkpoint(owner, "reply-waits-for-monthly-limit");
  // On a phone, the icon and when stay whole: the status goes beside them or under them, never squeezing them.
  const viewport = owner.viewportSize()!;
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(waits).toBeVisible();
  const byLine = owner.locator(".inbox-message-by").filter({ hasText: "Olive Owner" });
  // The icon and when (the name is the avatar's to tell, for screen readers only).
  const author = await byLine.locator(":scope > span").first().boundingBox();
  expect(author!.height).toBeLessThan(20);
  await checkpoint(owner, "reply-waits-for-monthly-limit-phone");
  // Narrower still, each is still one line (18px), the status whole and clear of them.
  await owner.setViewportSize({ width: 320, height: 700 });
  const narrow = (await byLine.locator(":scope > span").first().boundingBox())!;
  const held = (await byLine.getByText("Emailed next month", { exact: true }).boundingBox())!;
  expect(narrow.height).toBeLessThan(20);
  expect(held.height).toBeLessThan(20);
  expect(held.x >= narrow.x + narrow.width || held.y >= narrow.y + narrow.height).toBe(true);
  // The mail icon stays on the time's line, not alone above it.
  const icon = (await byLine.locator("svg").first().boundingBox())!;
  expect(Math.abs(icon.y + icon.height / 2 - (narrow.y + narrow.height / 2))).toBeLessThan(4);
  await owner.setViewportSize(viewport);
  const db = async (sql: string, values: string[]) => {
    const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
    await client.connect();
    try {
      await client.query(sql, values);
    } finally {
      await client.end();
    }
  };
  // A long status (a bounce's error) wraps inside the message's column on a phone, its start not cut off.
  await db(
    `UPDATE conversation_message m SET "emailStatus" = 'BOUNCED', "emailError" = $2 FROM conversation c, project p
     WHERE m."conversationId" = c.id AND c."projectId" = p.id AND p.slug = $1 AND m.author = 'TEAM' AND NOT m.note AND m."emailStatus" IS NULL`,
    [slug, "550 5.1.1 <e2e-kim@example.com>: Recipient address rejected: User unknown in virtual mailbox table"],
  );
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.reload();
  const bounced = owner.locator(".inbox-message-by").filter({ hasText: "The email bounced" }).first();
  const line = (await bounced.boundingBox())!;
  const text = (await bounced.getByText(/^The email bounced/).boundingBox())!;
  expect(text.x).toBeGreaterThanOrEqual(line.x - 1);
  expect(text.x + text.width).toBeLessThanOrEqual(line.x + line.width + 1);
  await owner.setViewportSize(viewport);
  // Held again, for what follows.
  await db(
    `UPDATE conversation_message m SET "emailStatus" = NULL, "emailError" = NULL FROM conversation c, project p
     WHERE m."conversationId" = c.id AND c."projectId" = p.id AND p.slug = $1 AND m."emailError" = $2`,
    [slug, "550 5.1.1 <e2e-kim@example.com>: Recipient address rejected: User unknown in virtual mailbox table"],
  );
  // A member gets the warning without the link: Settings is for owners and admins.
  const member = await signUp(browser, CLOUD_URL, "Mo Member");
  await db(
    `INSERT INTO team_member (id, "projectId", "userId", role) SELECT gen_random_uuid()::text, p.id, u.id, 'MEMBER' FROM project p, "user" u WHERE p.slug = $1 AND u.email = $2`,
    [slug, member.email],
  );
  await member.goto(`/app/${slug}/inbox/1`);
  await expect(member.locator(".inbox-email-waits")).toHaveText("This month's emails are used: replies are emailed next month.");
  await expect(member.locator(".inbox-email-waits").getByRole("link")).toHaveCount(0);
  // A sample conversation's replies are never emailed: nothing to wait for.
  const sample = (on: boolean) => db(`UPDATE conversation SET sample = ${on} WHERE number = 1 AND "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
  await sample(true);
  await owner.reload();
  await expect(owner.getByRole("textbox", { name: "Reply" })).toBeVisible();
  await expect(waits).toHaveCount(0);
});

test("on a server selling plans, a project's email is paused when too much bounces, till the operator resumes it", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, CLOUD_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/email`);
  await owner.getByRole("button", { name: "Get a support address" }).click();
  await expect(owner.getByRole("button", { name: "Copy support address" })).toBeVisible();
  // A reply that waits (past the first week's daily cap), for what the pause says of it.
  await receive(`support@${slug}.${SUPPORT_EMAIL_DOMAIN}`, rawEmail("Kim Lee <e2e-kim@example.com>", "Invoice missing", "Where's my October invoice?"));
  await setTodaysEmails(slug, { claimed: 200 });
  await owner.goto(`/app/${slug}/inbox/1`);
  const waits = owner.locator(".inbox-email-waits");
  await owner.getByRole("textbox", { name: "Reply" }).fill("It's under Billing.");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(owner.getByRole("list", { name: "Messages" })).toContainText("It's under Billing.");
  await expect(owner.getByRole("region", { name: /Notifications/ })).toContainText("Emailed tomorrow");

  // 2 of 100 bounced: paused, and the operator is told.
  const projectId = await setTodaysEmails(slug, { sent: 100, bounced: 1 });
  const told = countEmailsTo(APP_PORTAL_OWNER);
  await sesBounce(CLOUD_URL, projectId);
  await owner.reload();
  // Shown short; the full reason is its tooltip and what screen readers hear.
  await expect(owner.getByTitle("Not emailed while your project's email is paused (Settings → Inbox › Email)").locator("[aria-hidden]")).toHaveText("Not emailed yet");
  await expect(owner.getByTitle("Not emailed while your project's email is paused (Settings → Inbox › Email)").locator(".sr-only")).toHaveText("Not emailed while your project's email is paused (Settings → Inbox › Email)");
  await expect(waits).toHaveText("Your project's email is paused: replies are emailed once it's on again. Settings");
  // The composer makes no promise that replies are emailed while they wait.
  await expect(owner.getByText(/^Replies are emailed to/)).toHaveCount(0);
  await checkpoint(owner, "reply-waits-while-paused");
  // Its Settings link opens Inbox › Email, where the pause is.
  await waits.getByRole("link", { name: "Settings" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/email`);
  const paused = owner.getByText("Email sending is paused because of a high bounce rate. We need to review it before sending can be enabled again.");
  await expect(paused).toBeVisible();
  await checkpoint(owner, "support-email-paused");

  // The operator's email: its link shows why, and its button resumes it.
  const operator = await (await browser.newContext()).newPage();
  await operator.goto(linkIn(await latestEmailTo(APP_PORTAL_OWNER, { after: told, subject: /email is paused$/ }), `${CLOUD_URL}/app/admin/email/resume?`));
  await expect(operator.getByText("Resume Acme's email?")).toBeVisible();
  await checkpoint(operator, "operator-resume-email");
  await operator.getByRole("button", { name: "Resume" }).click();
  await expect(operator.getByText("Acme's email is on again")).toBeVisible();

  await owner.reload();
  await expect(owner.getByRole("button", { name: "Copy support address" })).toBeVisible();
  await expect(paused).toHaveCount(0);
});

/** Puts a record its DNS dialog shows into DNS (the fake). */
async function publishRecord(record: Locator) {
  const value = async (field: string) =>
    (await record.getByRole("definition").filter({ has: record.page().getByRole("button", { name: new RegExp(` ${field}$`) }) }).locator("code").innerText()).replace(/\s/g, "");
  await publishCname(await value("name"), await value("content"));
}

test("the team's own domain: add it, its two records in a dialog, put them in DNS, and check till it's verified", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const domain = `${slug}.example.com`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/email`);
  await owner.getByRole("button", { name: "Get a support address" }).click();
  const supportAddress = `support@${slug}.${SUPPORT_EMAIL_DOMAIN}`;
  await expect(owner.getByText(supportAddress).first()).toBeVisible();
  const row = (label: string) => owner.locator('[data-slot="setting-row"]').filter({ hasText: label });
  // No senders before a domain is verified.
  await expect(owner.getByText("Default sender")).toHaveCount(0);

  // Its email is at Google Workspace: the guide to forwarding it there.
  await publishMx(domain, ["aspmx.l.google.com", "alt1.aspmx.l.google.com"]);
  // "Add domain" asks for the domain alone; Cancel closes it.
  const add = row("Domains").getByRole("button", { name: "Add domain" });
  await add.click();
  const adding = owner.getByRole("dialog", { name: "Add domain" });
  const domainField = adding.getByRole("textbox", { name: "Domain" });
  await expect(domainField).toBeFocused();
  await checkpoint(owner, "own-domain-add");
  // A domain it refuses says why; opened again, the form starts empty, without it.
  await domainField.fill(SUPPORT_EMAIL_DOMAIN);
  await adding.getByRole("button", { name: "Add domain" }).click();
  await expect(adding.getByText("Use your own domain")).toBeVisible();
  // It kept focus while it was pending, so the keyboard's place isn't lost.
  await expect(adding.getByRole("button", { name: "Add domain" })).toBeFocused();
  await adding.getByRole("button", { name: "Cancel" }).click();
  await expect(adding).toHaveCount(0);
  await add.click();
  await expect(domainField).toHaveValue("");
  await expect(adding.getByText("Use your own domain")).toHaveCount(0);
  await domainField.fill(domain);
  const added = trpcRequest(owner, "support.setEmailDomain");
  await adding.getByRole("button", { name: "Add domain" }).click();
  // As the project's first: a stale form never adds a further domain beside one another admin added meanwhile.
  const asked = (await added).postData();
  expect(asked).toContain('"first":true');
  expect(asked).toContain(`"domain":"${domain}"`);
  await expect(adding).toHaveCount(0);
  const domainRow = row(domain);
  await expect(domainRow.getByText("Waiting for DNS")).toBeVisible();
  // Forwarding is a line under the support address: where its email is, and that provider's guide.
  await expect(row("Forwarding")).toContainText("Waiting for an email");
  await expect(row("Forwarding").getByRole("link", { name: "How to forward with Google Workspace" })).toHaveAttribute("href", "https://tuti.so/support/help/forward-from-google-workspace");

  // Its records are in a dialog: its DKIM record and its return path, each a CNAME into the server's own mail host.
  await domainRow.getByRole("button", { name: "View DNS records" }).click();
  const dialog = owner.getByRole("dialog", { name: `DNS records for ${domain}` });
  const records = dialog.getByRole("list", { name: `DNS records for ${domain}` }).getByRole("listitem");
  await expect(records).toHaveCount(2);
  await expect(records.nth(0)).toContainText(`tuti._domainkey.${domain}`);
  await expect(records.nth(1)).toContainText(`rp.${domain}`);
  for (const record of await records.all()) {
    await expect(record).toContainText(`.${SUPPORT_EMAIL_DOMAIN}`);
    await expect(record).toContainText("TTL: Auto");
    await expect(record).toContainText("Pending");
  }
  await expect(dialog).toContainText("Changes can take a while; we check again daily.");
  await checkpoint(owner, "own-domain-records");
  // On a phone the dialog fits the screen.
  const desktop = owner.viewportSize()!;
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await dialog.evaluate((box) => box.scrollWidth - box.clientWidth)).toBeLessThanOrEqual(0);
  await checkpoint(owner, "own-domain-records-phone");
  await owner.setViewportSize(desktop);
  // Not in DNS yet. The check names the domain the dialog shows, not whichever is first when it runs.
  const checked = trpcRequest(owner, "support.checkEmailDomain");
  await dialog.getByRole("button", { name: "Check DNS" }).click();
  expect((await checked).postData()).toContain(`"domain":"${domain}"`);
  await expect(owner.getByText(/Not found yet/)).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  // That check wrote a miss: the row says when the domain is removed unless its records go in (support.get's fixBy).
  const deadline = domainRow.getByText(/^Add its records before .+ UTC, or it's removed\.$/);
  await expect(deadline).toBeVisible();
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.locator('[data-slot="pane-body"]').last().evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(owner, "own-domain-deadline-phone");
  await owner.setViewportSize(desktop);

  // The team adds its DKIM record: Tuti finds it and gives SES the domain with the server's key, and SES finds the key
  // as soon as it has it. Without its return path it sends, and the dialog says which record is missing.
  await domainRow.getByRole("button", { name: "View DNS records" }).click();
  await publishRecord(records.nth(0));
  await verifySesDomain(domain);
  await dialog.getByRole("button", { name: "Check DNS" }).click();
  await expect(owner.getByText(`Your return path record, rp.${domain}, isn't found yet.`)).toBeVisible();
  await expect(dialog.getByText("Return path missing")).toBeVisible();
  await expect(records.nth(0)).toContainText("Verified");
  await expect(records.nth(1)).toContainText("Missing");
  // Where rp. holds the team's other records it can't go: the domain sends without it.
  await expect(dialog).toContainText(`Already using rp.${domain} for something else? Leave it: ${domain} still sends, signed, without it.`);
  await checkpoint(owner, "own-domain-return-path-missing");
  await publishRecord(records.nth(1));
  await dialog.getByRole("button", { name: "Check DNS" }).click();
  await expect(owner.getByText(`${domain} is verified`)).toBeVisible();
  // Verified: the dialog closes, and its row shows no records, only its state; the miss is cleared, and with it the deadline.
  await expect(dialog).toHaveCount(0);
  await expect(domainRow.getByText("Verified", { exact: true })).toBeVisible();
  await expect(domainRow.getByRole("button", { name: "View DNS records" })).toHaveCount(0);
  await expect(deadline).toHaveCount(0);
  // Focus goes to its ⋯ menu, its records' button gone.
  await expect(domainRow.getByRole("button", { name: `Actions for ${domain}` })).toBeFocused();
  // Added again: refused, so where replies come from doesn't change unseen.
  await add.click();
  await domainField.fill(domain);
  await adding.getByRole("button", { name: "Add domain" }).click();
  await expect(adding.getByText(`${domain} is already added`)).toBeVisible();
  await adding.getByRole("button", { name: "Cancel" }).click();
  await expect(adding).toHaveCount(0);
});

test("the team's own domain, verified: a sender set, a test email comes from it, its forwarded emails land in the Inbox, and it's removed", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const domain = `${slug}.example.com`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const desktop = owner.viewportSize()!;
  const row = (label: string) => owner.locator('[data-slot="setting-row"]').filter({ hasText: label });
  const add = row("Domains").getByRole("button", { name: "Add domain" });
  const domainRow = row(domain);
  // Its email is at Google Workspace, to forward from.
  await publishMx(domain, ["aspmx.l.google.com", "alt1.aspmx.l.google.com"]);
  await owner.goto(`/app/${slug}/settings/email`);
  await owner.getByRole("button", { name: "Get a support address" }).click();
  const supportAddress = `support@${slug}.${SUPPORT_EMAIL_DOMAIN}`;
  await expect(owner.getByText(supportAddress).first()).toBeVisible();
  await add.click();
  const adding = owner.getByRole("dialog", { name: "Add domain" });
  await adding.getByRole("textbox", { name: "Domain" }).fill(domain);
  await adding.getByRole("button", { name: "Add domain" }).click();
  await domainRow.getByRole("button", { name: "View DNS records" }).click();
  const dialog = owner.getByRole("dialog", { name: `DNS records for ${domain}` });
  const records = dialog.getByRole("list", { name: `DNS records for ${domain}` }).getByRole("listitem");
  await expect(records).toHaveCount(2);
  await publishRecord(records.nth(0));
  await publishRecord(records.nth(1));
  await verifySesDomain(domain);
  await dialog.getByRole("button", { name: "Check DNS" }).click();
  await expect(domainRow.getByText("Verified", { exact: true })).toBeVisible();
  await expect(dialog).toHaveCount(0);

  // Senders: none set, replies come from the domain's address and the rest from updates@ it, as each row says.
  await expect(row("Default sender")).toContainText(`Acme <updates@${domain}>`);
  await expect(row("Changelog")).toContainText(`Use default (updates@${domain})`);
  await expect(row("Conversations (replies)")).toContainText(`Use default (support@${domain})`);
  // Edit opens the row: its name, the address's part before the @, and the domain, from the verified ones.
  await row("Default sender").getByRole("button", { name: "Edit Default sender" }).click();
  const sender = row("Default sender");
  await expect(sender.getByRole("textbox", { name: "Sender name" })).toHaveValue("Acme");
  await expect(sender.getByRole("textbox", { name: "Sender email" })).toHaveValue("updates");
  await expect(sender.getByRole("combobox", { name: "Domain" })).toContainText(domain);
  await sender.getByRole("textbox", { name: "Sender name" }).fill("Acme Team");
  // A whole address pasted, or typed key by key: the part before the @ stays in the field, its domain in Domain.
  const senderEmail = sender.getByRole("textbox", { name: "Sender email" });
  await senderEmail.fill(`hello@${domain}`);
  await expect(senderEmail).toHaveValue("hello");
  await senderEmail.fill("");
  await senderEmail.pressSequentially(`hello@${domain}`);
  await expect(senderEmail).toHaveValue("hello");
  await expect(sender.getByRole("combobox", { name: "Domain" })).toContainText(domain);
  // One on a domain that isn't verified stays as typed, and Save refuses it rather than dropping its domain.
  await senderEmail.fill("hello@e2e-elsewhere.example");
  await expect(senderEmail).toHaveValue("hello@e2e-elsewhere.example");
  await sender.getByRole("button", { name: "Save" }).click();
  await expect(senderEmail).toBeVisible();
  expect(await senderEmail.evaluate((input: HTMLInputElement) => input.validity.patternMismatch)).toBe(true);
  // Characters mail doesn't allow before the @: the server's refusal in words, not its issues as JSON.
  await senderEmail.fill("news!");
  await sender.getByRole("button", { name: "Save" }).click();
  await expect(owner.getByText("Invalid email address")).toBeVisible();
  // Longer than mail allows before the @: refused in the field too, never sent.
  await senderEmail.fill("e".repeat(65));
  await sender.getByRole("button", { name: "Save" }).click();
  expect(await senderEmail.evaluate((input: HTMLInputElement) => input.validity.patternMismatch)).toBe(true);
  await senderEmail.fill("hello");
  await expect(sender).toContainText(`From: Acme Team <hello@${domain}>`);
  // Escape in the open Domain list closes only the list: the row stays open, its edits kept.
  await sender.getByRole("combobox", { name: "Domain" }).click();
  await expect(owner.getByRole("option", { name: domain })).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(owner.getByRole("option", { name: domain })).toHaveCount(0);
  await expect(sender.getByRole("textbox", { name: "Sender name" })).toHaveValue("Acme Team");
  await checkpoint(owner, "own-domain-sender-edit");
  const setSender = trpcRequest(owner, "support.setEmailSender");
  await sender.getByRole("button", { name: "Save" }).click();
  const set = (await setSender).postData();
  expect(set).toContain('"kind":"default"');
  expect(set).toContain(`"address":"hello@${domain}"`);
  expect(set).toContain('"name":"Acme Team"');
  await expect(owner.getByText(`Default sender: Acme Team <hello@${domain}>`)).toBeVisible();
  await expect(row("Default sender").getByRole("button", { name: "Edit Default sender" })).toBeFocused();
  // A kind's own: Use default hides its fields; Cancel leaves it as it was.
  await row("Changelog").getByRole("button", { name: "Edit Changelog" }).click();
  await expect(row("Changelog").getByRole("radio", { name: "Use default" })).toBeChecked();
  await expect(row("Changelog").getByRole("textbox", { name: "Sender name" })).toHaveCount(0);
  await row("Changelog").getByRole("button", { name: "Cancel" }).click();
  // Escape in a field cancels too: the edit dropped, focus back on Edit.
  await row("Default sender").getByRole("button", { name: "Edit Default sender" }).click();
  await row("Default sender").getByRole("textbox", { name: "Sender name" }).fill("Acme Typo");
  await row("Default sender").getByRole("textbox", { name: "Sender name" }).press("Escape");
  await expect(row("Default sender").getByRole("button", { name: "Edit Default sender" })).toBeFocused();
  await expect(row("Default sender")).toContainText(`Acme Team <hello@${domain}>`);
  // Every kind left to the default now says it comes from that one; reloaded, it's kept.
  await owner.reload();
  await expect(row("Default sender")).toContainText(`Acme Team <hello@${domain}>`);
  await expect(row("Conversations (replies)")).toContainText(`Use default (hello@${domain})`);
  await checkpoint(owner, "own-domain-verified");
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(owner, "own-domain-verified-phone");
  await owner.setViewportSize(desktop);

  // Replies now come from it, so it's the domain's address to forward.
  await expect(row("Forwarding")).toContainText(`Forward hello@${domain} here.`);

  // A test of the domain, from its ⋯ menu: it comes from the domain's own address.
  const sent = trpcRequest(owner, "support.testEmailDomain");
  await domainRow.getByRole("button", { name: `Actions for ${domain}` }).click();
  await owner.getByRole("menuitem", { name: "Send a test email" }).click();
  await sent;
  await expect(owner.getByText("Test email sent to you")).toBeVisible();
  const test = await latestEmailTo(owner.email, { subject: /A test from/ });
  expect(test.from).toBe(`"Acme" <hello@${domain}>`);

  // Forwarded by Google: still to the team's address, and it lands in the Inbox.
  await receive(
    supportAddress,
    [`From: Kim Lee <e2e-kim@example.com>`, `To: hello@${domain}`, `X-Forwarded-For: hello@${domain} ${supportAddress}`, "Subject: Forwarded?", `Message-ID: <${randomUUID()}@mail.example.com>`, "", "Hello"].join("\r\n"),
  );
  await owner.reload();
  await expect(row("Forwarding").getByText("Forwarded", { exact: true })).toBeVisible();
  await expect(row("Forwarding")).toContainText(`Emails to hello@${domain} land in the Inbox.`);

  // The default sender cleared: replies come from the domain's address, which it became. Opened, the choice set has focus.
  await row("Default sender").getByRole("button", { name: "Edit Default sender" }).click();
  await expect(row("Default sender").getByRole("radio", { name: "Custom sender" })).toBeFocused();
  await row("Default sender").locator("label").filter({ hasText: "Use default" }).click();
  await expect(row("Default sender").getByRole("radio", { name: "Use default" })).toBeChecked();
  await row("Default sender").getByRole("button", { name: "Save" }).click();
  await expect(row("Conversations (replies)")).toContainText(`Use default (hello@${domain})`);
  // Unset, it shows who its emails come from, and isn't saved until a field changes.
  await row("Default sender").getByRole("button", { name: "Edit Default sender" }).click();
  await expect(row("Default sender").getByRole("radio")).toHaveCount(0);
  await expect(row("Default sender").getByRole("button", { name: "Save" })).toBeDisabled();
  await row("Default sender").getByRole("button", { name: "Cancel" }).click();
  // A kind's own sender with the project's name left as it is: no name of its own, so it follows a rename of the project.
  await row("Changelog").getByRole("button", { name: "Edit Changelog" }).click();
  await row("Changelog").locator("label").filter({ hasText: "Custom sender" }).click();
  await expect(row("Changelog").getByRole("textbox", { name: "Sender name" })).toHaveValue("Acme");
  await row("Changelog").getByRole("textbox", { name: "Sender email" }).fill("news");
  const ownName = trpcRequest(owner, "support.setEmailSender");
  await row("Changelog").getByRole("button", { name: "Save" }).click();
  expect((await ownName).postData()).toContain('"name":null');
  await expect(row("Changelog")).toContainText(`news@${domain}`);
  await row("Changelog").getByRole("button", { name: "Edit Changelog" }).click();
  await row("Changelog").locator("label").filter({ hasText: "Use default" }).click();
  const releaseSave = await holdActions(owner);
  await row("Changelog").getByRole("button", { name: "Save" }).click();
  // Gone on to the domain's menu button while it saves: saved, the row closes, and focus stays where they are (taken back
  // to Edit, it would close a menu just opening).
  const actions = domainRow.getByRole("button", { name: `Actions for ${domain}` });
  await actions.focus();
  await releaseSave();
  await expect(row("Changelog").getByRole("button", { name: "Edit Changelog" })).toBeVisible();
  // (Enter goes where the focus is: on Edit it would open the row again.)
  await owner.keyboard.press("Enter");
  await expect(row("Changelog")).toContainText("Use default");
  await owner.getByRole("menuitem", { name: "Remove domain" }).click();
  // The removal names the domain the dialog shows, so a stale tab's never removes one moved in since.
  const removed = trpcRequest(owner, "support.removeEmailDomain");
  await owner.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  expect((await removed).postData()).toContain(`"domain":"${domain}"`);
  await expect(owner.getByText(`${domain} removed`)).toBeVisible();
  await expect(add).toBeFocused();
  // Back to "Add domain" alone: no domain, no forwarding, no senders.
  await expect(domainRow).toHaveCount(0);
  await expect(row("Forwarding")).toHaveCount(0);
  await expect(owner.getByText("Default sender")).toHaveCount(0);
});

test("Insert article in a reply: ⌘K in the reply box, search, ↓ and Enter put a link to the article where the cursor is, and the visitor sees it in the widget", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await turnOnMessages(owner, slug);

  // Without published articles, the reply box has nothing to insert.
  const api = await apiFor(owner, slug);
  const visitor = await (await browser.newContext({ baseURL: portalUrl(slug) })).newPage();
  await visitor.goto("/widget");
  await visitor.getByRole("link", { name: "Messages" }).click();
  await visitor.getByRole("button", { name: "New message" }).click();
  await visitor.getByRole("textbox", { name: "Message" }).fill("How do I export my reports?");
  await visitor.getByRole("button", { name: "Send" }).click();
  await visitor.getByRole("textbox", { name: "Where should we reply?" }).fill(`e2e-kim-${slug}@example.com`);
  await visitor.getByRole("button", { name: "Send" }).click();
  const widgetMessages = visitor.getByRole("list", { name: "Messages" }).getByRole("listitem");
  await expect(widgetMessages).toHaveCount(1);
  await owner.goto(`/app/${slug}/inbox/1`);
  await expect(owner.getByRole("textbox", { name: "Reply" })).toBeVisible();
  await expect(owner.getByRole("button", { name: "Insert article" })).toHaveCount(0);

  // Listed and unlisted articles can be sent; a hidden one can't.
  for (const [title, listing] of [
    ["Exporting reports", "everywhere"],
    ["Export limits", "unlisted"],
    ["Export internals", "hidden"],
  ]) {
    const { slug: article } = await api("/articles", { title, body: "Reports → Export.", listing });
    await api(`/articles/${article}/publish`, {});
  }
  await owner.reload();
  const reply = owner.getByRole("textbox", { name: "Reply" });
  await reply.fill("Hi Kim! See  for the steps.");
  // The cursor after "See ": where the link goes.
  await reply.evaluate((box: HTMLTextAreaElement) => box.setSelectionRange("Hi Kim! See ".length, "Hi Kim! See ".length));
  await reply.press("ControlOrMeta+k");
  const dialog = owner.getByRole("dialog", { name: "Insert article" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox", { name: "Search articles" }).press("ControlOrMeta+k");
  await expect(dialog.getByRole("combobox", { name: "Search articles" })).toBeFocused();
  await dialog.getByRole("combobox", { name: "Search articles" }).fill("export");
  const status = dialog.getByRole("status");
  const options = dialog.getByRole("option");
  await expect(options).toHaveCount(2);
  // ⌘K in the reply box is this, not the app's search; nor is it in the picker (asked once the picker has answered,
  // so the app's search would have opened by now).
  await expect(owner.getByRole("dialog", { name: "Go to or do" })).toHaveCount(0);
  // How many it found is read out.
  await expect(status).toHaveText("2 articles");
  expect((await options.allInnerTexts()).sort()).toEqual(["Export limits", "Exporting reports"]);
  await checkpoint(owner, "inbox-insert-article");

  // ↓ chooses the second; Enter puts its link in, and the cursor is at its end, in the reply box.
  await owner.keyboard.press("ArrowDown");
  const chosen = dialog.getByRole("option", { selected: true });
  await expect(chosen).toHaveText(await options.nth(1).innerText());
  const title = await chosen.innerText();
  const articleSlug = title === "Export limits" ? "export-limits" : "exporting-reports";
  await owner.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  const link = `${title}: ${portalUrl(slug)}/help/${articleSlug}`;
  await expect(reply).toHaveValue(`Hi Kim! See ${link} for the steps.`);
  await expect(reply).toBeFocused();
  expect(await reply.evaluate((box: HTMLTextAreaElement) => [box.selectionStart, box.selectionEnd])).toEqual(Array(2).fill(`Hi Kim! See ${link}`.length));
  // Typed in as if by them: ⌘Z takes it out, and redo puts it back.
  await reply.press("ControlOrMeta+z");
  await expect(reply).toHaveValue("Hi Kim! See  for the steps.");
  await reply.press("ControlOrMeta+Shift+z");
  await expect(reply).toHaveValue(`Hi Kim! See ${link} for the steps.`);
  await owner.keyboard.type(",");
  await expect(reply).toHaveValue(`Hi Kim! See ${link}, for the steps.`);
  await checkpoint(owner, "inbox-article-inserted");

  // The button opens it too, its shortcut named as this platform has it (Ctrl K off a Mac).
  await owner.getByRole("button", { name: "Insert article" }).hover();
  await expect(owner.locator('[data-slot="tooltip-content"]')).toHaveText(process.platform === "darwin" ? "Insert article (⌘K)" : "Insert article (Ctrl K)");
  await owner.getByRole("button", { name: "Insert article" }).click();
  await expect(dialog).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(reply).toBeFocused();

  await owner.getByRole("button", { name: "Send", exact: true }).click();
  // Answered, it leaves Needs reply for Waiting on user, and stays open.
  await expectMoreView(owner, /^Waiting on user 1/);
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox/1$`));
  await owner.goto(`/app/${slug}/inbox/1?view=waiting`);
  const messages = owner.getByRole("list", { name: "Messages" }).locator(":scope > li");
  await expect(messages).toHaveCount(2);
  await expect(messages.last()).toContainText(link);

  // The visitor reads it in the widget, link and all.
  await expect(widgetMessages).toHaveCount(2, { timeout: 15_000 });
  await expect(widgetMessages.last()).toContainText(link);
  await checkpoint(visitor, "widget-reply-with-article");

});

test("Insert article: a search that doesn't reach the server, or that the server refuses, says so with Try again, not as no match", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const { slug: article } = await api("/articles", { title: "Exporting reports", body: "Reports → Export." });
  await api(`/articles/${article}/publish`, {});
  await api("/conversations", { email: "e2e-asker@example.com", body: "How do I export my reports?" });
  await owner.goto(`/app/${slug}/inbox/1`);
  await owner.getByRole("button", { name: "Insert article" }).click();
  const dialog = owner.getByRole("dialog", { name: "Insert article" });
  const search = dialog.getByRole("combobox", { name: "Search articles" });
  const status = dialog.getByRole("status");

  // Unreachable: said so, and Try again finds it once it's back.
  const searching = (route: { request: () => { url: () => string } }) => new URL(route.request().url()).pathname.split("/api/trpc/")[1]?.split(",").includes("conversations.articles") ?? false;
  await owner.route("**/*", (route) => (searching(route) ? route.abort() : route.fallback()));
  await search.fill("export");
  await expect(status).toHaveText("Couldn't search your articles. Try again");
  await checkpoint(owner, "inbox-insert-article-failed");
  await owner.unroute("**/*");
  await status.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.getByRole("option")).toHaveText(["Exporting reports"]);
  await expect(status).toHaveText("1 article");
  await expect(search).toBeFocused();

  // Refused (asked of a project they're not on, as for someone taken off the team): the server's words, with Try again.
  await owner.route("**/*", (route) =>
    searching(route) ? route.fallback({ url: route.request().url().replace(`%22${slug}%22`, `%22${slug}-elsewhere%22`) }) : route.fallback(),
  );
  const asking = trpcRequest(owner, "conversations.articles");
  await search.fill("exporting");
  await asking;
  await expect(status).toHaveText("No such project, or it isn't yours. Try again");
  await owner.unroute("**/*");
  await owner.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // A reply never clicked into (as a kept draft is, its cursor at the start) gets the link at its end.
  const reply = owner.getByRole("textbox", { name: "Reply" });
  const link = `Exporting reports: ${portalUrl(slug)}/help/${article}`;
  await reply.fill("Thanks!");
  await reply.evaluate((box: HTMLTextAreaElement) => {
    box.setSelectionRange(0, 0);
    box.blur();
  });
  await owner.getByRole("button", { name: "Insert article" }).click();
  await search.fill("export");
  await expect(dialog.getByRole("option")).toHaveText(["Exporting reports"]);
  await search.press("Enter");
  await expect(reply).toHaveValue(`Thanks! ${link}`);
  // Clicked into, the button puts it where the cursor is.
  await reply.evaluate((box: HTMLTextAreaElement) => box.setSelectionRange(0, 0));
  await owner.getByRole("button", { name: "Insert article" }).click();
  await search.fill("export");
  await expect(dialog.getByRole("option")).toHaveText(["Exporting reports"]);
  await search.press("Enter");
  await expect(reply).toHaveValue(`${link} Thanks! ${link}`);
});

test("on a server selling plans, a conversation closed before the plan's history starts leaves the Inbox, and its page says how to see it again", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, CLOUD_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/conversations", { email: "e2e-kim@example.com", body: "Where's my October invoice?" });
  await api("/conversations/1", { status: "closed" }, "PATCH");
  // Nothing done in it for 10 days: past Free's 7 days.
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  await db.query(`UPDATE conversation SET "lastMessageAt" = now() - interval '10 days', "activeAt" = now() - interval '10 days', "updatedAt" = now() - interval '10 days' WHERE number = 1 AND "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
  await db.end();

  await owner.goto(`/app/${slug}/inbox?view=closed`);
  await expectMoreView(owner, "Closed 0");
  await expect(owner.getByText("No closed conversations yet")).toBeVisible();
  // Said above the list, rather than an empty one alone.
  const notice = owner.getByRole("note").filter({ hasText: "Closed conversations with nothing done in them for more than 7 days are past your plan's history." });
  await expect(notice.getByRole("link", { name: "See plans" })).toHaveAttribute("href", `/app/${slug}/settings/billing`);
  await checkpoint(owner, "inbox-closed-past-plan-history");
  // A search that would find it says so too, rather than only that nothing matches; one that wouldn't doesn't.
  await owner.goto(`/app/${slug}/inbox?q=invoice`);
  await expect(owner.getByText("No conversations match your search")).toBeVisible();
  await expect(owner.getByRole("note").filter({ hasText: "Matching conversations with nothing done in them for more than 7 days are past your plan's history." })).toBeVisible();
  await checkpoint(owner, "inbox-search-past-plan-history");
  await owner.goto(`/app/${slug}/inbox?q=zebra`);
  await expect(owner.getByText("No conversations match your search")).toBeVisible();
  await expect(owner.getByRole("note").filter({ hasText: "past your plan's history" })).toHaveCount(0);

  await owner.goto(`/app/${slug}/inbox/1`);
  await expect(owner.getByText("Past your plan's history")).toBeVisible();
  await expect(owner.getByText("Nothing has happened in it for more than 7 days, longer than your plan keeps inbox history. Upgrade to see it again.")).toBeVisible();
  await expect(owner.getByRole("link", { name: "See plans" })).toHaveAttribute("href", `/app/${slug}/settings/billing`);
  for (const width of [1440, 1280]) {
    await owner.setViewportSize({ width, height: 900 });
    const header = (await owner.locator('[data-inbox-conversation] [data-slot="pane-header"]').boundingBox())!;
    const empty = (await owner.getByText("Past your plan's history", { exact: true }).locator("..").boundingBox())!;
    expect.soft(empty.y, `empty state starts below the header at ${width}px`).toBeGreaterThanOrEqual(header.y + header.height);
    // The whole conversation's width: no empty column where the details would be.
    const region = (await owner.locator("[data-inbox-conversation]").boundingBox())!;
    const pane = (await owner.locator('[data-inbox-conversation] [data-slot="pane"]').boundingBox())!;
    expect.soft(pane.width, `empty state uses the conversation width at ${width}px`).toBeGreaterThanOrEqual(region.width - 1);
  }
  // Beside the list, no way back to it; on a phone, "‹ Inbox".
  const back = owner.locator('[data-inbox-conversation] [data-slot="pane-header"]').getByRole("link", { name: "Inbox" });
  await expect(back).toBeHidden();
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(back).toBeVisible();
  await owner.setViewportSize({ width: 1280, height: 900 });
  await checkpoint(owner, "conversation-past-plan-history");
});

// On Tuti's cloud, whose team app shows its own chat launcher at the bottom right (ownPortal.widgetProject).
test("Tuti's chat launcher isn't in the Inbox, so the reply box's buttons are all clickable; on a phone a page's pinned Save stays clear of it", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, CLOUD_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/conversations", { email: "e2e-long@example.com", body: "Message 1" });
  for (let i = 2; i <= 12; i++) {
    await api("/conversations/1/messages", { body: `Message ${i}\n\nwith a few lines\nto make it tall` });
  }
  const launcher = owner.locator('body > button[aria-controls="tuti-widget"]');
  // The middle of each is what's there: nothing over it.
  const clickable = (locator: Locator) =>
    locator.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    });
  const expectClickable = async (buttons: Locator) => {
    for (const button of await buttons.all()) {
      expect(await clickable(button), `${await button.textContent()} is covered`).toBe(true);
    }
  };
  const expectClear = async (buttons: Locator) => {
    const pad = (await launcher.boundingBox())!;
    expect(await clickable(launcher)).toBe(true);
    for (const button of await buttons.all()) {
      const box = (await button.boundingBox())!;
      const apart = box.x + box.width <= pad.x || pad.x + pad.width <= box.x || box.y + box.height <= pad.y || pad.y + pad.height <= box.y;
      expect(apart, `${await button.textContent()} is under the launcher`).toBe(true);
    }
    await expectClickable(buttons);
  };

  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(`/app/${slug}/inbox/1`);
  const reply = owner.getByRole("textbox", { name: "Reply" });
  const buttons = owner.locator("form").filter({ has: reply }).getByRole("button");
  const send = owner.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeInViewport();
  // Not installed here (e2e/app-widget.spec.ts checks it goes on coming in from another page).
  await expect(launcher).toHaveCount(0);
  await checkpoint(owner, "inbox-phone-no-launcher", { fullPage: false });
  await expectClickable(buttons);
  // Scrolled up, the reply box is held at the bottom of the screen; at its end it ends with the page: no gap under it.
  await owner.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const y = (await send.boundingBox())!.y;
  await owner.getByRole("list", { name: "Messages" }).locator(":scope > li").first().scrollIntoViewIfNeeded();
  await expect(reply).toBeInViewport();
  // The same place, to the pixel (a page whose height has half a pixel ends half a pixel off).
  expect(Math.abs((await send.boundingBox())!.y - y)).toBeLessThanOrEqual(1);
  await expectClickable(buttons);

  // A page whose Save is pinned to the bottom of the screen on phones.
  await owner.goto(`/app/${slug}/changelog/new`);
  await expect(owner.locator("[data-pinned-actions]")).toBeVisible();
  await expect(launcher).toBeVisible();
  await checkpoint(owner, "changelog-phone-launcher", { fullPage: false });
  await expectClear(owner.locator("[data-pinned-actions]").getByRole("button"));
});

test("customer messages are bold until this teammate opens the conversation, then become unread again on another customer message", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/conversations", { user: { id: "sam", name: "Sam Smith", email: "e2e-sam@example.com" }, subject: "Exporting reports", body: "Can I export a spreadsheet?" });
  await owner.goto(`/app/${slug}/inbox?view=unassigned`);
  const row = owner.getByRole("region", { name: "Conversations", exact: true }).getByRole("listitem");
  const link = row.locator("[data-row-link]");
  const subject = row.locator(".inbox-row-subject");
  await expect(link).toHaveAccessibleName(/unread/i);
  await expect(link).toHaveCSS("font-weight", "650");
  await expect(subject).toHaveCSS("font-weight", "650");
  // Prefetching (including a hover) cannot mark a conversation as read.
  await link.hover();
  await expect(link).toHaveAccessibleName(/unread/i);
  await checkpoint(owner, "inbox-unread-customer-message");
  const read = trpcRequest(owner, "conversations.markRead");
  await link.click();
  await read;
  await expect(owner.getByRole("textbox", { name: "Reply", exact: true })).toBeVisible();
  await expect(link).not.toHaveAccessibleName(/unread/i);
  await expect(link).toHaveCSS("font-weight", "400");
  await expect(subject).toHaveCSS("font-weight", "400");
  await expect(row.getByText("Needs reply", { exact: true })).toBeVisible();
  await expect(owner.getByRole("navigation", { name: "Inbox", exact: true }).getByRole("link", { name: "Needs reply 1" })).toBeVisible();
  await checkpoint(owner, "inbox-read-still-needs-reply");
  await owner.goto(`/app/${slug}/inbox?view=unassigned`);
  await api("/conversations/1/messages", { body: "Any update?", author: { id: "sam" } });
  await expect(link).toHaveAccessibleName(/unread/i, { timeout: 15_000 });
  await expect(link).toHaveCSS("font-weight", "650");
  await expect(subject).toHaveCSS("font-weight", "650");
  await expect(row.locator(".inbox-row-preview")).toContainText("Any update?");
  await checkpoint(owner, "inbox-unread-again");
});

test("customer messages stay unread in a hidden or unfocused conversation until it is visible and focused", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/conversations", { user: { id: "sam", name: "Sam Smith", email: "e2e-sam@example.com" }, subject: "Exporting reports", body: "Can I export a spreadsheet?" });
  const list = await owner.context().newPage();
  await list.goto(`/app/${slug}/inbox`);
  const listed = list.locator('[data-row-link="1"]');
  await owner.bringToFront();
  await owner.goto(`/app/${slug}/inbox/1`);
  const opened = owner.locator('[data-row-link="1"]');
  await expect(owner.getByRole("textbox", { name: "Reply", exact: true })).toBeVisible();
  await expect(opened).not.toHaveAccessibleName(/unread/i);

  // Control visibility and focus independently, without relying on the headless browser's tab focus behavior.
  await owner.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await api("/conversations/1/messages", { body: "A question while the tab is hidden", author: { id: "sam" } });
  // LiveRefresh must actually render the new message while hidden before checking the durable state elsewhere.
  await expect(owner.getByRole("list", { name: "Messages", exact: true })).toContainText("A question while the tab is hidden", { timeout: 15_000 });
  await checkpoint(owner, "inbox-hidden-live-message");
  await list.reload();
  await expect(listed).toHaveAccessibleName(/unread/i);
  await expect(listed).toHaveCSS("font-weight", "650");

  await owner.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await list.reload();
  await expect(listed).toHaveAccessibleName(/unread/i);
  await owner.evaluate(() => {
    Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
    window.dispatchEvent(new Event("focus"));
  });
  await expect(opened).not.toHaveAccessibleName(/unread/i);
  await list.reload();
  await expect(listed).not.toHaveAccessibleName(/unread/i);

  // Returning via visibilitychange alone also acknowledges the current seen timestamp.
  await owner.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await api("/conversations/1/messages", { body: "Another question while hidden", author: { id: "sam" } });
  await expect(owner.getByRole("list", { name: "Messages", exact: true })).toContainText("Another question while hidden", { timeout: 15_000 });
  await list.reload();
  await expect(listed).toHaveAccessibleName(/unread/i);
  await owner.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(opened).not.toHaveAccessibleName(/unread/i);
  await list.reload();
  await expect(listed).not.toHaveAccessibleName(/unread/i);
  await expect(listed).toHaveCSS("font-weight", "400");
  await checkpoint(list, "inbox-visible-and-focused-read");
});
