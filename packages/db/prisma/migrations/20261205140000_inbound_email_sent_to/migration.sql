-- AlterTable
ALTER TABLE "inbound_email" ADD COLUMN "sentTo" TEXT[] DEFAULT ARRAY[]::TEXT[];
