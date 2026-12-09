-- S3-19: monitoring metrics. Additive only: two new tables and one nullable
-- column. Only counts and positions are stored, never order or field values.

-- ERP orders counted per Recife month by the synchronization (D-A). No
-- backfill: a month is complete only by the counting state, computed on read.
CREATE TABLE "erp_order_month_counts" (
    "month" DATE NOT NULL,
    "orders" INTEGER NOT NULL DEFAULT 0,
    "with_portal_reference" INTEGER NOT NULL DEFAULT 0,
    "reason" VARCHAR(40),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "erp_order_month_counts_pkey" PRIMARY KEY ("month"),
    CONSTRAINT "erp_order_month_counts_first_day" CHECK (EXTRACT(DAY FROM "month") = 1),
    CONSTRAINT "erp_order_month_counts_non_negative" CHECK ("orders" >= 0 AND "with_portal_reference" BETWEEN 0 AND "orders"),
    CONSTRAINT "erp_order_month_counts_reason_known" CHECK ("reason" IN ('erp_order_listing_unordered', 'erp_order_date_missing'))
);

-- The single position of the forward reading of the ERP order listing.
CREATE TABLE "erp_order_count_state" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "counting_started_at" TIMESTAMPTZ(3) NOT NULL,
    "counted_through" TIMESTAMPTZ(3) NOT NULL,
    "last_numero" INTEGER NOT NULL,
    "last_page" INTEGER NOT NULL,
    CONSTRAINT "erp_order_count_state_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "erp_order_count_state_single_row" CHECK ("id" = 1),
    CONSTRAINT "erp_order_count_state_page_positive" CHECK ("last_page" >= 1)
);

-- How many of the 9 confirmable fields the person changed at confirmation
-- (D-D). NULL for proposals confirmed before this column existed.
ALTER TABLE "contract_proposals" ADD COLUMN "corrected_fields" INTEGER;
ALTER TABLE "contract_proposals" ADD CONSTRAINT "contract_proposals_corrected_fields_range" CHECK ("corrected_fields" BETWEEN 0 AND 9);
