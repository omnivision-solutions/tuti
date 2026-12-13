-- What the limiter's windows count by (EP14; a row without a slot, sent before them, by when it was sent): one expression,
-- so a day's count reads the index rather than every row sent that day. Prisma's schema can't say it (see the model).
-- Built CONCURRENTLY, so the entries being emailed keep going while it builds: the one statement of its file, as it can't
-- run in a transaction (a file with several runs as one). One that's interrupted leaves an invalid index to drop before trying again.
CREATE INDEX CONCURRENTLY "changelog_email_slot_or_sent_idx" ON "changelog_email"((COALESCE("slotAt", "sentAt")));
