-- AlterTable
ALTER TABLE "session" ADD COLUMN "startedHere" BOOLEAN;

-- AlterTable
ALTER TABLE "portal_handoff" ADD COLUMN "startedHere" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "user" ADD COLUMN "guestEmail" TEXT,
ADD COLUMN "guestHandOverTo" TEXT,
ADD COLUMN "guestKey" TEXT,
ADD COLUMN "guestProjectId" TEXT;

-- CreateTable
CREATE TABLE "guest_action" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "guestId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "clientHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "guest_action_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "guest_action_guestId_kind_createdAt_idx" ON "guest_action"("guestId", "kind", "createdAt");

-- CreateIndex
CREATE INDEX "guest_action_projectId_clientHash_kind_createdAt_idx" ON "guest_action"("projectId", "clientHash", "kind", "createdAt");

-- CreateIndex
CREATE INDEX "guest_action_createdAt_idx" ON "guest_action"("createdAt");

-- CreateIndex
CREATE INDEX "user_guestKey_idx" ON "user"("guestKey") WHERE ("guestKey" IS NOT NULL);

-- CreateIndex
CREATE INDEX "user_guestHandOverTo_idx" ON "user"("guestHandOverTo") WHERE ("guestHandOverTo" IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "user_guestProjectId_guestKey_key" ON "user"("guestProjectId", "guestKey");

-- AddForeignKey
ALTER TABLE "user" ADD CONSTRAINT "user_guestProjectId_fkey" FOREIGN KEY ("guestProjectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_action" ADD CONSTRAINT "guest_action_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_action" ADD CONSTRAINT "guest_action_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
