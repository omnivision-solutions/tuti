-- A widget message's page language (docs/plan.md L22): what a message too short to tell its language is translated from
-- when the conversation's language isn't known yet. Null for every other message, and for those from before it.
ALTER TABLE "conversation_message" ADD COLUMN "pageLanguage" TEXT;
