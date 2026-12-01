-- Translate conversations is on by default (docs/plan.md L22), for every project there is too: a decision model first
-- says whether a message needs translating, so messages in the team's language cost little.
ALTER TABLE "project" ALTER COLUMN "translateConversations" SET DEFAULT true;
UPDATE "project" SET "translateConversations" = true WHERE "translateConversations" = false;
