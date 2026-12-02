CREATE TABLE "history_orders" (
    "order_number" TEXT NOT NULL,
    "ordered_on" DATE NOT NULL,
    "customer_code" TEXT NOT NULL,
    "seller_code" TEXT NOT NULL,
    "cancelled" BOOLEAN NOT NULL,
    "payload_digest" TEXT NOT NULL,
    CONSTRAINT "history_orders_pkey" PRIMARY KEY ("order_number")
);

CREATE TABLE "history_order_items" (
    "source_file" TEXT NOT NULL,
    "source_line" INTEGER NOT NULL,
    "order_number" TEXT NOT NULL,
    "product_code" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit" TEXT NOT NULL,
    "unit_price_cents" INTEGER NOT NULL,
    "total_cents" INTEGER NOT NULL,
    "identity_digest" TEXT NOT NULL,
    "payload_digest" TEXT NOT NULL,
    CONSTRAINT "history_order_items_pkey" PRIMARY KEY ("source_file", "source_line"),
    CONSTRAINT "history_order_items_identity_digest_key" UNIQUE ("identity_digest"),
    CONSTRAINT "history_order_items_order_number_fkey" FOREIGN KEY ("order_number") REFERENCES "history_orders"("order_number") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "history_order_items_quantity_check" CHECK ("quantity" > 0),
    CONSTRAINT "history_order_items_money_check" CHECK ("unit_price_cents" >= 0 AND "total_cents" = "quantity" * "unit_price_cents"),
    CONSTRAINT "history_order_items_line_check" CHECK ("source_line" > 0)
);

CREATE TABLE "history_receivables" (
    "number" INTEGER NOT NULL,
    "customer_code" TEXT NOT NULL,
    "order_number" TEXT NOT NULL,
    "installment" TEXT NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "issued_on" DATE NOT NULL,
    "due_on" DATE NOT NULL,
    "paid_on" DATE,
    "status" "ReceivableStatus" NOT NULL,
    "source_file" TEXT NOT NULL,
    "source_line" INTEGER NOT NULL,
    "payload_digest" TEXT NOT NULL,
    CONSTRAINT "history_receivables_pkey" PRIMARY KEY ("number"),
    CONSTRAINT "history_receivables_amount_check" CHECK ("amount_cents" >= 0),
    CONSTRAINT "history_receivables_cutoff_check" CHECK ("issued_on" < DATE '2026-10-01'),
    CONSTRAINT "history_receivables_date_check" CHECK ("due_on" >= "issued_on" AND ("paid_on" IS NULL OR "paid_on" >= "issued_on")),
    CONSTRAINT "history_receivables_line_check" CHECK ("source_line" > 0)
);

CREATE TABLE "history_load_issues" (
    "generation_digest" TEXT NOT NULL,
    "source_file" TEXT NOT NULL,
    "source_line" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    CONSTRAINT "history_load_issues_pkey" PRIMARY KEY ("generation_digest", "source_file", "source_line", "action", "reason"),
    CONSTRAINT "history_load_issues_generation_check" CHECK ("generation_digest" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "history_load_issues_action_check" CHECK ("action" IN ('loaded', 'corrected', 'discarded', 'pending')),
    CONSTRAINT "history_load_issues_line_check" CHECK ("source_line" > 0)
);

CREATE TABLE "history_load_counts" (
    "run_id" INTEGER NOT NULL,
    "generation_digest" TEXT NOT NULL,
    "source_file" TEXT NOT NULL,
    "read" INTEGER NOT NULL,
    "loaded" INTEGER NOT NULL,
    "discarded" INTEGER NOT NULL,
    "pending" INTEGER NOT NULL,
    "corrected" INTEGER NOT NULL,
    CONSTRAINT "history_load_counts_pkey" PRIMARY KEY ("run_id", "source_file"),
    CONSTRAINT "history_load_counts_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "sync_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "history_load_counts_generation_check" CHECK ("generation_digest" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "history_load_counts_balance_check" CHECK ("read" = "loaded" + "discarded" + "pending"),
    CONSTRAINT "history_load_counts_nonnegative_check" CHECK ("read" >= 0 AND "loaded" >= 0 AND "discarded" >= 0 AND "pending" >= 0 AND "corrected" >= 0 AND "corrected" <= "loaded")
);
