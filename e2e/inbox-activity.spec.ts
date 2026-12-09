import { randomUUID } from "node:crypto";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL } from "./env";
import { expect, test } from "./fixtures";
import { apiFor, createProject, signUp, trpcRequest } from "./helpers";

// Wide enough for the details beside the conversation.
test.use({ viewport: { width: 1440, height: 900 } });

test("a conversation's Activity: a timeline of its steps, one line each, down to now; Show earlier; at phone width", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  // Sam is on the Pro plan; a workflow for Enterprise, then one for everyone.
  const api = await apiFor(owner, slug);
  await api("/users", { users: [{ id: "user-42", name: "Sam Smith", email: "e2e-sam@example.com", properties: { plan: "pro" } }] });
  await api("/groups", { name: "Enterprise", conditions: [{ property: "plan", op: "is", value: "enterprise" }] });
  await api("/workflows", { name: "Enterprise goes first", trigger: "conversation_started", conditions: [{ kind: "in_group", group: "enterprise" }], actions: [{ kind: "mark_priority" }] });
  await api("/workflows", { name: "Priority for everyone", trigger: "conversation_started", actions: [{ kind: "mark_priority" }] });
  await api("/conversations", { user: { id: "user-42" }, subject: "Can't export to CSV", body: "The export button does nothing on the reports page." });

  // Oldest first, each step one line: where it started, the workflow that matched (not the one that didn't), the handover
  // (nothing answers for the AI yet), then the time it's waited for the team, down to now.
  await owner.goto(`/app/${slug}/inbox/1`);
  const activity = owner.getByRole("complementary", { name: "Conversation details" }).getByRole("region", { name: "Activity" });
  const steps = activity.locator("li[data-step]");
  await expect(steps).toHaveText([/^Started from the API.*\d\d:\d\d/, /^“Priority for everyone” ran.*\d\d:\d\d/, /^Handed to the team.*\d\d:\d\d/]);
  await expect(activity).toContainText(/Waiting for a reply · \d+ (s|min)/);
  await expect(activity.getByText("Now", { exact: true })).toBeVisible();
  // Nothing about it in the thread: what the workflow did is its step's detail, on hover, or opened below it.
  await expect(owner.getByText("Priority for everyone marked this priority")).toHaveCount(0);
  await expect(steps.nth(1).locator("[title]")).toHaveAttribute("title", "marked this priority");
  const detail = steps.nth(1).getByText("marked this priority", { exact: true });
  await expect(detail).toBeHidden();
  await steps.nth(1).getByText("“Priority for everyone” ran").click();
  await expect(detail).toBeVisible();
  await checkpoint(owner, "activity");

  // An API key's and a teammate's changes, as they make them; handed to the AI, it no longer waits for the team.
  await api("/conversations/1", { handledBy: "ai" }, "PATCH");
  await expect(steps.last()).toHaveText(/^The API key “Help test” handed it back to the AI/);
  await expect(activity).not.toContainText("Waiting for a reply");
  await owner.getByRole("button", { name: "Unassigned, assign conversation" }).click();
  await owner.getByRole("menuitem", { name: "Assign to me" }).click();
  await expect(steps.last()).toHaveText(/^Olive Owner assigned it to themselves/);
  await owner.getByRole("button", { name: "Open, change status" }).click();
  await owner.getByRole("menuitem", { name: "Closed" }).click();
  // Closed, the Inbox moves on from it: opened again.
  await expect(owner.getByText("No replies waiting")).toBeVisible();
  await owner.goto(`/app/${slug}/inbox/1`);
  await expect(steps.last()).toHaveText(/^Olive Owner closed it/);
  await expect(steps).toHaveCount(6);

  // On a phone the details are a sheet, and the Activity reads there, no wider than the screen.
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.getByRole("button", { name: "Show details" }).click();
  const sheet = owner.getByRole("dialog", { name: "Conversation details" }).getByRole("region", { name: "Activity" });
  await sheet.scrollIntoViewIfNeeded();
  await expect(sheet.locator("li[data-step]").filter({ hasText: "“Priority for everyone” ran" })).toBeVisible();
  const box = (await sheet.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await sheet.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await checkpoint(owner, "activity-phone", { fullPage: false });
  await owner.keyboard.press("Escape");
  await owner.setViewportSize({ width: 1440, height: 900 });

  // More than a page: the earliest come with Show earlier above them, the step that was first keeps the focus, and the
  // button goes with the earliest; where it started comes back first.
  // Made away from the page: open, each change would refresh it live, twenty times over. (A workflow marked it priority:
  // the first unmarks it, so each one is a change.)
  await owner.goto("about:blank");
  for (let i = 0; i < 20; i++) {
    await api("/conversations/1", { priority: i % 2 === 1 }, "PATCH");
  }
  await owner.goto(`/app/${slug}/inbox/1`);
  await expect(steps).toHaveCount(20);
  await expect(steps.filter({ hasText: "Started from the API" })).toHaveCount(0);
  const firstShown = await steps.first().getAttribute("data-step");
  const earlier = trpcRequest(owner, "conversations.activity");
  await activity.getByRole("button", { name: "Show earlier" }).click();
  await earlier;
  await expect(steps).toHaveCount(26);
  await expect(steps.first()).toHaveText(/^Started from the API/);
  await expect(activity.locator(`li[data-step="${firstShown}"]`)).toBeFocused();
  await expect(activity.getByRole("button", { name: "Show earlier" })).toHaveCount(0);
  // Something new meanwhile: nothing shown goes missing, and the focus stays where it was.
  await api("/conversations/1", { priority: false }, "PATCH");
  await expect(steps).toHaveCount(27);
  await expect(activity.locator(`li[data-step="${firstShown}"]`)).toBeFocused();
  await expect(steps.first()).toHaveText(/^Started from the API/);

  // Snoozed, nobody owes it a reply yet: no wait down to now.
  await api("/conversations", { user: { id: "user-42" }, subject: "Invoices", body: "Where do I find my invoices?" });
  // Its newest page all runs that matched nothing (no step each): the wait still runs down to now, under Show earlier.
  await query(
    `INSERT INTO conversation_event (id, "conversationId", kind, actor, details, "createdAt")
     SELECT gen_random_uuid()::text, c.id, 'workflows_ran', 'workflow', '{"trigger":"user_replied","workflows":[{"name":"Refunds","matched":false,"unmet":"Subject contains refund"}]}', NOW() + g * INTERVAL '1 millisecond'
     FROM conversation c JOIN project p ON p.id = c."projectId", generate_series(1, 21) g WHERE p.slug = $1 AND c.number = 2`,
    [slug],
  );
  await owner.goto(`/app/${slug}/inbox/2`);
  await expect(activity.getByRole("button", { name: "Show earlier" })).toBeVisible();
  await expect(steps).toHaveCount(0);
  await expect(activity).toContainText("Waiting for a reply");
  // Show earlier from the keyboard, with no step to keep: the newest that comes takes the focus, scrolled into view (a
  // short window, the button at its foot).
  await owner.setViewportSize({ width: 1440, height: 600 });
  await activity.getByRole("button", { name: "Show earlier" }).focus();
  await owner.keyboard.press("Enter");
  const focused = activity.locator("li[data-step]:focus");
  await expect(focused).toHaveText(/^Handed to the team/);
  await expect(focused).toBeInViewport();
  await owner.setViewportSize({ width: 1440, height: 900 });
  await api("/conversations/2", { snoozedUntil: new Date(Date.now() + 86_400_000).toISOString() }, "PATCH");
  await owner.goto(`/app/${slug}/inbox/2`);
  await expect(steps.last()).toContainText("snoozed it");
  await expect(activity).not.toContainText("Waiting for a reply");
});
