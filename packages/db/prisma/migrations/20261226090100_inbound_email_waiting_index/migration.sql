-- Received emails not read yet, with their sizes: each email that comes in sums them, the server's and its project's, under a
-- lock every other email waits on, and read every email ever received for it. Only unread ones are in it. Writes to the
-- table wait while it builds (one read of the table: well under a second at 600,000 emails).
CREATE INDEX "inbound_email_projectId_size_idx" ON "inbound_email"("projectId", "size") WHERE ("raw" IS NOT NULL);
