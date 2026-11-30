import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";
import { FAKE_FERNDESK_KEY } from "@tuti/testkit";

import { checkpoints } from "./checkpoint";
import { APP_URL, portalUrl } from "./env";
import { apiFor, createProject, moreView, newPerson, signUp } from "./helpers";

test("in the first run the team comes from Ferndesk: a bad key is refused, a good one brings its help center and changelog to the portal, its users as Users and its helpdesk's and AI conversations to the Inbox", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;

  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await owner.goto("/app/new");
  await owner.getByLabel("Name").fill("Acme");
  await owner.getByLabel("URL").fill(slug);
  await owner.getByRole("button", { name: "Create project" }).click();
  await owner.waitForURL(`**/app/${slug}/setup`);

  // Ferndesk: its key, made in its dashboard, and only the parts it has.
  await owner.getByRole("radio", { name: /^Ferndesk/ }).check();
  await expect(owner.getByText("Bring your team, help center, changelog, users and your helpdesk's and AI assistant's conversations across with an API key.")).toBeVisible();
  await expect(owner.getByRole("link", { name: /^Get your API key.*opens in a new tab/ })).toHaveAttribute("href", "https://ferndesk.com/app/settings/developers");
  await expect(owner.getByText("In Ferndesk, Developers → API → New API key, with Full access (it reads drafts, the helpdesk and AI conversations). It's kept only while the import runs.")).toBeVisible();
  // Its helpdesk's teammates, as invitations to send.
  await expect(owner.getByRole("checkbox", { name: /^Team/ })).toBeChecked();
  await expect(owner.getByRole("checkbox", { name: /^Feedback/ })).toHaveCount(0);
  await expect(owner.getByRole("checkbox", { name: /^Contacts/ })).toBeChecked();
  // What each part brings from Ferndesk: its users have no company; its conversations are its helpdesk's and the AI's.
  await expect(owner.getByText("Your help center's users, with their attributes, as Users.")).toBeVisible();
  await expect(owner.getByText("Your helpdesk's conversations with their notes and files, and your AI assistant's chats, closed, as the Inbox. Nothing is emailed.")).toBeVisible();
  // Picking the help center or the changelog asks how their published articles and entries come: Ferndesk doesn't say
  // which were private, so drafts to begin with.
  const publishAs = owner.getByRole("radiogroup", { name: "Articles and changelog entries published in Ferndesk" });
  await owner.getByRole("checkbox", { name: /^Changelog/ }).uncheck();
  await expect(publishAs).toHaveCount(0);
  await owner.getByRole("checkbox", { name: /^Changelog/ }).check();
  await expect(publishAs).toBeVisible();
  await owner.getByRole("checkbox", { name: /^Help center/ }).check();
  await owner.getByRole("checkbox", { name: /^Inbox/ }).check();
  await expect(
    publishAs.getByText("Ferndesk doesn't tell Tuti which articles and changelog entries only some people could read, so bringing them as published could put internal ones live."),
  ).toBeVisible();
  await expect(publishAs.getByRole("radio", { name: /^As drafts/ })).toBeChecked();
  await checkpoint(owner, "setup-ferndesk");
  // This team's help center and changelog are all public.
  await publishAs.getByRole("radio", { name: /^As published/ }).check();

  // A key Ferndesk refuses: said under the field, nothing started.
  const key = owner.getByRole("textbox", { name: "API key" });
  await key.fill("fdsk_not_a_real_key");
  await owner.getByRole("button", { name: "Check the key and start" }).click();
  await expect(owner.getByText("Ferndesk didn't accept this API key. Check you copied all of it, or make a new one.")).toBeVisible();

  await key.fill(FAKE_FERNDESK_KEY);
  await owner.getByRole("button", { name: "Check the key and start" }).click();
  const status = owner.getByRole("status").filter({ hasText: "Ferndesk" });
  await expect(status).toHaveText("Imported from Ferndesk. 1 invitation, 3 contacts, 3 changelog entries, 1 image in the changelog, 5 collections, 4 articles, 5 conversations, 1 attachment brought across; 4 old addresses redirected. Left out: 1 invitation for people no longer on the team there; 1 attachment that couldn't be fetched.", { timeout: 15_000 });
  // Ines, still on Ferndesk's team, is invited, once an owner sends it.
  await owner.getByText("1 invitation ready to send.").scrollIntoViewIfNeeded();
  await expect(owner.getByText("1 invitation ready to send.")).toBeInViewport();
  await checkpoint(owner, "setup-ferndesk-imported");
  // Team & roles says where they came from, and what removing one means.
  await owner.getByRole("link", { name: "Send them in Team & roles" }).click();
  const fromFerndesk = owner.getByRole("heading", { name: "From Ferndesk, not sent yet" });
  await expect(fromFerndesk).toBeVisible();
  await expect(owner.getByText(/^Your team in Ferndesk, invited as members\./)).toBeVisible();
  await owner.getByRole("button", { name: "Remove the invite to e2e-ferndesk-ines@example.com" }).click();
  await expect(owner.getByRole("alertdialog")).toContainText("importing from Ferndesk again won't bring them back");
  await owner.keyboard.press("Escape");
  await checkpoint(owner, "team-ferndesk-invitations");

  // On the portal: its sections as collections, an article with its image and its link to another, which goes there.
  const visitor = await newPerson(browser, portalUrl(slug));
  await visitor.goto("/docs");
  const cards = visitor.getByRole("list", { name: "Collections" });
  await expect(cards.getByRole("link", { name: /^Guides/ })).toBeVisible();
  await expect(cards.getByRole("link", { name: /^API/ })).toBeVisible();
  // Its changelog isn't a section of the help center: it's the changelog.
  await expect(cards.getByRole("link", { name: /^Changelog/ })).toHaveCount(0);
  await visitor.goto("/docs/welcome-to-acme");
  const welcome = visitor.getByRole("article", { name: "Welcome to Acme" });
  await expect(welcome.getByRole("heading", { name: "Start here", level: 2 })).toBeVisible();
  await expect(welcome.getByRole("img", { name: "The dashboard" })).toBeVisible();
  await checkpoint(visitor, "portal-ferndesk-article");
  const link = welcome.getByRole("paragraph").getByRole("link", { name: "Paying by card" });
  await expect(link).toHaveAttribute("href", "/docs/paying-by-card");
  await link.click();
  await visitor.waitForURL(`${portalUrl(slug)}/docs/paying-by-card`);
  await expect(visitor.getByRole("article", { name: "Paying by card" })).toContainText("Cards are charged on the 1st.");

  // The changelog: published entries, the draft not on the portal.
  await visitor.goto("/changelog");
  await expect(visitor.getByRole("heading", { name: "Faster search" })).toBeVisible();
  await expect(visitor.getByRole("heading", { name: "Exports" })).toBeVisible();
  await expect(visitor.getByText("Single sign-on (beta)")).toHaveCount(0);
  await checkpoint(visitor, "portal-ferndesk-changelog");

  // The helpdesk's conversation still going: Rosa's email with her file, the team's note and reply.
  await owner.goto(`/app/${slug}/inbox`);
  const rows = owner.getByRole("main").getByRole("listitem");
  await rows.filter({ hasText: "Invoice for October" }).getByRole("link").click();
  const thread = owner.getByRole("list", { name: "Messages" }).getByRole("listitem");
  await expect(thread).toHaveCount(5);
  await expect(thread.nth(0)).toContainText("Rosa Lind");
  // Her file, an image, shows in her message.
  await expect(thread.nth(0).getByRole("img", { name: "invoice-october.png" })).toBeVisible();
  await expect(thread.nth(1)).toContainText("Asked billing to check the total.");
  await expect(thread.nth(2)).toContainText("Here it is, with the total fixed.");
  // Never emailed from here: brought from Ferndesk.
  await expect(thread.nth(2)).toContainText("Imported from Ferndesk");
  // Her file Ferndesk gave no address for: said, in her message.
  await expect(thread.nth(4)).toContainText("1 attachment wasn't brought across from Ferndesk.");
  await checkpoint(owner, "conversation-ferndesk-helpdesk");

  // The AI assistant's conversations: history, closed, the user's question and the AI's answer; the helpdesk's chat the AI agent closed.
  await owner.goto(`/app/${slug}/inbox`);
  await (await moreView(owner, /^Closed/)).click();
  await expect(rows).toHaveCount(3);
  await rows.filter({ hasText: "Can I export my data to CSV?" }).getByRole("link").click();
  const messages = owner.getByRole("list", { name: "Messages" }).getByRole("listitem");
  await expect(messages).toHaveCount(2);
  await expect(messages.nth(0)).toContainText("Mira Fenwick");
  await expect(messages.nth(0)).toContainText("Can I export my data to CSV?");
  await expect(messages.nth(1)).toContainText("Yes: Settings → Export.");
  await checkpoint(owner, "conversation-ferndesk");
});

test("changelog entries published in Ferndesk come as drafts by default; publishing one keeps its Ferndesk date and doesn't announce it", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await owner.goto("/app/new");
  await owner.getByLabel("Name").fill("Acme");
  await owner.getByLabel("URL").fill(slug);
  await owner.getByRole("button", { name: "Create project" }).click();
  await owner.waitForURL(`**/app/${slug}/setup`);
  await owner.getByRole("radio", { name: /^Ferndesk/ }).check();
  await owner.getByRole("checkbox", { name: /^Contacts/ }).uncheck();
  await owner.getByRole("checkbox", { name: /^Changelog/ }).check();
  await expect(
    owner.getByText("Your changelog entries (from every changelog, into one) with their images and dates; published ones come as drafts or published, as you pick, and drafts stay drafts. Tags like New, Improved and Fixed become Tuti's. Nothing is emailed."),
  ).toBeVisible();
  await owner.getByRole("textbox", { name: "API key" }).fill(FAKE_FERNDESK_KEY);
  await owner.getByRole("button", { name: "Check the key and start" }).click();
  await expect(owner.getByRole("status").filter({ hasText: "Ferndesk" })).toContainText("2 changelog entries as drafts", { timeout: 15_000 });

  // Published in Ferndesk on 2 April 2024: old news, so it keeps that date and goes out quietly.
  // Linked to a post, it still completes it: going out quietly only skips the popup and the subscribers' email.
  const api = await apiFor(owner, slug);
  await api("/posts", { board: "feature-requests", title: "Exports" });
  await api("/changelog/1", { posts: [1] }, "PATCH");
  await owner.goto(`/app/${slug}/changelog/1`);
  await expect(owner.getByRole("complementary", { name: "Entry settings" })).toContainText("Publishing completes linked posts.");
  // The popup and the email are off, each saying why.
  const goesTo = owner.getByRole("group", { name: "Published in" });
  for (const name of ["Widget", "Email"]) {
    await expect(goesTo.getByRole("switch", { name })).not.toBeChecked();
    await expect(goesTo.getByRole("switch", { name })).toBeDisabled();
    await expect(goesTo.getByRole("switch", { name })).toHaveAccessibleDescription("Published 2 April 2024, before the import");
  }
  await owner.getByRole("button", { name: "Publish", exact: true }).click();
  const dialog = owner.getByRole("alertdialog");
  await expect(dialog).toContainText("It goes on your portal and in your widget, completes 1 post");
  await expect(dialog).toContainText("Published before you imported it, it keeps that date (2 April 2024) and isn't announced.");
  await checkpoint(owner, "publish-imported-entry");
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(owner.getByText("Published without announcing")).toBeVisible();
  await expect(owner.getByText("Published 2 April 2024", { exact: true })).toBeVisible();
});

test("in Settings → Import, Ferndesk's published changelog entries come as drafts to begin with, as published once picked", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/import`);
  await owner.getByRole("radio", { name: "Ferndesk", exact: true }).check();
  await owner.getByRole("checkbox", { name: "Team", exact: true }).uncheck();
  await owner.getByRole("checkbox", { name: "Contacts", exact: true }).uncheck();
  // Asked only while the changelog or the help center is picked.
  const publishAs = owner.getByRole("radiogroup", { name: "Articles and changelog entries published in Ferndesk" });
  await expect(publishAs).toHaveCount(0);
  await owner.getByRole("checkbox", { name: "Changelog", exact: true }).check();
  await expect(publishAs.getByRole("radio", { name: "As drafts" })).toBeChecked();
  // Why it's asked, and what each answer does, behind the ⓘ.
  const row = owner.locator('[data-slot="setting-row"]').filter({ has: publishAs });
  await row.getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText(/bringing them as published could put internal ones live\. As drafts: you check them, then publish them here\./)).toBeVisible();
  await owner.keyboard.press("Escape");
  await publishAs.getByText("As published").click();
  await expect(publishAs.getByRole("radio", { name: "As published" })).toBeChecked();
  await owner.getByRole("textbox", { name: "API key" }).fill(FAKE_FERNDESK_KEY);
  await owner.getByRole("button", { name: "Start import" }).click();
  const status = owner.getByRole("status").filter({ hasText: "Ferndesk" });
  await expect(status).toContainText("Imported from Ferndesk. 3 changelog entries", { timeout: 15_000 });
  await expect(status).not.toContainText("as drafts");
});
