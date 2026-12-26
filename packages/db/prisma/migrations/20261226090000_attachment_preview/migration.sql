-- A picture's small copy for the conversation it's in, made by the preview-attachments job, and its own size. Null on every
-- attachment until the job reaches it, the ones from before this too: nothing is filled in here.
ALTER TABLE "conversation_attachment" ADD COLUMN "preview" BOOLEAN,
ADD COLUMN "width" INTEGER,
ADD COLUMN "height" INTEGER;

-- What the job has still to look at. With the columns, not CONCURRENTLY: the table is small (one row a file), and a start
-- stopped halfway leaves nothing behind.
CREATE INDEX "conversation_attachment_unpreviewed_idx" ON "conversation_attachment"("createdAt") WHERE ("preview" IS NULL AND "messageId" IS NOT NULL);
