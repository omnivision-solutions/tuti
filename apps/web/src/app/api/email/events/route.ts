import { emailEventsReader } from "@tuti/jobs";

import { recordEmailEvent } from "@/server/email-events";
import { readBody } from "@/server/read-body";

/** A provider's events are small: SNS's messages are 256 KB at most. */
const MAX_BYTES = 300_000;

/**
 * The email providers' events for projects' emails (docs/plan.md EP2): each listed provider's, not only the sender's
 * (Amazon SES's through SNS, PostShiba's, each signed and read by its provider), and each event, in Tuti's shape, is
 * recorded (server/email-events.ts). Off (404) where no provider listed has events (plain SMTP). A 503 has the provider
 * try again.
 */
export async function POST(request: Request) {
  const events = emailEventsReader(request.headers);
  if (!events) {
    return Response.json({ error: "This server's email provider sends no events" }, { status: 404 });
  }
  const raw = await readBody(request, MAX_BYTES);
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
