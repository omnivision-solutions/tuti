-- The navigation's translations (docs/plan.md, Languages, L15): its link labels in the project's other languages.
ALTER TABLE "project" ADD COLUMN "navigationTranslations" JSONB NOT NULL DEFAULT '{}';
