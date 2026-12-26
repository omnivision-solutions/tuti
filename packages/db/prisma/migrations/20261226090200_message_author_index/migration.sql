-- Messages by who wrote them. Deleting a user clears theirs (the foreign key), and read every message on the server for each
-- one: a guest who signs in, and every guest of a project being deleted. Not those by nobody Tuti knows (a visitor, the AI).
-- Built CONCURRENTLY, so messages keep coming in while it builds: the one statement of its file, as it can't run in a
-- transaction (a file with several runs as one). One that's interrupted leaves an invalid index to drop before trying again.
CREATE INDEX CONCURRENTLY "conversation_message_authorId_idx" ON "conversation_message"("authorId") WHERE ("authorId" IS NOT NULL);
