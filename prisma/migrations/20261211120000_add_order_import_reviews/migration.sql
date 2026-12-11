-- The seller's decision on each imported line. Both columns stay null until a
-- review; an included line always names a product, an excluded one never does.
ALTER TABLE "order_import_lines"
    ADD COLUMN "decision" VARCHAR(8),
    ADD COLUMN "decided_product_code" TEXT;

ALTER TABLE "order_import_lines"
    ADD CONSTRAINT "order_import_lines_decision_known" CHECK (
        ("decision" IS NULL AND "decided_product_code" IS NULL)
        OR ("decision" IS NOT NULL AND "decision" = 'included'
            AND "decided_product_code" IS NOT NULL)
        OR ("decision" IS NOT NULL AND "decision" = 'excluded'
            AND "decided_product_code" IS NULL)
    );

-- One current review per order; reviewing again replaces it.
CREATE TABLE "order_import_reviews" (
    "order_id" UUID NOT NULL,
    "reviewed_by_user_id" UUID NOT NULL,
    "reviewed_at" TIMESTAMPTZ(3) NOT NULL,
    "items_digest" VARCHAR(64) NOT NULL,
    CONSTRAINT "order_import_reviews_pkey" PRIMARY KEY ("order_id"),
    CONSTRAINT "order_import_reviews_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "order_import_reviews_reviewed_by_user_id_fkey" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
