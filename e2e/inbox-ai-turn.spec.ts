import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL, SUPPORT_EMAIL_DOMAIN } from "./env";
import { apiFor, createProject, expectMoreView, signUp } from "./helpers";
import { rawEmail, receive } from "./inbound";
import { nextDecision, nextModelReply } from "./model";
import { similar } from "./openai";

// Wide enough for the Inbox's four panes: its views, the list, the conversation and its details.
test.use({ viewport: { width: 1440, height: 900 } });

test("an email the AI answers first: answered from the docs and kept from the team, then handed to it when the user asks for a person, with a summary, and the team replies", async ({ browser }, testInfo) => {
  // The AI's turn waits a few seconds for more messages, twice.
  test.setTimeout(120_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const question = `How do I export my data from Acme ${slug}?`;
  const body = "Settings → Export downloads everything as CSV.";
  await similar(question, `Exporting\n\n${body}`, 0.8);
  const article = await api("/articles", { title: "Exporting", body });
  await api(`/articles/${article.slug}/publish`, {});
  await owner.goto(`/app/${slug}/settings/email`);
  await owner.getByRole("button", { name: "Get a support address" }).click();
  await expect(owner.getByRole("button", { name: "Copy support address" })).toBeVisible();
  // Answering first by email (Settings → Tuti AI → Answers, its own journey).
  await api("/ai-first", { email: true }, "PATCH");
  const sender = "Sam Sender <e2e-sam-ai-turn@example.com>";

  // Their question: not a request for a person, and the docs answer it.
  await nextDecision({ person: 0.05, reply: 0.9 }, question);
  await nextModelReply(JSON.stringify({ answer: "Go to Settings → Export: it downloads everything as CSV.", sources: ["s1"] }), question);
  await receive(`support@${slug}.${SUPPORT_EMAIL_DOMAIN}`, rawEmail(sender, "Exporting", question));

  const messages = owner.getByRole("list", { name: "Messages" }).getByRole("listitem");
  const meta = owner.locator(".inbox-conversation-meta");
  // The AI answers once the request has answered and its few seconds' wait is over.
  await expect(async () => {
    await owner.goto(`/app/${slug}/inbox/1?view=ai`);
    await expect(messages).toHaveCount(2, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(messages.nth(0)).toContainText(question);
  await expect(messages.nth(1)).toContainText("Go to Settings → Export: it downloads everything as CSV.");
  await expect(messages.nth(1)).toContainText("Sources: Exporting");
  // With no name under messages, the AI's avatar is its sparkles, never an initial a teammate could share.
  await expect(messages.nth(1).locator(".inbox-chat-avatar svg")).toBeVisible();
  await expect(messages.nth(1).locator(".inbox-chat-avatar")).not.toContainText("A");
  await expect(meta.getByText("With AI", { exact: true })).toBeVisible();
  // Not the team's: out of Needs reply.
  await expectMoreView(owner, "With AI 1");
  await checkpoint(owner, "answered-by-the-ai");

  // "A person please": handed to the team, with the AI's summary for them.
  const [{ replyToken }] = await query(`SELECT c."replyToken" FROM conversation c JOIN project p ON p.id = c."projectId" WHERE p.slug = $1 AND c.number = 1`, [slug]);
  const asked = `A person please, about ${slug}`;
  await nextDecision({ person: 0.95, reply: 0.9 }, asked);
  await nextModelReply("They want a person to help them export their data.", asked);
  await receive(`support+${replyToken}@${slug}.${SUPPORT_EMAIL_DOMAIN}`, rawEmail(sender, "Re: Exporting", asked));
  await expect(async () => {
    await owner.goto(`/app/${slug}/inbox/1`);
    await expect(messages).toHaveCount(4, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(messages.nth(2)).toContainText(asked);
  await expect(messages.nth(3)).toContainText("Internal note · AI");
  await expect(messages.nth(3)).toContainText("Summary: They want a person to help them export their data.");
  await expect(meta.locator(".inbox-conversation-state")).toHaveText("Needs reply");
  await expectMoreView(owner, "Needs reply 1");
  await checkpoint(owner, "handed-to-the-team");

  // The team's reply: theirs, with the reply box as on any conversation.
  await owner.getByRole("textbox", { name: "Reply" }).fill("Hi Sam, I'll walk you through it.");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(owner.getByText("Sent", { exact: true })).toBeVisible();
  await expect(messages.nth(4)).toContainText("Hi Sam, I'll walk you through it.");
  await expect(meta.locator(".inbox-conversation-state")).toHaveText("Waiting on user");
  await expect(meta.getByText("With AI", { exact: true })).toHaveCount(0);
});

test("an automated email that needs no reply: the AI closes it with a note for the team saying why, in Closed and its Activity", async ({ browser }, testInfo) => {
  // The AI's turn waits a few seconds for more messages.
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  // The AI answers only where the project has a published article.
  const article = await api("/articles", { title: "Exporting", body: "Settings → Export downloads everything as CSV." });
  await api(`/articles/${article.slug}/publish`, {});
  await owner.goto(`/app/${slug}/settings/email`);
  await owner.getByRole("button", { name: "Get a support address" }).click();
  await expect(owner.getByRole("button", { name: "Copy support address" })).toBeVisible();
  await api("/ai-first", { email: true }, "PATCH");

  // Needs no reply, and automated: the AI says why in a few words.
  const notice = `Congratulations! Your page ${slug} is eligible for verification. Visit the link below to start.\n\nThis is an automated email. Please do not reply.`;
  const reason = "an automated notification from Example Platform about page verification, sent from a no-reply address";
  await nextDecision({ person: 0.01, reply: 0.05 }, slug);
  await nextDecision({ automated: 0.95 }, slug);
  await nextModelReply(reason, slug);
  await receive(`support@${slug}.${SUPPORT_EMAIL_DOMAIN}`, rawEmail("Example Platform <e2e-no-reply@example.com>", "Your page is eligible for verification", notice));

  const messages = owner.getByRole("list", { name: "Messages" }).getByRole("listitem");
  await expect(async () => {
    await owner.goto(`/app/${slug}/inbox/1?view=closed`);
    await expect(messages).toHaveCount(2, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(messages.nth(1)).toContainText("Internal note · AI");
  await expect(messages.nth(1)).toContainText(`No reply needed, so I closed it: ${reason}. It asks nothing of your team.`);
  await expect(owner.locator(".inbox-conversation-meta .inbox-conversation-state")).toHaveText("Closed");
  await expectMoreView(owner, "Closed 1");
  // Its Activity says the AI closed it, and why in its detail.
  const activity = owner.getByRole("complementary", { name: "Conversation details" }).getByRole("region", { name: "Activity" });
  const closed = activity.locator("li[data-step]").last();
  await expect(closed).toHaveText(/^Closed by the AI.*\d\d:\d\d/);
  await closed.getByText("Closed by the AI").click();
  await expect(closed.getByText("No reply needed · an automated email", { exact: true })).toBeVisible();
  await checkpoint(owner, "closed-by-the-ai");
});

test("the AI's answer in the customer's language reads in the team's, what they got a click away", async ({ browser }, testInfo) => {
  // The AI's turn waits a few seconds for more messages.
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  const question = `Wie exportiere ich meine Daten aus Acme ${slug}?`;
  const inEnglish = `How do I export my data from Acme ${slug}?`;
  const body = "Settings → Export downloads everything as CSV.";
  await similar(question, `Exporting\n\n${body}`, 0.8);
  await similar(inEnglish, `Exporting\n\n${body}`, 0.8);
  const article = await api("/articles", { title: "Exporting", body });
  await api(`/articles/${article.slug}/publish`, {});
  await owner.goto(`/app/${slug}/settings/email`);
  await owner.getByRole("button", { name: "Get a support address" }).click();
  await expect(owner.getByRole("button", { name: "Copy support address" })).toBeVisible();
  await api("/ai-first", { email: true }, "PATCH");

  // Their question, translated for the team (Translate conversations is on by default); then the AI's answer in German,
  // translated for the team once it's in.
  await nextDecision({ needs_translation: 0.99, own_words: 0.99 }, question);
  await nextModelReply(JSON.stringify({ language: "de", segments: { "1": inEnglish } }), question);
  await nextDecision({ person: 0.05, reply: 0.9 }, question);
  await nextModelReply(JSON.stringify({ answer: "Gehen Sie zu Einstellungen → Export.", sources: ["s1"] }), question);
  await nextModelReply(JSON.stringify({ segments: { "1": "Go to Settings → Export.<br/><br/>Sources: Exporting (<x1/>)" } }), "Gehen Sie zu Einstellungen");
  await receive(`support@${slug}.${SUPPORT_EMAIL_DOMAIN}`, rawEmail("Kai Kunde <e2e-kai-ai-turn@example.com>", "Export", question));

  const answer = owner.getByRole("list", { name: "Messages" }).getByRole("listitem").nth(1);
  await expect(async () => {
    await owner.goto(`/app/${slug}/inbox/1?view=ai`);
    await expect(answer).toContainText("Sent in Deutsch", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(answer).toContainText("Go to Settings → Export.");
  await checkpoint(owner, "ai-answer-in-team-language");
  await answer.getByRole("button", { name: "Show as sent" }).click();
  await expect(answer).toContainText("Gehen Sie zu Einstellungen → Export.");
  await answer.getByRole("button", { name: "Show in your language" }).click();
  await expect(answer).toContainText("Go to Settings → Export.");
});
