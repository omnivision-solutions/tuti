import { sesMessageId } from "@tuti/email";
import { log } from "@tuti/shared";

import type { EmailEvent, EmailEvents } from "./email-provider";
import { confirmSubscriptionUrl, type SnsMessage, snsSignatureValid } from "./sns";

/** Amazon SES's event, as its configuration set publishes it to SNS. */
type SesEvent = {
  eventType?: string;
  mail?: { messageId?: string; timestamp?: string; commonHeaders?: { messageId?: string }; tags?: Record<string, string[] | undefined> };
  bounce?: { bounceType?: string; bounceSubType?: string; bouncedRecipients?: { emailAddress?: string; diagnosticCode?: string }[] };
  complaint?: { complaintSubType?: string | null; complainedRecipients?: { emailAddress?: string }[] };
};

const TYPES: Partial<Record<string, EmailEvent["type"]>> = { Send: "sent", Delivery: "delivered", Bounce: "bounced", Complaint: "complained" };

/** SES's bounce for mail it didn't send: the address is on the account's suppression list (a complaint can say that too), or on SES's own. */
const SUPPRESSED = ["OnAccountSuppressionList", "Suppressed"];

/** The one Tuti event in SES's (null: one Tuti doesn't use, a delay or a rendering failure). `id` is SNS's message's. */
export function sesEvent(id: string, event: SesEvent): EmailEvent | null {
  const type = TYPES[event.eventType ?? ""];
  if (!type) {
    return null;
  }
  const sentAt = Date.parse(event.mail?.timestamp ?? "");
  const own = event.mail?.commonHeaders?.messageId?.trim();
  const people = type === "complained" ? event.complaint?.complainedRecipients : type === "bounced" ? event.bounce?.bouncedRecipients : [];
  return {
    id,
    type:
      (type === "bounced" && SUPPRESSED.includes(event.bounce?.bounceSubType ?? "")) || (type === "complained" && event.complaint?.complaintSubType === "OnAccountSuppressionList")
        ? "suppressed"
        : type,
    permanent: event.bounce?.bounceType === "Permanent",
    // SES's own id, which it puts in place of Tuti's, and the one Tuti set as it came to SES.
    messageIds: [sesMessageId(`250 Ok ${event.mail?.messageId ?? ""}`, process.env.SES_REGION ?? "us-east-1"), own && (own.startsWith("<") ? own : `<${own}>`)].filter(
      (messageId): messageId is string => !!messageId,
    ),
    sentAt: Number.isNaN(sentAt) ? null : new Date(sentAt),
    projectId: event.mail?.tags?.project?.[0] ?? null,
    reply: event.mail?.tags?.email?.[0] === "reply",
    recipients: (people ?? []).flatMap((person) => (person.emailAddress ? [person.emailAddress.toLowerCase()] : [])),
    diagnostic: event.bounce?.bouncedRecipients?.[0]?.diagnosticCode ?? null,
  };
}

/**
 * SES's events, through SNS (docs/plan.md, Support inbox, item 11): signed by SNS, and only from SES_EVENTS_TOPIC_ARN (a
 * valid signature only proves SNS sent it, and anyone can point their own topic here). The subscription is confirmed for
 * that topic only.
 */
export async function sesEvents(raw: string): Promise<EmailEvents> {
  let message: SnsMessage;
  try {
    message = JSON.parse(raw) as SnsMessage;
  } catch {
    return { status: 400, error: "Not an SNS message" };
  }
  if (message?.TopicArn !== process.env.SES_EVENTS_TOPIC_ARN) {
    return { status: 403, error: "Not this server's topic" };
  }
  if (!(await snsSignatureValid(message))) {
    return { status: 401, error: "Bad signature" };
  }
  if (message.Type === "SubscriptionConfirmation") {
    const confirmed = await fetch(confirmSubscriptionUrl(message), { signal: AbortSignal.timeout(5_000) }).catch(() => null);
    log.info("Confirming the SES events subscription", { status: confirmed?.status });
    return { status: confirmed?.ok ? 200 : 502 };
  }
  if (message.Type !== "Notification") {
    return { events: [] };
  }
  let event: SesEvent;
  try {
    event = JSON.parse(message.Message) as SesEvent;
  } catch {
    return { status: 400, error: "Not an SES event" };
  }
  const read = sesEvent(message.MessageId, event);
  return { events: read ? [read] : [] };
}
