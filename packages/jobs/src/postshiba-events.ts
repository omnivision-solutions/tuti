import { createHmac, timingSafeEqual } from "node:crypto";

import type { EmailEvent, EmailEvents } from "./email-provider";

/** PostShiba's delivery event, in SendGrid's Event Webhook format (the fields Tuti reads). */
type PostShibaEvent = {
  event?: string;
  email?: string;
  timestamp?: number;
  sg_event_id?: string;
  sg_message_id?: string;
  "smtp-id"?: string;
  reason?: string;
  response?: string;
  /** On a bounce: `bounce` for a hard one (the address is bad), `blocked` otherwise. */
  type?: string;
  unique_args?: Record<string, unknown>;
  /** PostShiba's sample event from its dashboard. */
  test?: boolean;
};

/** How far a request's signed time may be from now: each try is signed afresh, so an older one is a replay. */
const MAX_SKEW_S = 300;

const bracketed = (id: string | undefined) => (id ? (id.startsWith("<") ? id : `<${id}>`) : null);

/**
 * The one Tuti event in PostShiba's (null: one Tuti doesn't use: deferred, an unsubscribe, or a drop for another reason
 * than its suppression list, but for a changelog copy's, whose row it finds by its unique args).
 */
export function postShibaEvent(event: PostShibaEvent): EmailEvent | null {
  const args = event.unique_args ?? {};
  const changelog = typeof args.entry === "string" && typeof args.subscriber === "string" ? { entryId: args.entry, subscriberId: args.subscriber } : null;
  const type: EmailEvent["type"] | null =
    event.event === "processed"
      ? "sent"
      : event.event === "delivered"
        ? "delivered"
        : event.event === "bounce"
          ? "bounced"
          : event.event === "spamreport"
            ? "complained"
            : event.event === "dropped" && /suppress/i.test(event.reason ?? "")
              ? "suppressed"
              : event.event === "dropped" && changelog
                ? "dropped"
                : null;
  if (!type || !event.sg_event_id) {
    return null;
  }
  // When the email went out: given with it (its unique args), else the processed event's own time.
  const sent = typeof args.sent === "string" && /^\d+$/.test(args.sent) ? new Date(Number(args.sent)) : null;
  return {
    id: event.sg_event_id,
    type,
    permanent: type === "bounced" && event.type === "bounce",
    // The Message-ID it went out with (the one Tuti set: PostShiba keeps it), and PostShiba's own.
    messageIds: [bracketed(event["smtp-id"]), bracketed(event.sg_message_id)].filter((id, i, ids): id is string => !!id && ids.indexOf(id) === i),
    sentAt: sent ?? (type === "sent" && event.timestamp ? new Date(event.timestamp * 1000) : null),
    projectId: typeof args.project === "string" ? args.project : null,
    reply: args.email === "reply",
    recipients: type === "bounced" || type === "complained" || type === "suppressed" ? (event.email ? [event.email.toLowerCase()] : []) : [],
    diagnostic: type === "bounced" || type === "dropped" || type === "suppressed" ? (event.reason ?? event.response ?? null) : null,
    ...(changelog && { changelog }),
  };
}

/**
 * Whether a PostShiba webhook's request is its own: signed with `secret`, an HMAC-SHA256 of `<timestamp>.<body>`, and
 * each try signed afresh, so one signed long ago is refused. The answer to refuse it with, or null.
 */
export function postShibaUnsigned(raw: string, headers: Headers, secret: string): { status: 401; error: string } | null {
  const timestamp = headers.get("x-capsule-timestamp") ?? "";
  const given = Buffer.from((headers.get("x-capsule-signature") ?? "").replace(/^sha256=/, ""));
  const expected = Buffer.from(createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex"));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { status: 401, error: "Bad signature" };
  }
  if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) <= MAX_SKEW_S)) {
    return { status: 401, error: "Signed too long ago" };
  }
  return null;
}

/** PostShiba's delivery webhook, signed with the endpoint's secret (POSTSHIBA_WEBHOOK_SECRET). */
export async function postShibaEvents(raw: string, headers: Headers): Promise<EmailEvents> {
  const unsigned = postShibaUnsigned(raw, headers, process.env.POSTSHIBA_WEBHOOK_SECRET!);
  if (unsigned) {
    return unsigned;
  }
  let events: PostShibaEvent[];
  try {
    events = JSON.parse(raw) as PostShibaEvent[];
  } catch {
    return { status: 400, error: "Not PostShiba's events" };
  }
  if (!Array.isArray(events)) {
    return { status: 400, error: "Not PostShiba's events" };
  }
  return { events: events.flatMap((event) => (event?.test ? [] : [postShibaEvent(event)].filter((read): read is EmailEvent => !!read))) };
}
