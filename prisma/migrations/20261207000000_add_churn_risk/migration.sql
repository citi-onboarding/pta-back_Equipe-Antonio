-- No foreign keys or secondary indexes on purpose: the tables are small and the
-- migration only creates them.

-- CreateTable
CREATE TABLE "churn_scores" (
    "customer_code" TEXT NOT NULL,
    "band" TEXT NOT NULL CHECK ("band" IN ('high', 'medium', 'low')),
    "main_reason" TEXT NOT NULL,
    "scored_on" DATE NOT NULL,
    "source" TEXT NOT NULL CHECK ("source" IN ('model', 'days_rule')),
    "loaded_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "churn_scores_pkey" PRIMARY KEY ("customer_code")
);

-- CreateTable
CREATE TABLE "churn_contacts" (
    "id" SERIAL NOT NULL,
    "customer_code" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "contacted_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "churn_contacts_pkey" PRIMARY KEY ("id")
);
