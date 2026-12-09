-- AlterTable
ALTER TABLE "changelog_entry" ADD COLUMN "slug" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "changelog_entry_projectId_slug_key" ON "changelog_entry"("projectId", "slug");
