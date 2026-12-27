import { randomUUID } from "node:crypto";
import type { Route } from "@playwright/test";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL } from "./env";
import { apiFor, createProject, holdActions, signUp, trpcRequest } from "./helpers";

test("an owner makes a priority workflow in its editor, for a group and a word in the message, a user in its group writes and is marked priority, then edits it, turns it off and deletes it, on a phone too", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await owner.setViewportSize({ width: 1280, height: 900 });
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/groups", { name: "Enterprise", conditions: [{ property: "plan", op: "is", value: "enterprise" }] });
  await api("/groups", { name: "Trial", conditions: [{ property: "plan", op: "is", value: "trial" }] });
  await api("/users", { users: [{ id: "user-ent", properties: { plan: "enterprise" } }, { id: "user-free", properties: { plan: "free" } }] });
  /** A new conversation from `user`, and whether it came out priority. */
  let written = 0;
  const writes = async (user: string) => {
    await api("/conversations", { user: { id: user }, subject: `Question ${++written}`, body: "How do I export my data?" });
    return ((await api(`/conversations/${written}`, undefined, "GET")) as unknown as { priority: boolean }).priority;
  };

  // Each trigger's group has Add workflow, opening the editor with that trigger chosen.
  await owner.goto(`/app/${slug}/settings/workflows`);
  await owner.getByRole("link", { name: "Add workflow when a user replies" }).click();
  await owner.waitForURL(`**/settings/workflows/new?trigger=user_replied`);
  await expect(owner.getByRole("combobox", { name: "When" })).toContainText("A user replies");
  // When's ⓘ follows the trigger picked: this one's hint here, the first trigger's below.
  await owner.getByRole("main").locator("section", { has: owner.getByRole("combobox", { name: "When" }) }).last().getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText("On every later message from the user, one that reopens a closed conversation too.")).toBeVisible();
  await owner.keyboard.press("Escape");
  await owner.goBack();
  await owner.getByRole("link", { name: "Add workflow when a conversation starts" }).click();
  await owner.waitForURL(`**/settings/workflows/new?trigger=conversation_started`);
  await expect(owner).toHaveTitle(/New workflow · Workflows · Settings/);
  const main = owner.getByRole("main");
  // A page inside Workflows: the way back to it over the title, in place of the menu group.
  const header = main.locator('[data-slot="pane-header"]');
  await expect(header.getByRole("link", { name: "Workflows" })).toBeVisible();
  await expect(header.getByText("Inbox", { exact: true })).toHaveCount(0);
  const when = owner.getByRole("combobox", { name: "When" });
  await expect(when).toContainText("A conversation starts");
  // When's ⓘ says when the trigger picked fires.
  await main.locator("section", { has: when }).last().getByRole("button", { name: "More about this setting" }).click();
  const whenInfo = owner.getByText("On a user's first message, once per conversation, after the spam filter lets it through.");
  await expect(whenInfo).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(whenInfo).toBeHidden();
  const who = owner.getByRole("radiogroup", { name: "If" });
  const ifGroup = owner.getByRole("combobox", { name: "Condition 1 group" });
  // If's ⓘ: all must match, checked as it runs.
  await main.locator("section", { has: who }).last().getByRole("button", { name: "More about this setting" }).click();
  const ifInfo = owner.getByText("All must match, checked each time it runs.");
  await expect(ifInfo).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(ifInfo).toBeHidden();
  const actionsList = main.getByRole("list", { name: "Actions" });

  // Who it's for: Conditions starts with a group, the first by name. A second condition, removed: the focus goes to the
  // first's Remove. Then one on the message's words, saved with no name, no action and no value: each says what's missing.
  await expect(who.getByRole("radio", { name: "Everyone" })).toBeChecked();
  await who.getByText("Conditions").click();
  await expect(ifGroup).toContainText("Enterprise");
  const addCondition = owner.getByRole("button", { name: "Add condition" });
  await addCondition.click();
  await owner.getByRole("button", { name: "Remove condition 2" }).click();
  await expect(owner.getByRole("button", { name: "Remove condition 1" })).toBeFocused();
  await addCondition.click();
  await owner.getByRole("combobox", { name: "Condition 2 property" }).click();
  await owner.getByRole("option", { name: "Body", exact: true }).click();
  await expect(owner.getByRole("combobox", { name: "Condition 2 matcher" })).toContainText("contains");
  const save = owner.getByRole("button", { name: "Save changes" });
  await save.click();
  await expect(main.getByText("Enter a value")).toBeVisible();
  await owner.getByRole("textbox", { name: "Condition 2 value" }).fill("export");
  await expect(main.getByText("Enter a value")).toHaveCount(0);
  // Everyone and back (as an arrow key in the choice would): the conditions come back as they were.
  await who.getByText("Everyone").click();
  await expect(main.getByRole("list", { name: "Conditions" })).toHaveCount(0);
  await who.getByText("Conditions").click();
  await expect(ifGroup).toContainText("Enterprise");
  await expect(owner.getByRole("textbox", { name: "Condition 2 value" })).toHaveValue("export");
  await expect(main.getByText("Give the workflow a name")).toBeVisible();
  await expect(main.getByText("Add an action: a workflow needs one")).toBeVisible();
  // The name is the header's title, edited in place, On beside Save changes: no row of their own.
  await owner.locator("header").getByRole("textbox", { name: "Name" }).fill("Enterprise first");
  await expect(owner.locator("header").getByRole("switch", { name: "On" })).toBeChecked();
  await expect(main.getByText("Give the workflow a name")).toHaveCount(0);
  await owner.getByRole("button", { name: "Add action" }).click();
  await owner.getByRole("menuitem", { name: "Mark priority" }).click();
  await expect(main.getByText("Add an action: a workflow needs one")).toHaveCount(0);
  await expect(actionsList.getByRole("listitem")).toHaveText([/^1Mark priority/]);
  // Marking priority gives something: anyone could type a member's address, so signed-out visitors can't be included.
  await expect(main.getByRole("switch", { name: "Include signed-out visitors" })).toHaveCount(0);
  // An action is added once. The menu opens a frame after the press, while the one just closed can still be fading out
  // (its item disabled too): it's open once the button says so.
  await owner.getByRole("button", { name: "Add action" }).click();
  await expect(owner.getByRole("button", { name: "Add action" })).toHaveAttribute("aria-expanded", "true");
  await expect(owner.getByRole("menuitem", { name: "Mark priority" })).toBeDisabled();
  // Closed before going on (else its items cover the row's buttons).
  await owner.keyboard.press("Escape");
  await expect(owner.getByRole("menu")).toBeHidden();
  // Removed: the focus goes to Add action, as its row is gone.
  await owner.getByRole("button", { name: "Remove Mark priority" }).click();
  await expect(owner.getByRole("button", { name: "Add action" })).toBeFocused();
  await expect(actionsList).toHaveCount(0);
  await owner.getByRole("button", { name: "Add action" }).click();
  await owner.getByRole("menuitem", { name: "Mark priority" }).click();
  await checkpoint(owner, "editor-new");
  // Saved with Enter from the name. While a new one saves nothing changes (it goes to the list once added), and the
  // focus stays where it was.
  const releaseAdd = await holdActions(owner);
  const name = owner.getByRole("textbox", { name: "Name" });
  await name.focus();
  await owner.keyboard.press("Enter");
  await expect(name).toHaveAttribute("readonly");
  await expect(name).toBeFocused();
  await owner.keyboard.type(" (typed while saving)");
  await expect(name).toHaveValue("Enterprise first");
  await expect(owner.getByRole("button", { name: "Remove Mark priority" })).toBeDisabled();
  await expect(name).toBeFocused();
  await releaseAdd();
  await expect(owner.getByText("Added Enterprise first")).toBeVisible();
  await owner.waitForURL(`**/app/${slug}/settings/workflows`);
  const started = main.getByRole("list", { name: "When a conversation starts" });
  await expect(started.getByRole("listitem")).toHaveText("Enterprise first");

  // A user in the group writes: marked priority. One who isn't: not.
  expect(await writes("user-ent")).toBe(true);
  expect(await writes("user-free")).toBe(false);

  // The row's name opens its editor: changed to Trial, while a teammate switches it off.
  await started.getByRole("link", { name: "Enterprise first" }).click();
  await owner.waitForURL(/\/settings\/workflows\/[^/]+$/);
  await expect(owner.getByRole("textbox", { name: "Name" })).toHaveValue("Enterprise first");
  await expect(ifGroup).toContainText("Enterprise");
  await expect(owner.getByRole("textbox", { name: "Condition 2 value" })).toHaveValue("export");
  await expect(owner.getByRole("switch", { name: "On" })).toBeChecked();
  // Scrolled (a short window), the header shrinks to one row: the name's field starts past the way back's arrow, not over it.
  await owner.setViewportSize({ width: 1280, height: 500 });
  await main.locator("[data-slot=pane-body]").evaluate((body) => body.scrollTo(0, body.scrollHeight));
  await expect(owner.locator("header[data-compact]")).toBeVisible();
  const back = await owner.locator("header").getByRole("link", { name: "Workflows" }).boundingBox();
  const field = await owner.locator("header").getByRole("textbox", { name: "Name" }).boundingBox();
  expect(field!.x).toBeGreaterThanOrEqual(back!.x + back!.width);
  await main.locator("[data-slot=pane-body]").evaluate((body) => body.scrollTo(0, 0));
  await expect(owner.locator("header[data-compact]")).toHaveCount(0);
  await owner.setViewportSize({ width: 1280, height: 900 });
  await expect(save).toBeDisabled();
  const editor = owner.url();
  // The teammate's change through the API, the page's refreshes held until this save is in: the editor saves what it
  // changed only, so the switch-off stays.
  let saved!: () => void;
  const savedIn = new Promise<void>((done) => (saved = done));
  const holdUntilSaved = async (route: Route) => {
    if (route.request().method() === "GET" && route.request().headers()["rsc"]) await savedIn;
    await route.fallback();
  };
  await owner.route("**/*", holdUntilSaved);
  await api(`/workflows/${editor.split("/").pop()}`, { enabled: false }, "PATCH");
  await owner.getByRole("textbox", { name: "Name" }).fill("Trial first");
  await ifGroup.click();
  await owner.getByRole("option", { name: "Trial" }).click();
  await expect(ifGroup).toContainText("Trial");
  await checkpoint(owner, "editor-edit");
  // Saved through tRPC (workflows.update), not a server action.
  const updating = trpcRequest(owner, "workflows.update");
  await save.click();
  await updating;
  await expect(owner.getByText("Saved Trial first")).toBeVisible();
  saved();
  await owner.unroute("**/*", holdUntilSaved);
  expect(((await api(`/workflows/${editor.split("/").pop()}`, undefined, "GET")) as unknown as { enabled: boolean }).enabled).toBe(false);
  // The page the save brings has it: the editor shows it off, with nothing left to save.
  await expect(owner.getByRole("switch", { name: "On" })).not.toBeChecked();
  await expect(save).toBeDisabled();
  await expect(owner.getByRole("heading", { name: "Trial first" })).toBeVisible();
  // Off: a user in the group it was for, or the one it's for now, isn't marked.
  expect(await writes("user-ent")).toBe(false);
  await api("/users", { users: [{ id: "user-free", properties: { plan: "trial" } }] });
  expect(await writes("user-free")).toBe(false);

  // A group deleted while the editor is open: the save is refused, saying so. (The workflow isn't for it, so it can go.)
  await owner.getByRole("switch", { name: "On" }).click();
  await ifGroup.click();
  await owner.getByRole("option", { name: "Enterprise" }).click();
  // The page's refreshes (the live stream's, on the conversations written above) are held meanwhile: one bringing the
  // groups without Enterprise would have the editor refuse it before the server could. Refused, the editor refreshes.
  let refreshed!: () => void;
  const held = new Promise<void>((done) => (refreshed = done));
  const holdRefresh = async (route: Route) => {
    if (route.request().method() === "GET" && route.request().headers()["rsc"]) await held;
    await route.fallback();
  };
  await owner.route("**/*", holdRefresh);
  await api("/groups/enterprise", undefined, "DELETE");
  await save.click();
  await expect(main.getByText("There's no group “enterprise”: add it in Settings → User data first")).toBeVisible();
  refreshed();
  await owner.unroute("**/*", holdRefresh);
  // Once the page has the groups, the editor says so itself.
  await expect(main.getByText("This group was deleted: pick another")).toBeVisible();

  // On a phone: the editor fits, as saved (a reload drops the change refused above).
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(editor);
  await expect(owner.getByRole("textbox", { name: "Name" })).toHaveValue("Trial first");
  await expect(owner.getByRole("switch", { name: "On" })).not.toBeChecked();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(owner, "editor-phone");

  // Turned on again from the phone, with the name changed while that saves: the change stays, still to save.
  await owner.getByRole("switch", { name: "On" }).click();
  const release = await holdActions(owner);
  await save.click();
  await owner.getByRole("textbox", { name: "Name" }).fill("Trial first (all)");
  await release();
  await expect(owner.getByText("Saved Trial first")).toBeVisible();
  await expect(owner.getByRole("textbox", { name: "Name" })).toHaveValue("Trial first (all)");
  await expect(save).toBeEnabled();
  await owner.getByRole("textbox", { name: "Name" }).fill("Trial first");
  await expect(save).toBeDisabled();
  expect(await writes("user-free")).toBe(true);

  // A workflow whose group is gone (deleted through the release before, which didn't refuse it): its editor says so, and
  // Save waits for another choice.
  await query(
    `INSERT INTO workflow (id, "projectId", name, trigger, position, conditions, actions, "updatedAt") SELECT $2, id, 'Old group, a workflow from before the move', 'user_replied', 0, '[{"kind":"in_group","group":"gone"}]', '[{"kind":"mark_priority"}]', NOW() FROM project WHERE slug = $1`,
    [slug, `e2e-${randomUUID()}`],
  );
  await owner.goto(`/app/${slug}/settings/workflows`);
  await main.getByRole("list", { name: "When a user replies" }).getByRole("link", { name: "Old group" }).click();
  await expect(ifGroup).toContainText("“gone” (deleted)");
  await expect(main.getByText("This group was deleted: pick another")).toBeVisible();
  // Its name, longer than a phone is wide, keeps the header's title (the name's field) to one line, cut short.
  await expect(owner.getByRole("heading", { level: 1, name: "Old group, a workflow from before the move" })).toBeAttached();
  const title = owner.locator("header").getByRole("textbox", { name: "Name" });
  await expect(title).toHaveValue("Old group, a workflow from before the move");
  expect(await title.evaluate((field) => field.scrollWidth > field.clientWidth && field.getBoundingClientRect().height < 40)).toBe(true);
  await owner.getByRole("textbox", { name: "Name" }).fill("Old group, renamed");
  await save.click();
  await expect(main.getByText("This group was deleted: pick another")).toBeVisible();
  await expect(owner.getByText("Saved Old group, renamed")).toHaveCount(0);
  // Everyone again: its conditions go.
  await who.getByText("Everyone").click();
  await expect(main.getByRole("list", { name: "Conditions" })).toHaveCount(0);
  await expect(main.getByText("This group was deleted: pick another")).toHaveCount(0);
  await save.click();
  await expect(owner.getByText("Saved Old group, renamed")).toBeVisible();
  await owner.goto(editor);

  // Deleted, asking first: back to the list, without it.
  await main.getByRole("button", { name: "Delete" }).click();
  const dialog = owner.getByRole("alertdialog", { name: "Delete Trial first?" });
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(owner.getByText("Deleted Trial first")).toBeVisible();
  await owner.waitForURL(`**/app/${slug}/settings/workflows`);
  await expect(main.getByRole("heading", { name: "New conversation" })).toBeVisible();
  await expect(main.getByRole("list", { name: "When a conversation starts" })).toHaveCount(0);
  // Its address now leads to the list.
  await owner.goto(editor);
  await owner.waitForURL(`**/app/${slug}/settings/workflows`);
});

test("an owner changes only the text of a saved workflow's set reply, then has it translated, then includes signed-out visitors for a group, and each is saved", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const { id } = (await api("/workflows", {
    name: "Say hello",
    trigger: "about_to_hand_over",
    // Off, as this journey starts it.
    actions: [{ kind: "reply_text", text: "Hello!", translate: false }, { kind: "dont_hand_over" }],
  })) as unknown as { id: string };

  await owner.goto(`/app/${slug}/settings/workflows/${id}`);
  const reply = owner.getByRole("textbox", { name: "Reply" });
  await expect(reply).toHaveValue("Hello!");
  const save = owner.getByRole("button", { name: "Save changes" });
  await expect(save).toBeDisabled();
  // Its box helps with a list as a message's does: Enter on an item starts the next.
  const written = "Hello! Meanwhile:\n- Check the Help center\n- Add your order number";
  await reply.fill("Hello! Meanwhile:\n- Check the Help center");
  await reply.press("Enter");
  await reply.pressSequentially("Add your order number");
  await expect(reply).toHaveValue(written);
  await save.click();
  await expect(owner.getByText("Saved Say hello")).toBeVisible();
  await expect(save).toBeDisabled();
  const stored = (await api(`/workflows/${id}`, undefined, "GET")) as unknown as { actions: { kind: string; text?: string }[] };
  expect(stored.actions).toEqual([{ kind: "reply_text", text: written, translate: false }, { kind: "dont_hand_over" }]);
  await owner.reload();
  await expect(reply).toHaveValue(written);

  // Sent in the user's language: the switch alone is a change to save, and it's kept with the text.
  const translate = owner.getByRole("switch", { name: "Translate into the user's language" });
  await expect(translate).not.toBeChecked();
  await translate.check();
  await save.click();
  await expect(owner.getByText("Saved Say hello")).toBeVisible();
  await expect(save).toBeDisabled();
  const translated = (await api(`/workflows/${id}`, undefined, "GET")) as unknown as { actions: unknown[] };
  expect(translated.actions).toEqual([{ kind: "reply_text", text: written, translate: true }, { kind: "dont_hand_over" }]);
  await owner.reload();
  await expect(translate).toBeChecked();

  // For a group: signed-out visitors can be included, by the address they type (they get only the set reply), saved.
  await api("/groups", { name: "Self support", conditions: [{ property: "plan", op: "is", value: "ltd" }] });
  await owner.reload();
  const signedOut = owner.getByRole("switch", { name: "Include signed-out visitors" });
  await expect(signedOut).toHaveCount(0);
  await owner.getByRole("radiogroup", { name: "If" }).getByText("Conditions").click();
  await expect(owner.getByRole("combobox", { name: "Condition 1 group" })).toContainText("Self support");
  await expect(owner.getByText("By the email they type, so anyone can check who's in the group.")).toBeVisible();
  await signedOut.check();
  await checkpoint(owner, "signed-out-visitors");
  await save.click();
  await expect(owner.getByText("Saved Say hello")).toBeVisible();
  await expect(save).toBeDisabled();
  expect(((await api(`/workflows/${id}`, undefined, "GET")) as unknown as { signedOut: boolean }).signedOut).toBe(true);
  await owner.reload();
  await expect(signedOut).toBeChecked();
  // For everyone again: with no group to read, it's saved off.
  await owner.getByRole("radiogroup", { name: "If" }).getByText("Everyone").click();
  await expect(signedOut).toHaveCount(0);
  await save.click();
  await expect(owner.getByText("Saved Say hello")).toBeVisible();
  expect(((await api(`/workflows/${id}`, undefined, "GET")) as unknown as { signedOut: boolean }).signedOut).toBe(false);

  // Deleted meanwhile by a teammate (through the API): Delete here is refused, and the page catches up, back to the
  // list. The live stream is kept from opening, so only the refused save's own refresh can bring the page back.
  await owner.route("**/api/live?*", () => {});
  await owner.reload();
  await api(`/workflows/${id}`, undefined, "DELETE");
  await owner.getByRole("main").getByRole("button", { name: "Delete" }).click();
  await owner.getByRole("alertdialog", { name: "Delete Say hello?" }).getByRole("button", { name: "Delete" }).click();
  await expect(owner.getByText("There's no workflow with that id")).toBeVisible();
  await owner.waitForURL(`**/app/${slug}/settings/workflows`);
});
