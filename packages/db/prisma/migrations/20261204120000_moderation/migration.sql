-- Moderation (docs/plan.md, Guest posting and voting, GM3): guests off, guests' posts held, comments not. Defaulted
-- columns and a new type: the previous release reads none of them.
CREATE TYPE "Moderation" AS ENUM ('OFF', 'GUESTS', 'EVERYONE_OUTSIDE_TEAM');
ALTER TABLE "project" ADD COLUMN "guestsOn" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "moderation" "Moderation" NOT NULL DEFAULT 'GUESTS',
ADD COLUMN "moderateComments" BOOLEAN NOT NULL DEFAULT false;
