import { createHmac, timingSafeEqual } from "node:crypto";

import * as signed from "./signed";

export { openSlackToken, type SlackConfig, sealSlackToken, slackApi, slackConfig, slackEscape, SLACK_TRANSIENT } from "@tuti/shared/slack";

/**
 * What the bot asks for: message actions (SL2), posting in threads (SL3; chat:write.public: in any public channel without
 * joining it), and reading users (the admin check, a message author's email).
 */
export const SLACK_SCOPES = "commands,chat:write,chat:write.public,users:read,users:read.email";

/** The OAuth `state`: the project (its slug) and who started, for 15 minutes, so only they finish it, for that project. */
export const signSlackState = (slug: string, userId: string, now = Date.now()) => signed.signValue("slack:oauth", [slug, userId], 15 * 60, now);
export const verifySlackState = (state: string, now = Date.now()) => signed.verifyValue("slack:oauth", state, now);

/**
 * Whether a request came from Slack: its `X-Slack-Signature` is the signing secret's HMAC of `v0:<timestamp>:<body>`,
 * and its `X-Slack-Request-Timestamp` is within five minutes of now (an old request replayed is refused).
 */
export function verifySlackRequest(signingSecret: string, headers: Headers, body: string, now = Date.now()): boolean {
  const timestamp = headers.get("x-slack-request-timestamp") ?? "";
  const signature = /^v0=([0-9a-f]{64})$/.exec(headers.get("x-slack-signature") ?? "")?.[1];
  if (!signature || !/^\d+$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 5 * 60) {
    return false;
  }
  const expected = createHmac("sha256", signingSecret).update(`v0:${timestamp}:${body}`).digest("hex");
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}
