-- CreateTable
CREATE TABLE "contracts" (
    "id" SERIAL NOT NULL,
    "number" TEXT NOT NULL,
    "customer_code" TEXT NOT NULL,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE NOT NULL,
    "notice_days" INTEGER NOT NULL,
    "auto_renewal" BOOLEAN NOT NULL,
    "payment_terms_days" INTEGER NOT NULL,
    "minimum_monthly_cents" INTEGER NOT NULL,
    "has_amendment" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contracts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "contracts_number_key" ON "contracts"("number");

-- CreateIndex
CREATE INDEX "contracts_customer_code_idx" ON "contracts"("customer_code");

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_customer_code_fkey" FOREIGN KEY ("customer_code") REFERENCES "customers"("erp_code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Checks Prisma does not model. `ends_on` is the last day of validity.
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_ends_on_after_starts_on_check" CHECK ("ends_on" >= "starts_on");

ALTER TABLE "contracts" ADD CONSTRAINT "contracts_notice_days_check" CHECK ("notice_days" >= 0);

ALTER TABLE "contracts" ADD CONSTRAINT "contracts_amounts_check" CHECK ("payment_terms_days" >= 0 AND "minimum_monthly_cents" >= 0);
