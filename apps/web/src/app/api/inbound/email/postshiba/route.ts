import { emailReceiver } from "@tuti/jobs";

import { receiveEmail, supportDomain } from "@/server/inbound";
import { readBody } from "@/server/read-body";

/** Its JSON: a message's text, HTML and headers, and its attachments' bytes up to about 4 MB (PostShiba leaves them out past that). */
const MAX_BYTES = 8 * 1024 * 1024;

/**
 * PostShiba's inbox webhook (docs/plan.md, Email providers, EP12; docs/support-email.md), where `PROJECT_EMAIL_RECEIVER`
 * is `postshiba`: read into the signed POST's contract (@tuti/jobs postShibaInbound) and taken as /api/inbound/email takes
 * it. PostShiba already took the mail, so an address nobody has is answered 200 (trying again changes nothing); 500 has it
 * try again. Off (404) where the receiver is another, or without SUPPORT_EMAIL_DOMAIN.
 */
export async function POST(request: Request) {
  const read = emailReceiver("postshiba");
  if (!read || !supportDomain()) {
    return Response.json({ error: "This server doesn't receive email through PostShiba" }, { status: 404 });
  }
  const body = await readBody(request, MAX_BYTES);
  if (!body) {
    return Response.json({ error: "Too large" }, { status: 413 });
  }
  const received = await read(body.toString("utf8"), request.headers);
  if ("status" in received) {
    return Response.json({ error: received.error }, { status: received.status });
  }
  const { status, outcome } = await receiveEmail(received.recipient, received.auth, received.raw);
  return Response.json({ outcome }, { status: status === 404 ? 200 : status });
}
