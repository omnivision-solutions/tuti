-- The server's changelog emails of the last 24 hours are counted by when they were sent (email.changelogPerDay).
CREATE INDEX "changelog_email_sentAt_idx" ON "changelog_email"("sentAt");
