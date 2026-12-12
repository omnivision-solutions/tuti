-- Why an address is on a project's block list: a complaint, or a hard bounce (docs/plan.md EP2). Unset: a complaint, as
-- the release before wrote them and reads them.
CREATE TYPE "EmailBlockReason" AS ENUM ('COMPLAINT', 'BOUNCE');

ALTER TABLE "email_block" ADD COLUMN "reason" "EmailBlockReason";

-- A link asked for an address on the block list: a visitor's are limited by the day.
ALTER TABLE "sign_in_link" ADD COLUMN "blocked" BOOLEAN NOT NULL DEFAULT false;
