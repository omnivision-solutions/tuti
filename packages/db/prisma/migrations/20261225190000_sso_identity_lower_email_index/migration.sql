-- A project's user by their address, whatever its capitals (sameAddress in packages/db): every signed-in reader's page and
-- every conversation opened looks one up. Prisma can't describe an index on lower(email), nor does it drop one.
-- Alone in its file: CONCURRENTLY can't run in the transaction Prisma wraps a file of several statements in.
CREATE INDEX CONCURRENTLY "sso_identity_projectId_lower_email_idx" ON "sso_identity"("projectId", lower("email"));
