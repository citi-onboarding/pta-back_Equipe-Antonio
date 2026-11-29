-- CreateEnum
CREATE TYPE "SyncRunKind" AS ENUM ('erp_sync', 'history_load');

-- CreateEnum
CREATE TYPE "SyncRunResult" AS ENUM ('running', 'completed', 'interrupted', 'failed');

-- CreateTable
CREATE TABLE "sync_runs" (
    "id" SERIAL NOT NULL,
    "kind" "SyncRunKind" NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "result" "SyncRunResult" NOT NULL,
    "failure_kind" TEXT,
    "failure_http_status" INTEGER,
    "customers_saved" INTEGER NOT NULL DEFAULT 0,
    "products_saved" INTEGER NOT NULL DEFAULT 0,
    "receivables_saved" INTEGER NOT NULL DEFAULT 0,
    "rate_limit_waits" INTEGER NOT NULL DEFAULT 0,
    "outage_retries" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sync_runs_started_at_id_idx" ON "sync_runs"("started_at" DESC, "id" DESC);

-- Counts never go below zero.
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_counts_non_negative" CHECK (
    "customers_saved" >= 0
    AND "products_saved" >= 0
    AND "receivables_saved" >= 0
    AND "rate_limit_waits" >= 0
    AND "outage_retries" >= 0
);
