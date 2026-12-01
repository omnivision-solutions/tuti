-- A customer's message with nothing of their own (a forwarded email, a pasted log): its language isn't the customer's
-- (docs/plan.md L22). Nullable, so the previous release, which doesn't know it, keeps working.
ALTER TABLE "conversation_message" ADD COLUMN "ownWords" BOOLEAN;
