-- A workflow whose group conditions also take a signed-out visitor by the address they typed (Settings → Workflows).
ALTER TABLE "workflow" ADD COLUMN "signedOut" BOOLEAN NOT NULL DEFAULT false;
