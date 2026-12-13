import { log } from "@tuti/shared";
import { postShiba } from "@tuti/shared/postshiba";

import { postShibaUnsigned } from "./postshiba-events";

/** A received email in the contract `/api/inbound/email` takes: its envelope recipient, the receiver's results, its raw MIME. */
export type ReceivedEmail = { recipient: string; auth: { spf: string; dkim: string; dmarc: string }; raw: Buffer };

/** The fields of PostShiba's JSON inbox webhook Tuti reads (its stored message's payload, without the raw MIME). */
type PostShibaInbound = {
  id?: string;
  inbox_id?: string;
  envelope?: { rcpt_to?: string; plus_tag?: string | null };
  authentication?: { spf?: { result?: string }; dkim?: { result?: string }[]; dmarc?: { result?: string } };
};

/**
 * PostShiba's inbox webhook (docs/plan.md, Email providers, EP12), where `PROJECT_EMAIL_RECEIVER` is `postshiba`: its JSON
 * format, signed with the inbox's secret (POSTSHIBA_INBOUND_SECRET), read as the signed POST's contract. Its JSON carries no
 * raw MIME, so that's fetched by the message's id while PostShiba still keeps it (until the webhook is answered). The
 * results are PostShiba's own, measured on receipt; DKIM passes where any signature does, as Amazon SES's verdict does.
 */
export async function postShibaInbound(body: string, headers: Headers): Promise<ReceivedEmail | { status: number; error: string }> {
  const unsigned = postShibaUnsigned(body, headers, process.env.POSTSHIBA_INBOUND_SECRET!);
  if (unsigned) {
    return unsigned;
  }
  let message: PostShibaInbound;
  try {
    message = JSON.parse(body) as PostShibaInbound;
  } catch {
    return { status: 400, error: "Not PostShiba's received email" };
  }
  const to = message?.envelope?.rcpt_to?.trim().toLowerCase();
  if (!to || !message.id || !message.inbox_id) {
    return { status: 400, error: "Not PostShiba's received email" };
  }
  // The plus tag back on the address where PostShiba gave it apart (a reply's token is in it).
  const plus = message.envelope?.plus_tag?.trim().toLowerCase();
  const recipient = plus && !to.split("@")[0]!.includes("+") ? to.replace("@", `+${plus}@`) : to;
  const raw = await postShiba()!.inboundRaw(message.inbox_id, message.id);
  if (raw === "gone") {
    log.error("PostShiba no longer has a received email's raw message: it can't be taken", { id: message.id });
    return { status: 500, error: "PostShiba no longer has its raw message" };
  }
  // Tried again once the key's fixed: none of the mail PostShiba takes can be read till then.
  if (raw === "notAdmin") {
    log.error("POSTSHIBA_API_KEY isn't a team admin's: received mail can't be read", { id: message.id });
    return { status: 500, error: "POSTSHIBA_API_KEY isn't a team admin's" };
  }
  const auth = message.authentication;
  return {
    recipient,
    auth: {
      spf: auth?.spf?.result ?? "none",
      dkim: auth?.dkim?.some((signature) => signature?.result === "pass") ? "pass" : (auth?.dkim?.[0]?.result ?? "none"),
      dmarc: auth?.dmarc?.result ?? "none",
    },
    // ponytail: PostShiba gives the MIME as a JSON string, so a message with 8-bit bytes that aren't UTF-8 loses them; bytes if it ever offers them.
    raw: Buffer.from(raw, "utf8"),
  };
}
