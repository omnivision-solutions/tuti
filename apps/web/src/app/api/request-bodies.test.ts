import { afterEach, expect, test, vi } from "vitest";

afterEach(() => vi.unstubAllEnvs());

const MiB = 1024 * 1024;
const CHUNK = 64 * 1024;

// The receivers anyone can post to (webhooks, the licence server), each with what turns it on (placeholders: a refused
// body never gets as far as using one) and the most it may read of a body before answering 413.
const hosts = { APP_URL: "https://tuti.example", PORTAL_URL_TEMPLATE: "https://{project}.tuti.example" };
const receivers = [
  {
    route: "/api/github/webhook",
    max: 25 * MiB,
    env: { GITHUB_APP_SLUG: "x", GITHUB_APP_CLIENT_ID: "x", GITHUB_APP_CLIENT_SECRET: "x", GITHUB_WEBHOOK_SECRET: "x", GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: "x" },
    load: () => import("./github/webhook/route"),
  },
  { route: "/api/stripe/webhook", max: MiB, env: { STRIPE_WEBHOOK_SECRET: "x" }, load: () => import("./stripe/webhook/route") },
  { route: "/api/appsumo/webhook", max: MiB, env: { APPSUMO_API_KEY: "x" }, load: () => import("./appsumo/webhook/route") },
  {
    route: "/api/slack/interactivity",
    max: MiB,
    env: { ...hosts, SLACK_CLIENT_ID: "x", SLACK_CLIENT_SECRET: "x", SLACK_SIGNING_SECRET: "x" },
    load: () => import("./slack/interactivity/route"),
  },
  {
    route: "/api/email/events",
    max: 300_000,
    env: { PROJECT_EMAIL_PROVIDERS: "ses", SES_REGION: "eu-west-1", SES_ACCESS_KEY_ID: "x", SES_SECRET_ACCESS_KEY: "x", SES_CONFIGURATION_SET: "x", SES_EVENTS_TOPIC_ARN: "arn:aws:sns:eu-west-1:000000000000:x" },
    load: () => import("./email/events/route"),
  },
  {
    route: "/api/inbound/email/postshiba",
    max: 8 * MiB,
    env: { ...hosts, SUPPORT_EMAIL_DOMAIN: "support.example.com", PROJECT_EMAIL_PROVIDERS: "postshiba", PROJECT_EMAIL_RECEIVER: "postshiba", POSTSHIBA_INBOUND_SECRET: "x" },
    load: () => import("./inbound/email/postshiba/route"),
  },
  { route: "/api/inbound/email", max: 25 * MiB, env: { ...hosts, INBOUND_SECRET: "x", SUPPORT_EMAIL_DOMAIN: "support.example.com" }, load: () => import("./inbound/email/route") },
  { route: "/api/license/refresh", max: 64 * 1024, env: {}, load: () => import("./license/refresh/route") },
];

test.each(receivers)("$route answers 413 to an oversized body without Content-Length, having read only up to its limit", async ({ route, max, env, load }) => {
  for (const [name, value] of Object.entries(env)) {
    vi.stubEnv(name, value);
  }
  const { POST } = await load();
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

test.each(receivers)("$route answers 413 to a Content-Length over its limit without reading the body", async ({ route, max, env, load }) => {
  for (const [name, value] of Object.entries(env)) {
    vi.stubEnv(name, value);
  }
  const { POST } = await load();
  let read = false;
  // Pulled only when the route reads it.
  const body = new ReadableStream<Uint8Array>({ pull: () => void (read = true) }, { highWaterMark: 0 });
  const request = new Request(`https://tuti.example${route}`, { method: "POST", body, duplex: "half", headers: { "content-length": String(max + 1) } } as RequestInit);
  const response = await POST(request);
  expect(response.status).toBe(413);
  expect(read).toBe(false);
});
