-- Status changes posted in Slack threads (docs/plan.md, Level with UserJot, Slack, SL3).
-- CreateTable
CREATE TABLE "slack_status_post" (
    "eventId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "threadTs" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "slack_status_post_pkey" PRIMARY KEY ("eventId","teamId","channelId","threadTs")
);

-- AddForeignKey
ALTER TABLE "slack_status_post" ADD CONSTRAINT "slack_status_post_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "post_event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
