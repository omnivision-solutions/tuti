-- Changelog bulk calls (docs/plan.md EP8), one row each: the window of the API's requests a minute counts calls, not
-- copies. A bulk call's row has its reference, written before the call goes out, so a call with no row was never made.
-- A new table: the release before reads none.
CREATE TABLE "changelog_email_call" (
    "id" BIGSERIAL NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "reference" TEXT,

    CONSTRAINT "changelog_email_call_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "changelog_email_call_at_idx" ON "changelog_email_call"("at");

CREATE INDEX "changelog_email_call_reference_idx" ON "changelog_email_call"("reference");
