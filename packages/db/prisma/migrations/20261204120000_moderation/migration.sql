-- Moderation (docs/plan.md, Guest posting and voting, GM3): guests off, guests' posts held, comments not. Defaulted
-- columns and a new type: the previous release reads none of them.
CREATE TYPE "Moderation" AS ENUM ('OFF', 'GUESTS', 'EVERYONE_OUTSIDE_TEAM');
ALTER TABLE "project" ADD COLUMN "guestsOn" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "moderation" "Moderation" NOT NULL DEFAULT 'GUESTS',
ADD COLUMN "moderateComments" BOOLEAN NOT NULL DEFAULT false;
-- Posts and comments held while the spam filter's model checks them; the inbox-due job publishes those it never settled.
ALTER TABLE "post" ADD COLUMN "spamCheckDueAt" TIMESTAMP(3);
ALTER TABLE "comment" ADD COLUMN "spamCheckDueAt" TIMESTAMP(3);
CREATE INDEX "post_spamCheckDueAt_idx" ON "post"("spamCheckDueAt") WHERE ("spamCheckDueAt" IS NOT NULL);
CREATE INDEX "comment_spamCheckDueAt_idx" ON "comment"("spamCheckDueAt") WHERE ("spamCheckDueAt" IS NOT NULL);
