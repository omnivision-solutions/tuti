-- The server's changelog emails of the last 24 hours are counted by when they were sent (email.changelogPerDay).
-- Built CONCURRENTLY, so the entries being emailed keep going while it builds: the one statement of its file, as it can't
-- run in a transaction (a file with several runs as one). One that's interrupted leaves an invalid index to drop before trying again.
CREATE INDEX CONCURRENTLY "changelog_email_sentAt_idx" ON "changelog_email"("sentAt");
