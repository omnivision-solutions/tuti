import type { Prisma } from "@tuti/db";

import { EVENTS, type NewEvent } from "@/lib/conversation-events";

import { actingUserId, type Actor } from "./operations/define";

/**
 * Writes a conversation's Activity rows (docs/plan.md, Inbox automation, W16), in the transaction of the change they
 * describe, which holds the conversation: never one without the other. Each kind's details are checked by its schema.
 * After its latest row and a millisecond apart (as addMessage times messages), so they read in the order they were
 * written, whichever server's clock runs ahead. Given many conversations, each gets the rows, in one statement however
 * many there are.
 */
export async function logEvents(tx: Prisma.TransactionClient, conversationIds: string | string[], events: NewEvent[]) {
  const ids = [conversationIds].flat();
  if (ids.length === 0 || events.length === 0) {
    return;
  }
  const rows = events.map((event) => ({ ...event, details: EVENTS[event.kind].parse(event.details) }));
  await tx.$executeRaw`INSERT INTO "conversation_event" ("id", "conversationId", "kind", "actor", "actorId", "actorName", "details", "createdAt")
    SELECT gen_random_uuid()::text, c.id, e.row->>'kind', e.row->>'actor', e.row->>'actorId', e.row->>'actorName', e.row->'details',
      GREATEST(${new Date()}::timestamp, (SELECT MAX(l."createdAt") + interval '1 millisecond' FROM "conversation_event" l WHERE l."conversationId" = c.id))
        + (e.place - 1) * interval '1 millisecond'
    FROM unnest(${ids}::text[]) AS c(id), jsonb_array_elements(${JSON.stringify(rows)}::jsonb) WITH ORDINALITY AS e(row, place)`;
}

/** Who a change by the team is credited to: the teammate, or the API key (by its name now, kept as it was), never its creator. */
export async function teamActor(tx: Prisma.TransactionClient, actor: Actor): Promise<Pick<NewEvent, "actor" | "actorId" | "actorName">> {
  if (actor.kind !== "apiKey") {
    // A visitor is never the team: refused (actingUserId).
    return { actor: "teammate", actorId: actingUserId(actor) };
  }
  const key = await tx.apiKey.findUnique({ where: { id: actor.keyId }, select: { name: true } });
  return { actor: "api_key", actorName: key?.name ?? null };
}
