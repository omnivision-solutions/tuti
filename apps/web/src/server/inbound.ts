import { createHash } from "node:crypto";

import { type Prisma, prisma } from "@tuti/db";
import { emailConfigured, inboxOffEmail, sendEmail } from "@tuti/email";
import { claimProjectEmail, emailBrand, emailProvider, lockProject, oldFormRefused, projectAddress, releaseProjectEmail, RESERVED_MAIL_NAMES } from "@tuti/jobs";
import { log, MAX_MESSAGE_LENGTH } from "@tuti/shared";
import { REPLY_PREFIXES, stripQuotes } from "@tuti/shared/email-quotes";
import { simpleParser } from "mailparser";

import { looksAutomated, LOOP_HEADER, noiseReason } from "@/lib/email-noise";

import { addMessage, conversationPerson, startConversation } from "./operations/conversations";
import { storeAttachments } from "./attachments";
import { emailText, PARSER_OPTIONS } from "./email-text";
import { inboxPath } from "./inbox-path";
import { productsOff } from "./operations/products";
import { lockSender, senderCounts, spamVerdict } from "./spam";

/**
 * Receiving email in the support inbox (docs/plan.md, Support inbox, "Receiving email"): each project
 * has an address on the support domain, `support@<subdomain>.<SUPPORT_EMAIL_DOMAIN>`, its team
 * forwards its own support address to, and `<subdomain>@<SUPPORT_EMAIL_DOMAIN>` takes its mail too (Email
 * providers, EP6); whatever receives mail for the domain posts each message to /api/inbound/email,
 * and it's read here: stored first, then added to a conversation (or ignored, with the reason), in
 * one transaction, so a redelivery or a retry adds it once.
 */

export const MAX_RECEIVED_BYTES = 25 * 1024 * 1024;
/** More than this an hour, and a project's mail is refused (kept as a row, without its body). */
export const RECEIVED_PER_HOUR = 500;
/** Raw bodies not yet read or failed, per project and per server: past either, mail is refused. */
const PENDING_BYTES_PER_PROJECT = 1024 ** 3;
const PENDING_BYTES_PER_SERVER = 20 * 1024 ** 3;
/** "Nobody reads this" answers to an Inbox that's off, per project a day: a domain has any number of proven senders. */
export const INBOX_OFF_ANSWERS_PER_DAY = 20;

/** The domain support addresses are on, or null when the server doesn't receive email. */
export function supportDomain(): string | null {
  return process.env.SUPPORT_EMAIL_DOMAIN?.trim().toLowerCase() || null;
}

/** A project's old support address, and a conversation's reply address on it (projectAddress picks the form it uses). */
export const supportAddress = (subdomain: string, domain: string, token?: string) =>
  `support${token ? `+${token}` : ""}@${subdomain}.${domain}`;

/**
 * The project and reply token an address on the support domain is for: `<anything>[+<token>]@<subdomain>.<domain>`,
 * or `<name>[+<token>]@<domain>` (docs/plan.md, Email providers, EP6), never for a reserved name.
 */
function recipientOf(address: string, domain: string) {
  const at = address.lastIndexOf("@");
  const host = address.slice(at + 1).toLowerCase();
  if (at < 1) {
    return null;
  }
  const local = address.slice(0, at).toLowerCase();
  const token = /\+([a-f0-9]{32})$/.exec(local)?.[1] ?? null;
  if (host === domain) {
    const subdomain = local.split("+")[0]!;
    return subdomain && !RESERVED_MAIL_NAMES.includes(subdomain) ? { subdomain, token } : null;
  }
  if (!host.endsWith(`.${domain}`)) {
    return null;
  }
  const subdomain = host.slice(0, -domain.length - 1);
  return subdomain.includes(".") ? null : { subdomain, token };
}

export { mailSubdomain } from "@tuti/jobs";

/**
 * Whether the support email works: an email to the support address went into the Inbox (not one ignored or refused, nor a
 * reply to a conversation's address, support+<token>@ or <name>+<token>@). Imported conversations come with no email received. Its
 * conversation may be gone since (past the plan's history): still true. Home's and Inbox › General's setup step.
 */
export async function supportEmailReceived(projectId: string): Promise<boolean> {
  const [{ found }] = await prisma.$queryRaw<[{ found: boolean }]>`SELECT EXISTS (SELECT 1 FROM inbound_email i LEFT JOIN conversation c ON c.id = i."conversationId" WHERE i."projectId" = ${projectId} AND i.status = 'ADDED' AND i.recipient !~ '[+][0-9a-f]{32}@' AND (c.id IS NULL OR c.origin = 'EMAIL')) AS found`;
  return found;
}

export type Authentication = { spf: string; dkim: string; dmarc: string };

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** Headers by lowercase name, as their text. */
function headersOf(lines: readonly { key: string; line: string }[]) {
  const headers = new Map<string, string>();
  for (const { key, line } of lines) {
    if (!headers.has(key.toLowerCase())) {
      headers.set(key.toLowerCase(), line.slice(line.indexOf(":") + 1).trim());
    }
  }
  return headers;
}

/** The mailboxes parsed To and Cc name, lowercase: never an address written in a display name. */
const mailboxesOf = (...fields: Mail["to"][]) =>
  fields
    .flatMap((field) => (Array.isArray(field) ? field : field ? [field] : []))
    .flatMap((object) => object.value.flatMap((entry) => (entry.group ? entry.group : [entry])))
    .flatMap((entry) => (entry.address ? [entry.address.toLowerCase()] : []));

/** The addresses these headers name, lowercase. */
const addressesIn = (lines: readonly { key: string; line: string }[], keys: string[]) =>
  lines
    .filter(({ key }) => keys.includes(key.toLowerCase()))
    .flatMap(({ line }) => line.slice(line.indexOf(":") + 1).toLowerCase().match(/[^\s<>,;:"()]+@[a-z0-9.-]+/g) ?? []);

/**
 * The addresses a forwarded email was first sent to: its To and Cc (forwarders keep them), and what
 * forwarders add (Gmail's X-Forwarded-For). None when To or Cc names an address on the support domain:
 * then it was sent here directly, perhaps with the team's address beside it, which proves no forwarding.
 */
function forwardedFrom(lines: readonly { key: string; line: string }[], domain: string) {
  const addressed = addressesIn(lines, ["to", "cc"]);
  if (addressed.some((address) => address.endsWith(`@${domain}`) || address.endsWith(`.${domain}`))) {
    return [];
  }
  return [...addressed, ...addressesIn(lines, ["delivered-to", "x-original-to", "x-forwarded-for", "x-gm-original-to"])];
}

/** What happened to it, as the receiver should hear it: 200 (taken, ignored or refused), 404 (no such address), 500 (try again). */
export type Received = { status: 200 | 404 | 500; outcome: string };

/** Receives one raw message sent to `recipient` (the envelope's), as the receiver authenticated it. */
export async function receiveEmail(recipient: string, auth: Authentication, raw: Buffer): Promise<Received> {
  const domain = supportDomain();
  const to = domain ? recipientOf(recipient.trim().toLowerCase(), domain) : null;
  const owner = to ? await prisma.mailSubdomain.findUnique({ where: { subdomain: to.subdomain }, select: { projectId: true } }) : null;
  if (!to || !owner?.projectId) {
    return { status: 404, outcome: "no such address" };
  }
  const projectId = owner.projectId;
  const mail = await simpleParser(raw, PARSER_OPTIONS);
  // The receiver's DMARC result names no domain, and the sender is From's first address: with a second From or more
  // than one address in it, a pass may be for another one's domain. Then it proves nobody (kept that way, "unproven",
  // so it never counts later either, and the spam filter's lists and trust don't go by its first address); the mail
  // still comes in.
  const fromFields = mail.headerLines.filter(({ key }) => key.toLowerCase() === "from").length;
  if (auth.dmarc !== "fail" && (fromFields !== 1 || mail.from?.value.length !== 1 || mail.from.value[0]!.group)) {
    auth = { ...auth, dmarc: "unproven" };
  }
  const sender = mail.from?.value[0]?.address?.toLowerCase() ?? "";
  const messageId = mail.messageId ?? null;
  const dedupeKey = sha256(messageId ? `${messageId}\n${sender}` : raw);
  const subject = (mail.subject ?? "").slice(0, 500);

  // Stored first (or found, if this is a redelivery), unless a limit says no.
  const store = () => prisma.$transaction(async (tx) => {
    const seen = await tx.inboundEmail.findUnique({ where: { projectId_dedupeKey: { projectId, dedupeKey } } });
    if (seen) {
      return seen;
    }
    // One at a time per project, then per server (always in that order), so the limits hold.
    await lockProject(tx, projectId);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(4, 0)`;
    const hourAgo = new Date(Date.now() - 60 * 60_000);
    const [lastHour, projectPending, serverPending] = await Promise.all([
      tx.inboundEmail.count({ where: { projectId, createdAt: { gt: hourAgo } } }),
      tx.inboundEmail.aggregate({ where: { projectId, raw: { not: null } }, _sum: { size: true } }),
      tx.inboundEmail.aggregate({ where: { raw: { not: null } }, _sum: { size: true } }),
    ]);
    const refused =
      lastHour >= RECEIVED_PER_HOUR
        ? "over_hourly_limit"
        : (projectPending._sum.size ?? 0) + raw.length > PENDING_BYTES_PER_PROJECT
          ? "over_project_storage"
          : (serverPending._sum.size ?? 0) + raw.length > PENDING_BYTES_PER_SERVER
            ? "over_server_storage"
            : null;
    return tx.inboundEmail.create({
      data: {
        projectId,
        recipient: recipient.trim().toLowerCase(),
        sender,
        subject,
        messageId,
        dedupeKey,
        raw: refused ? null : new Uint8Array(raw),
        size: raw.length,
        ...auth,
        status: refused ? "REFUSED" : "RECEIVED",
        reason: refused ?? "",
      },
    });
  });
  // The same message delivered twice at once: the second finds the first's row.
  const row = await store().catch(async (error: unknown) => {
    const seen = await prisma.inboundEmail.findUnique({ where: { projectId_dedupeKey: { projectId, dedupeKey } } });
    if (!seen) {
      throw error;
    }
    return seen;
  });
  if (row.status !== "RECEIVED" && row.status !== "FAILED") {
    return { status: 200, outcome: row.status.toLowerCase() };
  }
  let outcome: string;
  try {
    outcome = await readEmail(row.id, projectId, to, auth, raw, mail, sender);
  } catch (error) {
    if (error instanceof AlreadyRead) {
      return { status: 200, outcome: "already read" };
    }
    log.error("Reading a received email failed", { projectId, inboundEmailId: row.id, error });
    await prisma.inboundEmail.update({ where: { id: row.id }, data: { status: "FAILED", reason: "processing_failed" } });
    return { status: 500, outcome: "failed" };
  }
  // Sent to the team's own address, forwarded here and in the Inbox: its forwarding works (Settings →
  // Support); list mail (a group's) and refused mail never get here. Only a status: anyone who knows
  // the support address can write headers that look forwarded. The email is in either way, so a
  // failure here mustn't fail it (a retry would add it again).
  const forwarded = outcome === "added" ? forwardedFrom(mail.headerLines, domain!) : [];
  if (forwarded.length > 0) {
    // Any of its own domains' addresses (EP3).
    const where = { projectId, address: { in: forwarded } };
    await Promise.all([prisma.emailDomain.updateMany({ where, data: { receivedAt: new Date() } }), prisma.projectEmailDomain.updateMany({ where, data: { receivedAt: new Date() } })])
      .catch((error: unknown) => log.warn("Recording a forwarded email failed", { projectId, inboundEmailId: row.id, error }));
  }
  return { status: 200, outcome };
}

type Mail = Awaited<ReturnType<typeof simpleParser>>;

/**
 * Who's in a conversation by email: its person, and anyone who's written in it from another address. Not a signed-out
 * visitor's address: they typed it, never proved it, and read the conversation in the widget by their visitor token, so
 * mail from it (its owner answering the team's reply) starts a conversation of its own instead.
 */
async function conversationAddresses(conversationId: string) {
  const conversation = await prisma.conversation.findUniqueOrThrow({
    where: { id: conversationId },
    select: {
      email: true,
      name: true,
      emailVerified: true,
      visitorHash: true,
      user: { select: { name: true, email: true, deletedAt: true, ssoIdentity: { select: { externalId: true, email: true } } } },
      messages: { where: { fromAddress: { not: null } }, select: { fromAddress: true }, distinct: ["fromAddress"] },
    },
  });
  const unproven = !conversation.user && !!conversation.visitorHash && !conversation.emailVerified;
  const person = unproven ? undefined : conversationPerson(conversation).email?.toLowerCase();
  return { person, others: conversation.messages.map((m) => m.fromAddress!.toLowerCase()), unproven };
}

/**
 * The project's user with this address, when the mail proved its domain (DMARC passed): an account
 * that verified the address first, then someone from the project's app. Otherwise nobody, and the
 * conversation is with the address alone.
 */
export async function userWithAddress(projectId: string, address: string): Promise<string | null> {
  const account = await prisma.user.findFirst({ where: { email: address, emailVerified: true, ssoIdentity: null }, select: { id: true } });
  if (account) {
    return account.id;
  }
  const sso = await prisma.ssoIdentity.findFirst({ where: { projectId, email: address }, orderBy: { updatedAt: "desc" }, select: { userId: true } });
  return sso?.userId ?? null;
}

/**
 * The name in an email's From ("Kim Lee <kim@…>"), trimmed and cut short. None when it has an address in it: the
 * sender's own again, or another one it would pass for in the Inbox's list and the team's emails. Look-alikes (a
 * fullwidth ＠) are folded first (NFKC), and control and formatting characters (a right-to-left override) dropped, but
 * not the zero-width joiners Persian, Indic and emoji names spell with.
 */
function fromName(mail: Mail) {
  const cleaned = mail.from?.value[0]?.name
    ?.normalize("NFKC")
    .replace(/(?![\u200C\u200D])[\p{Cc}\p{Cf}]/gu, "")
    .trim();
  const name = cleaned && cutName(cleaned);
  // Something to show: a letter, number, symbol or punctuation once what draws nothing is set aside (joiners, Hangul
  // fillers, variation selectors, a blank braille cell). And no address in it.
  const shown = name?.replace(/[\s\p{Default_Ignorable_Code_Point}\u2800]/gu, "");
  return name && shown && /[\p{L}\p{N}\p{S}\p{P}]/u.test(shown) && !name.includes("@") ? name : null;
}

/**
 * Up to 100 of what a reader sees as one character (graphemes), so a flag or an emoji at the cut isn't left in half,
 * and never more than 200 UTF-16 units (one grapheme can carry any number of combining marks).
 */
function cutName(name: string) {
  let cut = "";
  let count = 0;
  for (const { segment } of new Intl.Segmenter().segment(name)) {
    if (count === 100 || cut.length + segment.length > 200) {
      break;
    }
    cut += segment;
    count++;
  }
  return cut.trim();
}

/** An email's Reply-To, lowercase, where it names one other than its From (a sign the spam filter's models read); else null. */
function replyToOf(mail: Mail, sender: string) {
  const address = mail.replyTo?.value[0]?.address?.toLowerCase().slice(0, 320);
  return address && address !== sender ? address : null;
}

/** Another request read this email first. */
class AlreadyRead extends Error {}

/** Reads a stored email into the inbox; returns what happened ("added", or why it was ignored). */
async function readEmail(id: string, projectId: string, { subdomain, token }: { subdomain: string; token: string | null }, auth: Authentication, raw: Buffer, mail: Mail, sender: string): Promise<string> {
  const headers = headersOf(mail.headerLines);
  // Only from received or failed, in the transaction that adds its message: a second reader at the
  // same time (two redeliveries of a failed one) finds it read, and its own message rolls back.
  const finish = async (tx: Prisma.TransactionClient, data: Prisma.InboundEmailUpdateManyMutationInput & { conversationId?: string }) => {
    const { count } = await tx.inboundEmail.updateMany({ where: { id, status: { in: ["RECEIVED", "FAILED"] } }, data: { ...data, raw: null } });
    if (count !== 1) {
      throw new AlreadyRead();
    }
  };
  const ignore = async (reason: string) => {
    await prisma.$transaction((tx) => finish(tx, { status: "IGNORED", reason }));
    return reason;
  };

  const subject = mail.subject ?? "";
  const noise = noiseReason({ headers, from: sender, subject, nullSender: headers.get("return-path") === "<>" });
  if (noise) {
    return ignore(noise);
  }
  const automated = looksAutomated({ headers, from: sender, replyTo: replyToOf(mail, sender) });
  const domain = supportDomain()!;
  const senderHost = sender.slice(sender.lastIndexOf("@") + 1);
  if (senderHost === domain || senderHost.endsWith(`.${domain}`)) {
    return ignore("from_own_address");
  }

  // Its text, and the words of its HTML (links kept, quotes as "> ").
  const plain = await emailText(raw, mail);
  const { text, stripped } = stripQuotes(plain, subject);
  const body = (text || "(No text)").slice(0, MAX_MESSAGE_LENGTH);
  // What a conversation it started would be about (its subject).
  const topic = subject.replace(REPLY_PREFIXES, "").trim().slice(0, 200);
  // Its Inbox is off (docs/plan.md, "Products on and off for real"): kept as ignored, never added to a conversation, and
  // answered as automated replies are (docs/support-email.md): only a proven sender (DMARC passed; automatic mail is
  // ignored above), never what the spam filter would file, at most once a day each, and INBOX_OFF_ANSWERS_PER_DAY in all.
  // Marked answered before it's sent, so two at once answer once.
  if ((await productsOff(projectId)).includes("INBOX")) {
    if (auth.dmarc !== "pass") {
      return ignore("inbox_off");
    }
    const userId = await userWithAddress(projectId, sender);
    const answer = await prisma.$transaction(async (tx) => {
      // The sender's first: the spam filter takes it below, and one of their emails starting a conversation holds it already.
      await lockSender(tx, projectId, sender);
      await lockProject(tx, projectId);
      const dayAgo = new Date(Date.now() - 24 * 60 * 60_000);
      const today = { projectId, reason: "inbox_off_answered", createdAt: { gt: dayAgo } };
      // Counted by when each email came: one retried a day after it came isn't answered, so no answer escapes the counts.
      const [mine, all, received] = await Promise.all([
        tx.inboundEmail.count({ where: { ...today, sender } }),
        tx.inboundEmail.count({ where: today }),
        tx.inboundEmail.findUniqueOrThrow({ where: { id }, select: { createdAt: true } }),
      ]);
      const answer =
        received.createdAt > dayAgo &&
        mine === 0 &&
        all < INBOX_OFF_ANSWERS_PER_DAY &&
        !(
          await spamVerdict(tx, {
            projectId,
            address: sender,
            userId,
            proven: true,
            email: { sender, dmarc: auth.dmarc },
            subject: topic || null,
            text: body,
            name: mail.from?.value[0]?.name || null,
            sentTo: mailboxesOf(mail.to, mail.cc),
          })
        ).spam;
      await finish(tx, { status: "IGNORED", reason: answer ? "inbox_off_answered" : "inbox_off" });
      return answer;
    });
    // Ignored either way: a reply that fails is only logged (a retry would find it read).
    if (answer) {
      await answerInboxOff(projectId, subdomain, sender, mail).catch((error: unknown) => log.warn("Answering an email to an Inbox that's off failed", { projectId, inboundEmailId: id, error }));
    }
    return "inbox_off";
  }
  // What came with it (not the images its HTML shows inline: logos, signatures), kept before its
  // message is written, and removed again if it isn't.
  const files = (mail.attachments ?? []).filter((a) => !a.related).map((a) => ({ filename: a.filename ?? "", contentType: a.contentType, content: a.content }));
  const attachments = await storeAttachments(projectId, files);
  const keepAttachments = async (tx: Prisma.TransactionClient, messageId: string) => {
    if (attachments.stored.length > 0) {
      await tx.conversationAttachment.createMany({ data: attachments.stored.map((file) => ({ ...file, projectId, messageId })) });
    }
  };
  const received = {
    emailMessageId: mail.messageId ?? null,
    original: stripped ? plain.slice(0, 200_000) : null,
    attachmentsDropped: attachments.dropped,
  };
  // Removed again only if nothing that points at them was written: once the message is in, they're its.
  let written = false;
  try {
    return await place();
  } catch (error) {
    if (!written) {
      await attachments.discard();
    }
    throw error;
  }

  async function place(): Promise<string> {
    const dmarcPassed = auth.dmarc === "pass";

    // A reply: the token in its address, else a Message-ID we sent that it names (In-Reply-To,
    // References), finds the conversation; but only its people, with DMARC passed, join it (the token
    // and our Message-IDs are random secrets sent only to them; DMARC proves the domain, not the mailbox).
    // The Message-IDs of mail we received never count: their senders chose them, and others have copies.
    const select = { id: true, number: true, userId: true, replyToken: true } as const;
    const named = [mail.inReplyTo, ...(Array.isArray(mail.references) ? mail.references : mail.references ? [mail.references] : [])].filter(
      (id): id is string => !!id,
    );
    const found =
      (token ? await prisma.conversation.findFirst({ where: { projectId, replyToken: token }, select }) : null) ??
      (named.length > 0
        ? ((
            await prisma.conversationMessage.findFirst({
              where: {
                projectId,
                OR: [{ sentMessageId: { in: named.slice(-50) } }, { deliveredMessageId: { in: named.slice(-50) } }],
              },
              orderBy: { createdAt: "desc" },
              select: { conversation: { select } },
            })
          )?.conversation ?? null)
        : null);
    if (found && dmarcPassed) {
      let conversation = found;
      let addresses = await conversationAddresses(found.id);
      // A signed-out visitor's conversation: mail from its address started one of its own (below), and further
      // replies to the visitor's go on there, the latest one this address's proven mail (DMARC passed, so never one
      // forged into Spam) to its reply address went to, which they join by that conversation's own people. Replies
      // that lost the reply address (only its Message-IDs) start one each.
      if (addresses.unproven) {
        const earlier = await prisma.inboundEmail.findFirst({
          where: {
            projectId,
            sender,
            dmarc: "pass",
            status: "ADDED",
            recipient: { contains: `+${found.replyToken}@` },
            conversationId: { not: found.id },
          },
          orderBy: { createdAt: "desc" },
          select: { conversationId: true },
        });
        const own = earlier && (await prisma.conversation.findFirst({ where: { id: earlier.conversationId!, projectId }, select }));
        if (own) {
          conversation = own;
          addresses = await conversationAddresses(own.id);
        }
      }
      const { person, others } = addresses;
      if (sender === person || others.includes(sender)) {
        const message = await addMessage(
          conversation.id,
          projectId,
          {
            author: "USER",
            authorId: sender === person ? conversation.userId : null,
            channel: "EMAIL",
            body,
            ...received,
            fromAddress: sender === person ? null : sender,
          },
          async (tx, messageId) => {
            await keepAttachments(tx, messageId);
            // A follow-up that doesn't look automated: a person writes in it, for good.
            if (!automated) {
              await tx.conversation.updateMany({ where: { id: conversation.id, likelyAutomated: true }, data: { likelyAutomated: false } });
            }
            await finish(tx, { status: "ADDED", conversationId: conversation.id });
          },
        );
        written = true;
        await inboxPath(projectId, { conversation, message });
        return "added";
      }
    }

    // Anything else starts a conversation: with the project's user who has this address when DMARC
    // passed, else with the address alone; what the spam filter files (mail that failed DMARC, a sender
    // the team blocked) goes to Spam, and nobody is told.
    const userId = dmarcPassed ? await userWithAddress(projectId, sender) : null;
    const sentTo = mailboxesOf(mail.to, mail.cc);
    const started = await startConversation(projectId, {
      userId,
      email: userId ? null : sender,
      name: userId ? null : fromName(mail),
      subject: topic || undefined,
      body,
      origin: "EMAIL",
      channel: "EMAIL",
      likelyAutomated: automated,
      // The team's decisions and trust go by the address only where its mail could be its own: a forged From proves nobody.
      filter: (tx, first) =>
        spamVerdict(tx, {
          projectId,
          address: (senderCounts(auth.dmarc) && sender) || null,
          userId,
          proven: dmarcPassed,
          email: { sender, dmarc: auth.dmarc },
          // As written, an address in it too: only the rules read it.
          name: mail.from?.value[0]?.name || null,
          sentTo,
          ...first,
        }),
      received: { ...received, fromAddress: null },
      alongside: async (tx, conversationId, messageId) => {
        if (!userId) {
          await tx.conversation.update({ where: { id: conversationId }, data: { emailVerified: dmarcPassed } });
        }
        await keepAttachments(tx, messageId);
        // Its Reply-To, for the spam filter's models: only where they'll check it (the conversation has `pathDueAt`, which
        // the verdict set in this transaction), and cleared once they have.
        const { pathDueAt } = await tx.conversation.findUniqueOrThrow({ where: { id: conversationId }, select: { pathDueAt: true } });
        // Its To and Cc, for workflows' "Sent to" (inbox-path.ts).
        await finish(tx, { status: "ADDED", conversationId, sentTo: sentTo.slice(0, 50), ...(pathDueAt && { replyTo: replyToOf(mail, sender) }) });
      },
    });
    written = true;
    // What the spam filter filed stops here; the rest runs its workflows, and the team is told.
    await inboxPath(projectId, { started: started.conversation, message: started.message });
    return "added";
  }
}

/**
 * Tells `to` the project's Inbox is off (readEmail decides who hears), from its support address, marked automatic so
 * auto-responders don't answer it. Counted in the project's email limits; not to an address on its block list (it complained, or bounced for good).
 */
async function answerInboxOff(projectId: string, subdomain: string, to: string, mail: Mail) {
  // A project left on the old form, with a sender that can't send it, isn't answered (logged): Email providers, EP7.
  if (!emailConfigured() || oldFormRefused(projectId, subdomain) || (await prisma.emailBlock.findUnique({ where: { projectId_email: { projectId, email: to } } }))) {
    return;
  }
  const claim = await claimProjectEmail(projectId);
  if (!claim) {
    return;
  }
  const domain = supportDomain()!;
  try {
    const [sending, brand] = await Promise.all([emailProvider().sending(projectId, domain), emailBrand(projectId)]);
    await sendEmail({
      to,
      send: sending.send,
      from: `"${brand.projectName.replace(/["\\\r\n]/g, "")}" <${projectAddress(subdomain, domain)}>`,
      headers: {
        [LOOP_HEADER]: subdomain,
        "Auto-Submitted": "auto-replied",
        ...(mail.messageId && { "In-Reply-To": mail.messageId, References: mail.messageId }),
      },
      ...inboxOffEmail({ ...brand, subject: mail.subject ?? "" }),
    });
  } catch (error) {
    await releaseProjectEmail(projectId, claim);
    throw error;
  }
}
