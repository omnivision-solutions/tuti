-- When a team's domain's step last asked the provider for its check (docs/plan.md, Email providers, EP8): PostShiba's
-- verify is one of its hourly calls, so it's asked every few minutes at most. Nullable columns: the release before ignores them.
ALTER TABLE "email_domain_key" ADD COLUMN "checkAskedAt" TIMESTAMP(3);
ALTER TABLE "project_email_domain_key" ADD COLUMN "checkAskedAt" TIMESTAMP(3);
