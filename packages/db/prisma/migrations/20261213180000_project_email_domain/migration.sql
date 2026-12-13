-- A project's own domains after its first (docs/plan.md, Email providers, EP3). The first stays in "email_domain", one
-- row per project, which the release before reads and writes as it did; it knows nothing of these, and sends from none.
CREATE TABLE "project_email_domain" (
    "domain" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "dkimTokens" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "token" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "missedAt" TIMESTAMP(3),
    "missedMailedAt" TIMESTAMP(3),
    "missedWarnedAt" TIMESTAMP(3),
    "returnPathMissing" BOOLEAN NOT NULL DEFAULT false,
    "checkedAt" TIMESTAMP(3),
    "error" TEXT,
    "receivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_email_domain_pkey" PRIMARY KEY ("domain")
);

CREATE INDEX "project_email_domain_projectId_idx" ON "project_email_domain"("projectId");

ALTER TABLE "project_email_domain" ADD CONSTRAINT "project_email_domain_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Their rows at each provider, as "email_domain_key" has the first's: apart, since the release before reads that table
-- through each row's "email_domain" one, which these domains don't have.
CREATE TABLE "project_email_domain_key" (
    "domain" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "taken" TEXT,
    "openedAt" TIMESTAMP(3),
    "hourEndsAt" TIMESTAMP(3),
    "heldSince" TIMESTAMP(3),
    "teamCalledAt" TIMESTAMP(3),

    CONSTRAINT "project_email_domain_key_pkey" PRIMARY KEY ("domain","provider")
);

CREATE INDEX "project_email_domain_key_openedAt_idx" ON "project_email_domain_key"("openedAt");

ALTER TABLE "project_email_domain_key" ADD CONSTRAINT "project_email_domain_key_domain_fkey" FOREIGN KEY ("domain") REFERENCES "project_email_domain"("domain") ON DELETE CASCADE ON UPDATE CASCADE;
