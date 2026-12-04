-- Websites and files as AI knowledge (KS1): the sources and their embedded sections.
-- CreateEnum
CREATE TYPE "KnowledgeSourceKind" AS ENUM ('WEBSITE', 'FILE');

-- CreateEnum
CREATE TYPE "KnowledgeSourceState" AS ENUM ('READING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "knowledge_source" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "kind" "KnowledgeSourceKind" NOT NULL,
    "url" TEXT,
    "mediaId" TEXT,
    "name" TEXT NOT NULL,
    "state" "KnowledgeSourceState" NOT NULL DEFAULT 'READING',
    "error" TEXT,
    "readAt" TIMESTAMP(3),
    "pages" INTEGER NOT NULL DEFAULT 0,
    "readingSince" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_source_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_chunk" (
    "id" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "page" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "heading" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "embedding" vector(1536) NOT NULL,

    CONSTRAINT "knowledge_chunk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_read_start" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_read_start_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "knowledge_read_start_projectId_createdAt_idx" ON "knowledge_read_start"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "knowledge_source_projectId_idx" ON "knowledge_source"("projectId");

-- CreateIndex
CREATE INDEX "knowledge_chunk_projectId_idx" ON "knowledge_chunk"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_chunk_sourceId_position_key" ON "knowledge_chunk"("sourceId", "position");

-- AddForeignKey
ALTER TABLE "knowledge_source" ADD CONSTRAINT "knowledge_source_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_source" ADD CONSTRAINT "knowledge_source_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "media"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_chunk" ADD CONSTRAINT "knowledge_chunk_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "knowledge_source"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_chunk" ADD CONSTRAINT "knowledge_chunk_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_read_start" ADD CONSTRAINT "knowledge_read_start_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
