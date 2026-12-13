-- Changelog emails through a provider's bulk send (docs/plan.md EP8): each call's reference, written with "sentAt" before
-- the call; when its answer (or a lookup) confirmed it; a copy the provider dropped; and the charge each row carries
-- while it's in flight or sent, given back once whenever it's let go unsent. All nullable: the release before reads none.
ALTER TABLE "changelog_email"
  ADD COLUMN "reference" TEXT,
  ADD COLUMN "acceptedAt" TIMESTAMP(3),
  ADD COLUMN "droppedAt" TIMESTAMP(3),
  ADD COLUMN "dropReason" TEXT,
  ADD COLUMN "chargeMonth" TIMESTAMP(3),
  ADD COLUMN "chargePaid" DECIMAL(20,6);
