-- The AI turns chat requests into votes (docs/plan.md, AV1): the project's switch, off until the widget shows the card
-- (AV2), and the AI's card on its message. Both added with defaults or nullable, so the previous release, which never reads them, keeps working.
ALTER TABLE "project" ADD COLUMN "chatVotes" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "conversation_message" ADD COLUMN "aiCard" JSONB;
ALTER TABLE "conversation_message" ADD COLUMN "followsCard" BOOLEAN NOT NULL DEFAULT false;
