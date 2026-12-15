-- When the team's phones were pushed about a user's message, so it's pushed once whoever queues it.
ALTER TABLE "conversation_message" ADD COLUMN "pushedAt" TIMESTAMP(3);
