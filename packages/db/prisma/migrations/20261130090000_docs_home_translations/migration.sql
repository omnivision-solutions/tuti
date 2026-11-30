-- The docs home's translations (docs/plan.md, Languages, L15): its title and subtitle in the project's other languages.
ALTER TABLE "project" ADD COLUMN "docsHomeTranslations" JSONB NOT NULL DEFAULT '{}';
