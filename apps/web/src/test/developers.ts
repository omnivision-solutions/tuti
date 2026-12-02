import type { WEBHOOK_EVENTS } from "@/lib/webhook-events";

import { callerNow } from "./helpers";
import { said } from "./team";

/**
 * Settings → API keys and webhooks' saves (apiKeys.*, webhooks.*), through tRPC as the page makes them, as the person acting
 * (actAs): what they answer, or `{ error }` with the refusal's message.
 */
export const createApiKey = async (project: string, name: string, scope: string) =>
  said((await callerNow()).apiKeys.create({ project, name, scope: scope as "READ" | "WRITE" }));
export const revokeApiKey = async (project: string, id: string) => said((await callerNow()).apiKeys.revoke({ project, id }));
export const createWebhook = async (project: string, url: string, events: string[]) =>
  said((await callerNow()).webhooks.create({ project, url, events: events as (keyof typeof WEBHOOK_EVENTS)[] }));
export const deleteWebhook = async (project: string, id: string) => said((await callerNow()).webhooks.delete({ project, id }));
export const sendTestWebhook = async (project: string, id: string) => said((await callerNow()).webhooks.test({ project, id }));
