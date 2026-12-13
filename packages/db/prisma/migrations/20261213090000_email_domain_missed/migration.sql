-- The daily lookup on a team's domain (docs/plan.md, Email providers, EP3): the day its record was first missed, when the
-- two emails about a flattened record went to its admins, and whether its return path record is missing.
ALTER TABLE "email_domain" ADD COLUMN "missedAt" TIMESTAMP(3);
ALTER TABLE "email_domain" ADD COLUMN "missedMailedAt" TIMESTAMP(3);
ALTER TABLE "email_domain" ADD COLUMN "missedWarnedAt" TIMESTAMP(3);
ALTER TABLE "email_domain" ADD COLUMN "returnPathMissing" BOOLEAN NOT NULL DEFAULT false;
