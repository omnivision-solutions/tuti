-- A deleted project's email domains a provider may still have as its own (docs/plan.md EP12): the hourly sweep forgets
-- them again and keeps the row till none is left. A defaulted column: the release before reads and writes rows without it.
ALTER TABLE "deleted_project" ADD COLUMN "emailDomains" TEXT[] DEFAULT ARRAY[]::TEXT[];
