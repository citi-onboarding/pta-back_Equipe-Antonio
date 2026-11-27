import { createHash, timingSafeEqual } from "node:crypto";

import { Router } from "express";
import type { RequestHandler } from "express";

import { HttpProblem } from "../../shared/http/problem.js";
import {
  SYNC_SECRET_HEADER,
  syncRunResponseSchema,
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
  runRound: () => Promise<RoundResult>;
  readStatus: () => Promise<SyncStatusView | null>;
  schedulerSecret: string | undefined;
  /** Session guard for the status route, composed from S1-01 by the app. */
  requireSession: RequestHandler;
  /** Administrator guard for the run route; without it only the secret works. */
  requireAdmin?: RequestHandler | undefined;
}

function unauthorized(): HttpProblem {
  return new HttpProblem(
    401,
    "Unauthorized",
    "Valid scheduler or administrator credentials are required.",
  );
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function matchesSecret(provided: string | undefined, expected?: string) {
  if (expected === undefined || provided === undefined) return false;
  return timingSafeEqual(digest(provided), digest(expected));
}

const statusCodeByResult: Record<RoundResult["status"], number> = {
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
      matchesSecret(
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
    return dependencies.requireAdmin(request, response, next);
  };

  router.post("/run", authorizeRun, async (_request, response) => {
    const result = await dependencies.runRound();
    response.status(statusCodeByResult[result.status]).json(
      syncRunResponseSchema.parse({
        status: result.status,
        ...(result.status === "failed" ? { kind: result.kind } : {}),
        ...(result.status === "cooling_down"
          ? { until: result.until.toISOString() }
          : {}),
      }),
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
      response.json(
        syncStatusResponseSchema.parse({
          lastSucceededAt: status?.lastSucceededAt?.toISOString() ?? null,
          lastAttemptAt: status?.lastAttemptAt.toISOString() ?? null,
          lastOutcome: status?.lastOutcome ?? null,
          lastFailureKind: status?.lastFailureKind ?? null,
          cooldownUntil: status?.cooldownUntil?.toISOString() ?? null,
        }),
      );
    },
  );
  return router;
}
