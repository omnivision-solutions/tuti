import { randomBytes } from "node:crypto";

import { prisma } from "@tuti/db";
import { checkWebhookUrl } from "@tuti/shared/webhook-url";
import { z } from "zod";

import { apiKeyPrefix, generateApiKey, hashApiKey } from "@/lib/api-keys";
import { WEBHOOK_EVENTS } from "@/lib/webhook-events";

import { emitEvent } from "../events";
import { defineOperation, OperationError } from "./define";
import { person } from "./team";

/**
 * Settings → API keys and webhooks: the project's API keys and webhooks. Internal, and people's only: a key never makes a key (it
 * would outlive its own revoking) or a webhook (where the project's events go).
 */

const MAX_KEYS = 25;
const MAX_WEBHOOKS = 10;

/** Internal: Settings → API keys and webhooks: the keys that work, newest first, and the webhooks, each with its last delivery. */
export const getDevelopersSettings = defineOperation({
  name: "settings.developers",
  title: "Get API keys and webhooks",
  summary: "Settings → API keys and webhooks: the project's API keys (never the keys themselves) and webhooks (never their secrets).",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z.object({
    keys: z.array(z.object({ id: z.string(), name: z.string(), scope: z.enum(["READ", "WRITE"]), prefix: z.string(), createdAt: z.string(), lastUsedAt: z.string().nullable() })),
    webhooks: z.array(
      z.object({
        id: z.string(),
        url: z.string(),
        events: z.array(z.string()),
        lastDelivery: z.object({ createdAt: z.string(), deliveredAt: z.string().nullable(), lastError: z.string().nullable(), attempts: z.number() }).nullable(),
      }),
    ),
  }),
  run: async ({ actor, projectId }) => {
    person(actor, "sees the project's keys and webhooks");
    const [keys, webhooks] = await Promise.all([
      prisma.apiKey.findMany({
        where: { projectId, revokedAt: null },
        orderBy: { createdAt: "desc" },
        select: { id: true, name: true, scope: true, prefix: true, createdAt: true, lastUsedAt: true },
      }),
      prisma.webhook.findMany({
        where: { projectId },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          url: true,
          events: true,
          deliveries: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true, deliveredAt: true, lastError: true, attempts: true } },
        },
      }),
    ]);
    return { keys, webhooks: webhooks.map(({ deliveries, ...webhook }) => ({ ...webhook, lastDelivery: deliveries[0] ?? null })) };
  },
});

/** Internal: "Create key": the key itself is only ever given here, once. */
export const createApiKey = defineOperation({
  name: "apiKeys.create",
  title: "Create an API key",
  summary: "A new API key for the project, returned once.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({
    name: z.string().trim().min(1, "Give the key a name").max(60, "Keep the name under 60 characters"),
    scope: z.enum(["READ", "WRITE"]),
  }),
  output: z.object({ key: z.string() }),
  run: async ({ actor, projectId }, { name, scope }) => {
    const userId = person(actor, "creates API keys");
    // ponytail: count, then create: two at once can pass 25 by one; a lock if that ever matters.
    if ((await prisma.apiKey.count({ where: { projectId, revokedAt: null } })) >= MAX_KEYS) {
      throw new OperationError(409, "limit", `A project can have up to ${MAX_KEYS} keys. Revoke one you don't use.`);
    }
    const key = generateApiKey();
    await prisma.apiKey.create({ data: { projectId, name, scope, keyHash: hashApiKey(key), prefix: apiKeyPrefix(key), createdById: userId } });
    return { key };
  },
});

/** Internal: "Revoke key": it stops working at once, and can't be brought back. */
export const revokeApiKey = defineOperation({
  name: "apiKeys.revoke",
  title: "Revoke an API key",
  summary: "The key stops working at once.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({ id: z.string().max(100) }),
  output: z.object({}),
  run: async ({ actor, projectId }, { id }) => {
    person(actor, "revokes API keys");
    const { count } = await prisma.apiKey.updateMany({ where: { id, projectId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (count === 0) {
      throw new OperationError(404, "not_found", "Key not found");
    }
    return {};
  },
});

/** Internal: "Add webhook": its signing secret is only ever given here, once. */
export const createWebhook = defineOperation({
  name: "webhooks.create",
  title: "Add a webhook",
  summary: "A new webhook for the project, with its signing secret, returned once.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({
    url: z.string().trim().max(2048),
    events: z.array(z.enum(Object.keys(WEBHOOK_EVENTS) as [keyof typeof WEBHOOK_EVENTS])).min(1, "Pick at least one event"),
  }),
  output: z.object({ secret: z.string() }),
  run: async ({ actor, projectId }, { url, events }) => {
    const userId = person(actor, "adds webhooks");
    try {
      await checkWebhookUrl(url);
    } catch (error) {
      throw new OperationError(400, "invalid_input", (error as Error).message, "url");
    }
    if ((await prisma.webhook.count({ where: { projectId } })) >= MAX_WEBHOOKS) {
      throw new OperationError(409, "limit", `A project can have up to ${MAX_WEBHOOKS} webhooks`);
    }
    const secret = `whsec_${randomBytes(32).toString("base64url")}`;
    await prisma.webhook.create({ data: { projectId, url, events: [...new Set(events)], secret, createdById: userId } });
    return { secret };
  },
});

/** Internal: a webhook's "Delete". */
export const deleteWebhook = defineOperation({
  name: "webhooks.delete",
  title: "Delete a webhook",
  summary: "Nothing more is sent to it.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({ id: z.string().max(100) }),
  output: z.object({}),
  run: async ({ actor, projectId }, { id }) => {
    person(actor, "deletes webhooks");
    const { count } = await prisma.webhook.deleteMany({ where: { id, projectId } });
    if (count === 0) {
      throw new OperationError(404, "not_found", "Webhook not found");
    }
    return {};
  },
});

/** Internal: a webhook's "Send test": a `ping` event to it alone, to check the endpoint and its signature check. */
export const testWebhook = defineOperation({
  name: "webhooks.test",
  title: "Send a test event",
  summary: "A ping event to one webhook.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({ id: z.string().max(100) }),
  output: z.object({}),
  run: async ({ actor, projectId }, { id }) => {
    person(actor, "sends test events");
    if (!(await prisma.webhook.count({ where: { id, projectId } }))) {
      throw new OperationError(404, "not_found", "Webhook not found");
    }
    await emitEvent(projectId, "ping", { message: "Hello from Tuti" }, { only: id });
    return {};
  },
});
