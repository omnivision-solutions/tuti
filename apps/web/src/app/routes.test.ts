import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

/**
 * Every route handler in the app (docs/plan.md, "Routes that stay routes") takes its caller from the context function
 * (server/trpc/context.ts, directly or through the callers built on it) and acts through the router, or is on one of the
 * two lists of routes left as they are, each for its reason, so a new route can't bring its own auth back.
 */

const app = fileURLToPath(new URL(".", import.meta.url));

/** Not a person, or answering one by its own signature or secret: Better Auth, the webhooks and Slack's interactivity, the job endpoints, health, the widget's script, media's signed links. */
const NOT_A_PERSON = [
  "api/auth/[...all]",
  "api/stripe/webhook",
  "api/github/webhook",
  "api/appsumo/webhook",
  "api/slack/interactivity",
  "api/email/events",
  "api/email/events/[provider]",
  "api/inbound/email",
  "api/inbound/email/postshiba",
  "api/autopilot/due",
  "api/inbox/due",
  "api/health",
  "api/widget.js",
  "api/media/[id]/[file]",
];

/** Left as they are, each with its reason. */
const LEFT_AS_THEY_ARE = [
  // Email links with their own signed token.
  "portal/[project]/(site)/changelog/subscription/confirm",
  "portal/[project]/(site)/changelog/subscription/emails-on",
  "portal/[project]/(site)/changelog/subscription/unsubscribe",
  "portal/[project]/(site)/unsubscribe/confirm",
  "app/(account-pages)/admin/email/resume/confirm",
  // The portal's sign-in hand-offs.
  "portal/[project]/(site)/continue",
  "portal/[project]/(site)/sso",
  // Public and the same for everyone, with no cookie.
  "api/widget/latest",
  "api/plans",
  "app/(account-pages)/auth/card.png",
  "api/v1/openapi.json",
  // Checked with AppSumo.
  "api/appsumo/redirect",
  // Installations' daily call, with their own licence token.
  "api/license/refresh",
];

/** The context function, and what's built on it: the callers (server/trpc/server.ts) and the portal files' route (serve.ts). */
const CALLER = /from "@\/server\/(trpc\/context|trpc\/server|portal-files\/serve)"/;

function routes(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? routes(join(dir, entry.name)) : /^route\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : [],
  );
}

const all = routes(app).map((file) => ({ file, route: relative(app, file).replace(/\/route\.tsx?$/, "") }));

test("every route takes its caller from the context function, or is left as it is for its reason", () => {
  const listed = new Set([...NOT_A_PERSON, ...LEFT_AS_THEY_ARE]);
  const own = all.filter(({ file, route }) => !listed.has(route) && !CALLER.test(readFileSync(file, "utf8"))).map(({ route }) => route);
  expect(own, "These routes neither take their caller from the context function nor are left as they are: read through createCaller(requestContext(…)), or say why on a list here").toEqual([]);
  // Both kinds of handler file are walked.
  expect(all.some(({ file }) => file.endsWith(".tsx"))).toBe(true);
});

test("the lists name routes that exist", () => {
  const routesHere = new Set(all.map(({ route }) => route));
  expect([...NOT_A_PERSON, ...LEFT_AS_THEY_ARE].filter((route) => !routesHere.has(route))).toEqual([]);
});

test("no route runs an operation itself", () => {
  expect(all.filter(({ file }) => /from "@\/server\/operations\/run"/.test(readFileSync(file, "utf8"))).map(({ route }) => route)).toEqual([]);
});
