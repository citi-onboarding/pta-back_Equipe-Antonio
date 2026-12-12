import { Router } from "express";
import type { RequestHandler } from "express";

import { HttpProblem } from "../../shared/http/problem.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import { matchesSchedulerSecret } from "../../shared/http/scheduler-secret.js";
import type { RunPaging, StoredSyncRun } from "./erp-sync.repository.js";
import {
  SYNC_SECRET_HEADER,
  syncRunListResponseSchema,
  syncRunResponseSchema,
  syncRunsQuerySchema,
  syncStatusResponseSchema,
} from "./erp-sync.schemas.js";
import type { RoundResult } from "./erp-sync.service.js";

export interface SyncStatusView {
  lastSucceededAt: Date | null;
  lastAttemptAt: Date;
  lastOutcome: "completed" | "interrupted" | "failed";
  lastFailureKind: string | null;
  cooldownUntil: Date | null;
}

export interface ErpSyncHttpDependencies {
  runRound: (startedBySession?: boolean) => Promise<RoundResult>;
  readStatus: () => Promise<SyncStatusView | null>;
  schedulerSecret: string | undefined;
  /** Session guard for the status route, composed from S1-01 by the app. */
  requireSession: RequestHandler;
  /** Administrator guard for the run route; without it only the secret works. */
  requireAdmin?: RequestHandler | undefined;
  /** Reads one page of run records, newest first. */
  readRuns: (
    paging: RunPaging,
  ) => Promise<{ items: StoredSyncRun[]; total: number }>;
  /** Role guard for the run history, mounted after the session middleware. */
  requireAdminRole: RequestHandler;
}

function runView(run: StoredSyncRun) {
  return {
    id: run.id,
    kind: run.kind,
    startedAt: run.startedAt.toISOString(),
    endedAt: run.endedAt?.toISOString() ?? null,
    result: run.result,
    failureKind: run.failureKind,
    failureHttpStatus: run.failureHttpStatus,
    recordsSaved: {
      customers: run.customersSaved,
      products: run.productsSaved,
      receivables: run.receivablesSaved,
      total: run.customersSaved + run.productsSaved + run.receivablesSaved,
    },
    rateLimitWaits: run.rateLimitWaits,
    outageRetries: run.outageRetries,
  };
}

function unauthorized(): HttpProblem {
  return new HttpProblem(
    401,
    "Unauthorized",
    "Valid scheduler or administrator credentials are required.",
  );
}

const statusCodeByResult: Record<
  Exclude<RoundResult["status"], "session_rate_limited">,
  number
> = {
  completed: 200,
  interrupted: 200,
  cooling_down: 200,
  already_running: 409,
  failed: 502,
};

export function createErpSyncRunRouter(
  dependencies: ErpSyncHttpDependencies,
): Router {
  const router = Router();
  const authorizeRun: RequestHandler = (request, response, next) => {
    if (
      matchesSchedulerSecret(
        request.get(SYNC_SECRET_HEADER),
        dependencies.schedulerSecret,
      )
    ) {
      next();
      return;
    }
    if (!dependencies.requireAdmin) throw unauthorized();
    // Returned so Express 5 forwards a rejected asynchronous guard to the
    // problem handler instead of leaving the rejection unhandled.
    response.locals.erpSyncSessionTrigger = true;
    return dependencies.requireAdmin(request, response, next);
  };

  router.post("/run", authorizeRun, async (_request, response) => {
    const result =
      response.locals.erpSyncSessionTrigger === true
        ? await dependencies.runRound(true)
        : await dependencies.runRound();
    if (result.status === "session_rate_limited") {
      throw new HttpProblem(
        429,
        "Too Many Requests",
        "An administrator started a synchronization round less than five minutes ago.",
        undefined,
        {},
        { "Retry-After": String(result.retryAfter) },
      );
    }
    sendValidated(
      response.status(statusCodeByResult[result.status]),
      syncRunResponseSchema,
      {
        status: result.status,
        ...(result.status === "failed" ? { kind: result.kind } : {}),
        ...(result.status === "cooling_down"
          ? { until: result.until.toISOString() }
          : {}),
      },
    );
  });
  return router;
}

export function createErpSyncStatusRouter(
  dependencies: ErpSyncHttpDependencies,
): Router {
  const router = Router();
  router.get(
    "/status",
    dependencies.requireSession,
    async (_request, response) => {
      const status = await dependencies.readStatus();
      sendValidated(response, syncStatusResponseSchema, {
        lastSucceededAt: status?.lastSucceededAt?.toISOString() ?? null,
        lastAttemptAt: status?.lastAttemptAt.toISOString() ?? null,
        lastOutcome: status?.lastOutcome ?? null,
        lastFailureKind: status?.lastFailureKind ?? null,
        cooldownUntil: status?.cooldownUntil?.toISOString() ?? null,
      });
    },
  );
  router.get(
    "/runs",
    dependencies.requireAdminRole,
    async (request, response) => {
      const paging = syncRunsQuerySchema.parse(request.query);
      const { items, total } = await dependencies.readRuns(paging);
      sendValidated(response, syncRunListResponseSchema, {
        items: items.map(runView),
        ...paging,
        total,
      });
    },
  );
  return router;
}
