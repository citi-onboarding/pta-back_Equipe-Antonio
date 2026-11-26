CREATE TABLE "login_attempts" (
    "key" TEXT NOT NULL,
    "failures" INTEGER NOT NULL,
    "window_started_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "login_attempts_pkey" PRIMARY KEY ("key"),
    CONSTRAINT "login_attempts_failures_check" CHECK ("failures" >= 0)
);

CREATE INDEX "login_attempts_window_started_at_idx" ON "login_attempts"("window_started_at");
