-- API references' translations (docs/plan.md, Languages, L18): the spec's words in the project's other languages.
ALTER TABLE "api_reference" ADD COLUMN "translations" JSONB NOT NULL DEFAULT '{}';
