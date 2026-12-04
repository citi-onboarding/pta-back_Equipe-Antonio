import { Router } from "express";
import type { output } from "zod";

import { requireRole } from "../../shared/http/require-role.js";
import { HttpProblem } from "../../shared/http/problem.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import {
  agentRunDetailResponseSchema,
  agentRunIdParamSchema,
  agentRunListResponseSchema,
  agentRunsQuerySchema,
} from "./agent-runs.schemas.js";

interface RunView {
  id: string;
  userId: string;
  documentId: string | null;
  purpose: string;
  startedAt: Date;
  endedAt: Date | null;
  status: "running" | "completed" | "failed" | "refused";
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  estimatedCostMicros: number;
  reservedMicros: number;
  errorKind: string | null;
}

interface StepView {
  position: number;
  kind: string;
  toolName: string | null;
  summary: string;
  allowed: boolean | null;
  createdAt: Date;
}

interface AgentRunsReader {
  list(paging: {
    page: number;
    pageSize: number;
  }): Promise<{ items: RunView[]; total: number }>;
  find(id: string): Promise<(RunView & { steps: StepView[] }) | null>;
  spending(): Promise<{
    estimatedSpentMicros: number;
    reservedMicros: number;
  }>;
}

function runView(run: RunView) {
  return {
    ...run,
    startedAt: run.startedAt.toISOString(),
    endedAt: run.endedAt?.toISOString() ?? null,
  };
}

export function createAgentRunsRouter(
  reader: AgentRunsReader,
  spendLimitMicros: number,
): Router {
  const router = Router();
  router.get("/", requireRole("ADMIN"), async (request, response) => {
    const paging = agentRunsQuerySchema.parse(request.query);
    const [result, spending] = await Promise.all([
      reader.list(paging),
      reader.spending(),
    ]);
    sendValidated(response, agentRunListResponseSchema, {
      items: result.items.map(runView),
      ...paging,
      total: result.total,
      ...spending,
      spendLimitMicros,
    } as output<typeof agentRunListResponseSchema>);
  });
  router.get("/:id", requireRole("ADMIN"), async (request, response) => {
    const { id } = agentRunIdParamSchema.parse(request.params);
    const [run, spending] = await Promise.all([
      reader.find(id),
      reader.spending(),
    ]);
    if (!run) throw new HttpProblem(404, "Not Found", "AI run was not found.");
    sendValidated(response, agentRunDetailResponseSchema, {
      run: {
        ...runView(run),
        steps: run.steps.map((step) => ({
          ...step,
          createdAt: step.createdAt.toISOString(),
        })),
      },
      ...spending,
      spendLimitMicros,
    } as output<typeof agentRunDetailResponseSchema>);
  });
  return router;
}
