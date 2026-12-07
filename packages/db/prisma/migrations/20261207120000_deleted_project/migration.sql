-- CreateTable
CREATE TABLE "deleted_project" (
    "id" TEXT NOT NULL,
    "keys" TEXT[],
    "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deleted_project_pkey" PRIMARY KEY ("id")
);
