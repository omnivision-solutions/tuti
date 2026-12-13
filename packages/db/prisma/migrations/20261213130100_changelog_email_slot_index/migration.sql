-- The latest slot the limiter gave (EP14), read before each slot it gives.
-- Built CONCURRENTLY, so the entries being emailed keep going while it builds: the one statement of its file, as it can't
-- run in a transaction (a file with several runs as one). One that's interrupted leaves an invalid index to drop before trying again.
CREATE INDEX CONCURRENTLY "changelog_email_slotAt_idx" ON "changelog_email"("slotAt");
