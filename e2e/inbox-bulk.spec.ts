import { randomUUID } from "node:crypto";

import type { Route } from "@playwright/test";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { query as db } from "./db";
import { APP_URL, SUPPORT_EMAIL_DOMAIN } from "./env";
import { apiFor, callsTrpc, createProject, expectMoreView, holdActions, moreView, signUp } from "./helpers";
import { rawEmail, receive } from "./inbound";

// The width the design's mock was drawn at: the Inbox's four panes.
test.use({ viewport: { width: 1600, height: 1000 } });

test("Conversations picked in the Inbox's list are assigned, marked priority, closed, reopened, snoozed and marked spam together", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  // A teammate to assign to.
  const member = await signUp(browser, APP_URL, "Mo Member");
  await db(`INSERT INTO team_member (id, "projectId", "userId", role) SELECT gen_random_uuid()::text, p.id, u.id, 'MEMBER' FROM project p, "user" u WHERE p.slug = $1 AND u.email = $2`, [slug, member.email]);
  await member.close();
  for (const [id, name, subject] of [
    ["ana", "Ana Ruiz", "Refund for March"],
    ["ben", "Ben Cole", "Export is slow"],
    ["cy", "Cy Park", "Login loop"],
  ]) {
    await api("/conversations", { user: { id, name, email: `e2e-${id}@example.com` }, subject, body: `${subject}, please help.` });
  }
  await owner.goto(`/app/${slug}/inbox`);
  await expectMoreView(owner, "Needs reply 3");

  const list = owner.getByRole("region", { name: "Conversations" });
  const pick = (who: string) => list.getByRole("checkbox", { name: new RegExp(`^Select ${who} `) });
  const bar = owner.getByRole("toolbar", { name: "Selected conversations" });
  const selectAll = async () => {
    await pick("Ana").check();
    await bar.getByRole("checkbox", { name: "Select all" }).check();
    await expect(bar.getByText("3 selected")).toBeVisible();
  };

  // A row's avatar turns into its box on hover, and as the keyboard reaches it (Shift+Tab from its row's link).
  await expect(pick("Ana")).toHaveCSS("opacity", "0");
  await list.getByRole("listitem").filter({ hasText: "Refund for March" }).hover();
  await expect(pick("Ana")).toHaveCSS("opacity", "1");
  await checkpoint(owner, "hover-shows-checkbox", { fullPage: false });
  await owner.mouse.move(0, 0);
  await expect(pick("Ana")).toHaveCSS("opacity", "0");
  await list.getByRole("link", { name: /Ana Ruiz: / }).focus();
  await owner.keyboard.press("Shift+Tab");
  await expect(pick("Ana")).toBeFocused();
  await expect(pick("Ana")).toHaveCSS("opacity", "1");

  // Clear lets them all go.
  await pick("Ana").check();
  await bar.getByRole("button", { name: "Clear" }).click();
  await expect(bar).toHaveCount(0);
  await expect(pick("Ana")).not.toBeChecked();

  // Shift+click picks the rows between it and the box last ticked (the list: Cy, Ben, Ana). Opening a conversation keeps
  // them, and Shift+click there unticks the rows between. Another view, though it lists the same rows, starts with none.
  await pick("Cy").check();
  await pick("Ana").click({ modifiers: ["Shift"] });
  await expect(bar.getByText("3 selected")).toBeVisible();
  // Not the rows' text between the two clicks selected as well.
  expect(await owner.evaluate(() => getSelection()?.toString() ?? "")).toBe("");
  await list.getByRole("link", { name: /Ben Cole: / }).click();
  await expect(owner).toHaveURL(new RegExp(`/inbox/2$`));
  await expect(bar.getByText("3 selected")).toBeVisible();
  await expect(pick("Ana")).toBeChecked();
  await checkpoint(owner, "picks-kept-with-a-conversation-open", { fullPage: false });
  await pick("Ben").click({ modifiers: ["Shift"] });
  await expect(bar.getByText("1 selected")).toBeVisible();
  await expect(pick("Cy")).toBeChecked();
  await (await moreView(owner, "Unassigned 3")).click();
  await expect(owner).toHaveURL(/view=unassigned/);
  await expect(list.getByRole("link", { name: /Cy Park: / })).toBeVisible();
  await expect(bar).toHaveCount(0);
  await expect(pick("Cy")).not.toBeChecked();
  // Back in the view they were made in, still none: another view let them go, with Shift+click's other end (Ben's box),
  // so a Shift+click picks only its own row.
  await (await moreView(owner, "Needs reply 3")).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox$`));
  await expect(bar).toHaveCount(0);
  await expect(pick("Cy")).not.toBeChecked();
  await pick("Ana").click({ modifiers: ["Shift"] });
  await expect(bar.getByText("1 selected")).toBeVisible();
  await expect(pick("Ben")).not.toBeChecked();

  // A pick whose row leaves the list meanwhile (closed elsewhere) isn't picked again when it comes back.
  await pick("Ana").check();
  await pick("Ben").check();
  await api("/conversations/2", { status: "closed" }, "PATCH");
  await list.getByRole("link", { name: /Ana Ruiz: / }).click();
  await expect(owner).toHaveURL(new RegExp(`/inbox/1$`));
  await expect(list.getByRole("link", { name: /Ben Cole: / })).toHaveCount(0);
  await expect(bar.getByText("1 selected")).toBeVisible();
  await api("/conversations/2", { status: "open" }, "PATCH");
  await (await moreView(owner, /^Needs reply/)).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox$`));
  await expect(list.getByRole("link", { name: /Ben Cole: / })).toBeVisible();
  await expect(pick("Ben")).not.toBeChecked();
  await expect(bar.getByText("1 selected")).toBeVisible();

  // Leaving the Inbox lets them go.
  const sidebar = owner.locator('[data-slot="sidebar"][data-state]');
  await sidebar.getByRole("link", { name: "Feedback", exact: true }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/feedback`));
  await sidebar.getByRole("link", { name: /^Inbox/ }).click();
  await expect(list.getByRole("link", { name: /Ana Ruiz: / })).toBeVisible();
  await expect(bar).toHaveCount(0);
  await expect(pick("Ana")).not.toBeChecked();

  // Two picked: the bar covers the list's title, its actions in it.
  await pick("Ana").check();
  await pick("Ben").check();
  await expect(bar.getByText("2 selected")).toBeVisible();
  await expect(bar.getByRole("button")).toHaveText(["Clear", "Close", "Priority", "Assign", "Snooze", "Spam"]);
  await bar.getByRole("button", { name: "Assign" }).click();
  await expect(owner.getByRole("menuitem", { name: "Assign to me" })).toBeVisible();
  await checkpoint(owner, "assign-menu-light", { fullPage: false });
  await owner.emulateMedia({ colorScheme: "dark" });
  await checkpoint(owner, "assign-menu-dark", { fullPage: false });
  await owner.emulateMedia({ colorScheme: "light" });
  await owner.getByRole("menuitem", { name: "Assign to me" }).click();
  await expect(owner.getByText("2 conversations assigned to you")).toBeVisible();
  await expect(bar).toHaveCount(0);
  // The bar gone with the button that had the focus: the Inbox's options, in the header it covered, have it.
  await expect(owner.getByRole("button", { name: "Inbox options" })).toBeFocused();
  await expectMoreView(owner, "Mine 2");

  // To a teammate, then to nobody.
  await pick("Ana").check();
  await bar.getByRole("button", { name: "Assign" }).click();
  await owner.getByRole("menuitem", { name: "Mo Member" }).click();
  await expect(owner.getByText("1 conversation assigned to Mo Member")).toBeVisible();
  await expectMoreView(owner, "Mine 1");
  await pick("Ana").check();
  await bar.getByRole("button", { name: "Assign" }).click();
  await owner.getByRole("menuitem", { name: "Unassign" }).click();
  await expect(owner.getByText("1 conversation unassigned")).toBeVisible();
  await expectMoreView(owner, "Unassigned 2");

  // Priority, then Remove priority once all of them are.
  await pick("Ana").check();
  await pick("Ben").check();
  await bar.getByRole("button", { name: "Priority" }).click();
  await expect(owner.getByText("2 conversations marked priority")).toBeVisible();
  await expect(list.getByRole("link", { name: /Ana Ruiz: .*, priority/ })).toBeVisible();
  await expect(list.getByRole("link", { name: /Ben Cole: .*, priority/ })).toBeVisible();
  await pick("Ana").check();
  await pick("Ben").check();
  await bar.getByRole("button", { name: "Remove priority" }).click();
  await expect(owner.getByText("Priority removed from 2 conversations")).toBeVisible();
  await expect(list.getByRole("link", { name: /priority/ })).toHaveCount(0);

  // An action still running when a conversation opens: there its bar stays off till it's done, then nothing is picked.
  // (One picked: its toast's words aren't an earlier toast's still showing.)
  const release = await holdActions(owner);
  await pick("Ana").check();
  await bar.getByRole("button", { name: "Priority" }).click();
  await list.getByRole("link", { name: /Cy Park: / }).click();
  await expect(owner).toHaveURL(new RegExp(`/inbox/3$`));
  await expect(bar.getByText("1 selected")).toBeVisible();
  await expect(bar.getByRole("button", { name: "Priority" })).toBeDisabled();
  await release();
  await expect(owner.getByText("1 conversation marked priority")).toBeVisible();
  await expect(bar).toHaveCount(0);
  await (await moreView(owner, /^Needs reply/)).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox$`));

  // All of them closed; in Closed, Reopen instead, and no Snooze.
  await selectAll();
  await bar.getByRole("button", { name: "Close" }).click();
  await expect(owner.getByText("3 conversations closed")).toBeVisible();
  await expect(list.getByText("No replies waiting")).toBeVisible();
  await (await moreView(owner, "Closed 3")).click();
  await expect(owner).toHaveURL(/view=closed/);
  await selectAll();
  await expect(bar.getByRole("button")).toHaveText(["Clear", "Reopen", "Priority", "Assign", "Spam"]);
  await bar.getByRole("button", { name: "Reopen" }).click();
  await expect(owner.getByText("3 conversations reopened")).toBeVisible();

  // Another view starts with none picked, even one that lists the same conversation (Ben's is in both), and coming back
  // to the first does too.
  await (await moreView(owner, "Needs reply 3")).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox$`));
  await pick("Ben").check();
  await (await moreView(owner, /^Mine/)).click();
  await expect(owner).toHaveURL(/view=mine/);
  await expect(list.getByRole("link", { name: /Ben Cole: / })).toBeVisible();
  await expect(bar).toHaveCount(0);
  await expect(pick("Ben")).not.toBeChecked();

  // Snoozed till a time; marked spam, and in Spam, Not spam (no Snooze there).
  await (await moreView(owner, "Needs reply 3")).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/inbox$`));
  await expect(bar).toHaveCount(0);
  await expect(pick("Ben")).not.toBeChecked();
  await pick("Cy").check();
  await bar.getByRole("button", { name: "Snooze" }).click();
  await owner.getByRole("menuitem", { name: "In 3 hours" }).click();
  await expect(owner.getByText(/^1 conversation snoozed till /)).toBeVisible();
  await expectMoreView(owner, "Snoozed 1");
  await pick("Ben").check();
  await bar.getByRole("button", { name: "Spam" }).click();
  await expect(owner.getByText("1 conversation marked as spam")).toBeVisible();
  await (await moreView(owner, "Spam 1")).click();
  await expect(owner).toHaveURL(/view=spam/);
  await pick("Ben").check();
  await expect(bar.getByRole("button")).toHaveText(["Clear", "Close", "Priority", "Assign", "Not spam"]);
  await bar.getByRole("button", { name: "Not spam" }).click();
  await expect(owner.getByText("1 conversation moved back to the inbox")).toBeVisible();
  await expectMoreView(owner, "Needs reply 2");

  // The open one closed with the rest makes way for the next in the list (Ben's, above it), as its own Close does.
  await owner.goto(`/app/${slug}/inbox/1`);
  await pick("Ana").check();
  await bar.getByRole("button", { name: "Close" }).click();
  await expect(owner.getByText("1 conversation closed")).toBeVisible();
  await expect(owner).toHaveURL(new RegExp(`/inbox/2$`));

  // One that can't be done (its save refused) is said, and the rest still go.
  await api("/conversations", { user: { id: "dee", name: "Dee Vu", email: "e2e-dee@example.com" }, subject: "Old invoice", body: "Old invoice, please help." });
  await owner.goto(`/app/${slug}/inbox`);
  const refuseDee = (route: Route) =>
    callsTrpc(route.request(), "conversations.update") && /"number":4\b/.test(route.request().postData() ?? "")
      ? route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify([{ error: { json: { message: "Dee's can't change", code: -32009, data: { code: "CONFLICT", httpStatus: 409 } } } }]) })
      : route.fallback();
  await owner.route("**/api/trpc/**", refuseDee);
  await pick("Dee").check();
  await pick("Ben").check();
  await bar.getByRole("button", { name: "Priority" }).click();
  await expect(owner.getByText(/^1 of 2 done\. #4: /)).toBeVisible();
  await expect(list.getByRole("link", { name: /Ben Cole: .*, priority/ })).toBeVisible();
  await expect(list.getByRole("link", { name: /Dee Vu: / })).not.toHaveAccessibleName(/priority/);
  await owner.unroute("**/api/trpc/**", refuseDee);

  // Wake now brings a snoozed one back.
  await (await moreView(owner, "Snoozed 1")).click();
  await expect(owner).toHaveURL(/view=snoozed/);
  await pick("Cy").check();
  await bar.getByRole("button", { name: "Snooze" }).click();
  await owner.getByRole("menuitem", { name: "Wake now" }).click();
  await expect(owner.getByText("Back in the inbox")).toBeVisible();
  await expectMoreView(owner, "Snoozed 0");

  // A search mixes closed ones with the rest: Snooze and Close leave the closed ones, and count only the others.
  await owner.goto(`/app/${slug}/inbox?q=please`);
  await pick("Ana").check();
  await pick("Cy").check();
  await bar.getByRole("button", { name: "Snooze" }).click();
  await owner.getByRole("menuitem", { name: "In 3 hours" }).click();
  await expect(owner.getByText(/^1 conversation snoozed till /)).toBeVisible();
  await expectMoreView(owner, "Snoozed 1");
  await pick("Ana").check();
  await pick("Ben").check();
  await bar.getByRole("button", { name: "Close" }).click();
  await expect(owner.getByText("1 conversation closed")).toBeVisible();
  await expectMoreView(owner, "Closed 2");

  // On a phone (a touch screen, no hover) the list is alone: the avatars show, a tap on one picks its row, and then
  // every row shows its box.
  await api("/conversations", { user: { id: "eve", name: "Eve Lin", email: "e2e-eve@example.com" }, subject: "Dark mode", body: "Dark mode, please help." });
  await api("/conversations", { user: { id: "fay", name: "Fay Ono", email: "e2e-fay@example.com" }, subject: "Billing date", body: "Billing date, please help." });
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: await owner.context().storageState() })).newPage();
  await phone.goto(`/app/${slug}/inbox`);
  const phoneList = phone.getByRole("region", { name: "Conversations" });
  const box = (who: string) => phoneList.getByRole("checkbox", { name: new RegExp(`^Select ${who} `) });
  await expect(box("Fay")).toHaveCSS("opacity", "0");
  await expect(box("Eve")).toHaveCSS("opacity", "0");
  await box("Fay").tap();
  await expect(phone.getByRole("toolbar", { name: "Selected conversations" }).getByText("1 selected")).toBeVisible();
  await expect(box("Fay")).toBeChecked();
  await expect(box("Eve")).toHaveCSS("opacity", "1");
  await checkpoint(phone, "phone-one-picked", { fullPage: false });
  await phone.context().close();
});

test("Not spam on picked conversations asks first where it unblocks an address, and says what stays blocked, as on one conversation", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/email`);
  await owner.getByRole("button", { name: "Get a support address" }).click();
  await expect(owner.getByRole("button", { name: "Copy support address" })).toBeVisible();
  const api = await apiFor(owner, slug);
  // A blocked domain, and a blocked address.
  await api("/spam", { block: ["spam-corp.example", "e2e-kim@other-corp.example"] }, "PATCH");
  const address = `support@${slug}.${SUPPORT_EMAIL_DOMAIN}`;
  await receive(address, rawEmail("Lee Roe <e2e-lee@spam-corp.example>", "Followers from Lee", "Ask me about followers."));
  await receive(address, rawEmail("Kim Lee <e2e-kim@other-corp.example>", "Followers from Kim", "Buy followers."));

  await owner.goto(`/app/${slug}/inbox?view=spam`);
  const bar = owner.getByRole("toolbar", { name: "Selected conversations" });
  await owner.getByRole("region", { name: "Conversations" }).getByRole("checkbox", { name: /^Select Lee Roe/ }).check();
  await bar.getByRole("checkbox", { name: "Select all" }).check();
  await bar.getByRole("button", { name: "Not spam" }).click();
  // The address's rule goes with it: asked first, naming it. Cancelled, nothing changes.
  const ask = owner.getByRole("alertdialog", { name: "Move 2 conversations out of spam?" });
  await expect(ask).toContainText("This unblocks e2e-kim@other-corp.example.");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  await expectMoreView(owner, "Spam 2");
  await bar.getByRole("button", { name: "Not spam" }).click();
  await ask.getByRole("button", { name: "Not spam, and unblock" }).click();
  await expect(owner.getByText("2 conversations moved back to the inbox")).toBeVisible();
  await expect(owner.getByText(/spam-corp\.example stays blocked\. e2e-lee@spam-corp\.example is let through from now on\./)).toBeVisible();
  await expectMoreView(owner, "Spam 0");
});
