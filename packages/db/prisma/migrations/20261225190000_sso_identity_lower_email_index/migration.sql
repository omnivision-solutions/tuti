-- A project's user by their address, whatever its capitals (sameAddress in packages/db, changelogSubscribers.list): every page
-- a signed-in reader opens and every conversation the team opens looks one up. Prisma can't describe an index on
-- lower(email), nor does it drop one.
-- Not CONCURRENTLY, which waits for every transaction already open (a backup's too) and, interrupted, leaves an invalid index
-- to drop by hand. This way it's all or nothing, and after `prisma migrate resolve --rolled-back` the next start finishes it.
-- Writes to the table wait while it builds: a second at 70,000 users, 5 to 7 at a million. Reads don't.
CREATE INDEX IF NOT EXISTS "sso_identity_projectId_lower_email_idx" ON "sso_identity"("projectId", lower("email"));

-- Postgres knows nothing about an expression until the table is next analyzed (on a large one, after a tenth of its rows
-- change). Till then it guesses that hundreds of users share an address, and where the first of a few is asked for
-- (changelogSubscribers.list, recordUnsubscribe) reads the project's users in order instead.
ANALYZE "sso_identity";
