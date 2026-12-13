-- Sending limits by provider (docs/plan.md, Email providers, EP14): when the limiter gave a changelog email its room.
ALTER TABLE "changelog_email" ADD COLUMN "slotAt" TIMESTAMP(3);

CREATE INDEX "changelog_email_slotAt_idx" ON "changelog_email"("slotAt");

-- What the limiter's windows count by (a row without a slot, sent before them, by when it was sent): one expression,
-- so a day's count reads the index rather than every row sent that day. Prisma's schema can't say it (see the model).
CREATE INDEX "changelog_email_slot_or_sent_idx" ON "changelog_email"((COALESCE("slotAt", "sentAt")));
