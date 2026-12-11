-- S3-38-A3: the instant before which a failed delivery may not be retried or
-- returned, from the ERP's Retry-After on a 429 order POST. Additive and
-- nullable: existing rows keep only the 30-second wait.
ALTER TABLE "orders" ADD COLUMN "erp_retry_not_before" TIMESTAMPTZ(3);
