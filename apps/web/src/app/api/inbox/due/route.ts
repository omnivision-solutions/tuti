import { timingSafeEqual } from "node:crypto";

import { inboxDueToken } from "@tuti/jobs";

import { runDueWriting } from "@/server/moderation";
import { runDueInbox } from "@/server/spam-models";

/**
 * Runs what the inbox's path left behind (`conversation.pathDueAt`: a deploy or a crash before the spam filter's model
 * checks ran): the worker's inbox-due calls this every minute with a token from the server's secret, as autopilot-due
 * does, since the checks are the web app's; and the posts and comments held for the spam filter's model the same way. Anyone else gets a 401.
 */
export async function POST(request: Request) {
  const token = inboxDueToken();
  const sent = Buffer.from(request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "");
  if (!token || sent.length !== token.length || !timingSafeEqual(sent, Buffer.from(token))) {
    return Response.json({ error: "Not allowed" }, { status: 401 });
  }
  // Posts and comments held for the same model check too (server/moderation.ts).
  const [inbox, writing] = await Promise.all([runDueInbox(), runDueWriting()]);
  return Response.json({ checked: inbox.checked + writing });
}
