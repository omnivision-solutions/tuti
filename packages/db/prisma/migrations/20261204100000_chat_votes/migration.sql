-- The AI turns chat requests into votes (docs/plan.md, AV1): the project's switch, on by default, and the AI's card on
-- its message. Both added with defaults or nullable, so the previous release, which never reads them, keeps working.
ALTER TABLE "project" ADD COLUMN "chatVotes" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "conversation_message" ADD COLUMN "aiCard" JSONB;
