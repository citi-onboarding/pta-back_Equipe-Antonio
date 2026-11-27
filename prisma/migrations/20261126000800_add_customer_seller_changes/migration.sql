-- CreateTable
CREATE TABLE "customer_seller_changes" (
    "id" SERIAL NOT NULL,
    "customer_code" TEXT NOT NULL,
    "previous_seller_code" TEXT NOT NULL,
    "new_seller_code" TEXT NOT NULL,
    "erp_changed_at" TIMESTAMPTZ(3) NOT NULL,
    "detected_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customer_seller_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "customer_seller_changes_customer_code_erp_changed_at_key" ON "customer_seller_changes"("customer_code", "erp_changed_at");

