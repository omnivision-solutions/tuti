import { prisma } from "@tuti/db";
import { handlers } from "@tuti/jobs";
import { expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";

import { getAiFirst, updateAiFirst } from "./operations/ai-first";
import { getConversationActivity } from "./operations/conversation-activity";
import { mailSubdomain } from "./inbound";
import { notifyInboxNow, subscribeInbox } from "./live";
import { addMessage, createConversation } from "./operations/conversations";

/**
 * The `close-answered` job: a conversation the AI has and answered last closes once its answer has had no reply for the
 * project's days (Settings → Tuti AI → Answers), said in its Activity; the customer writing opens it again, with the AI.
 */

const DAY = 86_400_000;
const quiet = { info: () => {}, warn: () => {} };
const run = () => handlers.closeAnswered({}, quiet);

test("closes what the AI answered last after the project's days with no reply, and nothing else", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const projectId = project.id;
  await prisma.project.update({ where: { id: projectId }, data: { supportInbox: true } });
  const admin = { actor: { kind: "user" as const, userId: owner.id }, projectId };

  /** A conversation the AI has, its messages as given (the last `ago` before now, the others a minute apart before it). */
  async function conversation(ago: number, authors: ("USER" | "AI" | "NOTE")[] = ["AI"], data: Parameters<typeof prisma.conversation.update>[0]["data"] = {}) {
    const { number } = await call(createConversation, admin, { email: `e2e-${authors.join("-").toLowerCase()}-${ago}@example.com`, body: "How do I export?" });
    const { id } = await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId, number } }, select: { id: true } });
    for (const author of authors) {
      await addMessage(id, projectId, author === "NOTE" ? { author: "TEAM", authorId: owner.id, channel: "APP", body: "Checked", note: true } : { author, authorId: null, channel: "EMAIL", body: "Settings → Export" });
    }
    // Backdated, the newest `ago` ago, as the app keeps `lastMessageAt` (its newest that isn't a note).
    const messages = await prisma.conversationMessage.findMany({ where: { conversationId: id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } });
    for (const [i, message] of messages.entries()) {
      await prisma.conversationMessage.update({ where: { id: message.id }, data: { createdAt: new Date(Date.now() - ago - i * 60_000) } });
    }
    // The AI's answers emailed, as the sender leaves them.
    await prisma.conversationMessage.updateMany({ where: { conversationId: id, author: "AI" }, data: { emailStatus: "SENT" } });
    const spoken = await prisma.conversationMessage.findFirstOrThrow({ where: { conversationId: id, note: false }, orderBy: { createdAt: "desc" } });
    await prisma.conversation.update({ where: { id }, data: { handledBy: "AI", status: "OPEN", pathDueAt: null, lastMessageAt: spoken.createdAt, ...data } });
    return { id, number };
  }
  const status = async ({ id }: { id: string }) => (await prisma.conversation.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
  const activity = async ({ number }: { number: number }) => (await call(getConversationActivity, admin, { number, limit: 100 })).events.map((event) => [event.who, event.text].filter(Boolean).join(" "));

  // On for every project, after 3 days.
  expect(await call(getAiFirst, admin, {})).toMatchObject({ closeAfterDays: 3 });
  const answered = await conversation(3 * DAY + 60_000);
  // A note after the AI's answer isn't a reply.
  const noted = await conversation(4 * DAY, ["AI", "NOTE"]);
  const recent = await conversation(2 * DAY);
  const replied = await conversation(4 * DAY, ["AI", "USER"]);
  const teams = await conversation(4 * DAY, ["AI"], { handledBy: "TEAM" });
  const spam = await conversation(4 * DAY, ["AI"], { spam: true });
  const held = await conversation(4 * DAY, ["AI"], { spamHeldAt: new Date() });
  const due = await conversation(4 * DAY, ["AI"], { pathDueAt: new Date() });
  // Its answer's email failed, or hasn't gone yet (the project's email paused): they never got it.
  const failed = await conversation(4 * DAY);
  await prisma.conversationMessage.updateMany({ where: { conversationId: failed.id, author: "AI" }, data: { emailStatus: "FAILED" } });
  const unsent = await conversation(4 * DAY);
  await prisma.conversationMessage.updateMany({ where: { conversationId: unsent.id, author: "AI" }, data: { emailStatus: null } });
  // Seen in the widget before it was emailed: they got it. Seen only an hour ago: counted from then.
  const seen = await conversation(4 * DAY);
  await prisma.conversationMessage.updateMany({ where: { conversationId: seen.id, author: "AI" }, data: { emailStatus: null, seenAt: new Date(Date.now() - 4 * DAY) } });
  const seenLate = await conversation(4 * DAY);
  await prisma.conversationMessage.updateMany({ where: { conversationId: seenLate.id, author: "AI" }, data: { emailStatus: null, seenAt: new Date(Date.now() - 3_600_000) } });
  // Written 4 days ago, held back (the project's email paused), emailed now by the sender: counted from now.
  const sentLate = await conversation(4 * DAY, ["AI"], { emailVerified: true });
  await prisma.conversationMessage.updateMany({ where: { conversationId: sentLate.id, author: "AI" }, data: { emailStatus: null, requestId: "their-question" } });
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email");
  await mailSubdomain(projectId);
  await handlers.sendConversationReplies({}, quiet);
  vi.unstubAllEnvs();
  expect(mailbox.emails.filter((email) => email.to.includes(`e2e-ai-${4 * DAY}@example.com`))).toHaveLength(1);
  // Snoozed: its snooze goes with it, as a teammate's close does.
  const snoozed = await conversation(4 * DAY, ["AI"], { snoozedUntil: new Date(Date.now() + DAY), snoozedAt: new Date() });
  const sample = await conversation(4 * DAY, ["AI"], { sample: true });
  const messages = await prisma.conversationMessage.count({ where: { projectId } });

  // Open pages hear of each one closing, as of a teammate's close. (NOTIFYs arrive in order: a marker after the run is
  // heard after it.)
  const heard: string[] = [];
  const stop = subscribeInbox((change) => change.projectId === projectId && !!heard.push(change.conversationId), () => {});
  try {
    await vi.waitFor(async () => {
      await notifyInboxNow({ projectId, conversationId: "connected", userId: null, visitorHash: null });
      expect(heard).toContain("connected");
    });
    // A run while another holds one of them (an overlapping run, or a message landing): it closes the rest, and skips that one.
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "conversation" WHERE "id" = ${answered.id} FOR UPDATE`;
      expect(await run()).toEqual({ closed: 3 });
    });
    expect(await status(answered)).toBe("OPEN");
    await notifyInboxNow({ projectId, conversationId: "marker", userId: null, visitorHash: null });
    await vi.waitFor(() => expect(heard).toContain("marker"));
    expect(heard.filter((id) => id !== "connected" && id !== "marker").sort()).toEqual([noted.id, seen.id, snoozed.id].sort());
  } finally {
    stop();
  }
  // Let go, the next run closes it, once.
  expect(await run()).toEqual({ closed: 1 });
  expect(await run()).toEqual({ closed: 0 });
  expect([await status(answered), await status(noted), await status(seen), await status(snoozed)]).toEqual(["CLOSED", "CLOSED", "CLOSED", "CLOSED"]);
  expect((await prisma.conversation.findUniqueOrThrow({ where: { id: snoozed.id } })).snoozedUntil).toBeNull();
  for (const left of [recent, replied, teams, spam, held, due, failed, unsent, seenLate, sentLate, sample]) {
    expect(await status(left)).not.toBe("CLOSED");
  }
  // Said once in its Activity; nothing written to the customer, and nothing for the team to hear of.
  expect((await activity(answered)).filter((row) => row.startsWith("Closed"))).toEqual(["Closed · no reply 3 days after the AI's answer"]);
  expect(await prisma.conversationMessage.count({ where: { projectId } })).toBe(messages);

  // Set to a day: the recent one closes, said as a day.
  expect(await call(updateAiFirst, admin, { closeAfterDays: 1 })).toMatchObject({ closeAfterDays: 1 });
  expect(await run()).toEqual({ closed: 1 });
  expect((await activity(recent))[0]).toBe("Closed · no reply 1 day after the AI's answer");

  // Never: nothing closes.
  expect(await call(updateAiFirst, admin, { closeAfterDays: null })).toMatchObject({ closeAfterDays: null });
  const kept = await conversation(30 * DAY);
  expect(await run()).toEqual({ closed: 0 });
  expect(await status(kept)).toBe("OPEN");

  // The customer writing again opens it, still with the AI.
  await addMessage(answered.id, projectId, { author: "USER", authorId: null, channel: "EMAIL", body: "Thanks, one more thing" });
  expect(await prisma.conversation.findUniqueOrThrow({ where: { id: answered.id }, select: { status: true, handledBy: true } })).toEqual({ status: "OPEN", handledBy: "AI" });
});
