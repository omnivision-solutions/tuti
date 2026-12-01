-- Home's "Get set up" steps the team skipped (docs/plan.md O1). Defaulted, so the previous release, which doesn't know
-- it, keeps working.
ALTER TABLE "project" ADD COLUMN "setupSkipped" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
-- The steps new with it are skipped for the projects there already: one that had finished setting up stays finished.
UPDATE "project" SET "setupSkipped" = ARRAY['import', 'brand', 'ask'];
