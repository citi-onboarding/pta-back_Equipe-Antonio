CREATE TABLE "contract_proposals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "triage_document_id" UUID NOT NULL UNIQUE,
    "customer_code" TEXT NOT NULL REFERENCES "customers"("erp_code") ON DELETE RESTRICT ON UPDATE CASCADE,
    "number" TEXT,
    "signed_on" DATE,
    "starts_on" DATE,
    "ends_on" DATE,
    "ends_on_calculated" BOOLEAN NOT NULL DEFAULT FALSE,
    "notice_days" INTEGER,
    "auto_renewal" BOOLEAN,
    "payment_terms_days" INTEGER,
    "minimum_monthly_cents" INTEGER,
    "has_amendment" BOOLEAN,
    "evidence" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'confirmed', 'discarded')),
    "created_by_user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "decided_by_user_id" UUID REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "contract_proposals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "contract_proposals_decision_check" CHECK (
      ("status" = 'pending' AND "decided_by_user_id" IS NULL AND "decided_at" IS NULL)
      OR ("status" <> 'pending' AND "decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL)
    ),
    CONSTRAINT "contract_proposals_nonnegative_check" CHECK (
      ("notice_days" IS NULL OR "notice_days" >= 0)
      AND ("payment_terms_days" IS NULL OR "payment_terms_days" >= 0)
      AND ("minimum_monthly_cents" IS NULL OR "minimum_monthly_cents" >= 0)
    )
);
