-- Held posts and comments (docs/plan.md, Moderation, GM2): null is published, as every row is today. Nullable, so the
-- previous release, which never reads them, keeps working; nothing sets them until GM3.
ALTER TABLE "post" ADD COLUMN "heldAt" TIMESTAMP(3);
ALTER TABLE "comment" ADD COLUMN "heldAt" TIMESTAMP(3);
