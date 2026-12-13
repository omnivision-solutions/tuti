-- Sending limits by provider (docs/plan.md, Email providers, EP14): when the limiter gave a changelog email its room.
ALTER TABLE "changelog_email" ADD COLUMN "slotAt" TIMESTAMP(3);

