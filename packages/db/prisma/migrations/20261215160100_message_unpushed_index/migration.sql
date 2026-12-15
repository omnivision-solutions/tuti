-- Users' messages whose notices were left to their translation job and not yet pushed, by when: the notices cron looks
-- for a lost translation job's push among the last half hour's (packages/jobs conversations.ts). Its own migration:
-- CONCURRENTLY can't run in a transaction.
CREATE INDEX CONCURRENTLY "conversation_message_unpushed_idx" ON "conversation_message"("noticesDeferredAt") WHERE ("noticesDeferredAt" IS NOT NULL AND "pushedAt" IS NULL);
