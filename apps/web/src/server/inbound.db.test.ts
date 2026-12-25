import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { billingFile } from "@tuti/testkit";
import { prisma } from "@tuti/db";
import { handlers, logOldFormProjects, RESERVED_MAIL_NAMES } from "@tuti/jobs";
import { log } from "@tuti/shared";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";
import { ADDRESS_FORMS, postEmail, rawEmail } from "@/test/inbound";
import { mailbox } from "@/test/mailbox";

import { INBOX_OFF_ANSWERS_PER_DAY, mailSubdomain, supportAddress, supportEmailReceived } from "./inbound";
import { conversationPerson, replyToConversation } from "./operations/conversations";
import { updateSupportSettings } from "./operations/support";
import { upsertProjectUser } from "./project-users";

/** Receiving email (server/inbound.ts, /api/inbound/email): fixture emails as the receiver posts them. */

const DOMAIN = "tuti.email";
// Whether the sender can send projects' old addresses: SES and SMTP_* can; one that verifies exact hosts only (PostShiba, EP8) can't.
const sender = vi.hoisted(() => ({ sendsFromSubdomains: true }));
vi.mock("@tuti/shared", async (original) => ({ ...(await original<object>()), senderSendsFromSubdomains: () => sender.sendsFromSubdomains }));

beforeEach(() => {
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
});

async function setup() {
  const project = await createProject(await signUp("Olive Owner"));
  const subdomain = await mailSubdomain(project.id);
  return { project, address: supportAddress(subdomain, DOMAIN), subdomain };
}

const conversations = (projectId: string) =>
  prisma.conversation.findMany({
    where: { projectId },
    orderBy: { number: "asc" },
    include: { messages: { orderBy: { createdAt: "asc" } } },
  });
const inbound = (projectId: string) => prisma.inboundEmail.findMany({ where: { projectId }, orderBy: { createdAt: "asc" } });

test("an email to the project's address starts a conversation with its sender, without the quoted part, and the raw message goes once read", async () => {
  const { project, address, subdomain } = await setup();
  expect(subdomain).toBe(project.slug);
  const raw = rawEmail({
    from: "Kim Lee <e2e-kim@example.com>",
    to: "support@acme.example",
    subject: "Re: Fwd: Export broken",
    body: "It still doesn't work.\r\n\r\nOn Mon, 27 Oct 2026 at 09:00, Someone <x@example.com> wrote:\r\n> Try again",
  });
  expect(await postEmail(raw, { recipient: address })).toEqual({ status: 200, body: { outcome: "added" } });

  const [conversation] = await conversations(project.id);
  expect(conversation).toMatchObject({ number: 1, origin: "EMAIL", subject: "Export broken", email: "e2e-kim@example.com", emailVerified: true, spam: false });
  expect(conversation!.messages[0]).toMatchObject({ channel: "EMAIL", body: "It still doesn't work.", original: expect.stringContaining("> Try again") });
  expect(await inbound(project.id)).toMatchObject([{ status: "ADDED", raw: null, conversationId: conversation!.id, dmarc: "pass" }]);

  // Delivered again: nothing new.
  expect(await postEmail(raw, { recipient: address })).toEqual({ status: 200, body: { outcome: "added" } });
  expect(await conversations(project.id)).toHaveLength(1);
  expect(await inbound(project.id)).toHaveLength(1);
});

test("an email with only an HTML body (an image in it, no plain-text part) arrives as its text, links kept and the part it quotes cut", async () => {
  const { project, address } = await setup();
  const html = [
    "From: Kim Lee <e2e-kim@example.com>",
    `To: ${address}`,
    "Subject: Export",
    `Message-ID: <${crypto.randomUUID()}@mail.example.com>`,
    "MIME-Version: 1.0",
    'Content-Type: multipart/related; boundary="related"',
    "",
    "--related",
    "Content-Type: text/html; charset=utf-8",
    "",
    '<div><p>The <b>export</b> fails on <a href="https://acme.example/reports">the reports page</a>.</p><img src="cid:shot@example.com"></div>',
    '<div class="gmail_quote">On Mon, Olive wrote:<blockquote>Can you try again?</blockquote></div>',
    "--related",
    "Content-Type: image/png",
    "Content-ID: <shot@example.com>",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from("png").toString("base64"),
    "--related--",
    "",
  ].join("\r\n");
  expect(await postEmail(html, { recipient: address })).toMatchObject({ status: 200 });
  const [conversation] = await conversations(project.id);
  const body = conversation!.messages[0]!.body;
  expect(body).toBe("The export fails on the reports page [https://acme.example/reports].");
  expect(conversation!.messages[0]!.original).toContain("> Can you try again?");
});

test("an email with only an HTML body keeps the levels of the quotes it quotes, five deep", async () => {
  const { project, address } = await setup();
  const raw = [
    "From: Kim Lee <e2e-kim@example.com>",
    `To: ${address}`,
    "Subject: Export",
    `Message-ID: <${crypto.randomUUID()}@mail.example.com>`,
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=utf-8",
    "",
    `<p>Thanks</p>On Mon, Olive wrote:${[1, 2, 3, 4, 5, 6].map((n) => `<blockquote>Level ${n}`).join("")}`,
    "",
  ].join("\r\n");
  expect(await postEmail(raw, { recipient: address })).toMatchObject({ status: 200 });
  const [conversation] = await conversations(project.id);
  expect(conversation!.messages[0]!.body).toBe("Thanks");
  const original = conversation!.messages[0]!.original!;
  expect(original).toContain("> > Level 2");
  expect(original).toContain("> > > > > Level 5");
  expect(original).toContain("> > > > > Level 6");
});

test("an email whose HTML quotes very deep and long arrives with its reply (its time: email-text.live.test.ts)", async () => {
  const { project, address } = await setup();
  const quotes = `On Mon, Olive wrote:${"<blockquote>Earlier".repeat(195)}${"x<br>".repeat(100_000)}`;
  const raw = [
    "From: Kim Lee <e2e-kim@example.com>",
    `To: ${address}`,
    "Subject: Export",
    `Message-ID: <${crypto.randomUUID()}@mail.example.com>`,
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=utf-8",
    "",
    `<p>The export fails.</p>${quotes}`,
    "",
  ].join("\r\n");
  expect(await postEmail(raw, { recipient: address })).toEqual({ status: 200, body: { outcome: "added" } });
  const [conversation] = await conversations(project.id);
  expect(conversation!.messages[0]!.body).toBe("The export fails.");
});

test("an email whose HTML part comes beside its text part, not instead of it, arrives with both", async () => {
  const { project, address } = await setup();
  const raw = [
    "From: Kim Lee <e2e-kim@example.com>",
    `To: ${address}`,
    "Subject: Export",
    `Message-ID: <${crypto.randomUUID()}@mail.example.com>`,
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="mixed"',
    "",
    "--mixed",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "The export fails:",
    "    at run (app.js:10:5)",
    "--mixed",
    "Content-Type: text/html; charset=utf-8",
    "",
    "<p>Sent from <b>Acme</b></p>",
    "--mixed--",
    "",
  ].join("\r\n");
  expect(await postEmail(raw, { recipient: address })).toMatchObject({ status: 200 });
  const [conversation] = await conversations(project.id);
  expect(conversation!.messages[0]!.body).toBe("The export fails:\n    at run (app.js:10:5)\nSent from Acme");
});

test("an email with its text and HTML versions and an HTML part beside them arrives with its words once", async () => {
  const { project, address } = await setup();
  const raw = [
    "From: Kim Lee <e2e-kim@example.com>",
    `To: ${address}`,
    "Subject: Export",
    `Message-ID: <${crypto.randomUUID()}@mail.example.com>`,
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="mixed"',
    "",
    "--mixed",
    'Content-Type: multipart/alternative; boundary="alt"',
    "",
    "--alt",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "The export fails.",
    "--alt",
    "Content-Type: text/html; charset=utf-8",
    "",
    "<p>The export fails.</p>",
    "--alt--",
    "--mixed",
    "Content-Type: text/html; charset=utf-8",
    "",
    "<p>Sent via Acme</p>",
    "--mixed--",
    "",
  ].join("\r\n");
  expect(await postEmail(raw, { recipient: address })).toMatchObject({ status: 200 });
  const [conversation] = await conversations(project.id);
  expect(conversation!.messages[0]!.body).toBe("The export fails.\nSent via Acme");
});

/** A multipart/mixed email of these parts, each its Content-Type and body; a part of parts is a multipart/alternative. */
function mixed(address: string, parts: ([string, string] | [string, string][])[]) {
  const part = ([type, body]: [string, string]) => [`Content-Type: ${type}; charset=utf-8`, "", body];
  const lines = (boundary: string, items: typeof parts): string[] =>
    items.flatMap((item) => [
      `--${boundary}`,
      ...(typeof item[0] === "string" ? part(item as [string, string]) : ['Content-Type: multipart/alternative; boundary="alt"', "", ...lines("alt", item as [string, string][]), "--alt--"]),
    ]);
  return [
    "From: Kim Lee <e2e-kim@example.com>",
    `To: ${address}`,
    "Subject: Export",
    `Message-ID: <${crypto.randomUUID()}@mail.example.com>`,
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="mixed"',
    "",
    ...lines("mixed", parts),
    "--mixed--",
    "",
  ].join("\r\n");
}

test("an HTML part beside the text whose lists nest very deep arrives with its words, indented five levels at most", async () => {
  const { project, address } = await setup();
  const raw = mixed(address, [["text/plain", "The export fails."], ["text/html", "<ul><li>Item".repeat(1000)]]);
  expect(await postEmail(raw, { recipient: address })).toMatchObject({ status: 200, body: { outcome: "added" } });
  const [conversation] = await conversations(project.id);
  const body = conversation!.messages[0]!.body;
  expect(body).toMatch(/^The export fails\.\n \* Item\n/);
  expect(Math.max(...body.split("\n").map((line) => line.length - line.trimStart().length))).toBeLessThanOrEqual(15);
});

test("an email whose long HTML version comes with an HTML part beside it arrives with its words once", async () => {
  const { project, address } = await setup();
  const html = `<p>The export fails.</p>${"<blockquote>Earlier</blockquote>".repeat(10)}${"<p>More of the same.</p>".repeat(10_000)}`;
  const raw = mixed(address, [
    [
      ["text/plain", "The export fails."],
      ["text/html", html],
    ],
    ["text/html", "<p>Sent via Acme</p>"],
  ]);
  expect(await postEmail(raw, { recipient: address })).toMatchObject({ status: 200, body: { outcome: "added" } });
  const [conversation] = await conversations(project.id);
  expect(conversation!.messages[0]!.body).toBe("The export fails.\nSent via Acme");
});

test("an HTML reply that a list sends with its own text part after it arrives as the reply, in order, its quote cut", async () => {
  const { project, address } = await setup();
  const raw = mixed(address, [
    ["text/html", "<p>The export fails.</p><div>On Mon, Olive wrote:<blockquote>Can you try again?</blockquote></div>"],
    ["text/plain", "-- \nYou're on the Acme list."],
  ]);
  expect(await postEmail(raw, { recipient: address })).toMatchObject({ status: 200, body: { outcome: "added" } });
  const [conversation] = await conversations(project.id);
  expect(conversation!.messages[0]!.body).toBe("The export fails.");
});

test("the subdomain is the project's for good: taken names get a number, and a renamed project keeps its own", async () => {
  const first = await setup();
  await prisma.project.update({ where: { id: first.project.id }, data: { slug: `${first.project.slug}-renamed` } });
  expect(await mailSubdomain(first.project.id)).toBe(first.subdomain);
  // Another project now with the old slug gets a numbered subdomain.
  const second = await createProject(await signUp());
  await prisma.project.update({ where: { id: second.id }, data: { slug: first.project.slug } });
  expect(await mailSubdomain(second.id)).toBe(`${first.project.slug}-2`);
  // Even once the first project is gone, its subdomain stays out of reach.
  await prisma.project.delete({ where: { id: first.project.id } });
  expect(await prisma.mailSubdomain.findUnique({ where: { subdomain: first.subdomain } })).toMatchObject({ projectId: null });
  expect(await postEmail(rawEmail({ from: "e2e-kim@example.com", to: first.address }), { recipient: first.address })).toMatchObject({ status: 404 });
});

test("a name cut to 31 characters ends without a dash; a name with its first 31 characters taken is cut further for its number", async () => {
  const user = await signUp();
  const named = async (slug: string) => {
    const project = await createProject(user);
    await prisma.project.update({ where: { id: project.id }, data: { slug } });
    return mailSubdomain(project.id);
  };
  const start = `n${randomUUID().slice(0, 8)}`;
  // 40 characters, the 31st a dash.
  const dashed = `${start}${"a".repeat(21)}-${"b".repeat(9)}`;
  expect(dashed).toHaveLength(40);
  expect(await named(dashed)).toBe(`${start}${"a".repeat(21)}`);
  // Two sharing their first 31: the first has them, the second 29 of them and its number.
  const shared = `${start}${"c".repeat(22)}`;
  expect(await named(`${shared}${"d".repeat(9)}`)).toBe(shared);
  expect(await named(`${shared}${"e".repeat(9)}`)).toBe(`${shared.slice(0, 29)}-2`);
});

test("reserved names are never given; the new form takes no mail for them, even for a project that held one before", async () => {
  const user = await signUp();
  for (const name of RESERVED_MAIL_NAMES) {
    const project = await createProject(user);
    await prisma.project.update({ where: { id: project.id }, data: { slug: name } });
    expect(await mailSubdomain(project.id)).toBe(`${name}-2`);
    expect(await prisma.mailSubdomain.findUnique({ where: { subdomain: name } })).toMatchObject({ projectId: null });
    const host = `${name}@${DOMAIN}`;
    expect(await postEmail(rawEmail({ from: "e2e-kim@example.com", to: host }), { recipient: host })).toEqual({ status: 404, body: { outcome: "no such address" } });
  }
  // A project given `abuse` before it was reserved keeps its old address only.
  const holder = await createProject(user);
  await prisma.mailSubdomain.update({ where: { subdomain: "abuse" }, data: { projectId: holder.id } });
  onTestFinished(() => prisma.mailSubdomain.update({ where: { subdomain: "abuse" }, data: { projectId: null } }).then(() => {}));
  const old = supportAddress("abuse", DOMAIN);
  expect(await postEmail(rawEmail({ from: "e2e-kim@example.com", to: old }), { recipient: old })).toEqual({ status: 200, body: { outcome: "added" } });
  const host = `abuse@${DOMAIN}`;
  expect(await postEmail(rawEmail({ from: "e2e-kim@example.com", to: host }), { recipient: host })).toMatchObject({ status: 404 });
});

test("with projects' addresses on the host, each start names in the log the projects whose names keep the old form", async () => {
  const user = await signUp();
  const long = await createProject(user);
  const reserved = await createProject(user);
  const fits = await createProject(user);
  const name = `e2e-${randomUUID()}`.slice(0, 32);
  await prisma.mailSubdomain.create({ data: { subdomain: name, projectId: long.id } });
  await prisma.mailSubdomain.update({ where: { subdomain: "admin" }, data: { projectId: reserved.id } });
  onTestFinished(() => prisma.mailSubdomain.update({ where: { subdomain: "admin" }, data: { projectId: null } }).then(() => {}));
  await mailSubdomain(fits.id);
  const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
  onTestFinished(() => {
    warn.mockRestore();
    vi.unstubAllEnvs();
  });
  // Off: nothing to name.
  await logOldFormProjects();
  expect(warn).not.toHaveBeenCalled();
  vi.stubEnv("PROJECT_EMAIL_ON_HOST", "true");
  await logOldFormProjects();
  expect(warn).toHaveBeenCalledTimes(1);
  const { projects } = warn.mock.calls[0]![1] as { projects: { name: string; projectId: string }[] };
  expect(projects).toEqual(expect.arrayContaining([{ name, projectId: long.id }, { name: "admin", projectId: reserved.id }]));
  expect(projects.map((p) => p.projectId)).not.toContain(fits.id);
});

test.each(ADDRESS_FORMS)("at %s: an email in the Inbox shows the support email works; a reply to a widget conversation's address doesn't", async (_, form) => {
  const { project, subdomain } = await setup();
  const widget = await prisma.conversation.create({ data: { projectId: project.id, number: 99, subject: "From the widget", origin: "WIDGET", email: "e2e-kim@example.com" } });
  const reply = form(subdomain, DOMAIN, widget.replyToken);
  expect(await postEmail(rawEmail({ from: "e2e-kim@example.com", to: reply }), { recipient: reply })).toEqual({ status: 200, body: { outcome: "added" } });
  expect(await supportEmailReceived(project.id)).toBe(false);
  // Nor once that conversation is gone (past the plan's history): the address it came to says what it was.
  await prisma.conversation.delete({ where: { id: widget.id } });
  expect(await supportEmailReceived(project.id)).toBe(false);
  const address = form(subdomain, DOMAIN);
  expect(await postEmail(rawEmail({ from: "e2e-sam@example.com", to: address }), { recipient: address })).toEqual({ status: 200, body: { outcome: "added" } });
  expect(await supportEmailReceived(project.id)).toBe(true);
});

test.each(ADDRESS_FORMS)("at %s: a reply to the conversation's address joins it, from its own person with DMARC passed only", async (_, form) => {
  const { project, subdomain } = await setup();
  const address = form(subdomain, DOMAIN);
  await postEmail(rawEmail({ from: "e2e-kim@example.com", to: address, subject: "Refund" }), { recipient: address });
  const { replyToken } = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
  const replyAddress = form(subdomain, DOMAIN, replyToken);
  expect(replyToken).toMatch(/^[a-f0-9]{32}$/);

  await postEmail(rawEmail({ from: "e2e-kim@example.com", to: replyAddress, subject: "Re: Refund", body: "Any news?" }), { recipient: replyAddress });
  // Same domain, another mailbox, with the secret: a new conversation, never theirs.
  await postEmail(rawEmail({ from: "e2e-colleague@example.com", to: replyAddress, subject: "Re: Refund", body: "Me too" }), { recipient: replyAddress });
  // Their address, but DMARC failed: someone posing as them; a new conversation, in Spam.
  await postEmail(rawEmail({ from: "e2e-kim@example.com", to: replyAddress, subject: "Re: Refund", body: "Send it here" }), {
    recipient: replyAddress,
    auth: "spf=fail dkim=fail dmarc=fail",
  });

  const all = await conversations(project.id);
  expect(all.map((c) => ({ number: c.number, email: c.email, spam: c.spam, bodies: c.messages.map((m) => m.body) }))).toEqual([
    { number: 1, email: "e2e-kim@example.com", spam: false, bodies: ["Hello", "Any news?"] },
    { number: 2, email: "e2e-colleague@example.com", spam: false, bodies: ["Me too"] },
    { number: 3, email: "e2e-kim@example.com", spam: true, bodies: ["Send it here"] },
  ]);
  expect(all[2]!.emailVerified).toBe(false);
});

test("with DMARC passed, a known user's address is theirs; otherwise the address stays on its own", async () => {
  const { project, address } = await setup();
  const sam = await upsertProjectUser(project.id, "user-42", { name: "Sam", email: "e2e-sam@example.com" });
  await postEmail(rawEmail({ from: "e2e-sam@example.com", to: address, subject: "Mine" }), { recipient: address });
  await postEmail(rawEmail({ from: "e2e-sam@example.com", to: address, subject: "Posing" }), { recipient: address, auth: "spf=none dkim=none dmarc=none" });
  const [mine, posing] = await conversations(project.id);
  expect(mine).toMatchObject({ userId: sam, email: null });
  expect(posing).toMatchObject({ userId: null, email: "e2e-sam@example.com", emailVerified: false, spam: false });
});

test("DMARC passed counts for who sent it only with one From holding one address: a list or a second From could be the passing domain's", async () => {
  const { project, address, subdomain } = await setup();
  const kim = await signUp("Kim", "e2e-verified-kim@example.com");
  await prisma.user.update({ where: { id: kim.id }, data: { emailVerified: true } });
  await postEmail(rawEmail({ from: "e2e-verified-kim@example.com", to: address, subject: "Mine" }), { recipient: address });
  await postEmail(rawEmail({ from: "e2e-verified-kim@example.com, e2e-list-other@example.com", to: address, subject: "List" }), { recipient: address });
  await postEmail(rawEmail({ from: "e2e-verified-kim@example.com\r\nFrom: e2e-list-other@example.com", to: address, subject: "Two" }), { recipient: address });
  const [mine] = await conversations(project.id);
  const replyAddress = supportAddress(subdomain, DOMAIN, mine!.replyToken!);
  await postEmail(rawEmail({ from: "e2e-verified-kim@example.com, e2e-list-other@example.com", to: replyAddress, subject: "Re: Mine", body: "Joined?" }), {
    recipient: replyAddress,
  });

  const all = await conversations(project.id);
  expect(all.map((c) => ({ userId: c.userId, email: c.email, emailVerified: c.emailVerified, bodies: c.messages.map((m) => m.body) }))).toEqual([
    { userId: kim.id, email: null, emailVerified: false, bodies: ["Hello"] },
    { userId: null, email: "e2e-verified-kim@example.com", emailVerified: false, bodies: ["Hello"] },
    { userId: null, email: "e2e-verified-kim@example.com", emailVerified: false, bodies: ["Hello"] },
    { userId: null, email: "e2e-verified-kim@example.com", emailVerified: false, bodies: ["Joined?"] },
  ]);
  // Stored as it counted, so a later reply's lookup of this address's earlier proven mail never finds these.
  expect(Object.fromEntries((await inbound(project.id)).map((e) => [e.subject, e.dmarc]))).toEqual({
    Mine: "pass",
    List: "unproven",
    Two: "unproven",
    "Re: Mine": "unproven",
  });
});

test("an email's From name is who the conversation is with, trimmed and cut short; none when it's an address, its own or another", async () => {
  const { project, address } = await setup();
  const from = [
    "Carlos Mendes <e2e-carlos@example.com>",
    "e2e-bare@example.com",
    '"E2E-Same@example.com" <e2e-same@example.com>',
    `"  ${"Long ".repeat(40)}" <e2e-long@example.com>`,
    '"e2e-ceo@acme.example" <e2e-spoof@example.com>',
    // A look-alike at sign (fullwidth, in an encoded word) is an address too; a right-to-left override is dropped.
    `=?UTF-8?B?${Buffer.from("e2e-ceo\uFF20acme.example").toString("base64")}?= <e2e-wide@example.com>`,
    `=?UTF-8?B?${Buffer.from("Kim \u202ELee").toString("base64")}?= <e2e-bidi@example.com>`,
    `=?UTF-8?B?${Buffer.from("Mehr\u200Cnaz").toString("base64")}?= <e2e-zwnj@example.com>`,
    `=?UTF-8?B?${Buffer.from("\u200D\u200C\u200D").toString("base64")}?= <e2e-joiners@example.com>`,
    `=?UTF-8?B?${Buffer.from("\u3164").toString("base64")}?= <e2e-filler@example.com>`,
    `=?UTF-8?B?${Buffer.from("\u2800\u034F").toString("base64")}?= <e2e-blank@example.com>`,
    // Cut at 100 characters, not in the middle of the flag there (two code points, one character).
    `=?UTF-8?B?${Buffer.from(`${"x".repeat(99)}\u{1F1EB}\u{1F1F7}more`).toString("base64")}?= <e2e-emoji@example.com>`,
    // One letter with a thousand combining marks is one character, but not a thousand: cut at 200 units.
    `=?UTF-8?B?${Buffer.from(`Zoe a${"\u0301".repeat(1000)}`).toString("base64")}?= <e2e-marks@example.com>`,
  ];
  for (const sender of from) {
    await postEmail(rawEmail({ from: sender, to: address }), { recipient: address });
  }
  const people = (await conversations(project.id)).map((c) => conversationPerson({ ...c, user: null }).name);
  expect(people).toEqual(["Carlos Mendes", null, null, "Long ".repeat(20).trim(), null, null, "Kim Lee", "Mehr\u200Cnaz", null, null, null, `${"x".repeat(99)}\u{1F1EB}\u{1F1F7}`, "Zoe"]);
  // The team's email about it names them too.
  expect(mailbox.emails.some((email) => email.text.includes("Carlos Mendes (e2e-carlos@example.com) started a conversation"))).toBe(true);
});

test("an unverified email's From name isn't shown: it's its address, as anyone can give any name", async () => {
  const { project, address } = await setup();
  await postEmail(rawEmail({ from: "Kim Lee <e2e-not-kim@example.com>", to: address }), { recipient: address, auth: "spf=none dkim=none dmarc=none" });
  const [conversation] = await conversations(project.id);
  expect(conversation).toMatchObject({ name: "Kim Lee", emailVerified: false });
  expect(conversationPerson({ ...conversation!, user: null })).toMatchObject({ name: null, email: "e2e-not-kim@example.com", verified: false });
});

test("auto-replies, bounces, our own mail and loops are kept as ignored, with the reason", async () => {
  const { project, address } = await setup();
  const post = (headers: Record<string, string>, from = "e2e-kim@example.com") =>
    postEmail(rawEmail({ from, to: address, headers }), { recipient: address });
  expect(await post({ "Auto-Submitted": "auto-replied" })).toEqual({ status: 200, body: { outcome: "auto_submitted" } });
  expect(await post({}, "MAILER-DAEMON@mx.example.com")).toEqual({ status: 200, body: { outcome: "bounce" } });
  expect(await post({ "X-Tuti-Loop": "acme" })).toEqual({ status: 200, body: { outcome: "loop" } });
  expect(await post({}, `support@other.${DOMAIN}`)).toEqual({ status: 200, body: { outcome: "from_own_address" } });
  expect(await conversations(project.id)).toEqual([]);
  expect((await inbound(project.id)).map((row) => [row.status, row.reason, row.raw])).toEqual([
    ["IGNORED", "auto_submitted", null],
    ["IGNORED", "bounce", null],
    ["IGNORED", "loop", null],
    ["IGNORED", "from_own_address", null],
  ]);
});

test("an email from a service starts a conversation that's likely automated: a list's or bulk sender's headers, or a no-reply address; not one a form relays with Reply-To a person", async () => {
  const { project, address } = await setup();
  const post = (from: string, headers: Record<string, string> = {}) => postEmail(rawEmail({ from, to: address, headers }), { recipient: address });
  await post("noreply@service.example");
  await post("e2e-kim@example.com", { "List-Unsubscribe": "<https://service.example/unsubscribe>" });
  await post("noreply@forms.example", { "List-Unsubscribe": "<https://forms.example/u>", "Reply-To": "e2e-customer@example.com" });
  await post("e2e-lee@example.com");
  expect((await conversations(project.id)).map((c) => [c.email, c.likelyAutomated])).toEqual([
    ["noreply@service.example", true],
    ["e2e-kim@example.com", true],
    ["noreply@forms.example", false],
    ["e2e-lee@example.com", false],
  ]);
});

test("a likely automated conversation turns back into a person for good: a follow-up that doesn't look automated, or a teammate's reply (not a note)", async () => {
  const { project, address, subdomain } = await setup();
  const owner = await prisma.teamMember.findFirstOrThrow({ where: { projectId: project.id } });
  const team = { actor: { kind: "user" as const, userId: owner.userId }, projectId: project.id };
  const unsubscribe = { "List-Unsubscribe": "<https://service.example/unsubscribe>" };
  await postEmail(rawEmail({ from: "e2e-kim@example.com", to: address, headers: unsubscribe }), { recipient: address });
  await postEmail(rawEmail({ from: "noreply@service.example", to: address }), { recipient: address });
  const automated = async () => (await conversations(project.id)).map((c) => c.likelyAutomated);
  const { replyToken } = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id, number: 1 } });
  const reply = supportAddress(subdomain, DOMAIN, replyToken);
  const follow = (headers: Record<string, string> = {}) => postEmail(rawEmail({ from: "e2e-kim@example.com", to: reply, subject: "Re: Help", headers }), { recipient: reply });

  // Another notice from them: still automated. Then a plain email: a person, and a notice after it doesn't undo that.
  await follow(unsubscribe);
  expect(await automated()).toEqual([true, true]);
  await follow();
  expect(await automated()).toEqual([false, true]);
  await follow(unsubscribe);
  expect(await automated()).toEqual([false, true]);

  // A note leaves it; a reply to them clears it.
  await call(replyToConversation, team, { number: 2, body: "Checking.", note: true });
  expect(await automated()).toEqual([false, true]);
  await call(replyToConversation, team, { number: 2, body: "Thanks!" });
  expect(await automated()).toEqual([false, false]);
});

test("the migration marks older email conversations from a no-reply or notification address that no teammate has replied to", async () => {
  const { project } = await setup();
  const older = [
    { email: "noreply@service.example" },
    { email: "news+weekly@service.example" },
    { email: "do.not.reply@service.example", note: true },
    { email: "noreply@service.example", reply: true },
    { email: "noreply@service.example", origin: "WIDGET" as const },
    { email: "e2e-kim@example.com" },
    { email: null },
  ];
  for (const [i, c] of older.entries()) {
    const { id } = await prisma.conversation.create({ data: { projectId: project.id, number: i + 1, subject: "Older", origin: c.origin ?? "EMAIL", email: c.email } });
    if (c.note || c.reply) {
      await prisma.conversationMessage.create({ data: { projectId: project.id, conversationId: id, author: "TEAM", channel: "APP", body: "Hi", note: !!c.note } });
    }
  }
  // The migration's update, run again (the database was made with its column, and nothing to mark then).
  const sql = readFileSync(new URL("../../../../packages/db/prisma/migrations/20261225120001_likely_automated_older/migration.sql", import.meta.url), "utf8");
  await prisma.$executeRawUnsafe(sql.slice(sql.indexOf("UPDATE")));
  expect((await conversations(project.id)).map((c) => c.likelyAutomated)).toEqual([true, true, true, false, false, false, false]);
});

test("mail to an Inbox that's off is kept as ignored, never a conversation; a proven sender is told once a day, an unproven one never", async () => {
  const { project, address, subdomain } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["INBOX"] } });
  const post = (from: string, auth?: string, messageId?: string) => postEmail(rawEmail({ from, to: address, subject: "Refund", messageId }), { recipient: address, auth });
  const to = (address: string) => mailbox.emails.filter((email) => email.to.includes(address));

  expect(await post("e2e-off-kim@example.com", undefined, "<refund-1@mail.example.com>")).toEqual({ status: 200, body: { outcome: "inbox_off" } });
  expect(await post("e2e-off-kim@example.com")).toEqual({ status: 200, body: { outcome: "inbox_off" } });
  expect(await post("e2e-off-lee@example.com", "spf=none dkim=none dmarc=none")).toEqual({ status: 200, body: { outcome: "inbox_off" } });
  expect(await conversations(project.id)).toEqual([]);
  expect((await inbound(project.id)).map((row) => [row.sender, row.status, row.reason, row.raw])).toEqual([
    ["e2e-off-kim@example.com", "IGNORED", "inbox_off_answered", null],
    ["e2e-off-kim@example.com", "IGNORED", "inbox_off", null],
    ["e2e-off-lee@example.com", "IGNORED", "inbox_off", null],
  ]);
  const [reply, ...more] = to("e2e-off-kim@example.com");
  expect(more).toEqual([]);
  // From the support address, marked as Tuti's own (so no Tuti inbox answers it back) and threaded to their email.
  expect(reply).toMatchObject({
    subject: "Re: Refund",
    headers: { "auto-submitted": "auto-replied", "x-tuti-loop": subdomain, "in-reply-to": "<refund-1@mail.example.com>" },
  });
  expect(reply!.from).toContain(`<${address}>`);
  expect(reply!.text).toMatch(/Your email\s+NOBODY READS THIS ADDRESS RIGHT NOW/);
  expect(reply!.text).toContain("doesn't read email sent here at the moment");
  expect(to("e2e-off-lee@example.com")).toEqual([]);

  // An email retried a day after it came (its first try failed) isn't answered: it would escape the day's counts.
  const late = rawEmail({ from: "e2e-off-retried@example.com", to: address, subject: "Refund" });
  await postEmail(late, { recipient: address });
  expect(to("e2e-off-retried@example.com")).toHaveLength(1);
  await prisma.inboundEmail.updateMany({
    where: { projectId: project.id, sender: "e2e-off-retried@example.com" },
    data: { status: "FAILED", reason: "processing_failed", createdAt: new Date(Date.now() - 25 * 60 * 60_000) },
  });
  await postEmail(late, { recipient: address });
  expect(to("e2e-off-retried@example.com")).toHaveLength(1);

  // A day after the last answer, they're told again.
  await prisma.inboundEmail.updateMany({ where: { projectId: project.id }, data: { createdAt: new Date(Date.now() - 25 * 60 * 60_000) } });
  await post("e2e-off-kim@example.com");
  expect(to("e2e-off-kim@example.com")).toHaveLength(2);
});

test("with projects' addresses on the host, the Inbox-off answer comes from <name>@ it", async () => {
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  vi.stubEnv("PROJECT_EMAIL_ON_HOST", "true");
  const { project, subdomain } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["INBOX"] } });
  const address = `${subdomain}@${DOMAIN}`;
  expect(await postEmail(rawEmail({ from: "e2e-host-kim@example.com", to: address, subject: "Refund" }), { recipient: address })).toEqual({ status: 200, body: { outcome: "inbox_off" } });
  expect((await mailbox.latestTo("e2e-host-kim@example.com")).from).toContain(`<${address}>`);
});

test("with a sender that can't send the old form, a project still on it isn't answered while its Inbox is off: logged, never sent", async () => {
  onTestFinished(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    sender.sendsFromSubdomains = true;
  });
  vi.stubEnv("PROJECT_EMAIL_ON_HOST", "true");
  const error = vi.spyOn(log, "error").mockImplementation(() => {});
  const project = await createProject(await signUp("Olive Owner"));
  // A name given before names were cut to 31 characters: the old form only.
  const name = `x${project.id}`.padEnd(32, "x").slice(0, 32);
  await prisma.mailSubdomain.create({ data: { subdomain: name, projectId: project.id } });
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["INBOX"] } });
  sender.sendsFromSubdomains = false;
  const address = supportAddress(name, DOMAIN);
  expect(await postEmail(rawEmail({ from: "e2e-old-kim@example.com", to: address, subject: "Refund" }), { recipient: address })).toEqual({ status: 200, body: { outcome: "inbox_off" } });
  expect(mailbox.emails.filter((email) => email.to.includes("e2e-old-kim@example.com"))).toEqual([]);
  expect(error).toHaveBeenCalledWith(expect.stringContaining("refused"), { projectId: project.id, name });
});

test("with the Inbox off, nobody the team blocked or who marked its email as spam is told, nor anyone past the day's answers", async () => {
  const { project, address } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["INBOX"] } });
  const post = (from: string) => postEmail(rawEmail({ from, to: address }), { recipient: address });
  const to = (address: string) => mailbox.emails.filter((email) => email.to.includes(address));

  await prisma.emailBlock.create({ data: { projectId: project.id, email: "e2e-off-blocked@example.com" } });
  await post("e2e-off-blocked@example.com");
  expect(to("e2e-off-blocked@example.com")).toEqual([]);
  await prisma.spamRule.create({ data: { projectId: project.id, field: "sender_address", matcher: "is", value: "e2e-off-spammer@example.com" } });
  await post("e2e-off-spammer@example.com");
  expect(to("e2e-off-spammer@example.com")).toEqual([]);
  expect((await inbound(project.id)).at(-1)).toMatchObject({ reason: "inbox_off" });
  // A rule on what it says reads it as a conversation would: an HTML-only email's words, its subject without "Re:".
  await prisma.spamRule.createMany({
    data: [
      { projectId: project.id, field: "body", matcher: "contains", value: "casino" },
      { projectId: project.id, field: "subject", matcher: "is", value: "Free money" },
    ],
  });
  const html = [
    "From: e2e-off-casino@example.com",
    `To: ${address}`,
    "Subject: Hi",
    `Message-ID: <${crypto.randomUUID()}@mail.example.com>`,
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=utf-8",
    "",
    "<p>Play at our <b>casino</b></p>",
  ].join("\r\n");
  await postEmail(html, { recipient: address });
  await postEmail(rawEmail({ from: "e2e-off-money@example.com", to: address, subject: "RE: Free money" }), { recipient: address });
  expect([...to("e2e-off-casino@example.com"), ...to("e2e-off-money@example.com")]).toEqual([]);

  // The day's answers used up: the blocked sender's counts (it was answered, then not sent), and these.
  await prisma.inboundEmail.createMany({
    data: Array.from({ length: INBOX_OFF_ANSWERS_PER_DAY - 1 }, (_, i) => ({
      projectId: project.id,
      recipient: address,
      sender: `e2e-off-${i}@example.com`,
      dedupeKey: `off-${i}`,
      size: 1,
      status: "IGNORED" as const,
      reason: "inbox_off_answered",
    })),
  });
  await post("e2e-off-late@example.com");
  expect(to("e2e-off-late@example.com")).toEqual([]);
  expect((await inbound(project.id)).at(-1)).toMatchObject({ sender: "e2e-off-late@example.com", reason: "inbox_off" });
});

test("with plans on, the Inbox-off answer counts in the project's emails: none while its email is paused, and one that fails gives its count back", async () => {
  onTestFinished(() => void vi.unstubAllEnvs());
  vi.stubEnv("BILLING_CONFIG", billingFile());
  const { project, address } = await setup();
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["INBOX"], emailPausedAt: new Date() } });
  const post = (from: string) => postEmail(rawEmail({ from, to: address, subject: "Refund" }), { recipient: address });
  const to = (address: string) => mailbox.emails.filter((email) => email.to.includes(address));
  const sent = async () => (await prisma.projectEmailMonth.findMany({ where: { projectId: project.id } })).map((month) => month.emails);

  await post("e2e-off-paused@example.com");
  expect(to("e2e-off-paused@example.com")).toEqual([]);

  await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: null } });
  mailbox.refuseNext("e2e-off-refused@example.com");
  await post("e2e-off-refused@example.com");
  expect(to("e2e-off-refused@example.com")).toEqual([]);
  expect(await sent()).toEqual([0]);
  await post("e2e-off-taken@example.com");
  expect(to("e2e-off-taken@example.com")).toHaveLength(1);
  expect(await sent()).toEqual([1]);
});

test("a reply to a conversation while the Inbox is off adds nothing to it", async () => {
  const { project, address, subdomain } = await setup();
  await postEmail(rawEmail({ from: "e2e-kim@example.com", to: address, subject: "Refund" }), { recipient: address });
  const { replyToken } = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id } });
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["INBOX"] } });

  const replyAddress = supportAddress(subdomain, DOMAIN, replyToken);
  const reply = rawEmail({ from: "e2e-kim@example.com", to: replyAddress, subject: "Re: Refund", body: "Any news?" });
  expect(await postEmail(reply, { recipient: replyAddress })).toEqual({ status: 200, body: { outcome: "inbox_off" } });
  expect((await conversations(project.id)).map((c) => c.messages.map((m) => m.body))).toEqual([["Hello"]]);
});

test("without a Message-ID, a redelivery is still known by its bytes; another sender reusing a Message-ID is still taken", async () => {
  const { project, address } = await setup();
  const raw = rawEmail({ from: "e2e-kim@example.com", to: address, messageId: null });
  await postEmail(raw, { recipient: address });
  await postEmail(raw, { recipient: address });
  await postEmail(rawEmail({ from: "e2e-kim@example.com", to: address, messageId: "<same@example.com>" }), { recipient: address });
  await postEmail(rawEmail({ from: "e2e-lee@example.com", to: address, messageId: "<same@example.com>" }), { recipient: address });
  expect(await conversations(project.id)).toHaveLength(3);
});

test("signed by someone else, too old, or to an address nobody has: refused", async () => {
  const { address } = await setup();
  const raw = rawEmail({ from: "e2e-kim@example.com", to: address });
  expect(await postEmail(raw, { recipient: address, secret: "wrong" })).toMatchObject({ status: 401 });
  vi.useFakeTimers({ now: Date.now() - 10 * 60_000, toFake: ["Date"] });
  const old = await (async () => {
    const { signInbound } = await import("@/lib/inbound-signature");
    return signInbound("test-inbound-secret", address, "dmarc=pass", Buffer.from(raw));
  })();
  vi.useRealTimers();
  const { POST } = await import("@/app/api/inbound/email/route");
  const stale = await POST(
    new Request("http://tuti.localhost:3100/api/inbound/email", {
      method: "POST",
      headers: { "tuti-recipient": address, "tuti-auth": "dmarc=pass", "tuti-signature": old },
      body: raw,
    }),
  );
  expect(stale.status).toBe(401);
  const nobody = `support@nobody-here.${DOMAIN}`;
  expect(await postEmail(rawEmail({ from: "e2e-kim@example.com", to: nobody }), { recipient: nobody })).toMatchObject({ status: 404 });
});

test("over the hourly limit, mail is refused before its body is stored, and the rest still counts it", async () => {
  const { project, address } = await setup();
  await prisma.inboundEmail.createMany({
    data: Array.from({ length: 500 }, (_, i) => ({
      projectId: project.id,
      recipient: address,
      sender: "e2e-flood@example.com",
      dedupeKey: `flood-${i}`,
      size: 10,
      status: "IGNORED" as const,
    })),
  });
  expect(await postEmail(rawEmail({ from: "e2e-kim@example.com", to: address, subject: "One too many" }), { recipient: address })).toEqual({
    status: 200,
    body: { outcome: "refused" },
  });
  expect(await prisma.inboundEmail.findFirstOrThrow({ where: { projectId: project.id, subject: "One too many" } })).toMatchObject({
    status: "REFUSED",
    reason: "over_hourly_limit",
    raw: null,
    sender: "e2e-kim@example.com",
  });
  expect(await conversations(project.id)).toEqual([]);
});

test("raw bodies that couldn't be read go after 30 days; the rows stay. Projects' email counts go after 30 days", async () => {
  const { project, address } = await setup();
  const make = (days: number) =>
    prisma.inboundEmail.create({
      data: {
        projectId: project.id,
        recipient: address,
        sender: "e2e-kim@example.com",
        dedupeKey: `failed-${days}`,
        raw: new Uint8Array(Buffer.from("raw")),
        size: 3,
        status: "FAILED",
        createdAt: new Date(Date.now() - days * 24 * 60 * 60_000),
      },
    });
  const [old, recent] = [await make(31), await make(29)];
  const [oldDay, recentDay] = [31, 29].map((days) => new Date(new Date(Date.now() - days * 24 * 60 * 60_000).toISOString().slice(0, 10)));
  await prisma.projectEmailDay.createMany({ data: [oldDay!, recentDay!].map((day) => ({ projectId: project.id, day, sent: 1 })) });
  await handlers.pruneInboundEmails({}, { info: () => {}, warn: () => {} });
  expect(await prisma.projectEmailDay.findMany({ where: { projectId: project.id }, select: { day: true } })).toEqual([{ day: recentDay }]);
  expect((await prisma.inboundEmail.findUniqueOrThrow({ where: { id: old.id } })).raw).toBeNull();
  expect((await prisma.inboundEmail.findUniqueOrThrow({ where: { id: recent.id } })).raw).not.toBeNull();
});

test("the same message delivered several times at once is added once", async () => {
  const { project, address } = await setup();
  const raw = rawEmail({ from: "e2e-kim@example.com", to: address, subject: "At once" });
  const results = await Promise.all(Array.from({ length: 4 }, () => postEmail(raw, { recipient: address })));
  expect(results.every((r) => r.status === 200)).toBe(true);
  expect(await conversations(project.id)).toHaveLength(1);
  expect(await inbound(project.id)).toHaveLength(1);
});

test("an email forwarded from the team's own address shows its forwarding works; one that names another address doesn't", async () => {
  const { project, address } = await setup();
  await prisma.emailDomain.create({ data: { projectId: project.id, domain: "acme.example", address: "support@acme.example", dkimTokens: [] } });
  const receivedAt = async () => (await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).receivedAt;

  // Sent to someone else at the domain (a teammate's own forwarding), and to an address that only contains it.
  await postEmail(rawEmail({ from: "e2e-kim@example.com", to: "sales@acme.example, xsupport@acme.example" }), { recipient: address });
  expect(await receivedAt()).toBeNull();
  // A group's list mail to the address: ignored, so not in the Inbox.
  await postEmail(rawEmail({ from: "e2e-kim@example.com", to: "support@acme.example", headers: { Precedence: "list", "List-Id": "<support.acme.example>" } }), { recipient: address });
  expect(await receivedAt()).toBeNull();
  // Sent to the support address directly, the team's address beside it: nothing forwarded it.
  await postEmail(rawEmail({ from: "e2e-kim@example.com", to: address, headers: { Cc: "support@acme.example" } }), { recipient: address });
  expect(await receivedAt()).toBeNull();

  // Gmail's forwarding: To stays the team's address, and X-Forwarded-For names it too.
  await postEmail(rawEmail({ from: "Kim Lee <e2e-kim@example.com>", to: '"Acme Support" <Support@Acme.example>', headers: { "X-Forwarded-For": `support@acme.example ${address}` } }), {
    recipient: address,
  });
  expect(await receivedAt()).toBeInstanceOf(Date);
  expect(await conversations(project.id)).toHaveLength(3);
});

test("an email in the Inbox stays in once, even when recording its forwarding fails", async () => {
  const { project, address } = await setup();
  await prisma.emailDomain.create({ data: { projectId: project.id, domain: "beta.example", address: "support@beta.example", dkimTokens: [] } });
  const updateMany = vi.spyOn(prisma.emailDomain, "updateMany").mockRejectedValueOnce(new Error("connection lost"));
  const raw = rawEmail({ from: "e2e-kim@example.com", to: "support@beta.example" });
  expect(await postEmail(raw, { recipient: address })).toEqual({ status: 200, body: { outcome: "added" } });
  updateMany.mockRestore();
  expect(await inbound(project.id)).toMatchObject([{ status: "ADDED" }]);

  // Delivered again: still one.
  await postEmail(raw, { recipient: address });
  expect(await conversations(project.id)).toHaveLength(1);
});

test("turning Messages on gives the project its support address, so replies can be emailed; not where the server receives no email", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  expect((await call(updateSupportSettings, team, { inbox: true })).email?.address).toBe(supportAddress(project.slug, DOMAIN));
  // With projects' addresses on the host (Email providers, EP7), the one it shows is on it.
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  vi.stubEnv("PROJECT_EMAIL_ON_HOST", "true");
  expect((await call(updateSupportSettings, team, { inbox: true })).email?.address).toBe(`${project.slug}@${DOMAIN}`);

  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "");
  const other = await createProject(owner);
  await call(updateSupportSettings, { ...team, projectId: other.id }, { inbox: true });
  expect(await prisma.mailSubdomain.findUnique({ where: { projectId: other.id } })).toBeNull();
});

test("if getting the address fails, Messages stays off (as the switch shows); trying again turns on both", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const inbox = async () => (await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { supportInbox: true } })).supportInbox;
  // The address lookup fails (the database blips).
  const failing = vi.spyOn(prisma.mailSubdomain, "findUnique").mockRejectedValueOnce(new Error("down"));
  await expect(call(updateSupportSettings, team, { inbox: true })).rejects.toThrow();
  expect(await inbox()).toBe(false);
  failing.mockRestore();
  expect((await call(updateSupportSettings, team, { inbox: true })).email?.address).toBe(supportAddress(project.slug, DOMAIN));
  expect(await inbox()).toBe(true);
});
