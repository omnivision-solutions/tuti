-- The AI turns chat requests into votes (docs/plan.md, AV2): on now the widget shows its card, for every project there
-- is too (nobody could turn it off yet: AV3 brings the setting). While the previous release still serves the widget, a
-- card shows as the AI's message alone, its question, without the button.
ALTER TABLE "project" ALTER COLUMN "chatVotes" SET DEFAULT true;
UPDATE "project" SET "chatVotes" = true WHERE "chatVotes" = false;
