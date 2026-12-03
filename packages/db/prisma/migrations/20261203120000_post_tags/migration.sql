-- Tags on feedback posts (docs/plan.md TG1): the project's tags and the posts they're on. New tables only: the previous
-- release reads neither.
-- CreateTable
CREATE TABLE "post_tag" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "post_tag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_tagging" (
    "postId" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,

    CONSTRAINT "post_tagging_pkey" PRIMARY KEY ("postId","tagId")
);

-- A name once per project, whatever its case ("billing" is "Billing"); it serves the project's tags' reads too.
CREATE UNIQUE INDEX "post_tag_projectId_lower_name_key" ON "post_tag"("projectId", lower("name"));

-- CreateIndex
CREATE INDEX "post_tagging_tagId_idx" ON "post_tagging"("tagId");

-- AddForeignKey
ALTER TABLE "post_tag" ADD CONSTRAINT "post_tag_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_tagging" ADD CONSTRAINT "post_tagging_postId_fkey" FOREIGN KEY ("postId") REFERENCES "post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_tagging" ADD CONSTRAINT "post_tagging_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "post_tag"("id") ON DELETE CASCADE ON UPDATE CASCADE;
