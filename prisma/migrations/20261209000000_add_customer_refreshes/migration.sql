-- One row per customer: the last manual refresh attempt, which drives the usage
-- limit, and the last successful one. No foreign key on purpose.

-- CreateTable
CREATE TABLE "customer_refreshes" (
    "customer_code" TEXT NOT NULL,
    "attempted_at" TIMESTAMPTZ(3) NOT NULL,
    "refreshed_at" TIMESTAMPTZ(3),

    CONSTRAINT "customer_refreshes_pkey" PRIMARY KEY ("customer_code")
);
