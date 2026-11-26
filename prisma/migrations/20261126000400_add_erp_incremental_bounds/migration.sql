ALTER TABLE "sync_state"
ADD COLUMN "completed_since" TIMESTAMPTZ(3),
ADD COLUMN "active_started_at" TIMESTAMPTZ(3);
