-- CreateTable
CREATE TABLE "erp_sync_lease" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "owner" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "erp_sync_lease_pkey" PRIMARY KEY ("id")
);

-- Keep a single lease row.
ALTER TABLE "erp_sync_lease" ADD CONSTRAINT "erp_sync_lease_single_row" CHECK ("id" = 1);
