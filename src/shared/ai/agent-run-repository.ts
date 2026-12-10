import { z } from "zod";

import type { Database } from "../database/create-database.js";
import type { Prisma } from "../database/generated/client.js";
import type { AgentRunStore } from "./agent-run-recorder.js";
import { AI_RUN_INACTIVITY_MS } from "./ai-run-events.js";
import { claudeAnalysisErrorKinds } from "./ai-errors.js";
import { hasRoomForRun } from "./spend-guard.js";
import { aiRunPurposes } from "./tool-guard.js";

const modelSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9._-]+$/);
const stepSchema = z.object({
  kind: z.enum(["reading", "tool", "conclusion"]),
  toolName: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .nullable(),
  summary: z.string().min(1).max(200),
  allowed: z.boolean().nullable(),
});
const safeCount = z.number().int().min(0).refine(Number.isSafeInteger);
// The closed list of what a run can record. A new category is added here.
const errorKindSchema = z
  .enum([
    "spend_limit",
    "recording_error",
    "abandoned",
    "invalid_usage",
    "run_budget_exceeded",
    ...claudeAnalysisErrorKinds,
  ])
  .nullable();
const purposeSchema = z.enum(aiRunPurposes);
const positiveMicros = z.number().int().positive().refine(Number.isSafeInteger);

interface NewRun {
  documentId: string | null;
  userId: string;
  purpose: string;
  status: "running" | "refused";
  errorKind: string | null;
  reservedMicros?: number;
}

function newRunData(input: NewRun) {
  return {
    userId: z.uuid().parse(input.userId),
    documentId: z.uuid().nullable().parse(input.documentId),
    purpose: purposeSchema.parse(input.purpose),
    status: input.status,
    errorKind: errorKindSchema.parse(input.errorKind),
    reservedMicros: BigInt(safeCount.parse(input.reservedMicros ?? 0)),
    endedAt: input.status === "refused" ? new Date() : null,
  };
}

function safeNumber(value: bigint | number): number {
  const converted = Number(value);
  if (!Number.isSafeInteger(converted) || converted < 0) {
    throw new Error("AI accounting exceeds the supported range.");
  }
  return converted;
}

function view(run: {
  id: string;
  userId: string;
  documentId: string | null;
  purpose: string;
  startedAt: Date;
  endedAt: Date | null;
  status: "running" | "completed" | "failed" | "refused";
  model: string | null;
  inputTokens: bigint;
  outputTokens: bigint;
  cacheCreationInputTokens: bigint;
  cacheReadInputTokens: bigint;
  estimatedCostMicros: bigint;
  reservedMicros: bigint;
  errorKind: string | null;
}) {
  return {
    id: run.id,
    userId: run.userId,
    documentId: run.documentId,
    purpose: run.purpose,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    status: run.status,
    model: run.model,
    inputTokens: safeNumber(run.inputTokens),
    outputTokens: safeNumber(run.outputTokens),
    cacheCreationInputTokens: safeNumber(run.cacheCreationInputTokens),
    cacheReadInputTokens: safeNumber(run.cacheReadInputTokens),
    estimatedCostMicros: safeNumber(run.estimatedCostMicros),
    reservedMicros: safeNumber(run.reservedMicros),
    errorKind: run.errorKind,
  };
}

// What admission counts: each run's cost, or its reservation while that is larger.
async function committedMicros(
  client: Pick<Database, "$queryRaw">,
): Promise<number> {
  const [row] = await client.$queryRaw<{ committed: bigint }[]>`
    SELECT COALESCE(SUM(GREATEST(estimated_cost_micros, reserved_micros)), 0)::bigint AS committed
    FROM agent_runs`;
  if (!row) throw new Error("AI spending could not be read.");
  return safeNumber(row.committed);
}

async function readRecoveryTime(
  transaction: Prisma.TransactionClient,
): Promise<Date> {
  const [clock] = await transaction.$queryRaw<
    { now: Date }[]
  >`SELECT clock_timestamp() AS now`;
  if (!clock) throw new Error("AI recovery time could not be read.");
  return clock.now;
}

type RecoverDocuments = (
  transaction: Prisma.TransactionClient,
  documentIds: string[],
) => Promise<void>;

export function createAgentRunRepository(
  database: Database,
  recoverDocuments?: RecoverDocuments,
  recoveryTime = readRecoveryTime,
) {
  function withBudgetLock<T>(
    operation: (transaction: Prisma.TransactionClient) => Promise<T>,
  ) {
    return database.$transaction(async (transaction) => {
      // Serialize admission and recovery. The model never runs under this lock.
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(1158080902)`;
      const now = await recoveryTime(transaction);
      const cutoff = new Date(now.getTime() - AI_RUN_INACTIVITY_MS);
      // Progress writers lock the same run row. Read the steps again in the
      // following statement so a writer that committed during this one is seen.
      const candidates = await transaction.$queryRaw<{ id: string }[]>`
        SELECT run.id
        FROM agent_runs AS run
        WHERE run.status = 'running' AND run.started_at < ${cutoff}
          AND NOT EXISTS (
            SELECT 1 FROM agent_run_steps AS step
            WHERE step.run_id = run.id AND step.created_at >= ${cutoff}
          )
        ORDER BY run.id
        FOR UPDATE OF run
      `;
      if (candidates.length > 0) {
        const abandoned = await transaction.agentRun.updateManyAndReturn({
          where: {
            id: { in: candidates.map(({ id }) => id) },
            status: "running",
            steps: { none: { createdAt: { gte: cutoff } } },
          },
          data: {
            status: "failed",
            errorKind: "abandoned",
            endedAt: now,
            reservedMicros: 0,
          },
          select: { documentId: true },
        });
        const ids = [
          ...new Set(
            abandoned.flatMap(({ documentId }) =>
              documentId === null ? [] : [documentId],
            ),
          ),
        ];
        if (ids.length > 0) await recoverDocuments?.(transaction, ids);
      }
      return operation(transaction);
    });
  }

  const repository = {
    async open(input: NewRun) {
      const run = await database.agentRun.create({ data: newRunData(input) });
      return run.id;
    },
    async checkBudget(input: Parameters<AgentRunStore["checkBudget"]>[0]) {
      const reserveMicros = positiveMicros.parse(input.reserveMicros);
      return withBudgetLock(async (transaction) => {
        const fits = hasRoomForRun(
          await committedMicros(transaction),
          reserveMicros,
          input.limitMicros,
        );
        if (fits) return "fits" as const;
        await transaction.agentRun.create({
          data: newRunData({
            documentId: null,
            userId: input.userId,
            purpose: input.purpose,
            status: "refused",
            errorKind: "spend_limit",
          }),
        });
        return "refused" as const;
      });
    },
    async openWithinBudget(
      input: Parameters<AgentRunStore["openWithinBudget"]>[0],
    ) {
      const reserveMicros = positiveMicros.parse(input.reserveMicros);
      return withBudgetLock(async (transaction) => {
        const fits = hasRoomForRun(
          await committedMicros(transaction),
          reserveMicros,
          input.limitMicros,
        );
        const run = await transaction.agentRun.create({
          data: newRunData({
            documentId: input.documentId,
            userId: input.userId,
            purpose: input.purpose,
            status: fits ? "running" : "refused",
            errorKind: fits ? null : "spend_limit",
            reservedMicros: fits ? reserveMicros : 0,
          }),
        });
        return fits
          ? { status: "running" as const, id: run.id }
          : { status: "refused" as const };
      });
    },
    async recordStep(
      id: string,
      input: Parameters<AgentRunStore["recordStep"]>[1],
    ) {
      const step = stepSchema.parse(input);
      await database.$transaction(async (transaction) => {
        const [running] = await transaction.$queryRaw<{ id: string }[]>`
          SELECT id FROM agent_runs WHERE id = ${id}::uuid AND status = 'running' FOR UPDATE
        `;
        if (!running) throw new Error("The AI run is no longer running.");
        const latest = await transaction.agentRunStep.findFirst({
          where: { runId: id },
          orderBy: { position: "desc" },
          select: { position: true },
        });
        await transaction.agentRunStep.create({
          data: { runId: id, position: (latest?.position ?? 0) + 1, ...step },
        });
      });
    },
    async recordUsage(
      id: string,
      usage: Parameters<AgentRunStore["recordUsage"]>[1],
    ) {
      const counts = [
        usage.inputTokens,
        usage.outputTokens,
        usage.cacheCreationInputTokens,
        usage.cacheReadInputTokens,
      ];
      if (counts.some((count) => !safeCount.safeParse(count).success)) {
        throw new Error("AI usage is invalid.");
      }
      if (!safeCount.safeParse(usage.estimatedCostMicros).success) {
        throw new Error("AI cost is invalid.");
      }
      await database.agentRun.update({
        where: { id },
        data: {
          model: modelSchema.parse(usage.model),
          inputTokens: { increment: BigInt(usage.inputTokens) },
          outputTokens: { increment: BigInt(usage.outputTokens) },
          cacheCreationInputTokens: {
            increment: BigInt(usage.cacheCreationInputTokens),
          },
          cacheReadInputTokens: {
            increment: BigInt(usage.cacheReadInputTokens),
          },
          estimatedCostMicros: {
            increment: BigInt(usage.estimatedCostMicros),
          },
        },
      });
    },
    async finish(id: string, result: Parameters<AgentRunStore["finish"]>[1]) {
      const heldMicros = BigInt(safeCount.parse(result.heldMicros ?? 0));
      const updated = await database.agentRun.updateMany({
        where: { id, status: "running" },
        data: {
          status: result.status,
          errorKind: errorKindSchema.parse(result.errorKind),
          reservedMicros: heldMicros,
          endedAt: new Date(),
        },
      });
      if (updated.count === 1) return;
      if (heldMicros > 0n) {
        // Recovery cannot know about a response that arrives later. Protect a
        // paid response that could not be counted, retaining the abandonment.
        await database.agentRun.updateMany({
          where: {
            id,
            status: "failed",
            errorKind: "abandoned",
            reservedMicros: { lt: heldMicros },
          },
          data: { reservedMicros: heldMicros },
        });
      }
      throw new Error("The AI run is no longer running.");
    },
    // For the administrator: spent plus reserved is the amount admission uses.
    async spending() {
      const [row] = await database.$queryRaw<
        { spent: bigint; reserved: bigint }[]
      >`
        SELECT COALESCE(SUM(estimated_cost_micros), 0)::bigint AS spent,
               COALESCE(SUM(GREATEST(reserved_micros - estimated_cost_micros, 0)), 0)::bigint AS reserved
        FROM agent_runs`;
      if (!row) throw new Error("AI spending could not be read.");
      return {
        estimatedSpentMicros: safeNumber(row.spent),
        reservedMicros: safeNumber(row.reserved),
      };
    },
    async list(paging: { page: number; pageSize: number }) {
      const [items, total] = await Promise.all([
        database.agentRun.findMany({
          orderBy: [{ startedAt: "desc" }, { id: "desc" }],
          skip: (paging.page - 1) * paging.pageSize,
          take: paging.pageSize,
        }),
        database.agentRun.count(),
      ]);
      return { items: items.map(view), total };
    },
    async find(id: string) {
      const run = await database.agentRun.findUnique({
        where: { id },
        include: { steps: { orderBy: { position: "asc" } } },
      });
      if (!run) return null;
      return {
        ...view(run),
        steps: run.steps.map((step) => ({
          position: step.position,
          kind: step.kind,
          toolName: step.toolName,
          summary: step.summary,
          allowed: step.allowed,
          createdAt: step.createdAt,
        })),
      };
    },
  };
  return repository;
}
