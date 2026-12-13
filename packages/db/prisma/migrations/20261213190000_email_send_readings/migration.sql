-- Sending limits by provider (docs/plan.md, Email providers, EP14, part 2): the account each changelog email went
-- through (nullable: the release before writes none and reads none), and the provider's own counts, by account.
ALTER TABLE "changelog_email" ADD COLUMN "account" TEXT;

-- CreateTable
CREATE TABLE "email_send_reading" (
    "account" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "sent" INTEGER,
    "changed" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "email_send_reading_pkey" PRIMARY KEY ("account","at")
);

-- CreateIndex
CREATE INDEX "email_send_reading_at_idx" ON "email_send_reading"("at");
