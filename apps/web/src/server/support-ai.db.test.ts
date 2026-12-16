import { prisma } from "@tuti/db";
import { articleChunkText } from "@tuti/shared";
import { creditsOn, type ModelFake, type OpenAIFake, type S3Fake, startModelFake, startS3Fake } from "@tuti/testkit";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";

import { createConversation, getConversation, replyToConversation } from "./operations/conversations";
import { createArticle, publishArticle, unpublishArticle } from "./operations/docs";
import { upsertProjectUser } from "./project-users";
import { getSupportSettings, updateSupportSettings } from "./operations/support";
import { suggestReply, summarizeConversation } from "./operations/support-ai";

/** The support inbox's AI (docs/plan.md, Support inbox, item 12): a reply drafted from the docs, and summaries: two roles, both metered as the `support` feature. */

let openai: OpenAIFake;
let model: ModelFake;
let s3: S3Fake;
beforeAll(async () => {
  [model, s3] = await Promise.all([startModelFake(), startS3Fake()]);
  openai = model.embeddings;
});
afterAll(() => Promise.all([openai.close(), model.close(), s3.close()]));
beforeEach(() => {
  // The decision model says the sections found answer it (docs-ask.db.test.ts owns when it says they don't).
  model.otherwiseDecide({ answerable: 0.9 }, "");
  for (const [name, value] of Object.entries({ ...model.env, ...s3.env })) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("TUTI_CONFIG", "");
});
afterEach(() => {
  model.requests.length = 0;
  model.done();
});

const QUESTION = "How do I add a colleague?";
/** A unit vector with exactly `similarity` to the question's (cosine). */
const along = (similarity: number) => [similarity, Math.sqrt(1 - similarity ** 2)];

async function setup() {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  return { owner, project, team };
}

/** Publishes an article whose only section is this similar to what's asked. */
async function write(team: Awaited<ReturnType<typeof setup>>["team"], title: string, text: string, similarity: number) {
  openai.setVector(articleChunkText(title, { heading: "", text }), along(similarity));
  const article = await call(createArticle, team, { title, body: text });
  await call(publishArticle, team, { slug: article.slug });
  return article.slug;
}

test("a reply drafted from the docs to what they asked since the team's last reply, with the articles' links; charged as support", async () => {
  const { project, team } = await setup();
  const slug = await write(team, "Inviting your team", "Owners and admins invite people from the Team page.", 0.8);
  // The other project's article would rank first if retrieval crossed projects.
  const other = await setup();
  await write(other.team, "Other tenant", "Use the violet invitation code.", 1);
  await call(createConversation, team, { email: "e2e-sam@example.com", body: "Hello there" });
  await call(replyToConversation, team, { number: 1, body: "Hi! How can we help?" });
  await prisma.conversationMessage.create({
    data: { projectId: project.id, conversationId: (await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } })).id, author: "USER", channel: "EMAIL", body: QUESTION },
  });
  openai.setVector(QUESTION, along(1));
  model.reply(JSON.stringify({ answer: "Owners and admins invite people from the Team page.", sources: ["s1"] }));

  const suggested = await call(suggestReply, team, { number: 1 });
  expect(suggested.status).toBe("suggested");
  expect(suggested.draft).toMatch(new RegExp(`^Owners and admins invite people from the Team page\\.\\n\\n- Inviting your team: .*/help/${slug}$`));
  // Asked with what's still open (not "Hello there", which the team answered), and only from the docs.
  const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { question: string };
  expect(sent.question).toBe(QUESTION);
  expect(JSON.stringify(model.requests)).not.toMatch(/violet invitation code|e2e-sam@example\.com/i);
  expect(model.requests[0]!.system).toContain("Answer only with what the sections say");
  expect(await prisma.aiUsage.findMany({ where: { projectId: project.id }, select: { feature: true } })).toEqual([{ feature: "support" }, { feature: "support" }]);
  // Nothing was sent or added: it's a draft.
  expect(await prisma.conversationMessage.count({ where: { projectId: project.id } })).toBe(3);
});

test("a draft is written to the customer about their own case: their app's properties go with it, only for someone Tuti knows is them", async () => {
  const { project, team } = await setup();
  await write(team, "Limits", "Tier 1 takes files up to 2 hours; Tier 3 up to 10 hours.", 0.8);
  await upsertProjectUser(project.id, "user-42", { name: "Sam", email: "e2e-sam@example.com", properties: { plan: "Tier 1", seats: 3 } });
  openai.setVector(QUESTION, along(1));
  // Writing from their address without being them (signed out, by email): no properties, though the Inbox shows them as a hint.
  await call(createConversation, team, { email: "e2e-sam@example.com", body: QUESTION });
  model.reply(JSON.stringify({ answer: "Files up to 2 hours on Tier 1.", sources: ["s1"] }));
  expect((await call(suggestReply, team, { number: 1 })).status).toBe("suggested");
  expect(model.requests[0]!.user).not.toContain('"customer"');
  expect(model.requests[0]!.system).toContain("never mention the docs");

  // Signed in as them (the widget's SSO): their properties, as the Inbox labels and formats them.
  const userId = (await prisma.ssoIdentity.findFirstOrThrow({ where: { projectId: project.id, externalId: "user-42" } })).userId;
  await prisma.conversation.update({ where: { projectId_number: { projectId: project.id, number: 1 } }, data: { userId, email: null } });
  model.reply(JSON.stringify({ answer: "Your plan takes files up to 2 hours.", sources: ["s1"] }));
  expect((await call(suggestReply, team, { number: 1 })).status).toBe("suggested");
  const sent = JSON.parse(model.requests[1]!.user.slice(model.requests[1]!.user.indexOf("{"))) as { customer?: Record<string, string> };
  expect(sent.customer).toEqual({ Plan: "Tier 1", Seats: "3" });

  // A Tuti account with their address (emailing from it, its domain proved): the app user's properties once the address
  // is verified, none before.
  const account = await signUp("Sam", "e2e-sam@example.com");
  await prisma.conversation.update({ where: { projectId_number: { projectId: project.id, number: 1 } }, data: { userId: account.id } });
  const customerSent = async () => {
    model.reply(JSON.stringify({ answer: "Your plan takes files up to 2 hours.", sources: ["s1"] }));
    expect((await call(suggestReply, team, { number: 1 })).status).toBe("suggested");
    const user = model.requests.at(-1)!.user;
    return (JSON.parse(user.slice(user.indexOf("{"))) as { customer?: Record<string, string> }).customer;
  };
  expect(await customerSent()).toEqual({ Plan: "Tier 1", Seats: "3" });
  await prisma.user.update({ where: { id: account.id }, data: { emailVerified: false } });
  expect(await customerSent()).toBeUndefined();
});

test("when nothing in the docs is close to what they asked, no draft, and the AI isn't asked", async () => {
  const { team } = await setup();
  await write(team, "Exports", "Download a CSV of your posts.", 0.1);
  await call(createConversation, team, { email: "e2e-sam@example.com", body: QUESTION });
  openai.setVector(QUESTION, along(1));
  expect(await call(suggestReply, team, { number: 1 })).toEqual({ status: "no_answer", draft: null });
  expect(model.requests).toEqual([]);
});

test("with the team's notes, a draft says what they ask for, though the docs don't cover it: no links, and off-limits topics don't stop it", async () => {
  const { project, team } = await setup();
  await write(team, "Exports", "Download a CSV of your posts.", 0.1);
  await prisma.project.update({ where: { id: project.id }, data: { assistantOffLimits: ["outages"] } });
  await call(createConversation, team, { email: "e2e-sam@example.com", body: QUESTION });
  openai.setVector(QUESTION, along(1));
  const notes = "Say sorry, we're looking into it and will write back today";
  model.reply(JSON.stringify({ answer: "Sorry about this! We're looking into it and will write back today.", sources: [] }));

  expect(await call(suggestReply, team, { number: 1, instructions: `  ${notes}\n` })).toEqual({
    status: "suggested",
    draft: "Sorry about this! We're looking into it and will write back today.",
  });
  // The notes go to the model as the team's (trimmed), with what they asked, under the notes' rules, not the docs-only ones.
  const sent = JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { question: string; teamNotes: string; sections: unknown[]; teamSettings?: object };
  expect(sent).toMatchObject({ question: QUESTION, teamNotes: notes, sections: [] });
  expect(sent.teamSettings).toBeUndefined();
  expect(model.requests[0]!.system).toContain("state what they state even where the sections don't");
  expect(model.requests[0]!.system).not.toContain("Answer only with what the sections say");
  // An empty answer from notes is the model failing, not the docs: try again.
  model.reply(JSON.stringify({ answer: "", sources: [] }));
  expect(await call(suggestReply, team, { number: 1, instructions: notes })).toEqual({ status: "failed", draft: null });
  // Blank notes are no notes: the docs alone, which don't cover it.
  expect(await call(suggestReply, team, { number: 1, instructions: "   " })).toEqual({ status: "no_answer", draft: null });
});

test("with the team's notes, the docs are searched for them too, and an article that helps is cited and linked", async () => {
  const { team } = await setup();
  const slug = await write(team, "Reconnecting Dropbox", "Open Settings → Integrations and reconnect Dropbox.", 0.8);
  await call(createConversation, team, { email: "e2e-sam@example.com", body: QUESTION });
  const notes = "Tell them how to reconnect Dropbox, and that we're checking our side too";
  // What they asked alone is nothing like the article; with the notes, it's close.
  openai.setVector(QUESTION, [-0.6, 0.8]);
  openai.setVector(`${QUESTION}\n\n${notes}`, along(1));
  model.reply(JSON.stringify({ answer: "Reconnect Dropbox in Settings → Integrations. We're checking our side too.", sources: ["s1"] }));

  const suggested = await call(suggestReply, team, { number: 1, instructions: notes });
  expect(suggested.draft).toMatch(new RegExp(`^Reconnect Dropbox in Settings → Integrations\\. We're checking our side too\\.\\n\\n- Reconnecting Dropbox: .*/help/${slug}$`));
});

test("with the team's notes, a docs search that fails still drafts from them, and an article unpublished while it wrote fails the draft", async () => {
  const { team } = await setup();
  const slug = await write(team, "Inviting your team", "Owners and admins invite people from the Team page.", 0.8);
  await call(createConversation, team, { email: "e2e-sam@example.com", body: QUESTION });
  const notes = "Say we'll add them for you today";
  openai.setVector(`${QUESTION}\n\n${notes}`, along(1));
  // The search failing (without notes: `failed`) leaves the draft to the notes.
  openai.failNext();
  model.reply(JSON.stringify({ answer: "We'll add them for you today.", sources: [] }));
  expect(await call(suggestReply, team, { number: 1, instructions: notes })).toEqual({ status: "suggested", draft: "We'll add them for you today." });
  // The article it cites gone while it wrote: no draft, and it's the AI's try that failed, not the docs.
  model.reply(JSON.stringify({ answer: "Owners and admins invite people from the Team page.", sources: ["s1"] }), () => call(unpublishArticle, team, { slug }));
  expect(await call(suggestReply, team, { number: 1, instructions: notes })).toEqual({ status: "failed", draft: null });
});

test("a screenshot is read with what they asked: the docs are searched with what it shows, and the draft is written seeing it", async () => {
  const { project, team } = await setup();
  await write(team, "Limits", "Files up to 10 hours long are transcribed.", 0.8);
  // Alone, their words are far from the article: what's asked is in the screenshot.
  const asked = "My file is 5 hours long. Yet I get this error.";
  await call(createConversation, team, { email: "e2e-sam@example.com", body: asked });
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, author: "USER" } });
  const png = await sharp({ create: { width: 100, height: 50, channels: 3, background: "#ffffff" } }).png().toBuffer();
  const key = `attachments/${project.id}/error.png`;
  s3.objects.set(key, { body: png, contentType: "image/png" });
  await prisma.conversationAttachment.create({ data: { projectId: project.id, messageId: message.id, key, filename: "error.png", contentType: "image/png", size: png.byteLength } });
  const seen = "File too long. Maximum supported media duration is 10 hours.";
  openai.setVector(`${asked}\n\n${seen}`, along(1));
  model.reply(seen);
  model.reply(JSON.stringify({ answer: "Files up to 10 hours long are transcribed.", sources: ["s1"] }));

  expect((await call(suggestReply, team, { number: 1 })).status).toBe("suggested");
  expect(model.requests.map((request) => request.images)).toEqual([[expect.stringMatching(/^data:image\/jpeg;base64,/)], [expect.stringMatching(/^data:image\/jpeg;base64,/)]]);
  expect(model.requests[1]!.user).toContain("The user attached an image to it");
  expect(await prisma.aiUsage.findMany({ where: { projectId: project.id }, select: { feature: true } })).toEqual([{ feature: "support" }, { feature: "support" }, { feature: "support" }]);
});

test("an image that can't be read leaves the draft to their text", async () => {
  const { project, team } = await setup();
  await write(team, "Inviting your team", "Owners and admins invite people from the Team page.", 0.8);
  await call(createConversation, team, { email: "e2e-sam@example.com", body: QUESTION });
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, author: "USER" } });
  // Nothing stored behind it: reading it fails.
  await prisma.conversationAttachment.create({ data: { projectId: project.id, messageId: message.id, key: `attachments/${project.id}/lost.png`, filename: "lost.png", contentType: "image/png", size: 10 } });
  openai.setVector(QUESTION, along(1));
  model.reply(JSON.stringify({ answer: "Owners and admins invite people from the Team page.", sources: ["s1"] }));
  expect((await call(suggestReply, team, { number: 1 })).status).toBe("suggested");
  expect(model.requests.map((request) => request.images)).toEqual([undefined]);
});

test("a model that can't read the images drafts from the text, without them", async () => {
  const { project, team } = await setup();
  await write(team, "Inviting your team", "Owners and admins invite people from the Team page.", 0.8);
  await call(createConversation, team, { email: "e2e-sam@example.com", body: QUESTION });
  const message = await prisma.conversationMessage.findFirstOrThrow({ where: { projectId: project.id, author: "USER" } });
  const png = await sharp({ create: { width: 100, height: 50, channels: 3, background: "#ffffff" } }).png().toBuffer();
  const key = `attachments/${project.id}/error.png`;
  s3.objects.set(key, { body: png, contentType: "image/png" });
  await prisma.conversationAttachment.create({ data: { projectId: project.id, messageId: message.id, key, filename: "error.png", contentType: "image/png", size: png.byteLength } });
  openai.setVector(QUESTION, along(1));
  model.fail(400);
  model.reply(JSON.stringify({ answer: "Owners and admins invite people from the Team page.", sources: ["s1"] }));
  expect((await call(suggestReply, team, { number: 1 })).status).toBe("suggested");
  expect(model.requests.at(-1)!.images).toBeUndefined();
});

test("when the decision model says the docs found don't answer it, no draft, and the draft model isn't asked", async () => {
  const { team } = await setup();
  await write(team, "Exports", "Download a CSV of your posts.", 0.8);
  await call(createConversation, team, { email: "e2e-sam@example.com", body: QUESTION });
  openai.setVector(QUESTION, along(1));
  model.decide({ answerable: 0.1 }, QUESTION);
  expect(await call(suggestReply, team, { number: 1 })).toEqual({ status: "no_answer", draft: null });
  expect(model.requests).toEqual([]);
});

test("an article unpublished while the AI wrote isn't in a draft: no draft then", async () => {
  const { team } = await setup();
  const slug = await write(team, "Inviting your team", "Owners and admins invite people from the Team page.", 0.8);
  await call(createConversation, team, { email: "e2e-sam@example.com", body: QUESTION });
  openai.setVector(QUESTION, along(1));
  model.reply(JSON.stringify({ answer: "Owners and admins invite people from the Team page.", sources: ["s1"] }), () => call(unpublishArticle, team, { slug }));
  expect(await call(suggestReply, team, { number: 1 })).toEqual({ status: "no_answer", draft: null });
});

test("out of credits: no draft, and summaries are refused saying so", async () => {
  vi.stubEnv("TUTI_CONFIG", creditsOn());
  const { team } = await setup();
  await write(team, "Inviting your team", "Owners and admins invite people from the Team page.", 0.8);
  await call(createConversation, team, { email: "e2e-sam@example.com", body: QUESTION });
  openai.setVector(QUESTION, along(1));
  expect(await call(suggestReply, team, { number: 1 })).toEqual({ status: "unavailable", draft: null });
  await expect(call(summarizeConversation, team, { number: 1 })).rejects.toMatchObject({ status: 402, message: "This project is out of credits" });
  expect(model.requests).toEqual([]);
});

test("drafts and summaries are two roles: each uses the model the project picked for it, and both are charged as support", async () => {
  const { project, team } = await setup();
  await write(team, "Inviting your team", "Owners and admins invite people from the Team page.", 0.8);
  await prisma.project.update({ where: { id: project.id }, data: { aiLevels: { support: "custom" }, aiModels: { support_draft: "acme/drafter", support_summary: "acme/summariser" } } });
  await call(createConversation, team, { email: "e2e-sam@example.com", body: QUESTION });
  openai.setVector(QUESTION, along(1));
  model.reply(JSON.stringify({ answer: "From the Team page.", sources: ["s1"] }));
  expect((await call(suggestReply, team, { number: 1 })).status).toBe("suggested");
  model.reply("They asked how to add a colleague.");
  await call(summarizeConversation, team, { number: 1 });

  expect(model.requests.map((request) => request.model)).toEqual(["acme/drafter", "acme/summariser"]);
  expect(await prisma.aiUsage.findMany({ where: { projectId: project.id }, select: { feature: true } })).toEqual([{ feature: "support" }, { feature: "support" }, { feature: "support" }]);
});

test("a summary is added as the AI's note: only the team sees it, and the status doesn't move", async () => {
  const { team } = await setup();
  await call(createConversation, team, { email: "e2e-sam@example.com", body: "My October invoice is missing." });
  await call(replyToConversation, team, { number: 1, body: "Looking into it." });
  await call(replyToConversation, team, { number: 1, body: "Billing was on the old plan.", note: true });
  model.reply("They can't find their October invoice; the team is checking with billing.");

  expect(await call(summarizeConversation, team, { number: 1 })).toMatchObject({ body: "Summary: They can't find their October invoice; the team is checking with billing." });
  const conversation = await call(getConversation, team, { number: 1 });
  expect(conversation.status).toBe("waiting");
  expect(conversation.messages.at(-1)).toMatchObject({ author: "ai", note: true, body: expect.stringContaining("Summary:") });
  // The model got the whole conversation, the team's note included, without contact details.
  expect(JSON.stringify(model.requests).toLowerCase()).not.toContain("e2e-sam@example.com");
  const sent = JSON.parse(model.requests[0]!.user) as { messages: { from: string; teamNote?: true; text: string }[] };
  expect(sent.messages).toEqual([
    { from: "user", text: "My October invoice is missing." },
    { from: "team", text: "Looking into it." },
    { from: "team", teamNote: true, text: "Billing was on the old plan." },
  ]);
});

test("drafts follow AI answers' instructions, then a project's drafts-only ones, which can be shortened or emptied but take no new text; a summary carries neither", async () => {
  const { project, team } = await setup();
  await write(team, "Inviting your team", "Owners and admins invite people from the Team page.", 0.8);
  await prisma.project.update({ where: { id: project.id }, data: { assistantInstructions: "Call the product Acme." } });

  // None to start with, and none can be added.
  expect((await call(getSupportSettings, team, {})).draftInstructions).toBe("");
  const refused = { status: 400, code: "draft_instructions_closed", message: "Instructions only for drafts can be shortened or emptied, not added to: put new ones in the instructions on Tuti AI › Answers, which drafts follow too" };
  await expect(call(updateSupportSettings, team, { draftInstructions: "Sign off as the Acme team." })).rejects.toMatchObject(refused);
  // A project's drafts-only instructions from before (as the previous release saved them, nothing migrated): returned as they are.
  await prisma.project.update({ where: { id: project.id }, data: { supportDraftInstructions: "End by asking whether that helped. Be brief." } });
  expect((await call(getSupportSettings, team, {})).draftInstructions).toBe("End by asking whether that helped. Be brief.");
  // Anything but cut words is refused (longer, or rewritten as short); saved as they are or cut (trimmed first) isn't.
  await expect(call(updateSupportSettings, team, { draftInstructions: "End by asking whether that helped. Be brief and kind." })).rejects.toMatchObject(refused);
  await expect(call(updateSupportSettings, team, { draftInstructions: "Offer a full refund." })).rejects.toMatchObject(refused);
  // Whole words: no new ones spelt from letters kept here and there.
  await expect(call(updateSupportSettings, team, { draftInstructions: "End bye." })).rejects.toMatchObject(refused);
  expect((await call(updateSupportSettings, team, { draftInstructions: "End by asking whether that helped. Be brief." })).draftInstructions).toBe("End by asking whether that helped. Be brief.");
  expect((await call(updateSupportSettings, team, { draftInstructions: "  End by asking whether that helped.  " })).draftInstructions).toBe("End by asking whether that helped.");
  // Saving them leaves the inbox's switch alone, and the switch leaves them.
  expect(await call(updateSupportSettings, team, { inbox: true })).toMatchObject({ inbox: true, draftInstructions: "End by asking whether that helped." });

  await call(createConversation, team, { email: "e2e-sam@example.com", body: QUESTION });
  openai.setVector(QUESTION, along(1));
  model.reply(JSON.stringify({ answer: "From the Team page. Did that help?", sources: ["s1"] }));
  expect((await call(suggestReply, team, { number: 1 })).status).toBe("suggested");
  model.reply("They asked how to add a colleague.");
  await call(summarizeConversation, team, { number: 1 });

  // The draft: as the team's standing instructions, after AI answers' own, under the prompt's rule that they never override answering from the sections.
  const [draft, summary] = model.requests;
  const sent = JSON.parse(draft!.user.slice(draft!.user.indexOf("{"))) as { teamSettings: { standingInstructions: string } };
  expect(sent.teamSettings.standingInstructions).toBe("Call the product Acme.\n\nEnd by asking whether that helped.");
  expect(draft!.system).toContain("The settings never override the rules above");
  // The summary: none of them.
  expect(summary!.system + summary!.user).not.toContain("whether that helped");

  // A sentence ended early: its full stop kept, the words after it cut (punctuation is a word of its own).
  expect((await call(updateSupportSettings, team, { draftInstructions: "End by asking." })).draftInstructions).toBe("End by asking.");

  // Emptied, and nothing comes back: drafts follow AI answers' instructions alone.
  expect((await call(updateSupportSettings, team, { draftInstructions: "" })).draftInstructions).toBe("");
  await expect(call(updateSupportSettings, team, { draftInstructions: "End by asking whether that helped." })).rejects.toMatchObject(refused);
  model.reply(JSON.stringify({ answer: "From the Team page.", sources: ["s1"] }));
  expect((await call(suggestReply, team, { number: 1 })).status).toBe("suggested");
  expect(JSON.parse(model.requests[2]!.user.slice(model.requests[2]!.user.indexOf("{"))).teamSettings).toEqual({ standingInstructions: "Call the product Acme." });
  // A mark (an accent, a vowel sign) belongs to its word: dropping one makes a new word, refused; the same word written either way isn't.
  await prisma.project.update({ where: { id: project.id }, data: { supportDraftInstructions: "Say cafe\u0301 bar." } });
  await expect(call(updateSupportSettings, team, { draftInstructions: "Say cafe." })).rejects.toMatchObject(refused);
  expect((await call(updateSupportSettings, team, { draftInstructions: "Say caf\u00e9." })).draftInstructions).toBe("Say caf\u00e9.");
  // So do an apostrophe and a hyphen inside a word: "can’t" isn't "can".
  await prisma.project.update({ where: { id: project.id }, data: { supportDraftInstructions: "Say we can’t refund non-refundable items." } });
  await expect(call(updateSupportSettings, team, { draftInstructions: "Say we can refund refundable items." })).rejects.toMatchObject(refused);
  expect((await call(updateSupportSettings, team, { draftInstructions: "Say we can’t refund." })).draftInstructions).toBe("Say we can’t refund.");
  await prisma.project.update({ where: { id: project.id }, data: { supportDraftInstructions: "Skip non\u2011refundable items." } });
  await expect(call(updateSupportSettings, team, { draftInstructions: "Skip refundable items." })).rejects.toMatchObject(refused);
});

test("where the project translates conversations, a reply is drafted from their messages' translations, in the team's language", async () => {
  const { project, team } = await setup();
  await write(team, "Inviting your team", "Owners and admins invite people from the Team page.", 0.8);
  const GERMAN = "Wie füge ich eine Kollegin hinzu?";
  await call(createConversation, team, { email: "e2e-sam@example.com", body: GERMAN });
  // As the translate-message job leaves it (docs/plan.md L22).
  await prisma.conversationMessage.updateMany({ where: { projectId: project.id, author: "USER" }, data: { teamText: QUESTION, language: "de" } });
  await prisma.project.update({ where: { id: project.id }, data: { translateConversations: true } });
  openai.setVector(QUESTION, along(1));
  model.reply(JSON.stringify({ answer: "Owners and admins invite people from the Team page.", sources: ["s1"] }));
  expect((await call(suggestReply, team, { number: 1 })).status).toBe("suggested");
  // Asked (and searched) in the team's language: the draft is in it, and goes out translated like a typed reply.
  expect((JSON.parse(model.requests[0]!.user.slice(model.requests[0]!.user.indexOf("{"))) as { question: string }).question).toBe(QUESTION);

  // Translation off: their own words, as before.
  await prisma.project.update({ where: { id: project.id }, data: { translateConversations: false } });
  openai.setVector(GERMAN, along(1));
  model.reply(JSON.stringify({ answer: "Owners and admins invite people from the Team page.", sources: ["s1"] }));
  await call(suggestReply, team, { number: 1 });
  expect((JSON.parse(model.requests[1]!.user.slice(model.requests[1]!.user.indexOf("{"))) as { question: string }).question).toBe(GERMAN);
});
