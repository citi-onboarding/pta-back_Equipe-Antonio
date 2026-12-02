import { z } from "zod";

import type { Database } from "../database/create-database.js";
import type { AgentRunStore } from "./agent-run-recorder.js";

const modelSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9._-]+$/);
const stepSchema = z.object({
  kind: z.enum(["reading", "tool", "conclusion"]),
  toolName: z
    .enum(["findCustomerByCnpj", "searchCustomers", "unknown_tool"])
    .nullable(),
  summary: z.string().min(1).max(200),
  allowed: z.boolean().nullable(),
});
const safeCount = z.number().int().min(0).refine(Number.isSafeInteger);
const errorKindSchema = z
  .enum([
    "spend_limit",
    "recording_error",
    "unsupported_cache_usage",
    "invalid_output",
    "unknown_tool",
    "invalid_usage",
    "unexpected",
    "truncated",
    "too_many_turns",
  ])
  .nullable();

function safeNumber(value: bigint | number): number {
  const converted = Number(value);
  if (!Number.isSafeInteger(converted) || converted < 0) {
    throw new Error("AI accounting exceeds the supported range.");
  }
  return converted;
}

function view(run: {
  id: string;
  documentId: string;
  purpose: string;
  startedAt: Date;
  endedAt: Date | null;
  status: "running" | "completed" | "failed" | "refused";
  model: string | null;
  inputTokens: bigint;
  outputTokens: bigint;
  cacheCreationInputTokens: bigint;
  cacheReadInputTokens: bigint;
  estimatedCostMicros: bigint | null;
  errorKind: string | null;
}) {
  return {
    id: run.id,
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
    estimatedCostMicros:
      run.estimatedCostMicros === null ||
      run.cacheCreationInputTokens > 0n ||
      run.cacheReadInputTokens > 0n
        ? null
        : safeNumber(run.estimatedCostMicros),
    errorKind: run.errorKind,
  };
}

export function createAgentRunRepository(database: Database) {
  const repository = {
    async open(input: Parameters<AgentRunStore["open"]>[0]) {
      const run = await database.agentRun.create({
        data: {
          documentId: z.uuid().parse(input.documentId),
          purpose: z.enum(["document_triage"]).parse(input.purpose),
          status: input.status,
          errorKind: errorKindSchema.parse(input.errorKind),
          endedAt: input.status === "refused" ? new Date() : null,
        },
      });
      return run.id;
    },
    async recordStep(
      id: string,
      input: Parameters<AgentRunStore["recordStep"]>[1],
    ) {
      const step = stepSchema.parse(input);
      await database.$transaction(async (transaction) => {
        await transaction.$queryRaw`SELECT id FROM agent_runs WHERE id = ${id}::uuid FOR UPDATE`;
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
      if (
        usage.estimatedCostMicros !== null &&
        !safeCount.safeParse(usage.estimatedCostMicros).success
      ) {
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
          ...(usage.estimatedCostMicros === null
            ? {}
            : {
                estimatedCostMicros: {
                  increment: BigInt(usage.estimatedCostMicros),
                },
              }),
        },
      });
    },
    async finish(id: string, result: Parameters<AgentRunStore["finish"]>[1]) {
      await database.agentRun.update({
        where: { id },
        data: {
          status: result.status,
          errorKind: errorKindSchema.parse(result.errorKind),
          endedAt: new Date(),
        },
      });
    },
    async spending() {
      const [aggregate, unpriced] = await Promise.all([
        database.agentRun.aggregate({ _sum: { estimatedCostMicros: true } }),
        database.agentRun.count({
          where: {
            OR: [
              { estimatedCostMicros: null },
              { cacheCreationInputTokens: { gt: 0n } },
              { cacheReadInputTokens: { gt: 0n } },
            ],
          },
        }),
      ]);
      return {
        estimatedSpentMicros: safeNumber(
          aggregate._sum.estimatedCostMicros ?? 0n,
        ),
        hasUnpricedUsage: unpriced > 0,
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
