-- DropIndex
DROP INDEX "customer_seller_changes_customer_code_erp_changed_at_key";

-- CreateIndex
CREATE INDEX "customer_seller_changes_customer_code_idx" ON "customer_seller_changes"("customer_code");
