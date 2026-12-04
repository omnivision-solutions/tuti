-- The AI's cards on feature requests (docs/plan.md, AV1), counted against the hourly limits on questions with every one
-- (askLimit): partial, so it holds only the messages that carry a card. Alone in its file: CONCURRENTLY keeps messages
-- coming in while the index builds, and can't run in the transaction Prisma wraps a file of several statements in.
CREATE INDEX CONCURRENTLY "conversation_message_ai_card_idx" ON "conversation_message"("projectId", "createdAt") WHERE ("aiCard" IS NOT NULL);
