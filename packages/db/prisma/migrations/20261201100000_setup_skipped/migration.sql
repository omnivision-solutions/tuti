-- Home's "Get set up" (docs/plan.md O1): the steps a team skipped, and when the AI first answered one of the project's
-- questions (its "Ask the AI a question" step). Defaulted and nullable, so the previous release, which knows neither,
-- keeps working.
ALTER TABLE "project" ADD COLUMN "setupSkipped" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "project" ADD COLUMN "aiAnsweredAt" TIMESTAMP(3);
-- The steps new with it are skipped for the projects there already, so one that had finished setting up stays finished:
-- importing, branding and asking the AI for all of them, and for one that picked nothing of what it will use, the
-- changelog's and the support inbox's too (they showed only once picked).
UPDATE "project" SET "setupSkipped" = ARRAY['import', 'brand', 'ask'] || CASE WHEN "uses" = ARRAY[]::TEXT[] THEN ARRAY['changelog', 'support'] ELSE ARRAY[]::TEXT[] END;
