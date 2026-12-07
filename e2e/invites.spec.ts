import { randomUUID } from "node:crypto";

import pg from "pg";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL } from "./env";
import { createProject, fillSignUp, holdActions, newPerson, png, signUp, trpcRequest } from "./helpers";
import { countEmailsTo, latestEmailTo, linkIn } from "./mail";

/** A query on the journeys' database. */
async function query(sql: string, values: unknown[]) {
  const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(sql, values)).rows;
  } finally {
    await client.end();
  }
}

test("an owner invites someone by email, who signs up from the email and joins", async ({ browser }, testInfo) => {
  test.setTimeout(90_000); // two people, a dozen pages and the team's screen at three widths
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const inviteeEmail = `e2e-${randomUUID()}@example.com`;

  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  // The owner invites someone; the pending invite shows who it's for.
  await owner.goto(`/app/${slug}/team`);
  await owner.getByRole("button", { name: "Invite people" }).click();
  const inviting = owner.getByRole("dialog", { name: "Invite people" });
  // What the picked role may do, under its picker, and read with it.
  await expect(inviting.getByText("Day-to-day work, without changing settings or setting up boards")).toBeVisible();
  await expect(inviting.getByRole("combobox", { name: "Role for the new team member" })).toHaveAccessibleDescription(
    "Day-to-day work, without changing settings or setting up boards",
  );
  await owner.getByRole("textbox", { name: "Email of the person to invite" }).fill(inviteeEmail);
  // Through tRPC (invitations.create), not a server action.
  const created = trpcRequest(owner, "invitations.create");
  await owner.getByRole("button", { name: "Send invite" }).click();
  await created;
  await expect(owner.getByText(`Invite sent to ${inviteeEmail}`)).toBeVisible();
  await expect(owner.getByRole("button", { name: "Copy link" })).toBeInViewport({ ratio: 1 });
  await checkpoint(owner, "team-invite-sent", { fullPage: false });
  // A click beside the dialog leaves it open: the link isn't shown again.
  await owner.mouse.click(20, 400);
  await owner.getByRole("textbox", { name: "Email of the person to invite" }).click(); // still there to use, not fading out
  await expect(inviting).toHaveAttribute("data-open");
  await expect(owner.getByRole("button", { name: "Copy link" })).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(inviting).toHaveCount(0);
  await expect(owner.getByRole("list", { name: "Pending invites" }).getByText(`${inviteeEmail} · Member`)).toBeVisible();
  await checkpoint(owner, "team-invite-pending");

  // The invitee gets the email and opens its link: the page says who it's for.
  const email = await latestEmailTo(inviteeEmail);
  expect(email.subject).toBe("Olive Owner invited you to Acme on Tuti");
  const invitee = await newPerson(browser, APP_URL);
  await invitee.goto(linkIn(email, `${APP_URL}/app/auth/invite/`));
  await expect(invitee.getByText(`This invite is for ${inviteeEmail}`)).toBeVisible();
  await checkpoint(invitee, "invite-page-signed-out");

  // Signing up from there uses the invited address, then comes back to accept.
  await invitee.getByRole("link", { name: "Create account" }).click();
  await expect(invitee.getByLabel("Email")).toHaveValue(inviteeEmail);
  await fillSignUp(invitee, "Ivy Invitee");
  await invitee.waitForURL("**/invite/**");
  await invitee.getByRole("button", { name: "Accept invite" }).click();
  await invitee.waitForURL(`**/app/${slug}`);
  await checkpoint(invitee, "invitee-joined");

  // Team is in Settings now; its old address still lands there.
  await owner.goto(`/app/${slug}/team`);
  await owner.waitForURL(`**/app/${slug}/settings/team`);
  await expect(owner.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Team", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(owner.getByText(inviteeEmail)).toBeVisible();
  await expect(owner.getByText(`${inviteeEmail} · Member`)).toHaveCount(0);
  // What each role can do, under the team.
  await expect(owner.getByRole("main").getByText("Everything a member can, plus most settings and setting up boards")).toBeVisible();
  // A role is a dropdown on the member's row, saved as it's picked; the owner's own is a badge. Removing is in the ⋯ menu.
  const row = owner.getByRole("main").getByRole("listitem").filter({ hasText: inviteeEmail });
  const role = row.getByRole("combobox", { name: "Role of Ivy Invitee" });
  await expect(role).toContainText("Member");
  await expect(owner.getByRole("main").getByRole("listitem").filter({ hasText: owner.email }).getByRole("combobox")).toHaveCount(0);
  await role.click();
  await checkpoint(owner, "team-member-role", { fullPage: false });
  // The role picked shows while it saves: the save is held until that's seen.
  const releaseRole = await holdActions(owner);
  const changing = trpcRequest(owner, "team.changeRole");
  await owner.getByRole("option", { name: "Admin" }).click();
  await expect(role).toContainText("Admin");
  await expect(role).toHaveAttribute("aria-busy", "true");
  await changing;
  await releaseRole();
  await expect(owner.getByText("Role changed to Admin")).toBeVisible();
  await expect(role).toContainText("Admin");
  await owner.setViewportSize({ width: 1440, height: 900 });
  await checkpoint(owner, "team-with-invitee");
  // On a phone the dropdown goes under the name, nothing runs off the side, and the dialog fits.
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(role).toBeVisible();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await owner.getByRole("button", { name: "Invite people" }).click();
  const another = `e2e-${randomUUID()}@example.com`;
  await owner.getByRole("textbox", { name: "Email of the person to invite" }).fill(another);
  await owner.getByRole("button", { name: "Send invite" }).click();
  await expect(owner.getByText(`Invite sent to ${another}`)).toBeVisible();
  await expect(owner.getByRole("button", { name: "Copy link" })).toBeInViewport({ ratio: 1 });
  await checkpoint(owner, "team-invite-phone", { fullPage: false });
  await owner.keyboard.press("Escape");
  await expect(inviting).toHaveCount(0);
  await expect(owner.getByRole("list", { name: "Pending invites" }).getByRole("button", { name: "Revoke" })).toBeInViewport({ ratio: 1 });
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await checkpoint(owner, "team-with-invitee-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });
  // The only owner can't leave: their row's menu says why when they try, not a line that's always there.
  await expect(owner.getByText("You're the only owner")).toHaveCount(0);
  await owner.getByRole("button", { name: "Actions for Olive Owner" }).click();
  await owner.getByRole("menuitem", { name: "Leave project" }).click();
  await expect(owner.getByRole("alertdialog", { name: "You're the only owner" })).toContainText("To leave, make someone else an owner first.");
  await owner.getByRole("alertdialog").getByRole("button", { name: "OK" }).click();
  await expect(owner.getByRole("alertdialog")).toHaveCount(0);

  // The new admin sees all of Settings; made a member again, only Team (Access is the owners' and admins').
  // By keyboard this time: focus stays on the dropdown once the role is saved.
  await role.focus();
  await owner.keyboard.press("Enter");
  // The list opens on the current role; an arrow pressed before that lands starts from the top (Owner).
  await expect(owner.getByRole("option", { name: "Admin" })).toBeFocused();
  await owner.keyboard.press("ArrowDown");
  await expect(owner.getByRole("option", { name: "Member" })).toBeFocused();
  await owner.keyboard.press("Enter");
  await expect(owner.getByText("Role changed to Member")).toBeVisible();
  await expect(role).toContainText("Member");
  await expect(role).toBeFocused();
  await invitee.goto(`/app/${slug}/settings`);
  await invitee.waitForURL(`**/app/${slug}/settings/team`);
  await expect(invitee.getByRole("navigation", { name: "Settings" }).getByRole("link")).toHaveText(["Team"]);
  const access = await invitee.goto(`/app/${slug}/settings/access-sign-in`);
  expect(access?.status()).toBe(404);
  await expect(invitee.getByRole("button", { name: "Actions for Ivy Invitee" })).toHaveCount(0); // not on a 404
  // A member sees the team, with roles as badges and nobody to invite, and what each role can do; their own row's menu has
  // Leave project, which asks first.
  await invitee.goto(`/app/${slug}/settings/team`);
  await expect(invitee.getByRole("main").getByText("Day-to-day work, without changing settings or setting up boards")).toBeVisible();
  await expect(invitee.getByRole("combobox")).toHaveCount(0);
  await expect(invitee.getByRole("button", { name: "Invite people" })).toHaveCount(0);
  await expect(invitee.getByRole("button", { name: /^Actions for / })).toHaveCount(1);
  await invitee.getByRole("button", { name: "Actions for Ivy Invitee" }).click();
  await invitee.getByRole("menuitem", { name: "Leave project" }).click();
  await expect(invitee.getByRole("alertdialog", { name: "Leave Acme?" })).toContainText("you'll need a new invite to come back");
  await invitee.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  // Another member, with a project of their own, leaves: they're taken to theirs, and Acme is gone from the project
  // switcher and its pages (team.leave, then the app's list read again).
  const leaver = await signUp(browser, APP_URL, "Lee Leaver");
  const theirs = `e2e-${randomUUID().slice(0, 8)}`;
  await createProject(leaver, "Lee's corner", theirs);
  await query(`INSERT INTO team_member (id, "projectId", "userId", role) SELECT gen_random_uuid()::text, p.id, u.id, 'MEMBER' FROM project p, "user" u WHERE p.slug = $1 AND u.email = $2`, [slug, leaver.email]);
  await leaver.goto(`/app/${slug}/settings/team`);
  await leaver.getByRole("button", { name: "Actions for Lee Leaver" }).click();
  await leaver.getByRole("menuitem", { name: "Leave project" }).click();
  const leaving = trpcRequest(leaver, "team.leave");
  await leaver.getByRole("alertdialog", { name: "Leave Acme?" }).getByRole("button", { name: "Leave" }).click();
  await leaving;
  await leaver.waitForURL(`**/app/${theirs}`);
  await leaver.getByRole("button", { name: /Lee's corner/ }).first().click();
  await expect(leaver.getByRole("menuitem", { name: /Lee's corner/ })).toBeVisible();
  await expect(leaver.getByRole("menuitem", { name: /Acme/ })).toHaveCount(0);
  await leaver.keyboard.press("Escape");
  expect((await leaver.goto(`/app/${slug}/settings/team`))?.status()).toBe(404);
  // The Inbox says Messages in the widget is off, with no link to Settings they can't open.
  await invitee.goto(`/app/${slug}/inbox`);
  const off = invitee.getByRole("note").filter({ hasText: "Messages in the widget is off" });
  await expect(off).toBeVisible();
  await expect(off.getByRole("link")).toHaveCount(0);

  // The invitee has a photo, uploaded on Account into the project.
  await invitee.goto("/app/account");
  await invitee.getByLabel("Photo", { exact: true }).setInputFiles({ name: "me.png", mimeType: "image/png", buffer: png(96, 96) });
  await expect(invitee.getByRole("img", { name: "Photo preview" })).toBeVisible();
  const save = invitee.getByRole("button", { name: /^(Save changes|Saving…)$/ });
  await save.click();
  await expect(invitee.getByRole("button", { name: /Ivy Invitee/ }).locator('[data-slot="avatar-image"]')).toHaveCount(1);
  const saved = await invitee.getByRole("button", { name: /Ivy Invitee/ }).locator('[data-slot="avatar-image"]').getAttribute("src");
  // A second one picked but not saved yet, as they're removed from the team (below).
  await invitee.getByLabel("Photo", { exact: true }).setInputFiles({ name: "me-2.png", mimeType: "image/png", buffer: png(120, 120) });
  await expect(invitee.getByRole("img", { name: "Photo preview" })).toHaveAttribute("src", /^http/);
  await expect(save).toBeEnabled();

  // Removing asks first, and says their API keys and the invites they sent go with them.
  await owner.getByRole("button", { name: "Actions for Ivy Invitee" }).click();
  await owner.getByRole("menuitem", { name: "Remove" }).click();
  await expect(owner.getByRole("alertdialog")).toContainText("the API keys they created stop working, and the invites they sent are cancelled");
  await checkpoint(owner, "remove-member", { fullPage: false });
  await owner.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(owner.getByText(/ removed$/)).toBeVisible();
  await expect(owner.getByText(inviteeEmail)).toHaveCount(0);

  // Their Save then keeps the name and says the photo wasn't saved (an upload in a project they've left); the old photo stays.
  await invitee.getByLabel("Name").fill("Ivy I. Invitee");
  await save.click();
  await expect(invitee.getByText("Name saved; the photo wasn't: Upload not found")).toBeVisible();
  await expect(invitee.getByRole("button", { name: /Ivy I\. Invitee/ }).locator('[data-slot="avatar-image"]')).toHaveAttribute("src", saved!);
  // The photo is still a change to save.
  await expect(save).toBeEnabled();

  // Without a project, their photo can't be changed, only removed: from the keyboard, focus moves to Upload, still off.
  await invitee.goto("/app/account");
  const upload = invitee.getByRole("button", { name: "Upload photo" });
  await expect(upload).toBeDisabled();
  await expect(upload).toHaveAccessibleDescription("Join a project to upload a photo.");
  await invitee.getByRole("button", { name: "Remove photo" }).press("Enter");
  await expect(upload).toBeFocused();
  await save.click();
  await expect(invitee.getByText("Profile updated")).toBeVisible();
  await expect(invitee.getByRole("button", { name: /Ivy I\. Invitee/ }).locator('[data-slot="avatar-fallback"]')).toHaveText("II");
  // Its row stays while the page is open (their initials, Upload still off), and what the form holds is what's saved:
  // a name typed and put back is nothing to save.
  await expect(upload).toBeDisabled();
  await invitee.getByLabel("Name").fill("Ivy");
  await expect(save).toBeEnabled();
  await invitee.getByLabel("Name").fill("Ivy I. Invitee");
  await expect(save).toBeDisabled();
});

test("an invite for someone else says so", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const inviteeEmail = `e2e-${randomUUID()}@example.com`;

  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/team`);
  await owner.getByRole("button", { name: "Invite people" }).click();
  await owner.getByRole("textbox", { name: "Email of the person to invite" }).fill(inviteeEmail);
  await owner.getByRole("button", { name: "Send invite" }).click();
  await expect(owner.getByText(`Invite sent to ${inviteeEmail}`)).toBeVisible();

  const someoneElse = await signUp(browser, APP_URL, "Mallory");
  await someoneElse.goto(linkIn(await latestEmailTo(inviteeEmail), `${APP_URL}/app/auth/invite/`));
  await expect(someoneElse.getByText(`You're signed in as ${someoneElse.email}`)).toBeVisible();
  await expect(someoneElse.getByRole("button", { name: "Accept invite" })).toHaveCount(0);
  await checkpoint(someoneElse, "invite-page-other-account");
  await someoneElse.getByRole("link", { name: "Use another account" }).click();
  // The sign-in form is prefilled with the invited address.
  await expect(someoneElse.getByLabel("Email")).toHaveValue(inviteeEmail);
});

test("someone with an account sees invites on the dashboard, declines one and accepts another", async ({
  browser,
}, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const [first, second] = [`e2e-${randomUUID().slice(0, 8)}`, `e2e-${randomUUID().slice(0, 8)}`];

  // Ivy already has an account and has verified her email.
  const ivy = await signUp(browser, APP_URL, "Ivy");
  await ivy.goto(linkIn(await latestEmailTo(ivy.email), `${APP_URL}/api/auth/verify-email`));

  // An owner invites her to two projects.
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  for (const [slug, name] of [
    [first, "Acme"],
    [second, "Globex"],
  ]) {
    await createProject(owner, name!, slug!);
    await owner.goto(`/app/${slug}/team`);
    await owner.getByRole("button", { name: "Invite people" }).click();
    await owner.getByRole("textbox", { name: "Email of the person to invite" }).fill(ivy.email);
    await owner.getByRole("button", { name: "Send invite" }).click();
    await expect(owner.getByText(`Invite sent to ${ivy.email}`)).toBeVisible();
  }

  // Both show on her dashboard, without opening any email.
  await ivy.goto("/app");
  const acme = ivy.getByRole("alert").filter({ hasText: "Join Acme" });
  const globex = ivy.getByRole("alert").filter({ hasText: "Join Globex" });
  await expect(acme).toContainText("Olive Owner invited you to join Acme as a member.");
  await expect(globex).toBeVisible();
  await checkpoint(ivy, "dashboard-pending-invites");

  await globex.getByRole("button", { name: "Decline" }).click();
  await expect(globex).toHaveCount(0);
  await acme.getByRole("button", { name: "Accept" }).click();
  await ivy.waitForURL(`**/app/${first}`);
  await expect(ivy.getByRole("alert").filter({ hasText: "Join" })).toHaveCount(0);
  await checkpoint(ivy, "joined-from-dashboard");

  await owner.goto(`/app/${second}/team`);
  await expect(owner.getByRole("main").getByRole("listitem").filter({ hasText: owner.email })).toBeVisible();
  await expect(owner.getByText(`${ivy.email} · Member`)).toHaveCount(0); // declined: no longer pending
});
