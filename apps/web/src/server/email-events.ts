import { type EmailStatus, Prisma, prisma } from "@tuti/db";
import { dropChangelogCopy, type EmailEvent, type emailEventsReader, pauseIfOverLimits, tellPaused } from "@tuti/jobs";
import { log, plansEnabled } from "@tuti/shared";

import { notifyInbox } from "./live";
import { readBody } from "./read-body";

/**
 * What became of projects' emails, from their provider's events in Tuti's one shape (docs/plan.md EP2; the provider reads
 * its webhook at /api/email/events/<provider>, and the first address /api/email/events). Each event counts once.
 *
 * A reply from the inbox is found by its Message-ID, the one Tuti set or the provider's own, and its status only moves
 * forward: sent → delivered → bounced or complained, so a late delivery never hides a bounce.
 *
 * A complaint about any of a project's emails, or a bounce for good, puts the address on the project's block list
 * (`email_block`, saying which: a bounce's row never turns back into a complaint's), which every send to its users checks.
 *
 * On a server selling plans, each project's email is counted too, by the project its tags name: what it sent, what
 * bounced for good and what drew complaints; a bounce or complaint that takes it over the limits pauses its email
 * (packages/jobs/src/email-limits.ts).
 *
 * A send the provider dropped, as the address is on its own suppression list, is no new bounce: no count, no pause, no
 * row; the reply is shown as not delivered, saying so. A changelog copy the provider dropped (a bulk send's, by the entry
 * and subscriber its unique args name) is marked dropped, once, and its charge given back (@tuti/jobs dropChangelogCopy).
 */

/** Each status, and the ones it may follow. */
const FORWARD: Partial<Record<EmailEvent["type"], { status: EmailStatus; after: EmailStatus[] }>> = {
  delivered: { status: "DELIVERED", after: ["SENT"] },
  bounced: { status: "BOUNCED", after: ["SENT", "DELIVERED"] },
  suppressed: { status: "BOUNCED", after: ["SENT", "DELIVERED"] },
  complained: { status: "COMPLAINED", after: ["SENT", "DELIVERED", "BOUNCED"] },
};

/** An event for an email we can't find yet, this recent, is tried again: the send may not have saved the provider's id yet. */
const UNSAVED_FOR_MS = 5 * 60_000;

class NotSavedYet extends Error {}

/** The project's count an event adds to, if any. */
function counted(event: EmailEvent): { projectId: string; column: "sent" | "bounced" | "complained" } | null {
  const column =
    event.type === "sent" ? "sent" : event.type === "bounced" && event.permanent ? "bounced" : event.type === "complained" ? "complained" : null;
  return plansEnabled() && event.projectId && column ? { projectId: event.projectId, column } : null;
}

/** What an event puts on the block list, if anything. */
const blocks = (event: EmailEvent): "COMPLAINT" | "BOUNCE" | null =>
  event.recipients.length === 0 ? null : event.type === "complained" ? "COMPLAINT" : event.type === "bounced" && event.permanent ? "BOUNCE" : null;

/** False when the provider should try again later. */
export async function recordEmailEvent(event: EmailEvent, now = Date.now()): Promise<boolean> {
  if (event.changelog && (event.type === "suppressed" || event.type === "dropped")) {
    await dropChangelogCopy(event.changelog.entryId, event.changelog.subscriberId, event.diagnostic ?? event.type);
  }
  const change = FORWARD[event.type];
  const count = counted(event);
  const block = blocks(event);
  // Another of a project's emails (not a reply) never has a message to mark.
  const marks = !!change && event.messageIds.length > 0 && (!event.projectId || event.reply);
  if (!marks && !count && !block) {
    return true;
  }
  try {
    await prisma.$transaction(async (tx) => {
      const { count: added } = await tx.emailEvent.createMany({ data: [{ id: event.id }], skipDuplicates: true });
      if (added === 0) {
        return;
      }
      if (count) {
        // On the day (UTC) the email was sent, so a bounce counts against that day's sends however
        // late it comes; nothing for a project that's gone, nor for an email sent before its email was
        // last resumed (packages/jobs/src/email-limits.ts).
        const sentAt = event.sentAt ?? new Date(now);
        const column = Prisma.raw(`"${count.column}"`);
        await tx.$executeRaw`
          INSERT INTO "project_email_day" ("projectId", "day", ${column})
          SELECT "id", ${sentAt.toISOString().slice(0, 10)}::date, 1 FROM "project"
          WHERE "id" = ${count.projectId} AND ("emailResumedAt" IS NULL OR "emailResumedAt" <= ${sentAt})
          -- Waits for a resume under way, so it reads the resume time that resume sets.
          FOR SHARE
          ON CONFLICT ("projectId", "day") DO UPDATE SET ${column} = "project_email_day".${column} + 1`;
      }
      const projectId = (marks ? await apply(tx, change!, event, now) : null) ?? event.projectId;
      if (block && projectId) {
        // One row per address (a provider may name one twice): a bounce's wins over a complaint's, never the other way. Nothing for a project that's gone.
        await tx.$executeRaw`
          INSERT INTO "email_block" ("projectId", "email", "reason")
          SELECT "id", unnest(${[...new Set(event.recipients)]}::text[]), ${block}::"EmailBlockReason" FROM "project" WHERE "id" = ${projectId}
          ON CONFLICT ("projectId", "email") DO UPDATE SET "reason" = EXCLUDED."reason" WHERE EXCLUDED."reason" = 'BOUNCE'`;
      }
    });
  } catch (error) {
    if (error instanceof NotSavedYet) {
      return false;
    }
    throw error;
  }
  // After every counted event, a repeat too: a check that failed, or telling the operator, is tried
  // again with the provider's next try. Sends as well: late ones can take a project past the minimum.
  if (count) {
    await pauseIfOver(count.projectId);
  }
  return true;
}

/** Pauses the project's email if its rates went over, then tells whoever wasn't told yet. */
async function pauseIfOver(projectId: string) {
  const reason = await pauseIfOverLimits(projectId);
  if (reason) {
    log.warn("Paused a project's email", { projectId, reason });
  }
  await tellPaused(projectId);
}

/** Marks the reply's messages; the project they're in (null: no such email). */
async function apply(tx: Prisma.TransactionClient, change: { status: EmailStatus; after: EmailStatus[] }, event: EmailEvent, now: number): Promise<string | null> {
  // One message per email carries its ids: the email's last.
  const message = await tx.conversationMessage.findFirst({
    where: { OR: [{ deliveredMessageId: { in: event.messageIds } }, { sentMessageId: { in: event.messageIds } }] },
    select: { id: true, projectId: true, conversationId: true, createdAt: true, conversation: { select: { number: true, userId: true, visitorHash: true, email: true } } },
  });
  if (!message) {
    // Rolled back, so the provider's next try counts.
    if (event.sentAt && now - event.sentAt.getTime() < UNSAVED_FOR_MS) {
      throw new NotSavedYet();
    }
    return null;
  }
  // The email had the team's messages since the previous email's last one.
  const previous = await tx.conversationMessage.findFirst({
    where: { conversationId: message.conversationId, sentMessageId: { not: null }, createdAt: { lt: message.createdAt } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  const diagnostic = event.diagnostic ? ` (${event.diagnostic.slice(0, 300)})` : "";
  await tx.conversationMessage.updateMany({
    where: {
      conversationId: message.conversationId,
      author: "TEAM",
      note: false,
      createdAt: { lte: message.createdAt, ...(previous && { gt: previous.createdAt }) },
      emailStatus: { in: change.after },
    },
    data: {
      emailStatus: change.status,
      ...(event.type === "suppressed" && {
        emailError: "Not sent: the email provider won't send to this address, as it's on its suppression list (the server's operator can lift that)",
      }),
      ...(event.type === "bounced" && {
        emailError: `${event.permanent ? "The address doesn't take email" : "Their mail server didn't take it"}${diagnostic}`,
      }),
    },
  });
  // With its address: a reply by email reads as seen until it bounces, so the widget of whoever's signed in with it hears too.
  const { number, userId, visitorHash, email } = message.conversation;
  await notifyInbox(tx, { projectId: message.projectId, conversationId: message.conversationId, number, userId, visitorHash, email });
  return message.projectId;
}

/** A provider's events are small: SNS's messages are 256 KB at most. */
const MAX_EVENTS_BYTES = 300_000;

/**
 * The answer to a request to a provider's events webhook, read by `events` (null: no such provider listed, 404); each
 * event, in Tuti's shape, is recorded. A 503 has the provider try again.
 */
export async function answerEmailEvents(events: ReturnType<typeof emailEventsReader>, request: Request) {
  if (!events) {
    return Response.json({ error: "This server's email provider sends no events" }, { status: 404 });
  }
  const raw = await readBody(request, MAX_EVENTS_BYTES);
  if (!raw) {
    return Response.json({ error: "Too large" }, { status: 413 });
  }
  const read = await events(raw.toString("utf8"), request.headers);
  if ("status" in read) {
    return Response.json(read.error ? { error: read.error } : {}, { status: read.status });
  }
  for (const event of read.events) {
    if (!(await recordEmailEvent(event))) {
      return Response.json({ error: "Not saved yet: try again" }, { status: 503 });
    }
  }
  return Response.json({});
}
