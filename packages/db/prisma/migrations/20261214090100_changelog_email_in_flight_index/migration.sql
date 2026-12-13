-- The rows in flight (a bulk call's, with no answer recorded), by their claim's age: every run and the safety net
-- (resubmitChangelogEmails) look up the old ones. Partial, so it holds only those few. Built CONCURRENTLY, the one statement of its file.
CREATE INDEX CONCURRENTLY "changelog_email_in_flight_idx" ON "changelog_email" ("claimedAt") WHERE "reference" IS NOT NULL AND "acceptedAt" IS NULL AND "droppedAt" IS NULL;
