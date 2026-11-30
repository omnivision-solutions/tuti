-- API references' words' own translating (docs/plan.md, Languages, L18): its failures and retry time per project language.
ALTER TABLE "project_language" ADD COLUMN "referencesTries" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "project_language" ADD COLUMN "referencesRetryAt" TIMESTAMP(3);
