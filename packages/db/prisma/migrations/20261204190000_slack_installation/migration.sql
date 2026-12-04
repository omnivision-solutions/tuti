-- Slack installs (docs/plan.md, Level with UserJot, Slack, SL1).
-- CreateTable
CREATE TABLE "slack_installation" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "teamId" TEXT,
    "teamName" TEXT NOT NULL,
    "enterpriseId" TEXT,
    "enterpriseInstall" BOOLEAN NOT NULL DEFAULT false,
    "botToken" TEXT,
    "botUserId" TEXT,
    "disconnectedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "slack_installation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "slack_installation_projectId_key" ON "slack_installation"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_installation_teamId_key" ON "slack_installation"("teamId");

-- AddForeignKey
ALTER TABLE "slack_installation" ADD CONSTRAINT "slack_installation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

