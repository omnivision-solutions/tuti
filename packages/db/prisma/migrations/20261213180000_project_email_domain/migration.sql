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

-- "email_domain_key" holds the domains of both tables, so its foreign key to "email_domain" goes. The release before
-- relies on it to remove a domain's rows with the domain: this trigger does that for both tables, once the domain is in
-- neither (a domain moved between them keeps its rows). Prisma can't describe it: packages/db/src/migrations.test.ts
-- checks no later migration adds the key back.
ALTER TABLE "email_domain_key" DROP CONSTRAINT "email_domain_key_domain_fkey";

CREATE FUNCTION "email_domain_key_gone"() RETURNS trigger AS $$
BEGIN
  DELETE FROM "email_domain_key" WHERE "domain" = OLD."domain"
    AND NOT EXISTS (SELECT 1 FROM "email_domain" WHERE "domain" = OLD."domain")
    AND NOT EXISTS (SELECT 1 FROM "project_email_domain" WHERE "domain" = OLD."domain");
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "email_domain_key_gone" AFTER DELETE ON "email_domain"
  FOR EACH ROW EXECUTE FUNCTION "email_domain_key_gone"();

CREATE TRIGGER "email_domain_key_gone" AFTER DELETE ON "project_email_domain"
  FOR EACH ROW EXECUTE FUNCTION "email_domain_key_gone"();
