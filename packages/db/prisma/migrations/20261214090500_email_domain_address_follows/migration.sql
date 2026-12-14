-- A domain's address Tuti chose (added by name, then replies' sender) follows replies' sender until it's forwarded; one
-- the team typed stays. Defaulted columns: the release before writes rows without them, and every row it writes holds
-- an address the team typed, so false is right for those.
ALTER TABLE "email_domain" ADD COLUMN "addressFollows" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "project_email_domain" ADD COLUMN "addressFollows" BOOLEAN NOT NULL DEFAULT false;
