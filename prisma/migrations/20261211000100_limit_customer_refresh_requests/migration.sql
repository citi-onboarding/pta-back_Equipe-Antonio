CREATE TABLE "customer_refresh_user_limits" (
    "user_id" UUID NOT NULL,
    "started_at" TIMESTAMPTZ(3)[] NOT NULL,

    CONSTRAINT "customer_refresh_user_limits_pkey" PRIMARY KEY ("user_id"),
    CONSTRAINT "customer_refresh_user_limits_user_id_fkey"
        FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
