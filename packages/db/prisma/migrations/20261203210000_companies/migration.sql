-- CreateEnum
CREATE TYPE "CompanySource" AS ENUM ('SSO', 'IDENTIFY', 'API', 'TEXT');

-- CreateTable
CREATE TABLE "company" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "externalId" TEXT,
    "name" TEXT NOT NULL,
    "domain" TEXT,
    "properties" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "company_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "company_member" (
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "source" "CompanySource" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_member_pkey" PRIMARY KEY ("companyId","userId","source")
);

-- CreateIndex
CREATE UNIQUE INDEX "company_projectId_externalId_key" ON "company"("projectId", "externalId");

-- No two companies without an external id share a name, compared lowercase (Prisma can't describe it): writes
-- use ON CONFLICT on it, so two at once make one. Also finds a company by name (packages/jobs/src/companies.ts).
CREATE UNIQUE INDEX "company_projectId_lower_name_key" ON "company"("projectId", lower("name")) WHERE "externalId" IS NULL;

-- Finds a named company with an external id too (the name match takes one of those first).
CREATE INDEX "company_projectId_lower_name_idx" ON "company"("projectId", lower("name"));

-- CreateIndex
CREATE INDEX "company_member_userId_idx" ON "company_member"("userId");

-- AddForeignKey
ALTER TABLE "company" ADD CONSTRAINT "company_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_member" ADD CONSTRAINT "company_member_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_member" ADD CONSTRAINT "company_member_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
