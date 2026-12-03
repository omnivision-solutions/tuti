-- AlterTable
ALTER TABLE "post" ADD COLUMN "pinnedCommentId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "post_pinnedCommentId_key" ON "post"("pinnedCommentId");

-- AddForeignKey
ALTER TABLE "post" ADD CONSTRAINT "post_pinnedCommentId_fkey" FOREIGN KEY ("pinnedCommentId") REFERENCES "comment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
