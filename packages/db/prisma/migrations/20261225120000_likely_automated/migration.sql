-- Conversations started by a service's notice rather than a person (docs/plan.md, HR3): set from the email that starts one.
ALTER TABLE "conversation" ADD COLUMN "likelyAutomated" BOOLEAN NOT NULL DEFAULT false;
