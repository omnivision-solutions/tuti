-- CreateEnum
CREATE TYPE "Product" AS ENUM ('FEEDBACK', 'INBOX', 'HELP_CENTER', 'CHANGELOG');

-- AlterTable
ALTER TABLE "project" ADD COLUMN "productsOff" "Product"[] DEFAULT ARRAY[]::"Product"[];
