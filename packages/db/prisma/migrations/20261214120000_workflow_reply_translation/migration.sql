-- A workflow's set reply, translated once per language and kept (Reply with set text, "Translate into the user's language").
CREATE TABLE "workflow_reply_translation" (
    "projectId" TEXT NOT NULL,
    "textHash" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_reply_translation_pkey" PRIMARY KEY ("projectId","textHash","language")
);

ALTER TABLE "workflow_reply_translation" ADD CONSTRAINT "workflow_reply_translation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
