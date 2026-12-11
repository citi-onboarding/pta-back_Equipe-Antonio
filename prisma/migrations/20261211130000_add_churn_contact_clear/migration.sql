-- Unmarking a churn contact clears the marks instead of deleting them, so the
-- history of who marked and when stays. Additive and nullable: existing marks
-- stay shown.
ALTER TABLE "churn_contacts" ADD COLUMN "cleared_at" TIMESTAMPTZ(3),
ADD COLUMN "cleared_by" UUID;
