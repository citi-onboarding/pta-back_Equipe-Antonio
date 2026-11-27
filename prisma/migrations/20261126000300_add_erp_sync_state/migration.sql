-- CreateEnum
CREATE TYPE "SyncResource" AS ENUM ('customers', 'products', 'receivables');

-- CreateTable
CREATE TABLE "sync_state" (
    "resource" "SyncResource" NOT NULL,
    "updated_since" TIMESTAMPTZ(3),
    "next_page" INTEGER NOT NULL,

    CONSTRAINT "sync_state_pkey" PRIMARY KEY ("resource")
);
