-- The replies still to email: the team's, and the AI's automated ones, unseen and not yet sent. The sender looks for them
-- every minute (packages/jobs conversations.ts, sendConversationReplies), and read every message on the server to find
-- them. Partial, so a reply leaves it once it's seen or emailed.
-- num_nonnulls(…) = 0 is "none of the three is set", as that query says it (and why).
-- Built CONCURRENTLY, so messages keep coming in while it builds: the one statement of its file, as it can't run in a
-- transaction (a file with several runs as one). One that's interrupted leaves an invalid index to drop before trying again.
CREATE INDEX CONCURRENTLY "conversation_message_unsent_idx" ON "conversation_message"("createdAt") WHERE (("author" = 'TEAM' OR ("author" = 'AI' AND "requestId" IS NOT NULL AND "aiCard" IS NULL)) AND NOT "note" AND num_nonnulls("seenAt", "importId", "emailStatus") = 0);
