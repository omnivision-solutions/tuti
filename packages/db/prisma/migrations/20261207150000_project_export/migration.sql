-- CreateEnum
CREATE TYPE "ExportState" AS ENUM ('RUNNING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "project_export" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "requestedById" TEXT,
    "state" "ExportState" NOT NULL DEFAULT 'RUNNING',
    "key" TEXT,
    "size" INTEGER,
    "error" TEXT,
    "readyAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "downloadedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_export_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "project_export_projectId_createdAt_idx" ON "project_export"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "project_export_state_expiresAt_idx" ON "project_export"("state", "expiresAt");

-- AddForeignKey
ALTER TABLE "project_export" ADD CONSTRAINT "project_export_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_export" ADD CONSTRAINT "project_export_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
