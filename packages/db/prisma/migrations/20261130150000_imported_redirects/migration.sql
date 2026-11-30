-- An API import's old addresses (docs/plan.md L19): rules of their own, outside the team's MAX_REDIRECTS, looked up one
-- path at a time by (projectId, from), the unique index's, only where the portal has no page.
ALTER TABLE "portal_redirect" ADD COLUMN "imported" BOOLEAN NOT NULL DEFAULT false;
