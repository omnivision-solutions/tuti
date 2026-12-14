import { afterEach, expect, test, vi } from "vitest";

// The routes are imported once, with the file, not in each test: loading them (the database client, every job) takes
// seconds on a busy machine, which a test's 5 s would pay for. Sign-in reads the app's hosts as it loads, so they're
// set first.
const hosts = vi.hoisted(() => {
  const hosts = { APP_URL: "https://tuti.example", PORTAL_URL_TEMPLATE: "https://{project}.tuti.example" };
  for (const [name, value] of Object.entries(hosts)) {
    vi.stubEnv(name, value);
  }
  return hosts;
});

import { POST as appsumo } from "./appsumo/webhook/route";
import { POST as emailEvents } from "./email/events/route";
import { POST as github } from "./github/webhook/route";
import { POST as postshiba } from "./inbound/email/postshiba/route";
import { POST as inbound } from "./inbound/email/route";
import { POST as license } from "./license/refresh/route";
import { POST as slack } from "./slack/interactivity/route";
import { POST as stripe } from "./stripe/webhook/route";

afterEach(() => vi.unstubAllEnvs());

const MiB = 1024 * 1024;
const CHUNK = 64 * 1024;

// The receivers anyone can post to (webhooks, the licence server), each with what turns it on (placeholders: a refused
// body never gets as far as using one) and the most it may read of a body before answering 413.
const receivers = [
  {
    route: "/api/github/webhook",
    max: 25 * MiB,
    env: { GITHUB_APP_SLUG: "x", GITHUB_APP_CLIENT_ID: "x", GITHUB_APP_CLIENT_SECRET: "x", GITHUB_WEBHOOK_SECRET: "x", GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: "x" },
    POST: github,
  },
  { route: "/api/stripe/webhook", max: MiB, env: { STRIPE_WEBHOOK_SECRET: "x" }, POST: stripe },
  { route: "/api/appsumo/webhook", max: MiB, env: { APPSUMO_API_KEY: "x" }, POST: appsumo },
  {
    route: "/api/slack/interactivity",
    max: MiB,
    env: { ...hosts, SLACK_CLIENT_ID: "x", SLACK_CLIENT_SECRET: "x", SLACK_SIGNING_SECRET: "x" },
    POST: slack,
  },
  {
    route: "/api/email/events",
    max: 300_000,
    env: { PROJECT_EMAIL_PROVIDERS: "ses", SES_REGION: "eu-west-1", SES_ACCESS_KEY_ID: "x", SES_SECRET_ACCESS_KEY: "x", SES_CONFIGURATION_SET: "x", SES_EVENTS_TOPIC_ARN: "arn:aws:sns:eu-west-1:000000000000:x" },
    POST: emailEvents,
  },
  {
    route: "/api/inbound/email/postshiba",
    max: 8 * MiB,
    env: { ...hosts, SUPPORT_EMAIL_DOMAIN: "support.example.com", PROJECT_EMAIL_PROVIDERS: "postshiba", PROJECT_EMAIL_RECEIVER: "postshiba", POSTSHIBA_INBOUND_SECRET: "x" },
    POST: postshiba,
  },
  { route: "/api/inbound/email", max: 25 * MiB, env: { ...hosts, INBOUND_SECRET: "x", SUPPORT_EMAIL_DOMAIN: "support.example.com" }, POST: inbound },
  { route: "/api/license/refresh", max: 64 * 1024, env: {}, POST: license },
];

test.each(receivers)("$route answers 413 to an oversized body without Content-Length, having read only up to its limit", async ({ route, max, env, POST }) => {
  for (const [name, value] of Object.entries(env)) {
    vi.stubEnv(name, value);
  }
  // Chunked, as a stranger would send it: twice the limit and a bit, counted as the route pulls it.
  const length = 2 * max + MiB;
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= length) {
        controller.close();
        return;
      }
      sent += CHUNK;
      controller.enqueue(new Uint8Array(CHUNK).fill(32));
    },
  });
  const response = await POST(new Request(`https://tuti.example${route}`, { method: "POST", body, duplex: "half" } as RequestInit));
  expect(response.status).toBe(413);
  expect(sent).toBeLessThanOrEqual(max + 3 * CHUNK);
});

test.each(receivers)("$route answers 413 to a Content-Length over its limit without reading the body", async ({ route, max, env, POST }) => {
  for (const [name, value] of Object.entries(env)) {
    vi.stubEnv(name, value);
  }
  let read = false;
  // Pulled only when the route reads it.
  const body = new ReadableStream<Uint8Array>({ pull: () => void (read = true) }, { highWaterMark: 0 });
  const request = new Request(`https://tuti.example${route}`, { method: "POST", body, duplex: "half", headers: { "content-length": String(max + 1) } } as RequestInit);
  const response = await POST(request);
  expect(response.status).toBe(413);
  expect(read).toBe(false);
});
