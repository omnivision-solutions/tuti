-- Office hours (docs/plan.md, "Office hours and away status"): null is always open, as today. Nullable, so the previous
-- release, which never reads it, keeps working.
ALTER TABLE "project" ADD COLUMN "officeHours" JSONB;
