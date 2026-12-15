-- When the team's phones were pushed about a user's message, so it's pushed once whoever queues it; and when the
-- team's email and push about it were left to its translation job, so the notices cron knows which pushes a lost job owes.
ALTER TABLE "conversation_message" ADD COLUMN "pushedAt" TIMESTAMP(3);
ALTER TABLE "conversation_message" ADD COLUMN "noticesDeferredAt" TIMESTAMP(3);
