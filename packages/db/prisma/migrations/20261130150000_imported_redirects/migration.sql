-- An API import's old addresses (docs/plan.md L19): apart from the team's portal_redirect (which the previous release
-- reads whole), up to 10,000 a project, looked up one path at a time by (projectId, from).
CREATE TABLE "imported_redirect" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "from" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "imported_redirect_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "imported_redirect_projectId_from_key" ON "imported_redirect"("projectId", "from");

ALTER TABLE "imported_redirect" ADD CONSTRAINT "imported_redirect_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
