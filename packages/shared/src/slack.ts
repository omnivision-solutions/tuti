import { openValue, sealValue } from "./signed";

/**
 * The Tuti Slack app (docs/plan.md, Level with UserJot, Slack), set up with env vars: all three or Slack stays off.
 * SLACK_URL exists for tests (the fake in @tuti/testkit). Here so the web app and background jobs (status posts) share it.
 */
export type SlackConfig = { clientId: string; clientSecret: string; signingSecret: string; url: string };

export function slackConfig(): SlackConfig | null {
  const { SLACK_CLIENT_ID: clientId, SLACK_CLIENT_SECRET: clientSecret, SLACK_SIGNING_SECRET: signingSecret } = process.env;
  if (!clientId || !clientSecret || !signingSecret) {
    return null;
  }
  return { clientId, clientSecret, signingSecret, url: (process.env.SLACK_URL || "https://slack.com").replace(/\/$/, "") };
}

/** The purpose a bot token is sealed for (sealValue: encrypted at rest). */
const TOKEN_PURPOSE = "slack-bot-token";
export const sealSlackToken = (token: string) => sealValue(TOKEN_PURPOSE, token);
export const openSlackToken = (sealed: string) => openValue(TOKEN_PURPOSE, sealed);

/** Text in Slack's mrkdwn, as Slack escapes it. */
export const slackEscape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Slack answered with an HTTP error (an outage), or was never reached: it did nothing, so the call may be made again. */
export class SlackUnavailable extends Error {}

/** Slack's errors that pass (its `ok: false` answers): asked again, it may answer. */
export const SLACK_TRANSIENT = new Set(["internal_error", "fatal_error", "service_unavailable", "request_timeout", "ratelimited"]);

/** Errors before anything reached Slack (unlike a timeout or a reset, after which it may have acted). */
const UNREACHED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

/** A Web API call (form-encoded, as Slack takes them all); Slack's answer, which says `ok: false` and an `error` when it refuses. */
export async function slackApi<T>(config: SlackConfig, method: string, params: Record<string, string>, token?: string): Promise<T & { ok: boolean; error?: string }> {
  const response = await fetch(`${config.url}/api/${method}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...(token && { authorization: `Bearer ${token}` }) },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(10_000),
  }).catch((error: unknown) => {
    const code = ((error as { cause?: { code?: string } }).cause ?? {}).code;
    throw code && UNREACHED.has(code) ? new SlackUnavailable(`Slack wasn't reached for ${method}: ${code}`) : error;
  });
  if (!response.ok) {
    throw new SlackUnavailable(`Slack answered ${method} with ${response.status}`);
  }
  return (await response.json()) as T & { ok: boolean; error?: string };
}
