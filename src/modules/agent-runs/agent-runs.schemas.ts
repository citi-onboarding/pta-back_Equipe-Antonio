import { z } from "../../shared/http/openapi-zod.js";

const nonNegative = z.number().int().min(0);

export const agentRunsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const agentRunIdParamSchema = z.object({ id: z.uuid() });

export const agentRunSchema = z
  .object({
    id: z.uuid(),
    documentId: z.uuid(),
    purpose: z.enum(["document_triage"]),
    startedAt: z.iso.datetime(),
    endedAt: z.iso.datetime().nullable(),
    status: z.enum(["running", "completed", "failed", "refused"]),
    model: z.string().nullable(),
    inputTokens: nonNegative,
    outputTokens: nonNegative,
    cacheCreationInputTokens: nonNegative,
    cacheReadInputTokens: nonNegative,
    estimatedCostMicros: nonNegative.nullable(),
    errorKind: z.string().nullable(),
  })
  .openapi("AgentRun");

export const agentRunStepSchema = z
  .object({
    position: z.number().int().min(1),
    kind: z.enum(["reading", "tool", "conclusion"]),
    toolName: z.string().nullable(),
    summary: z.string().max(200),
    allowed: z.boolean().nullable(),
    createdAt: z.iso.datetime(),
  })
  .openapi("AgentRunStep");

const spendingSchema = z.object({
  estimatedSpentMicros: nonNegative,
  spendLimitMicros: nonNegative,
  hasUnpricedUsage: z.boolean(),
});

export const agentRunListResponseSchema = spendingSchema
  .extend({
    items: z.array(agentRunSchema),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1).max(100),
    total: nonNegative,
  })
  .openapi("AgentRunList");

export const agentRunDetailResponseSchema = spendingSchema
  .extend({
    run: agentRunSchema.extend({ steps: z.array(agentRunStepSchema) }),
  })
  .openapi("AgentRunDetail");
