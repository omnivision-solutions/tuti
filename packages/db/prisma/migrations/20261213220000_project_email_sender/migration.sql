-- Who each kind of a project's mail comes from on its own domains (docs/plan.md, Email providers, EP9). A new table and
-- type: the release before ignores them, and sends as it did.
CREATE TYPE "EmailSenderKind" AS ENUM ('DEFAULT', 'CONVERSATIONS', 'CHANGELOG', 'FEEDBACK', 'SIGN_IN');

CREATE TABLE "project_email_sender" (
    "projectId" TEXT NOT NULL,
    "kind" "EmailSenderKind" NOT NULL,
    "name" TEXT,
    "address" TEXT NOT NULL,

    CONSTRAINT "project_email_sender_pkey" PRIMARY KEY ("projectId","kind")
);

ALTER TABLE "project_email_sender" ADD CONSTRAINT "project_email_sender_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
