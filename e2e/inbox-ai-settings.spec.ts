import { randomUUID } from "node:crypto";

import pg from "pg";

import { checkpoints } from "./checkpoint";
import { APP_URL } from "./env";
import { expect, test } from "./fixtures";
import { apiFor, createProject, holdActions, signUp, trpcRequest } from "./helpers";
import { nextModelReply } from "./model";
import { similar } from "./openai";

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

test("an owner sets the Inbox's instructions for drafts, and Draft with AI fills a reply, from the docs or from what they wrote", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  // A published article close to what a user asks (both this journey's own: the fakes are shared).
  const question = `How do I export invoices for ${slug}?`;
  const body = `Billing → Invoices → Export downloads them for ${slug}.`;
  await similar(question, `Exporting invoices\n\n${body}`, 0.8);
  const api = await apiFor(owner, slug);
  const article = await api("/articles", { title: "Exporting invoices", body });
  await api(`/articles/${article.slug}/publish`, {});
  await api("/conversations", { email: "e2e-asker@example.com", subject: "Invoices", body: question });

  // Instructions for drafts alone, from before drafts followed the answers' (no screen adds them now): shown until emptied.
  await query(`UPDATE project SET "supportDraftInstructions" = $2 WHERE slug = $1`, [slug, `End by asking whether that helped ${slug}. Sign off as the Acme team.`]);

  // They're under How it writes on Settings → Tuti AI → Answers, which AI replies' old address opens (at Where it answers).
  await owner.goto(`/app/${slug}/settings/inbox-ai`);
  await owner.waitForURL(`**/app/${slug}/settings/answers#where`);
  await expect(owner.getByRole("heading", { name: "Answers", level: 1 })).toBeVisible();
  await expect(owner).toHaveTitle(/Answers · Tuti AI · Settings · Acme/);
  await owner.setViewportSize({ width: 1440, height: 900 });
  const paneBody = owner.locator('[data-slot="pane-body"]').last();

  // Instructions for drafts, shortened, saved by the page's one Save, in its header: nothing to save until they differ.
  const instructions = owner.getByRole("textbox", { name: "Instructions for drafts" });
  const save = owner.getByRole("button", { name: "Save changes" });
  await expect(owner.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expect(instructions).toHaveValue(`End by asking whether that helped ${slug}. Sign off as the Acme team.`);
  await expect(instructions).toHaveAccessibleDescription("Only in drafts. Shorten or empty them; new instructions go above.");
  await expect(save).toBeDisabled();
  await instructions.fill(`  End by asking whether that helped ${slug}.\n`);
  await expect(save).toBeEnabled();
  // Leaving with them not saved asks first.
  await owner.getByRole("navigation", { name: "Settings" }).getByRole("group", { name: "Tuti AI", exact: true }).getByRole("link", { name: "General" }).click();
  await expect(owner.getByRole("alertdialog", { name: "Leave without saving?" })).toBeVisible();
  await owner.getByRole("button", { name: "Keep editing" }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/settings/answers#where$`));
  // Saved from the keyboard: while it saves the box can't be edited, and focus stays on Save, then and after.
  // Through tRPC (support.update), not a server action.
  const releaseSave = await holdActions(owner);
  const saved = trpcRequest(owner, "support.update");
  await save.focus();
  await owner.keyboard.press("Enter");
  await saved;
  const saving = owner.getByRole("button", { name: "Saving…" });
  await expect(saving).toBeFocused();
  await expect(instructions).toHaveAttribute("readonly", "");
  await releaseSave();
  await expect(owner.getByText("Instructions saved")).toBeVisible();
  await expect(save).toBeFocused();
  // The box shows them as saved (trimmed), and there's nothing left to save.
  await expect(instructions).toHaveValue(`End by asking whether that helped ${slug}.`);
  await expect(save).toBeDisabled();
  await checkpoint(owner, "team-settings-inbox-ai");
  await owner.reload();
  await expect(instructions).toHaveValue(`End by asking whether that helped ${slug}.`);
  // On a phone nothing is wider than the window.
  await owner.setViewportSize({ width: 390, height: 844 });
  expect(await paneBody.evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "team-settings-inbox-ai-phone");
  await owner.setViewportSize({ width: 1440, height: 900 });
  // Emptied, the box goes: drafts follow How it writes' instructions alone.
  await instructions.fill("");
  await save.click();
  await expect(owner.getByText("Instructions saved")).toBeVisible();
  await expect(instructions).toHaveCount(0);

  // Draft with AI fills the reply box, its sources under it. (What the model is asked, the team's instructions in it:
  // support-ai.db.)
  await nextModelReply(JSON.stringify({ answer: "Billing → Invoices → Export downloads them. Did that help?", sources: ["s1"] }), question);
  await owner.goto(`/app/${slug}/inbox/1`);
  // Its tooltip says when it drafts from what's written in the reply: not with the box empty, nor on the Note tab.
  const draftButton = owner.getByRole("button", { name: "Draft with AI" });
  const tooltip = owner.locator('[data-slot="tooltip-content"]');
  const tooltipOnFocus = async () => {
    await owner.keyboard.press("Shift");
    await draftButton.focus();
    return tooltip;
  };
  await expect(await tooltipOnFocus()).toHaveText("Draft with AI");
  const drafting = trpcRequest(owner, "conversations.suggestReply");
  await draftButton.click();
  await drafting;
  const reply = owner.getByRole("textbox", { name: "Reply" });
  await expect(reply).toHaveValue(/^Billing → Invoices → Export downloads them\. Did that help\?\n\n- Exporting invoices: /);

  // What's written in the reply is the team's notes on what it should say: the draft takes their place, whether or not the
  // docs cover it, and ⌘Z brings the notes back.
  const notes = `sorry, export bug on our side for ${slug}, fix by friday`;
  await reply.fill(notes);
  await expect(reply).toHaveAttribute("placeholder", "Write a reply, or notes for Draft with AI…");
  await expect(await tooltipOnFocus()).toHaveText("Draft with AI from what you wrote");
  await expect(draftButton).toHaveAccessibleDescription("From what you wrote, which it replaces");
  await owner.getByRole("tab", { name: "Internal note" }).click();
  await expect(await tooltipOnFocus()).toHaveText("Draft with AI");
  await expect(draftButton).toHaveAccessibleDescription("");
  // And there it drafts from the docs alone, below what the reply has: the reply's text, out of sight, isn't the notes.
  await nextModelReply(JSON.stringify({ answer: "Billing → Invoices → Export downloads them.", sources: ["s1"] }), question);
  const fromDocs = trpcRequest(owner, "conversations.suggestReply");
  await draftButton.click();
  expect((await fromDocs).postData()).not.toContain("instructions");
  await expect(owner.getByText("Your draft is ready in the Reply tab")).toBeVisible();
  await owner.getByRole("tab", { name: "Reply" }).click();
  await expect(reply).toHaveValue(new RegExp(`^${notes}\\n\\nBilling → Invoices → Export downloads them\\.\\n\\n- Exporting invoices: `));
  await reply.fill(notes);
  await nextModelReply(JSON.stringify({ answer: "Sorry about that! It's a bug on our side, and the fix is due Friday.", sources: [] }), notes);
  const fromNotes = trpcRequest(owner, "conversations.suggestReply");
  await owner.getByRole("button", { name: "Draft with AI" }).click();
  await fromNotes;
  await expect(reply).toHaveValue("Sorry about that! It's a bug on our side, and the fix is due Friday.");
  await checkpoint(owner, "inbox-draft-from-notes");
  await owner.keyboard.press("ControlOrMeta+z");
  await expect(reply).toHaveValue(notes);

  // Typed into while it drafts, the reply keeps what they wrote, and the draft goes below it.
  const more = `${notes}, and refund the month`;
  await nextModelReply(JSON.stringify({ answer: "Sorry! A fix is due Friday.", sources: [] }), notes);
  const release = await holdActions(owner);
  const typedWhile = trpcRequest(owner, "conversations.suggestReply");
  await owner.getByRole("button", { name: "Draft with AI" }).click();
  await typedWhile;
  await reply.fill(more);
  await release();
  await expect(reply).toHaveValue(`${more}\n\nSorry! A fix is due Friday.`);

  // Where it couldn't be undone, the notes stay and the draft goes below: on the Note tab as it arrives,
  const heldDraft = async (meanwhile: () => Promise<void>, answer: string) => {
    await reply.fill(notes);
    await nextModelReply(JSON.stringify({ answer, sources: [] }), notes);
    const releaseDraft = await holdActions(owner);
    const asked = trpcRequest(owner, "conversations.suggestReply");
    await owner.getByRole("button", { name: "Draft with AI" }).click();
    await asked;
    await meanwhile();
    await releaseDraft();
  };
  await heldDraft(() => owner.getByRole("tab", { name: "Internal note" }).click(), "Sorry! It's fixed Friday.");
  await expect(owner.getByText("Your draft is ready in the Reply tab")).toBeVisible();
  await owner.getByRole("tab", { name: "Reply" }).click();
  await expect(reply).toHaveValue(`${notes}\n\nSorry! It's fixed Friday.`);
  // and with focus moved elsewhere on the page, which it keeps.
  const search = owner.getByRole("searchbox", { name: "Search conversations" });
  await heldDraft(() => search.focus(), "Sorry! Fixed Friday.");
  await expect(reply).toHaveValue(`${notes}\n\nSorry! Fixed Friday.`);
  await expect(search).toBeFocused();
});
