-- Status changes posted in Slack threads (docs/plan.md, Level with UserJot, Slack, SL3).
-- CreateTable
CREATE TABLE "slack_status_post" (
    "eventId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "slack_status_post_pkey" PRIMARY KEY ("eventId","threadId")
);

-- CreateIndex
CREATE INDEX "slack_status_post_threadId_idx" ON "slack_status_post"("threadId");

-- AddForeignKey
ALTER TABLE "slack_status_post" ADD CONSTRAINT "slack_status_post_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "post_event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_status_post" ADD CONSTRAINT "slack_status_post_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "slack_thread"("id") ON DELETE CASCADE ON UPDATE CASCADE;
