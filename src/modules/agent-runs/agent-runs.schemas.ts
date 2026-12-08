import { aiRunPurposes } from "../../shared/ai/tool-guard.js";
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
    userId: z.uuid().openapi({ description: "The user who asked for it." }),
    documentId: z.uuid().nullable().openapi({
      description: "Null when the run was refused before a PDF was stored.",
    }),
    purpose: z.enum(aiRunPurposes),
    startedAt: z.iso.datetime(),
    endedAt: z.iso.datetime().nullable(),
    status: z.enum(["running", "completed", "failed", "refused"]),
    model: z.string().nullable(),
    inputTokens: nonNegative,
    outputTokens: nonNegative,
    cacheCreationInputTokens: nonNegative,
    cacheReadInputTokens: nonNegative,
    estimatedCostMicros: nonNegative,
    reservedMicros: nonNegative.openapi({
      description:
        "Amount held against the limit: the reservation while the run is open, and zero once finished, unless a received usage could not be counted.",
    }),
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
  reservedMicros: nonNegative.openapi({
    description:
      "Held amounts not yet covered by cost. Added to the estimated spending, it is the amount compared with the limit when a run starts.",
  }),
  spendLimitMicros: nonNegative,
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
