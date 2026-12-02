CREATE TYPE "AgentRunStatus" AS ENUM ('running', 'completed', 'failed', 'refused');

CREATE TABLE "agent_runs" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    -- No foreign key on purpose: the record must outlive the stored PDF.
    "document_id" UUID,
    "purpose" VARCHAR(40) NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(3),
    "status" "AgentRunStatus" NOT NULL,
    "model" VARCHAR(100),
    "input_tokens" BIGINT NOT NULL DEFAULT 0,
    "output_tokens" BIGINT NOT NULL DEFAULT 0,
    "cache_creation_input_tokens" BIGINT NOT NULL DEFAULT 0,
    "cache_read_input_tokens" BIGINT NOT NULL DEFAULT 0,
    "estimated_cost_micros" BIGINT NOT NULL DEFAULT 0,
    "reserved_micros" BIGINT NOT NULL DEFAULT 0,
    "error_kind" VARCHAR(40),
    CONSTRAINT "agent_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "agent_runs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "agent_runs_usage_non_negative" CHECK (
        "input_tokens" >= 0 AND "output_tokens" >= 0
        AND "cache_creation_input_tokens" >= 0 AND "cache_read_input_tokens" >= 0
        AND "estimated_cost_micros" >= 0
    ),
    CONSTRAINT "agent_runs_reserved_non_negative" CHECK ("reserved_micros" >= 0)
);

CREATE TABLE "agent_run_steps" (
    "run_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "tool_name" VARCHAR(64),
    "summary" VARCHAR(200) NOT NULL,
    "allowed" BOOLEAN,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_run_steps_pkey" PRIMARY KEY ("run_id","position"),
    CONSTRAINT "agent_run_steps_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "agent_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "agent_runs_started_at_id_idx" ON "agent_runs"("started_at" DESC, "id" DESC);
