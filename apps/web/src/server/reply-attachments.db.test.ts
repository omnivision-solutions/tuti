import { attachmentPreviewKey } from "@tuti/content/media";
import { prisma } from "@tuti/db";
import { handlers } from "@tuti/jobs";
import { type S3Fake, startS3Fake } from "@tuti/testkit";
import { startSmtpFake } from "@tuti/testkit/smtp";
import { TRPCError } from "@trpc/server";
import { afterAll, beforeAll, beforeEach, expect, onTestFinished, test, vi } from "vitest";

import { widgetToken } from "@/server/auth/widget-session";
import { call } from "@/test/call";
import { actAs as signIn, addMember, callerAs, createProject, signUp, type TestUser } from "@/test/helpers";
import { postEmail, rawEmail } from "@/test/inbound";
import { mailbox } from "@/test/mailbox";

import { mailSubdomain, supportAddress } from "./inbound";
import { getConversation, replyToConversation } from "./operations/conversations";
import { OperationError } from "./operations/define";
import { upsertProjectUser } from "./project-users";
import { widgetConversation, widgetStartConversation } from "@/test/widget-messages";

/** Who the reply box's calls below act as. */
let acting: TestUser | null = null;
const actAs = (user: TestUser | null) => {
  acting = user;
  signIn(user);
};

/** A call from the reply box, through tRPC: what it returns, or the refusal's message. */
async function fromReplyBox<T>(run: (caller: Awaited<ReturnType<typeof callerAs>>) => Promise<T>): Promise<T | { error: string }> {
  try {
    return await run(await callerAs(acting));
  } catch (error) {
    if (error instanceof TRPCError && error.cause instanceof OperationError) {
      return { error: error.message };
    }
    throw error;
  }
}
const uploadReplyAttachment = (slug: string, file: { filename: string; contentType: string; size: number }) => fromReplyBox((caller) => caller.conversations.upload({ project: slug, ...file }));
const replyInConversation = async (slug: string, number: number, body: string, note: boolean, attachments: string[]) => {
  const sent = await fromReplyBox((caller) => caller.conversations.reply({ project: slug, number, body, note, ...(attachments.length > 0 && { attachments }) }));
  return "error" in sent ? sent : {};
};

/** The team's attachments in replies (docs/plan.md, Support inbox, item 9): uploaded, sent with the reply, emailed as attachments. */

const DOMAIN = "tuti.email";
const MB = 1024 * 1024;
let s3: S3Fake;
beforeAll(async () => {
  s3 = await startS3Fake();
});
afterAll(() => s3.close());

beforeEach(() => {
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
  for (const [name, value] of Object.entries(s3.env)) {
    vi.stubEnv(name, value);
  }
});

async function setup() {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const address = supportAddress(await mailSubdomain(project.id), DOMAIN);
  const kim = `e2e-kim-${project.slug}@example.com`;
  await postEmail(rawEmail({ from: `Kim Lee <${kim}>`, to: address, subject: "Invoice missing" }), { recipient: address });
  actAs(owner);
  return { owner, project, kim };
}

/** Uploads a file as the browser does: asks for the URL, then PUTs it there. */
async function upload(slug: string, filename: string, content: Buffer, contentType = "application/pdf", { put = true } = {}) {
  const started = await uploadReplyAttachment(slug, { filename, contentType, size: content.length });
  if ("error" in started) {
    throw new Error(started.error);
  }
  if (put) {
    const response = await fetch(started.uploadUrl, { method: "PUT", body: new Uint8Array(content), headers: { "content-type": started.contentType } });
    expect(response.ok).toBe(true);
  }
  return started.id;
}

test("a teammate's files go with their reply: listed with links, in the widget, and emailed as attachments", async () => {
  const { owner, project, kim } = await setup();
  const pdf = Buffer.from("%PDF-1.4 the October invoice");
  const id = await upload(project.slug, "Invoice Oct.pdf", pdf);
  expect(await replyInConversation(project.slug, 1, "Here it is.", false, [id])).toEqual({});

  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const reply = (await call(getConversation, team, { number: 1 })).messages[1]!;
  expect(reply).toMatchObject({ body: "Here it is.", attachments: [{ id, filename: "Invoice Oct.pdf", contentType: "application/pdf", size: pdf.length }] });
  expect(new URL(reply.attachments[0]!.url!).searchParams.get("response-content-disposition")).toBe("attachment; filename*=UTF-8''Invoice%20Oct.pdf");

  // Emailed a minute on, with the file attached.
  await prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '2 minutes' WHERE "projectId" = ${project.id}`;
  await handlers.sendConversationReplies({}, { info: () => {}, warn: () => {} });
  const email = mailbox.emails.filter((e) => e.to.includes(kim)).at(-1)!;
  expect(email.attachments).toEqual([{ filename: "Invoice Oct.pdf", contentType: "application/pdf", content: pdf }]);
});

test("replies with files are emailed one at a time, as each email holds its files in memory", async () => {
  for (const name of ["a.pdf", "b.pdf"]) {
    const { project } = await setup();
    await replyInConversation(project.slug, 1, "Here it is.", false, [await upload(project.slug, name, Buffer.from(name))]);
  }
  await prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '2 minutes'`;
  // Taken on by when each email arrives: beside another, the second is claimed as the first is, long before that one's sent.
  const claimed: number[] = [];
  const server = await startSmtpFake({ onEmail: async () => void claimed.push(await prisma.conversationMessage.count({ where: { emailClaimedAt: { not: null } } })) });
  onTestFinished(() => server.close());
  vi.stubEnv("SMTP_PORT", String(server.port));
  await handlers.sendConversationReplies({}, { info: () => {}, warn: () => {} });
  expect(server.emails.flatMap((email) => email.attachments.map(({ filename }) => filename)).sort()).toEqual(["a.pdf", "b.pdf"]);
  expect(claimed).toEqual([1, 1]);
});

test("someone in the widget sees the team's files with the reply", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  const auth = { token: widgetToken(project.id, await upsertProjectUser(project.id, "user-42", { name: "Sam" })) };
  actAs(null);
  await widgetStartConversation(project.slug, auth, "Can I see the error?");
  actAs(owner);
  const id = await upload(project.slug, "error.png", Buffer.from("\x89PNG the error"), "image/png");
  await replyInConversation(project.slug, 1, "This one?", false, [id]);
  actAs(null);
  const opened = await widgetConversation(project.slug, auth, 1);
  expect(opened).toMatchObject({ messages: [{ attachments: [] }, { attachments: [{ filename: "error.png", image: true }] }] });
});

test("only finished uploads of their own, within the limits, can be sent, each once", async () => {
  const { project, owner } = await setup();
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };

  // Never PUT: nothing to send yet.
  const unfinished = await upload(project.slug, "a.pdf", Buffer.from("x"), "application/pdf", { put: false });
  expect(await replyInConversation(project.slug, 1, "Here", false, [unfinished])).toEqual({ error: "An attachment hasn't finished uploading" });

  // Another teammate's upload.
  const member = await addMember(project.id, "MEMBER");
  actAs(member);
  const theirs = await upload(project.slug, "b.pdf", Buffer.from("y"));
  actAs(owner);
  expect(await replyInConversation(project.slug, 1, "Here", false, [theirs])).toEqual({ error: "An attachment isn't there any more: add it again" });

  // The same teammate's file in another project isn't available here either.
  const other = await createProject(owner);
  const elsewhere = await upload(other.slug, "elsewhere.pdf", Buffer.from("another invoice"));
  expect(await replyInConversation(project.slug, 1, "Here", false, [elsewhere])).toEqual({ error: "An attachment isn't there any more: add it again" });

  // Too large: one over 10 MB isn't even started, and two that are over 25 MB together aren't sent.
  expect(await uploadReplyAttachment(project.slug, { filename: "big.zip", contentType: "application/zip", size: 10 * MB + 1 })).toEqual({
    error: "Attachments can be up to 10 MB each",
  });
  const big = await Promise.all([1, 2, 3].map((n) => upload(project.slug, `${n}.bin`, Buffer.alloc(9 * MB), "application/octet-stream")));
  expect(await replyInConversation(project.slug, 1, "Here", false, big)).toEqual({ error: "A message's attachments can be up to 25 MB together" });

  // Sent once: a second reply can't take it again.
  const once = await upload(project.slug, "c.pdf", Buffer.from("z"));
  expect(await replyInConversation(project.slug, 1, "First", false, [once])).toEqual({});
  expect(await replyInConversation(project.slug, 1, "Again", false, [once])).toEqual({ error: "An attachment isn't there any more: add it again" });

  // An API key sends none.
  const key = { actor: { kind: "apiKey" as const, keyId: "key", projectId: project.id, scope: "write" as const, createdById: owner.id }, projectId: project.id };
  await expect(call(replyToConversation, key, { number: 1, body: "Hi", attachments: [once] })).rejects.toMatchObject({ status: 400 });
  expect((await call(getConversation, team, { number: 1 })).messages.filter((m) => m.attachments.length > 0)).toHaveLength(1);
});

test("a reply with files sent again with its requestId gets the one already sent, its files with it", async () => {
  const { owner, project } = await setup();
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const [a, b] = [await upload(project.slug, "a.pdf", Buffer.from("a")), await upload(project.slug, "b.pdf", Buffer.from("b"))];
  const first = await call(replyToConversation, team, { number: 1, body: "Here they are.", attachments: [a, b], requestId: "with-files" });

  // The first claimed the uploads: the retry doesn't need them again, in any order.
  expect(await call(replyToConversation, team, { number: 1, body: "Here they are.", attachments: [b, a], requestId: "with-files" })).toMatchObject({
    id: first.id,
    attachments: first.attachments,
  });
  // Without a file, or with another: another reply, refused.
  const other = await upload(project.slug, "c.pdf", Buffer.from("c"));
  for (const attachments of [[a], [a, b, other], undefined]) {
    await expect(call(replyToConversation, team, { number: 1, body: "Here they are.", attachments, requestId: "with-files" })).rejects.toMatchObject({ status: 409 });
  }
  expect(await prisma.conversationMessage.count({ where: { projectId: project.id, author: "TEAM" } })).toBe(1);
  expect(await prisma.conversationAttachment.count({ where: { id: other, messageId: null } })).toBe(1);
});

test("a retry with files that looked before the first was written still gets it, not its files gone", async () => {
  const { owner, project } = await setup();
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const file = await upload(project.slug, "a.pdf", Buffer.from("a"));
  const first = await call(replyToConversation, team, { number: 1, body: "Here it is.", attachments: [file], requestId: "raced" });

  // The retry's first look found nothing (the first wasn't written yet); its files were then claimed by the first.
  const look = vi.spyOn(prisma.conversationMessage, "findFirst").mockResolvedValueOnce(null);
  expect(await call(replyToConversation, team, { number: 1, body: "Here it is.", attachments: [file], requestId: "raced" })).toMatchObject({ id: first.id });
  expect(look).toHaveBeenCalledTimes(2);
  look.mockRestore();
  expect(await prisma.conversationMessage.count({ where: { projectId: project.id, author: "TEAM" } })).toBe(1);
});

test("uploads never sent are removed after a day, files and all; sent ones stay", async () => {
  const { project } = await setup();
  const unsent = await upload(project.slug, "draft.pdf", Buffer.from("draft"));
  const sent = await upload(project.slug, "sent.pdf", Buffer.from("sent"));
  await replyInConversation(project.slug, 1, "Here", false, [sent]);
  const keys = Object.fromEntries((await prisma.conversationAttachment.findMany({ where: { projectId: project.id } })).map((a) => [a.id, a.key]));
  // A picture's small copy goes with it, should it have one.
  const copy = attachmentPreviewKey(keys[unsent]!);
  s3.objects.set(copy, s3.objects.get(keys[unsent]!)!);
  await prisma.conversationAttachment.updateMany({ where: { projectId: project.id }, data: { createdAt: new Date(Date.now() - 25 * 60 * 60_000) } });

  await handlers.cleanupMedia({}, { info: () => {}, warn: () => {} });
  expect(await prisma.conversationAttachment.findMany({ where: { projectId: project.id }, select: { id: true } })).toEqual([{ id: sent }]);
  expect(s3.objects.has(keys[unsent]!)).toBe(false);
  expect(s3.objects.has(copy)).toBe(false);
  expect(s3.objects.has(keys[sent]!)).toBe(true);
});
