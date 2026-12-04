-- Posts made from Slack messages (docs/plan.md, Level with UserJot, Slack, SL2).
-- CreateTable
CREATE TABLE "slack_thread" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "messageTs" TEXT NOT NULL,
    "threadTs" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "slack_thread_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "slack_thread_postId_key" ON "slack_thread"("postId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_thread_projectId_channelId_messageTs_key" ON "slack_thread"("projectId", "channelId", "messageTs");

-- AddForeignKey
ALTER TABLE "slack_thread" ADD CONSTRAINT "slack_thread_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_thread" ADD CONSTRAINT "slack_thread_postId_fkey" FOREIGN KEY ("postId") REFERENCES "post"("id") ON DELETE CASCADE ON UPDATE CASCADE;
