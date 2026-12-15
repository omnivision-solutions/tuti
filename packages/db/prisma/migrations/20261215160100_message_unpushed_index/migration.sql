-- Users' messages not yet pushed, by time: the notices cron looks for a lost translation job's push among the last
-- half hour's (packages/jobs conversations.ts). Its own migration: CONCURRENTLY can't run in a transaction.
CREATE INDEX CONCURRENTLY "conversation_message_unpushed_idx" ON "conversation_message"("createdAt") WHERE ("author" = 'USER' AND "pushedAt" IS NULL);
