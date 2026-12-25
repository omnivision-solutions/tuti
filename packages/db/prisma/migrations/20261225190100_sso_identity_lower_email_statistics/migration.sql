-- The index before this one is on an expression, which Postgres knows nothing about until the table is next analyzed (on a
-- large table, a tenth of its rows changing). Till then it guesses that hundreds of users share an address, and where the
-- first of a few is asked for (recordUnsubscribe, changelogSubscribers.list) reads the project's users in order instead.
ANALYZE "sso_identity";
