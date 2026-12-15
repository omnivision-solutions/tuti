import { timingSafeEqual } from "node:crypto";

import { inboxDueToken } from "@tuti/jobs";
import { log } from "@tuti/shared";
import { after } from "next/server";

import { runAiTurn } from "@/server/ai-turn";
import { runDueWriting } from "@/server/moderation";
import { runDueInbox } from "@/server/spam-models";

/**
 * Runs what the inbox's path left behind (`conversation.pathDueAt`: a deploy or a crash before the spam filter's model
 * checks ran): the worker's inbox-due calls this every minute with a token from the server's secret, as autopilot-due
 * does, since the checks are the web app's; and the posts and comments held for the spam filter's model the same way. Anyone else gets a 401.
 * With a `conversationId` (the translate-message job's, once a message is translated), only that conversation's AI turn,
 * once this has answered (the turn checks it's due).
 */
export async function POST(request: Request) {
  const token = inboxDueToken();
  const sent = Buffer.from(request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "");
  if (!token || sent.length !== token.length || !timingSafeEqual(sent, Buffer.from(token))) {
    return Response.json({ error: "Not allowed" }, { status: 401 });
  }
  const { conversationId } = ((await request.json().catch(() => null)) ?? {}) as { conversationId?: unknown };
  if (typeof conversationId === "string") {
    after(() => runAiTurn(conversationId));
    return Response.json({ checked: 1 });
  }
  // Posts and comments held for the same model check too (server/moderation.ts). Each on its own: one failing still
  // reports the other's, and says which failed (logged; the next minute tries again).
  const jobs = { inbox: async () => (await runDueInbox()).checked, writing: runDueWriting };
  const results = await Promise.allSettled(Object.values(jobs).map((job) => job()));
  let checked = 0;
  const failed: string[] = [];
  for (const [i, name] of Object.keys(jobs).entries()) {
    const result = results[i]!;
    if (result.status === "fulfilled") {
      checked += result.value;
    } else {
      failed.push(name);
      log.error("The inbox-due minute's work failed", { job: name, error: result.reason });
    }
  }
  return Response.json({ checked, ...(failed.length > 0 && { failed }) });
}
