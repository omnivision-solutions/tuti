-- A team's domain at each provider (docs/plan.md, Email providers, EP3): the key it took, and the step giving it the
-- server's current key; and the calls made to a provider about teams' domains by hour, under its hourly limit.
CREATE TABLE "email_domain_key" (
    "domain" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "taken" TEXT,
    "openedAt" TIMESTAMP(3),
    "hourEndsAt" TIMESTAMP(3),
    "heldSince" TIMESTAMP(3),
    "teamCalledAt" TIMESTAMP(3),

    CONSTRAINT "email_domain_key_pkey" PRIMARY KEY ("domain","provider")
);

CREATE INDEX "email_domain_key_openedAt_idx" ON "email_domain_key"("openedAt");

ALTER TABLE "email_domain_key" ADD CONSTRAINT "email_domain_key_domain_fkey" FOREIGN KEY ("domain") REFERENCES "email_domain"("domain") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "email_provider_hour" (
    "provider" TEXT NOT NULL,
    "hour" TIMESTAMP(3) NOT NULL,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "teamCalls" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "email_provider_hour_pkey" PRIMARY KEY ("provider","hour")
);
