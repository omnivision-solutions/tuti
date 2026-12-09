-- Deleted changelog entries' slugs, never given to another entry.
-- CreateTable
CREATE TABLE "changelog_retired_slug" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "changelog_retired_slug_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "changelog_retired_slug_projectId_slug_key" ON "changelog_retired_slug"("projectId", "slug");

-- AddForeignKey
ALTER TABLE "changelog_retired_slug" ADD CONSTRAINT "changelog_retired_slug_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
