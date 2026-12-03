-- Broken links in the help center (docs/plan.md, BL1): new tables and an enum only, which the previous release never reads.
-- CreateEnum
CREATE TYPE "BrokenLinkKind" AS ENUM ('INTERNAL', 'EXTERNAL');

-- CreateTable
CREATE TABLE "broken_link" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "articleId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "kind" "BrokenLinkKind" NOT NULL,
    "status" INTEGER,
    "failures" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "broken_link_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "link_check" (
    "projectId" TEXT NOT NULL,
    "runningSince" TIMESTAMP(3),
    "checkedAt" TIMESTAMP(3),
    "offset" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "link_check_pkey" PRIMARY KEY ("projectId")
);

-- CreateIndex
CREATE INDEX "broken_link_projectId_idx" ON "broken_link"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "broken_link_articleId_url_key" ON "broken_link"("articleId", "url");

-- AddForeignKey
ALTER TABLE "broken_link" ADD CONSTRAINT "broken_link_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "broken_link" ADD CONSTRAINT "broken_link_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "article"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "link_check" ADD CONSTRAINT "link_check_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

