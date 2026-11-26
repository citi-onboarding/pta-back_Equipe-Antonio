-- CreateEnum
CREATE TYPE "SyncOutcome" AS ENUM ('completed', 'interrupted', 'failed');

-- CreateTable
CREATE TABLE "erp_sync_status" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "last_succeeded_at" TIMESTAMPTZ(3),
    "last_attempt_at" TIMESTAMPTZ(3) NOT NULL,
    "last_outcome" "SyncOutcome" NOT NULL,
    "last_failure_kind" TEXT,
    "cooldown_until" TIMESTAMPTZ(3),

    CONSTRAINT "erp_sync_status_pkey" PRIMARY KEY ("id")
);

-- Keep a single status row.
ALTER TABLE "erp_sync_status" ADD CONSTRAINT "erp_sync_status_single_row" CHECK ("id" = 1);
