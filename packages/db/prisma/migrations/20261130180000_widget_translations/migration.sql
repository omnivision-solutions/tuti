-- The widget's translations (docs/plan.md, Languages, L15): its panel's heading, greeting and quick links' labels in the project's other languages.
ALTER TABLE "project" ADD COLUMN "widgetTranslations" JSONB NOT NULL DEFAULT '{}';
