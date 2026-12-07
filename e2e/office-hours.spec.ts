import { randomUUID } from "node:crypto";

import { checkpoints } from "./checkpoint";
import { APP_URL } from "./env";
import { expect, test } from "./fixtures";
import { apiFor, createProject, signUp } from "./helpers";

test.use({ viewport: { width: 1440, height: 900 }, timezoneId: "America/New_York" });

test("an owner sets office hours on Settings → Inbox › General, sees them after a reload, and turns them off", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await owner.goto(`/app/${slug}/settings/support`);

  // It opens on the Inbox's status and its setup steps, each not done yet a way to where it's done.
  await expect(owner.getByRole("heading", { name: "General", level: 1 })).toBeVisible();
  // Messages (the widget's) is off on a new project, and it has no support address yet: the status says nobody can write in.
  const status = owner.getByRole("region", { name: "Inbox status" });
  await expect(status).toContainText("Inbox is on");
  await expect(status).toContainText("Nobody can write in yet: turn on Messages or forward your support email.");
  const setUp = owner.locator("#set-up");
  await expect(setUp).toContainText("0 of 3 done");
  const step = (title: string) => setUp.locator('[data-slot="setting-row"]').filter({ hasText: title }).getByRole("link");
  // With Messages off (a new project's), the widget's step turns it on first, on Widget's Tabs.
  await expect(step("Add the widget")).toHaveText("Turn on Messages");
  await expect(step("Add the widget")).toHaveAttribute("href", `/app/${slug}/settings/widget#tabs`);
  await expect(owner.getByRole("switch", { name: /Messages/ })).toHaveCount(0);
  await expect(step("Set up SSO")).toHaveAttribute("href", `/app/${slug}/settings/access-sign-in#sso`);
  // The support email's step goes to its card, below on this page.
  await step("Forward your support email").click();
  await expect(owner).toHaveURL(/#email$/);
  await expect(owner.locator("#email")).toBeInViewport();
  await checkpoint(owner, "inbox-general");

  // Off by default: always open, nothing to save.
  const officeHours = owner.getByRole("switch", { name: "Office hours" });
  const save = owner.getByRole("button", { name: "Save changes" });
  await expect(officeHours).not.toBeChecked();
  await expect(owner.getByText("Always open")).toBeVisible();
  await expect(save).toBeDisabled();

  // On: the browser's zone, weekdays 9:00–17:00, the weekend closed.
  await officeHours.click();
  const zone = owner.getByRole("combobox", { name: "Time zone" });
  await expect(zone).toContainText("America/New York");
  const day = (name: string) => owner.getByRole("group", { name });
  await expect(day("Monday").getByLabel("From")).toHaveValue("09:00");
  await expect(day("Saturday").getByRole("switch", { name: "Saturday" })).not.toBeChecked();
  await expect(day("Saturday")).toContainText("Closed");
  await expect(save).toBeEnabled();

  // Another zone; Monday split in two (until 12:00, then 13:00 to midnight); Friday off.
  await zone.click();
  await owner.getByRole("option", { name: "Asia/Tokyo" }).click();
  await expect(zone).toContainText("Asia/Tokyo");
  // Off and on again keeps the zone picked.
  await officeHours.click();
  await officeHours.click();
  await expect(zone).toContainText("Asia/Tokyo");
  const monday = day("Monday");
  await monday.getByLabel("Until").fill("12:00");
  await monday.getByRole("button", { name: "Add hours" }).click();
  await expect(monday.getByLabel("From")).toHaveCount(2);
  // A start after its end says so beside it, and doesn't save.
  await monday.getByLabel("From").nth(1).fill("13:00");
  await monday.getByLabel("Until").nth(1).fill("11:00");
  await expect(monday.getByText("Ends before it starts")).toBeVisible();
  // Saved like this: refused, said in a toast and under the card, and nothing saved.
  await save.click();
  await expect(owner.locator("[data-sonner-toast]").filter({ hasText: "Check the hours" })).toBeVisible();
  const refused = owner.locator("form").getByText("Check the hours");
  await expect(refused).toBeVisible();
  expect(await api("/office-hours", undefined, "GET")).toEqual({ hours: null });
  await monday.getByLabel("Until").nth(1).fill("00:00");
  await expect(monday.getByText("Ends before it starts")).toHaveCount(0);
  await expect(refused).toHaveCount(0);
  // A range removed from the keyboard leaves focus on the day's "Add hours".
  await monday.getByRole("button", { name: "Add hours" }).click();
  await monday.getByRole("button", { name: "Remove hours" }).nth(2).press("Enter");
  await expect(monday.getByLabel("From")).toHaveCount(2);
  await expect(monday.getByRole("button", { name: "Add hours" })).toBeFocused();
  // Removed from a day that stays full (no "Add hours"): focus goes to its first time field.
  const sunday = day("Sunday");
  await sunday.getByRole("switch", { name: "Sunday" }).click();
  await sunday.getByLabel("From").fill("00:00");
  await sunday.getByRole("button", { name: "Add hours" }).click();
  await sunday.getByLabel("Until").first().fill("00:00");
  await expect(sunday.getByRole("button", { name: "Add hours" })).toHaveCount(0);
  await sunday.getByRole("button", { name: "Remove hours" }).nth(1).press("Enter");
  await expect(sunday.getByLabel("From")).toHaveCount(1);
  await expect(sunday.getByLabel("From")).toBeFocused();
  await sunday.getByRole("switch", { name: "Sunday" }).click();
  await day("Friday").getByRole("switch", { name: "Friday" }).click();
  await expect(day("Friday")).toContainText("Closed");
  // The shots start at the card's title (the pane scrolls, not the page).
  await officeHours.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await checkpoint(owner, "office-hours-on-light");
  await owner.emulateMedia({ colorScheme: "dark" });
  await checkpoint(owner, "office-hours-on-dark");
  // On a phone each day's hours go under its name, and nothing is wider than the window.
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(monday.getByLabel("From").first()).toBeVisible();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const paneBody = owner.locator('[data-slot="pane-body"]').last();
  expect(await paneBody.evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  await checkpoint(owner, "office-hours-on-phone-dark");
  await owner.emulateMedia({ colorScheme: "light" });
  await checkpoint(owner, "office-hours-on-phone-light");
  // The status and setup steps fit a phone too.
  await paneBody.evaluate((body) => body.scrollTo(0, 0));
  await expect(owner.getByRole("region", { name: "Inbox status" })).toBeInViewport();
  await checkpoint(owner, "inbox-general-phone");
  await owner.setViewportSize({ width: 1440, height: 900 });

  await save.click();
  await expect(owner.getByText("Office hours saved")).toBeVisible();
  await expect(save).toBeDisabled();

  // After a reload: as saved.
  await owner.reload();
  await expect(officeHours).toBeChecked();
  await expect(zone).toContainText("Asia/Tokyo");
  await expect(monday.getByLabel("From").first()).toHaveValue("09:00");
  await expect(monday.getByLabel("Until").first()).toHaveValue("12:00");
  await expect(monday.getByLabel("From").nth(1)).toHaveValue("13:00");
  await expect(monday.getByLabel("Until").nth(1)).toHaveValue("00:00");
  await expect(day("Friday").getByRole("switch", { name: "Friday" })).not.toBeChecked();
  await expect(day("Tuesday").getByLabel("Until")).toHaveValue("17:00");

  // Off: always open again, after a reload too.
  await officeHours.click();
  await expect(owner.getByText("Always open")).toBeVisible();
  await save.click();
  await expect(owner.getByText("Office hours off")).toBeVisible();
  await owner.reload();
  await expect(officeHours).not.toBeChecked();
  await expect(owner.getByText("Always open")).toBeVisible();

  // A teammate's hours saved meanwhile, then another card's save refreshing the page: this card shows theirs, with
  // nothing to save (Save changes would put the old ones back).
  // Messages turned on meanwhile too; the other card's save is Email's: once its address is there, the refresh has landed.
  await api("/office-hours", { hours: { timeZone: "Europe/Berlin", days: { mon: [{ start: "09:00", end: "17:00" }] } } }, "PATCH");
  await api("/widget", { messages: true }, "PATCH");
  await owner.getByRole("button", { name: "Get a support address" }).click();
  await expect(owner.getByRole("button", { name: "Get a support address" })).toHaveCount(0);
  // Messages on and an address: the status says both ways in, and the widget's step goes to its snippet.
  await expect(status).toContainText("People write to your team from the widget and by email.");
  await expect(step("Add the widget")).toHaveText("Get snippet");
  await expect(step("Add the widget")).toHaveAttribute("href", `/app/${slug}/settings/widget`);
  await expect(officeHours).toBeChecked();
  await expect(zone).toContainText("Europe/Berlin");
  await expect(monday.getByLabel("From")).toHaveValue("09:00");
  await expect(monday.getByLabel("Until")).toHaveValue("17:00");
  await expect(day("Tuesday")).toContainText("Closed");
  await expect(save).toBeDisabled();

  // Messages off again, the support inbox with it (as its switch here was): until an email has come through, the address
  // isn't offered, and the widget's step turns Messages on.
  await api("/widget", { messages: false }, "PATCH");
  await owner.reload();
  await expect(status).toContainText("Nobody can write in yet: turn on Messages or forward your support email.");
  await expect(step("Add the widget")).toHaveText("Turn on Messages");
});
