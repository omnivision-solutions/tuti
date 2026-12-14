-- A domain's address Tuti chose (added by name, then replies' sender) follows replies' sender until it's forwarded; one
-- the team typed stays. Defaulted columns: the release before writes rows without them (support@ its domain still
-- follows, whoever wrote it).
ALTER TABLE "email_domain" ADD COLUMN "addressFollows" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "project_email_domain" ADD COLUMN "addressFollows" BOOLEAN NOT NULL DEFAULT false;
