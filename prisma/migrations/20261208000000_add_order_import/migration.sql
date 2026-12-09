-- One row per document: the primary key is what prevents two drafts for it.
CREATE TABLE "order_imports" (
    -- No foreign key on purpose: the record must outlive the stored PDF.
    "triage_document_id" UUID NOT NULL,
    "order_id" UUID,
    "claim_token" UUID NOT NULL,
    "claimed_at" TIMESTAMPTZ(3) NOT NULL,
    "completed_at" TIMESTAMPTZ(3),
    CONSTRAINT "order_imports_pkey" PRIMARY KEY ("triage_document_id"),
    CONSTRAINT "order_imports_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "order_imports_order_id_key" ON "order_imports"("order_id");

CREATE TABLE "order_import_lines" (
    "order_id" UUID NOT NULL,
    "triage_document_id" UUID NOT NULL,
    "line_number" INTEGER NOT NULL,
    "printed_text" VARCHAR(500),
    "product_code" TEXT,
    "quantity" INTEGER,
    "unit" VARCHAR(20),
    "printed_unit_price_cents" INTEGER,
    "status" VARCHAR(20) NOT NULL,
    CONSTRAINT "order_import_lines_pkey" PRIMARY KEY ("order_id","line_number"),
    CONSTRAINT "order_import_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "order_import_lines_line_number_positive" CHECK ("line_number" >= 1),
    CONSTRAINT "order_import_lines_quantity_positive" CHECK ("quantity" > 0),
    CONSTRAINT "order_import_lines_price_non_negative" CHECK ("printed_unit_price_cents" >= 0),
    CONSTRAINT "order_import_lines_status_known" CHECK ("status" IN ('matched', 'needs_review', 'not_found'))
);

CREATE INDEX "order_import_lines_triage_document_id_idx" ON "order_import_lines"("triage_document_id");
