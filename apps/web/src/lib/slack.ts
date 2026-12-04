import { createHmac, timingSafeEqual } from "node:crypto";

import * as signed from "./signed";

/**
 * The Tuti Slack app (docs/plan.md, Level with UserJot, Slack), set up with env vars: all three or Slack stays off.
 * SLACK_URL exists for tests (the fake in @tuti/testkit).
 */
export type SlackConfig = { clientId: string; clientSecret: string; signingSecret: string; url: string };

export function slackConfig(): SlackConfig | null {
  const { SLACK_CLIENT_ID: clientId, SLACK_CLIENT_SECRET: clientSecret, SLACK_SIGNING_SECRET: signingSecret } = process.env;
  if (!clientId || !clientSecret || !signingSecret) {
    return null;
  }
  return { clientId, clientSecret, signingSecret, url: (process.env.SLACK_URL || "https://slack.com").replace(/\/$/, "") };
}

/** What the bot asks for: message actions (SL2), posting in threads (SL3), and reading users (the admin check, a message author's email). */
export const SLACK_SCOPES = "commands,chat:write,users:read,users:read.email";

/** The purpose a bot token is sealed for (sealValue: encrypted at rest). */
const TOKEN_PURPOSE = "slack-bot-token";
export const sealSlackToken = (token: string) => signed.sealValue(TOKEN_PURPOSE, token);
export const openSlackToken = (sealed: string) => signed.openValue(TOKEN_PURPOSE, sealed);

/** The OAuth `state`: the project (its slug) and who started, for 15 minutes, so only they finish it, for that project. */
export const signSlackState = (slug: string, userId: string, now = Date.now()) => signed.signValue("slack:oauth", [slug, userId], 15 * 60, now);
export const verifySlackState = (state: string, now = Date.now()) => signed.verifyValue("slack:oauth", state, now);

/** A Web API call (form-encoded, as Slack takes them all); Slack's answer, which says `ok: false` and an `error` when it refuses. */
export async function slackApi<T>(config: SlackConfig, method: string, params: Record<string, string>, token?: string): Promise<T & { ok: boolean; error?: string }> {
  const response = await fetch(`${config.url}/api/${method}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...(token && { authorization: `Bearer ${token}` }) },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Slack answered ${method} with ${response.status}`);
  }
  return (await response.json()) as T & { ok: boolean; error?: string };
}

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
