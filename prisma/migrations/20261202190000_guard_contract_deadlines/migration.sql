-- Keep calculated notice deadlines within the API's four-digit civil-date range.
-- Comparing day counts avoids overflowing PostgreSQL date arithmetic on large inputs.
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_notice_deadline_range_check"
CHECK (
  "ends_on" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
  AND "notice_days" <= "ends_on" - DATE '0001-01-01'
);
