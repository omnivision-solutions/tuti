-- A project's comments held for approval, the oldest first: Home counts them on every view, and read every project's comments
-- for it. Only held ones are in it, so it stays small and other comments' writes skip it. Writes to the table wait while it
-- builds (one read of the table: well under a second at 150,000 comments).
CREATE INDEX "comment_projectId_heldAt_idx" ON "comment"("projectId", "heldAt") WHERE ("heldAt" IS NOT NULL);
