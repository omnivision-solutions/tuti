import { nativeLanguageName } from "@tuti/shared/languages";

import { noticeText, STEP_ASIDE_MS, teamTextIsOriginal, translationComing, translationsPendingBefore } from "./conversation-translation";
import { randomUUID } from "node:crypto";

import { INBOX_CHANNEL, Prisma, prisma } from "@tuti/db";
import { conversationEmail, conversationReplyEmail, emailConfigured, sendEmail } from "@tuti/email";
import { type JobInput, plansEnabled } from "@tuti/shared";
import { mediaStorage } from "@tuti/shared/storage";

import { enqueue, enqueueAll, type JobLogger, type JobResult } from "./index";
import { cappedProjects, claimProjectEmail, monthCappedProjects, releaseProjectEmail, tellEmailLimit } from "./email-limits";
import { emailsTogether, type Gently } from "./emails-together";
import { BOUNCED_ADDRESS, emailBlocks } from "./email-blocks";
import { sendsFrom, stepsAtSender } from "./email-domains";
import { emailProvider } from "./email-provider";
import { oldFormRefused, projectAddress } from "./mail-subdomain";
import { fromName, ownSender, ownSenderSelect } from "./project-sender";
import { emailBrand } from "./email-brand";

/** Tuti's loop header (apps/web lib/email-noise.ts): mail that comes back with it is known as ours. */
const LOOP_HEADER = "X-Tuti-Loop";

/** The team hears about a conversation at most this often, however many messages the user sends. */
export const NOTIFY_EVERY_MS = 10 * 60 * 1000;

/**
 * Who hears about a user's message in a conversation, by email and on their phones (push.ts), so the two never disagree:
 * its assignee, or with nobody assigned, every team member with New conversations on (Account's notifications).
 */
export const teamToTell = (conversation: { projectId: string; assigneeId: string | null }) => ({
  projectId: conversation.projectId,
  ...(conversation.assigneeId ? { userId: conversation.assigneeId } : { emailNewConversations: true }),
});

/**
 * Who wrote a user's message, as the team is told: someone else on the email thread (a Cc'd colleague) by their address;
 * the person by their account's name, or the name their email gave with its address beside it (anyone can give any
 * name), or the address.
 */
export const whoWrote = (
  message: { fromAddress: string | null },
  conversation: { user: { name: string } | null; name: string | null; email: string | null },
) =>
  message.fromAddress ??
  conversation.user?.name ??
  (conversation.name && conversation.email ? `${conversation.name} (${conversation.email})` : conversation.email) ??
  "Someone";

/**
 * A user wrote in the support inbox (docs/plan.md, Support inbox): emails the conversation's
 * assignee, or with nobody assigned, every team member with New conversations on (Account's notifications). Spam
 * tells nobody. At most once every NOTIFY_EVERY_MS per conversation (claimed before sending, so two
 * runs at once send once; released if sending fails, so the retry sends).
 */
export async function conversationMessage({ messageId, only }: JobInput<"conversationMessage">, log: JobLogger): Promise<JobResult> {
  if (!emailConfigured() || !process.env.APP_URL) {
    return { skipped: "email isn't set up" };
  }
  const message = await prisma.conversationMessage.findUnique({
    where: { id: messageId },
    select: {
      author: true,
      body: true,
      createdAt: true,
      fromAddress: true,
      conversation: {
        select: {
          id: true,
          projectId: true,
          number: true,
          subject: true,
          spam: true,
          sample: true,
          handledBy: true,
          email: true,
          name: true,
          notifiedAt: true,
          assigneeId: true,
          user: { select: { name: true } },
          project: { select: { slug: true, name: true } },
        },
      },
    },
  });
  const conversation = message?.conversation;
  // Nor sample content (Home's "Add sample content": its person isn't real), nor one the AI has (docs/plan.md, Inbox
  // automation): nothing about it reaches the team till it's theirs.
  if (!message || !conversation || message.author !== "USER" || conversation.spam || conversation.sample || conversation.handledBy === "AI") {
    return { skipped: "nothing to tell" };
  }
  const team = await prisma.teamMember.findMany({ where: teamToTell(conversation), select: { user: { select: { email: true } } } });
  const recipients = only ? team.filter((member) => only.includes(member.user.email)) : team;
  if (recipients.length === 0) {
    return { skipped: "nobody to tell" };
  }
  // Worked out before the claim, so nothing between claiming and sending can fail and leave the claim unsent.
  const earlier = await prisma.conversationMessage.count({
    where: { conversationId: conversation.id, author: "USER", createdAt: { lt: message.createdAt } },
  });
  const app = new URL(process.env.APP_URL).origin;
  const url = `${app}/app/${conversation.project.slug}/inbox/${conversation.number}`;
  // Its translation, where it gets one (docs/plan.md L22). Never throws: the text as it is, where it can't be read.
  const emailOf = (told: { text: string; translated: boolean; translatedFrom: string | null }) => conversationEmail({
    projectName: conversation.project.name,
    from: whoWrote(message, conversation),
    // The user's first message is the conversation's start.
    isNew: earlier === 0,
    subject: conversation.subject,
    // Translated: what the team reads in the Inbox, with the language it came in named.
    body: told.text,
    ...(told.translated && { translatedFrom: told.translatedFrom ? nativeLanguageName(told.translatedFrom) : "" }),
    url,
    assigned: !!conversation.assigneeId,
    // Its project's row on Account's notifications.
    settingsUrl: `${app}/app/account#new-conversations-${conversation.project.slug}`,
  });
  const email = emailOf(await noticeText(messageId).catch(() => ({ text: message.body, translated: false, translatedFrom: null })));
  if (only) {
    // A retry for the addresses the first run couldn't reach: each failure fails the job, for another try.
    await Promise.all(recipients.map((member) => sendEmail({ to: member.user.email, ...email })));
    return { emailed: recipients.length };
  }
  // Told recently (most messages in a chat).
  if (conversation.notifiedAt && conversation.notifiedAt.getTime() > Date.now() - NOTIFY_EVERY_MS) {
    return { skipped: "told recently" };
  }
  // An earlier message of theirs still being translated, whose email can claim the turn (sent once the last email's
  // NOTIFY_EVERY_MS was over) and is on its way (a recent one: STEP_ASIDE_MS): it tells them once it's translated; this
  // one, a quick "hallo?" after it, doesn't take its place.
  const claimable = conversation.notifiedAt && new Date(conversation.notifiedAt.getTime() + NOTIFY_EVERY_MS);
  if (await translationsPendingBefore(conversation.id, { id: messageId, createdAt: message.createdAt }, claimable)) {
    return { skipped: "an earlier message's email tells them" };
  }
  const previous = conversation.notifiedAt;
  const claimedAt = new Date();
  const { count } = await prisma.conversation.updateMany({
    where: { id: conversation.id, OR: [{ notifiedAt: null }, { notifiedAt: { lt: new Date(claimedAt.getTime() - NOTIFY_EVERY_MS) } }] },
    data: { notifiedAt: claimedAt },
  });
  if (count === 0) {
    return { skipped: "told recently" };
  }
  // Each address on its own: one that's refused doesn't keep the others from hearing.
  const results = await Promise.allSettled(team.map((member) => sendEmail({ to: member.user.email, ...email })));
  const failed = results.filter((result) => result.status === "rejected");
  if (failed.length === 0) {
    return { emailed: team.length };
  }
  log.warn(`Emailing the team about conversation #${conversation.number} failed for ${failed.length} of ${team.length}: ${String((failed[0] as PromiseRejectedResult).reason)}`);
  if (failed.length < team.length) {
    // Some heard: the others are tried again on their own, so nobody gets a second copy.
    const missed = team.filter((_, i) => results[i]!.status === "rejected").map((member) => member.user.email);
    try {
      await enqueue("conversationMessage", { messageId, only: missed });
    } catch (error) {
      // Their retry couldn't be queued: the whole job runs again instead. Those who heard may hear twice,
      // which beats someone never hearing.
      await prisma.conversation.updateMany({ where: { id: conversation.id, notifiedAt: claimedAt }, data: { notifiedAt: previous } });
      log.warn(`Couldn't queue emailing ${missed.length} of the team about conversation #${conversation.number} again: ${String(error)}`);
      throw error;
    }
    return { emailed: team.length - failed.length, retrying: failed.length };
  }
  // Nobody heard: the claim goes back for the retry, unless a newer run has claimed it since.
  await prisma.conversation.updateMany({ where: { id: conversation.id, notifiedAt: claimedAt }, data: { notifiedAt: previous } });
  throw (failed[0] as PromiseRejectedResult).reason;
}

/**
 * Raw received emails (support inbox) still unread after 30 days, failed or stuck: their bodies go, the
 * rows stay. SES's events a week on (SNS stops sending one again long before), and projects' email
 * counts a month on (their rates look back two weeks).
 */
export async function pruneInboundEmails(): Promise<JobResult> {
  const [{ count }, events] = await Promise.all([
    prisma.inboundEmail.updateMany({
      where: { raw: { not: null }, createdAt: { lt: new Date(Date.now() - 30 * 24 * 60 * 60_000) } },
      data: { raw: null },
    }),
    prisma.emailEvent.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 7 * 24 * 60 * 60_000) } } }),
    prisma.projectEmailDay.deleteMany({ where: { day: { lt: new Date(Date.now() - 30 * 24 * 60 * 60_000) } } }),
  ]);
  return { pruned: count, events: events.count };
}


/** A team message is emailed if it's still unseen this long after it was written. */
export const EMAIL_UNSEEN_AFTER_MS = 60_000;
/** A run that died holds its claim this long before another run takes the messages again. */
const CLAIM_FOR_MS = 10 * 60_000;
/** Tries to email a message; imported ones are saved with them used up (import-inbox.ts), which releases from before importId skip. */
export const MAX_TRIES = 3;
/** References keeps the thread's latest Message-IDs, as many as this. */
const MAX_REFERENCES = 20;

/**
 * Whether a conversation's automated replies may be emailed (docs/plan.md, Inbox automation, "Never an automated reply to
 * mail we can't prove"): only where its address is proven, one of the project's users or an email whose DMARC passed. The
 * one rule: `automated` and the job's query below send by it, and the conversation's page says by it when one isn't sent.
 */
export const automatedRepliesEmailed = (conversation: { userId: string | null; emailVerified: boolean }) => conversation.userId !== null || conversation.emailVerified;

/**
 * Automated replies that may be emailed: the AI's that answer a user's message, a workflow's set reply among them (they
 * carry a `requestId`; the answer "Ask a person" copies in has none, and isn't emailed), where automatedRepliesEmailed
 * says so. Never the AI's card on a feature request (`aiCard`): only the widget can confirm it. Sent with `Auto-Submitted: auto-replied`.
 */
const automated = { author: "AI" as const, requestId: { not: null }, aiCard: { equals: Prisma.DbNull }, conversation: { OR: [{ userId: { not: null } }, { emailVerified: true }] } };
/** `automated` in SQL, over a message `m` and its conversation `c` (the sender's queue, and close-answered's "not got yet"). */
const AUTOMATED_SQL = Prisma.sql`(m."author" = 'AI' AND m."requestId" IS NOT NULL AND m."aiCard" IS NULL AND (c."userId" IS NOT NULL OR c."emailVerified"))`;

/**
 * The team's messages still to email, and automated replies (above): unseen a minute on, not notes, not imported, not
 * sent, with tries left, and nobody else sending them.
 */
const unsent = (now: Date) => ({
  AND: [{ OR: [{ author: "TEAM" as const }, automated] }],
  note: false,
  seenAt: null,
  // Imported from another tool (docs/plan.md, Switching from Featurebase): years-old replies are never emailed.
  importId: null,
  emailStatus: null,
  emailAttempts: { lt: MAX_TRIES },
  createdAt: { lte: new Date(now.getTime() - EMAIL_UNSEEN_AFTER_MS) },
  OR: [{ emailClaimedAt: null }, { emailClaimedAt: { lt: new Date(now.getTime() - CLAIM_FOR_MS) } }],
  // Not while the project's email is paused, where projects are paused at all (they wait till it's resumed); never in
  // sample conversations (Home's "Add sample content"), whose person isn't real.
  conversation: { spam: false, sample: false, ...(plansEnabled() && { project: { emailPausedAt: null } }) },
});

/**
 * Emails users the team's replies they haven't seen a minute after they were written (docs/plan.md,
 * Support inbox, "Reaching the user"): someone chatting in the widget sees them there and gets no
 * email; someone who wrote by email gets every reply. A conversation's unseen replies go in one email,
 * from its project's support address with the teammate's name, Reply-To the conversation's own
 * address. Each message is claimed before it's sent, so two runs send it once; a claim a run didn't
 * finish (it died) is taken again after 10 minutes, so a reply may rarely go twice but is never lost.
 */
/** The support inbox's email domain while this server can email replies (support email set up and a mail server), else null. */
function repliesDomain(): string | null {
  const domain = process.env.SUPPORT_EMAIL_DOMAIN?.trim().toLowerCase();
  return domain && emailConfigured() ? domain : null;
}

export async function sendConversationReplies(_: JobInput<"sendConversationReplies">, log: JobLogger, now = new Date()): Promise<JobResult> {
  const domain = repliesDomain();
  if (!domain) {
    return { skipped: "support email isn't set up" };
  }
  // New projects past their daily cap wait for tomorrow, and aren't picked, so they can't crowd out the rest.
  const capped = await cappedProjects(now);
  // Those whose month is full and have replies waiting: their teams hear (once a month), though no claim is refused.
  const full = await monthCappedProjects(now);
  if (full.length > 0) {
    const waiting = await prisma.conversationMessage.findMany({ where: { projectId: { in: full }, ...unsent(now) }, distinct: ["projectId"], select: { projectId: true } });
    for (const { projectId } of waiting) {
      await tellEmailLimit(projectId, now);
    }
  }
  // Fair across projects: each project's longest-waiting conversation first, then each one's second, and so on, so one
  // project's backlog can't hold up everyone else's replies. Mirrors `unsent` (sendReplies' claim checks it again).
  // Read through conversation_message_unsent_idx, which has the same conditions. num_nonnulls, not three IS NULLs: Postgres
  // takes those for independent, expects a large part of all messages to match and, on a large table, reads all of it.
  const due = await prisma.$queryRaw<{ conversationId: string; projectId: string; files: boolean }[]>`
    SELECT "conversationId", "projectId", "files" FROM (
      SELECT m."conversationId", m."projectId", min(m."createdAt") AS "first",
        bool_or(EXISTS (SELECT 1 FROM "conversation_attachment" a WHERE a."messageId" = m."id")) AS "files",
        row_number() OVER (PARTITION BY m."projectId" ORDER BY min(m."createdAt")) AS "turn"
      FROM "conversation_message" m
      JOIN "conversation" c ON c."id" = m."conversationId"
      JOIN "project" p ON p."id" = m."projectId"
      WHERE (m."author" = 'TEAM' OR ${AUTOMATED_SQL})
        AND NOT m."note"
        AND num_nonnulls(m."seenAt", m."importId", m."emailStatus") = 0
        AND m."emailAttempts" < ${MAX_TRIES}
        AND m."createdAt" <= ${new Date(now.getTime() - EMAIL_UNSEEN_AFTER_MS)}
        AND (m."emailClaimedAt" IS NULL OR m."emailClaimedAt" < ${new Date(now.getTime() - CLAIM_FOR_MS)})
        AND NOT c."spam"
        AND NOT c."sample"
        AND (${!plansEnabled()} OR p."emailPausedAt" IS NULL)
        AND m."projectId" <> ALL(${capped})
      GROUP BY m."conversationId", m."projectId"
    ) d
    ORDER BY "turn", "first"
    LIMIT 100`;
  let sent = 0;
  await emailsTogether(due, async ({ conversationId, projectId, files }, send) => {
    // A send that then doesn't happen keeps its slot in the daily cap (it errs low), not in the month's count.
    const claimed = await claimProjectEmail(projectId, now);
    if (!claimed) {
      return;
    }
    const email = send(async (gently) => {
      if (await sendReplies(conversationId, domain, now, log, gently)) {
        sent++;
      } else {
        await releaseProjectEmail(projectId, claimed);
      }
    });
    // Its email holds them all in memory: nobody after it is taken till it's gone.
    if (files) {
      await email;
    }
  });
  return { emails: sent };
}

/** Where the team's replies to a conversation are emailed (`to`, from the project's support address `subdomain`), or why they aren't. */
export type ReplyRecipient = { to: string; subdomain: string } | { error: string };

/**
 * The one place that decides whether the team's replies to a conversation can be emailed, and to whom: sendReplies
 * sends them there and the widget tells them so ("we'll email you at …"). Their address (someone from the project's app
 * has a placeholder account address: theirs is what the app gave), while the server sends support email, the
 * conversation isn't spam or sample content, the project has a support address and they haven't marked an email from
 * it as spam, and its address can be sent from (Email providers, EP7: a project left on the old form, with a sender that
 * can't send it, is refused; logged when `sending`). When the project's email is paused or over its daily cap, replies
 * wait rather than fail, so those aren't here.
 */
export async function replyRecipient(conversationId: string, { sending = false } = {}): Promise<ReplyRecipient> {
  if (!process.env.SUPPORT_EMAIL_DOMAIN?.trim() || !emailConfigured()) {
    return { error: "This server doesn't send support email" };
  }
  const conversation = await prisma.conversation.findUniqueOrThrow({
    where: { id: conversationId },
    select: {
      projectId: true,
      spam: true,
      sample: true,
      email: true,
      user: { select: { email: true, deletedAt: true, ssoIdentity: { select: { email: true } } } },
      project: { select: { ...ownSenderSelect(), mailSubdomain: { select: { subdomain: true } } } },
    },
  });
  if (conversation.spam || conversation.sample) {
    return { error: conversation.spam ? "It's marked as spam" : "It's sample content" };
  }
  const { user } = conversation;
  // Deleted by the project's app (users.delete): no address of theirs is left.
  const to = user ? (user.ssoIdentity ? user.ssoIdentity.email : user.deletedAt ? null : user.email) : conversation.email;
  const subdomain = conversation.project.mailSubdomain?.subdomain;
  if (!to || !subdomain) {
    return { error: to ? "The project has no support address" : "They have no email address" };
  }
  // On the project's block list: they marked its email as spam, or the address bounced for good.
  const blocked = (await emailBlocks(conversation.projectId, [to])).get(to.toLowerCase());
  if (blocked) {
    return { error: blocked === "bounce" ? BOUNCED_ADDRESS : "They marked an email from you as spam, so replies aren't emailed to them any more" };
  }
  const refused = !ownSender(conversation.project, "CONVERSATIONS") && oldFormRefused(conversation.projectId, subdomain, { quiet: !sending });
  return refused ? { error: refused } : { to, subdomain };
}

async function sendReplies(conversationId: string, domain: string, now: Date, log: JobLogger, gently: Gently): Promise<boolean> {
  const claimedAt = new Date();
  const { count } = await prisma.conversationMessage.updateMany({ where: { conversationId, ...unsent(now) }, data: { emailClaimedAt: claimedAt } });
  if (count === 0) {
    return false;
  }
  const [conversation, messages, thread] = await Promise.all([
    prisma.conversation.findUniqueOrThrow({
      where: { id: conversationId },
      select: {
        projectId: true,
        number: true,
        userId: true,
        visitorHash: true,
        email: true,
        subject: true,
        replyToken: true,
        project: { select: { name: true, aiName: true, brandColor: true, ...ownSenderSelect() } },
      },
    }),
    prisma.conversationMessage.findMany({
      where: { conversationId, emailClaimedAt: claimedAt },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        author: true,
        body: true,
        teamText: true,
        requestId: true,
        conversationId: true,
        authorUser: { select: { name: true } },
        attachments: { orderBy: { createdAt: "asc" }, select: { key: true, filename: true, contentType: true } },
      },
    }),
    // The thread so far, for In-Reply-To and References: what they sent, and what we did.
    prisma.conversationMessage.findMany({
      where: { conversationId, OR: [{ emailMessageId: { not: null } }, { sentMessageId: { not: null } }] },
      orderBy: { createdAt: "desc" },
      take: MAX_REFERENCES,
      select: { emailMessageId: true, sentMessageId: true, deliveredMessageId: true },
    }),
  ]);
  const ids = messages.map((m) => m.id);
  // Open inbox pages show each message's delivery: tell them it changed (apps/web/src/server/live.ts). With its address:
  // a reply emailed reads as seen in the widget of whoever's signed in with it (widget-person.ts, hears), so it hears too.
  const notify = () =>
    prisma.$executeRaw`SELECT pg_notify(${INBOX_CHANNEL}, ${JSON.stringify({
      projectId: conversation.projectId,
      conversationId,
      number: conversation.number,
      userId: conversation.userId,
      visitorHash: conversation.visitorHash,
      email: conversation.email,
    })})`;
  const settle = (data: { emailStatus?: "SENT" | "FAILED"; emailError?: string | null; emailAttempts?: { increment: number }; emailSentAt?: Date }) =>
    prisma.conversationMessage.updateMany({ where: { id: { in: ids }, emailClaimedAt: claimedAt }, data: { ...data, emailClaimedAt: null } });

  const recipient = await replyRecipient(conversationId, { sending: true });
  if ("error" in recipient) {
    await settle({ emailStatus: "FAILED", emailError: recipient.error });
    await notify();
    return false;
  }
  const { to, subdomain } = recipient;
  // `<name>@<domain>` where the project's address is on the host (docs/plan.md, Email providers, EP7), else `support@<name>.<domain>`.
  const address = (token?: string) => projectAddress(subdomain, domain, token);
  // Who wrote it: a teammate, or the AI by the name the team gave it (Settings → Tuti AI → Answers, W14).
  const nameOf = (m: (typeof messages)[number]) => m.authorUser?.name ?? (m.author === "AI" ? conversation.project.aiName : null);
  const teammate = nameOf(messages.at(-1)!);
  // From the team's own domain once the provider has it verified (on a plan with it): conversations' sender, else the
  // project's default one (EP9); else the project's support address. Under the sender's name, the project's if it has none.
  const provider = emailProvider();
  const teamDomain = ownSender(conversation.project, "CONVERSATIONS");
  const name = teamDomain?.name ?? conversation.project.name;
  const from = `"${fromName(teammate ? `${teammate} at ${name}` : name)}" <${teamDomain?.address ?? address()}>`;
  const messageId = `<${randomUUID()}@${address().split("@")[1]}>`;
  const references = thread
    .map((m) => m.deliveredMessageId ?? m.sentMessageId ?? m.emailMessageId)
    .filter((id): id is string => !!id)
    .reverse();
  const files = messages.flatMap((m) => m.attachments);
  let response: string | null;
  try {
    // The files go with it, as attachments (read here, so a storage failure is a try like any other).
    const storage = files.length > 0 ? mediaStorage() : null;
    if (files.length > 0 && !storage) {
      throw new Error("Its attachments can't be read: this server has no file storage");
    }
    const attachments = await Promise.all(files.map(async (f) => ({ filename: f.filename, contentType: f.contentType, content: await storage!.get(f.key) })));
    const [sending, brand] = await Promise.all([provider.sending(conversation.projectId, domain, teamDomain?.domain, "reply"), emailBrand(conversation.projectId)]);
    response = await gently(() => sendEmail({
      to,
      from,
      send: sending.send,
      replyTo: address(conversation.replyToken),
      messageId,
      attachments,
      headers: {
        [LOOP_HEADER]: subdomain,
        // Automated replies alone (a teammate's in the same email isn't automatic): auto-responders don't answer it (RFC 3834).
        ...(messages.every((m) => m.author === "AI") && { "Auto-Submitted": "auto-replied" }),
        ...(references.length > 0 && { "In-Reply-To": references.at(-1)!, References: references.join(" ") }),
      },
      ...conversationReplyEmail({
        ...brand,
        subject: conversation.subject,
        // A translated reply quotes the team's own text below the translation (docs/plan.md L22); not the AI's own reply,
        // whose teamText is the team's translation of it.
        messages: messages.map((m) => ({ name: nameOf(m) ?? conversation.project.name, body: m.body, original: (teamTextIsOriginal(m) && m.teamText) || undefined })),
      }),
    }));
  } catch (error) {
    log.warn(`Emailing replies in a conversation failed: ${String(error)}`);
    await prisma.$transaction([
      settle({ emailAttempts: { increment: 1 }, emailError: String(error).slice(0, 500) }),
      // Out of tries: failed for good, shown on the message.
      prisma.conversationMessage.updateMany({ where: { id: { in: ids }, emailAttempts: { gte: MAX_TRIES } }, data: { emailStatus: "FAILED" } }),
    ]);
    await notify();
    return false;
  }
  await prisma.$transaction([
    settle({ emailStatus: "SENT", emailError: null, emailSentAt: new Date() }),
    // One Message-ID per email: the last message carries it, for replies that name it.
    prisma.conversationMessage.update({
      where: { id: ids.at(-1)! },
      data: { sentMessageId: messageId, deliveredMessageId: provider.deliveredMessageId(response) },
    }),
  ]);
  await notify();
  return true;
}

/** How long a user's message is given to be told about the normal way before the cron steps in. */
const NOTICE_LATE_MS = 2 * 60 * 1000;
/**
 * How long a message whose translation is still coming is left to the translate-message job, which tells the team once
 * it's in (translated): a slow one (a long message, a project's queue backed up) isn't overtaken by its text as written.
 * Past this its job is taken as lost, and the cron tells them as written.
 */
const NOTICE_TRANSLATION_WAIT_MS = STEP_ASIDE_MS;
/**
 * How long after its notices were left to its translation job the cron may still push a message: the wait for its
 * translation and the push queue's own limit (apps/worker NOTICE_QUEUE). Later, it's no longer news (a push is for
 * now): only the email goes.
 */
const PUSH_RESEND_FOR_MS = NOTICE_TRANSLATION_WAIT_MS + 15 * 60 * 1000;
/** And how long the cron keeps trying: a notice a day late isn't worth sending. */
const NOTICE_RESUBMIT_FOR_MS = 24 * 60 * 60 * 1000;

/**
 * Users' messages the team should have heard about but didn't, because queueing their notice failed
 * (the message was saved, the queue was down): each conversation's earliest one, queued again. Should
 * have: the conversation was last told about more than NOTIFY_EVERY_MS before it (a message inside
 * that wait is meant to tell nobody), it isn't spam or sample content, and someone on the team would get the email.
 * Never one the AI has: its messages tell nobody. Once it's the team's its messages are found like any other's, but for
 * those the team has answered: only what its user still waits on (`waitingSince`, their oldest unanswered message) is
 * news. A reply that took it over answered them all; one that didn't see the user's latest leaves that one waiting, and found.
 * A message whose translation is still coming is left to its translate-message job for NOTICE_TRANSLATION_WAIT_MS.
 *
 * And the pushes owed for messages whose notices were left to their translation job and never pushed past that wait
 * (while it's news: PUSH_RESEND_FOR_MS), found on their own: a push isn't spaced like the email, nor one per
 * conversation. Any other message was pushed as it came. Also without email.
 */
export async function resubmitConversationNotices(_: JobInput<"resubmitConversationNotices">, log: JobLogger): Promise<JobResult> {
  if (!process.env.APP_URL) {
    return { skipped: "APP_URL isn't set" };
  }
  const now = Date.now();
  const due = emailConfigured()
    ? await prisma.$queryRaw<{ id: string; leftAt: Date }[]>`
    SELECT DISTINCT ON (m."conversationId") m."id", COALESCE(m."noticesDeferredAt", m."createdAt") AS "leftAt"
    FROM "conversation_message" m
    JOIN "conversation" c ON c."id" = m."conversationId"
    WHERE m."author" = 'USER'
      AND NOT c."spam"
      AND NOT c."sample"
      AND c."handledBy" = 'TEAM'
      AND c."waitingSince" IS NOT NULL AND c."waitingSince" <= m."createdAt"
      AND m."createdAt" < ${new Date(now - NOTICE_LATE_MS)}
      AND COALESCE(m."noticesDeferredAt", m."createdAt") > ${new Date(now - NOTICE_RESUBMIT_FOR_MS)}
      AND (c."notifiedAt" IS NULL OR c."notifiedAt" < m."createdAt" - make_interval(secs => ${NOTIFY_EVERY_MS / 1000}))
      AND EXISTS (
        SELECT 1 FROM "team_member" t
        WHERE t."projectId" = c."projectId"
          AND (t."userId" = c."assigneeId" OR (c."assigneeId" IS NULL AND t."emailNewConversations"))
      )
    ORDER BY m."conversationId", m."createdAt" ASC
    LIMIT 500`
    : [];
  let queued = 0;
  for (const { id, leftAt } of due) {
    try {
      // Its wait runs from when its notices were left to the job (a message announced late: released from Spam).
      if (leftAt.getTime() > now - NOTICE_TRANSLATION_WAIT_MS && (await translationComing(id))) {
        continue;
      }
      await enqueue("conversationMessage", { messageId: id });
      queued++;
    } catch (error) {
      log.warn(`Couldn't queue the team's email about message ${id} again: ${String(error)}`);
    }
  }
  if (due.length > 0) {
    log.info(`Queued the team's email again for ${queued} of ${due.length} messages`);
  }
  // Left to its translation job (`noticesDeferredAt`: never an imported message, one sent in Spam, or the previous
  // release's) and not pushed past the wait: the job was lost, or died before telling them, or the previous release's
  // worker ran it (it doesn't know to). Only what the user still waits on (`waitingSince`, as the email's query: an
  // answered one is no news). All in the query, so nothing that can't be pushed takes a place; the push's claim keeps
  // it to once whoever else queues it.
  const unpushed = await prisma.$queryRaw<{ id: string }[]>`
    SELECT m."id"
    FROM "conversation_message" m
    JOIN "conversation" c ON c."id" = m."conversationId"
    WHERE m."noticesDeferredAt" IS NOT NULL
      AND m."pushedAt" IS NULL
      AND m."noticesDeferredAt" > ${new Date(now - PUSH_RESEND_FOR_MS)} AND m."noticesDeferredAt" <= ${new Date(now - NOTICE_TRANSLATION_WAIT_MS)}
      AND c."handledBy" = 'TEAM'
      AND NOT c."spam"
      AND NOT c."sample"
      AND c."waitingSince" IS NOT NULL AND c."waitingSince" <= m."createdAt"
    ORDER BY m."noticesDeferredAt"
    LIMIT 500`;
  let pushed = 0;
  await enqueueAll("conversationPush", unpushed.map(({ id }) => ({ messageId: id })), (at, error) =>
    error ? log.warn(`Couldn't queue the team's push about message ${unpushed[at]!.id} again: ${String(error)}`) : pushed++,
  );
  return { found: due.length, queued, ...(pushed > 0 && { pushed }) };
}

/**
 * Opens the conversations whose snooze is over (not closed nor spam): the team sees them in Open again, live. Also those
 * the user wrote in since they were snoozed (open, a message of theirs after it) that are still marked snoozed, as a
 * release from before leaves them: theirs is a message the team has to see. (Not the team's own: theirs don't wake it.)
 */
export async function wakeConversations(_input: JobInput<"wakeConversations">, log: JobLogger): Promise<JobResult> {
  const now = new Date();
  const woken = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string; projectId: string; number: number; userId: string | null; visitorHash: string | null }[]>`
      UPDATE "conversation" SET "snoozedUntil" = NULL, "status" = 'OPEN', "updatedAt" = ${now}
      WHERE NOT "spam" AND "status" <> 'CLOSED'
        AND ("snoozedUntil" <= ${now} OR ("snoozedUntil" > ${now} AND "status" = 'OPEN' AND EXISTS (
          SELECT 1 FROM "conversation_message" m WHERE m."conversationId" = "conversation"."id" AND m."author" = 'USER' AND m."createdAt" >= "snoozedAt"
        )))
      RETURNING "id", "projectId", "number", "userId", "visitorHash"`;
    // A snooze on one closed or spam (a release from before leaves one when it closes it) is let go of, so it can't
    // open it later, nor hide it if it's opened again.
    await tx.$executeRaw`UPDATE "conversation" SET "snoozedUntil" = NULL WHERE "snoozedUntil" IS NOT NULL AND ("spam" OR "status" = 'CLOSED')`;
    // Each one's snooze ended, in its Activity (docs/plan.md, Inbox automation, W16), by Tuti: written with the wake.
    if (rows.length > 0) {
      await tx.$executeRaw`INSERT INTO "conversation_event" ("id", "conversationId", "kind", "actor", "details", "createdAt")
        SELECT gen_random_uuid()::text, w.id, 'snooze', 'tuti', '{"until":null}'::jsonb,
          -- After its latest row, as the app's own writes time them.
          GREATEST(${now}::timestamp, (SELECT MAX(e."createdAt") + interval '1 millisecond' FROM "conversation_event" e WHERE e."conversationId" = w.id))
        FROM unnest(${rows.map((row) => row.id)}::text[]) AS w(id)`;
    }
    for (const row of rows) {
      // As server/live.ts's notifyInbox: who it's with, never what it says.
      await tx.$executeRaw`SELECT pg_notify(${INBOX_CHANNEL}, ${JSON.stringify({ projectId: row.projectId, conversationId: row.id, number: row.number, userId: row.userId, visitorHash: row.visitorHash })})`;
    }
    return rows.length;
  });
  if (woken > 0) {
    log.info(`Woke ${woken} snoozed conversation${woken === 1 ? "" : "s"}`);
  }
  return { woken };
}

/**
 * Closes the conversations the AI has and answered last (its answer, or a workflow's set reply: the latest message that
 * isn't a note is the AI's) that got no reply in the project's `aiCloseAfterDays` since they got it, as a teammate closing does, telling
 * nobody: not the customer, not the team. Not one the team has, nor spam, held by the spam filter, with an AI turn due,
 * whose emailed answer hasn't gone, or sample content. The customer writing again opens it, still with the AI; "Ask a person"
 * after opens it for the team (handOver). Each closing in its Activity, by Tuti.
 * Locked as it's picked, so an overlapping run skips it, and a message landing meanwhile (it moves `lastMessageAt`)
 * keeps it open.
 */
export async function closeAnswered(_input: JobInput<"closeAnswered">, log: JobLogger): Promise<JobResult> {
  const now = new Date();
  const emailing = repliesDomain() !== null;
  const closed = await prisma.$transaction(async (tx) => {
    // ponytail: 500 a run, the oldest first; the next hour takes the rest.
    const rows = await tx.$queryRaw<{ id: string; projectId: string; number: number; userId: string | null; visitorHash: string | null; email: string | null; days: number }[]>`
      WITH due AS (
        SELECT c."id", p."aiCloseAfterDays" AS days
        FROM "conversation" c JOIN "project" p ON p."id" = c."projectId"
        WHERE c."handledBy" = 'AI' AND c."status" <> 'CLOSED' AND NOT c."spam" AND c."spamHeldAt" IS NULL AND c."pathDueAt" IS NULL AND NOT c."sample"
          AND p."aiCloseAfterDays" IS NOT NULL
          AND c."lastMessageAt" < ${now}::timestamp - make_interval(days => p."aiCloseAfterDays")
          -- Not an answer they haven't got: unseen and not emailed while it's an email's, or the sender would still email it
          -- (email paused, the send caps), or its email failed or bounced. The team sees those in With AI. One in the widget
          -- the sender never emails (a visitor nobody knows, or a server that can't email) is as received as it can be.
          AND (SELECT m."author" = 'AI'
              AND (m."seenAt" IS NOT NULL OR CASE
                WHEN m."emailStatus" IS NULL THEN m."channel" <> 'EMAIL' AND NOT (${emailing} AND ${AUTOMATED_SQL} AND m."importId" IS NULL)
                ELSE m."emailStatus" IN ('SENT', 'DELIVERED') END)
              -- Counted from when they got it: written, emailed (held back by a pause or a cap) or seen, whichever is latest.
              AND GREATEST(m."createdAt", m."emailSentAt", m."seenAt") < ${now}::timestamp - make_interval(days => p."aiCloseAfterDays")
            FROM "conversation_message" m
            WHERE m."conversationId" = c."id" AND NOT m."note" ORDER BY m."createdAt" DESC, m."id" DESC LIMIT 1)
        ORDER BY c."lastMessageAt"
        LIMIT 500
        FOR UPDATE OF c SKIP LOCKED
      )
      UPDATE "conversation" c SET "status" = 'CLOSED', "snoozedUntil" = NULL, "activeAt" = ${now}, "updatedAt" = ${now}
      FROM due WHERE c."id" = due."id"
      RETURNING c."id", c."projectId", c."number", c."userId", c."visitorHash", c."email", due.days`;
    if (rows.length > 0) {
      await tx.$executeRaw`INSERT INTO "conversation_event" ("id", "conversationId", "kind", "actor", "details", "createdAt")
        SELECT gen_random_uuid()::text, w.id, 'status', 'tuti', jsonb_build_object('status', 'closed', 'afterDays', w.days),
          GREATEST(${now}::timestamp, (SELECT MAX(e."createdAt") + interval '1 millisecond' FROM "conversation_event" e WHERE e."conversationId" = w.id))
        FROM unnest(${rows.map((row) => row.id)}::text[], ${rows.map((row) => row.days)}::int[]) AS w(id, days)`;
    }
    for (const { id, projectId, number, userId, visitorHash, email } of rows) {
      // As server/live.ts's notifyInbox: who it's with, never what it says.
      await tx.$executeRaw`SELECT pg_notify(${INBOX_CHANNEL}, ${JSON.stringify({ projectId, conversationId: id, number, userId, visitorHash, email })})`;
    }
    return rows.length;
  });
  if (closed > 0) {
    log.info(`Closed ${closed} conversation${closed === 1 ? "" : "s"} the AI answered with no reply`);
  }
  return { closed };
}
