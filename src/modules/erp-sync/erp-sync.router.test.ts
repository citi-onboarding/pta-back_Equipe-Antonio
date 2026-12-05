import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import {
  captureLog,
  expectOneSafeResponseFault,
  type CapturedLog,
} from "../../../tests/support/captured-log.js";
import { problemHandler } from "../../shared/http/problem.js";
import { SYNC_SECRET_HEADER } from "./erp-sync.schemas.js";
import {
  createErpSyncRunRouter,
  createErpSyncStatusRouter,
  type ErpSyncHttpDependencies,
} from "./erp-sync.router.js";

const privateRecord = "private-run-record";
const secret = "private-scheduler-secret";

function routeApp(overrides: Partial<ErpSyncHttpDependencies>) {
  const log = captureLog();
  const readRuns = vi.fn().mockResolvedValue({ items: [], total: 0 });
  const dependencies: ErpSyncHttpDependencies = {
    runRound: vi.fn().mockResolvedValue({ status: "completed" }),
    readStatus: vi.fn().mockResolvedValue(null),
    readRuns,
    requireSession: (_req, _res, next) => {
      next();
    },
    requireAdminRole: (_req, _res, next) => {
      next();
    },
    schedulerSecret: secret,
    ...overrides,
  };
  const app = express();
  app.use((req, _res, next) => {
    req.id = "sync-request-id";
    Object.assign(req, { log: log.logger });
    next();
  });
  app.use("/api/v1/erp-sync", createErpSyncRunRouter(dependencies));
  app.use("/api/v1/erp-sync", createErpSyncStatusRouter(dependencies));
  app.use(problemHandler);
  return { app, log, readRuns };
}

function expectSafeFault(
  response: request.Response,
  log: CapturedLog,
  path: string,
  fields: readonly string[],
) {
  expect(response.status).toBe(500);
  expect(response.type).toBe("application/problem+json");
  expect(response.body).toEqual({
    type: "about:blank",
    title: "Internal Server Error",
    status: 500,
    detail: "An unexpected error occurred.",
    instance: path,
    requestId: "sync-request-id",
  });
  expectOneSafeResponseFault(log, [secret, privateRecord, ...fields]);
}

describe("ERP synchronization response validation", () => {
  it("answers 500 with a safe log when a round result is invalid", async () => {
    const { app, log } = routeApp({
      runRound: vi.fn().mockResolvedValue({ status: "failed", kind: 123 }),
    });

    const response = await request(app)
      .post("/api/v1/erp-sync/run")
      .set(SYNC_SECRET_HEADER, secret);

    expectSafeFault(response, log, "/api/v1/erp-sync/run", ["kind"]);
  });

  it("answers 500 with a safe log when status is invalid", async () => {
    const { app, log } = routeApp({
      readStatus: vi.fn().mockResolvedValue({
        lastSucceededAt: null,
        lastAttemptAt: new Date("2026-12-03T12:00:00.000Z"),
        lastOutcome: "invalid",
        lastFailureKind: null,
        cooldownUntil: null,
      }),
    });

    const response = await request(app).get("/api/v1/erp-sync/status");

    expectSafeFault(response, log, "/api/v1/erp-sync/status", ["lastOutcome"]);
  });

  it("answers 500 with a safe log when run history is invalid", async () => {
    const { app, log } = routeApp({
      readRuns: vi.fn().mockResolvedValue({
        total: 1,
        items: [
          {
            id: 1,
            kind: "erp_sync",
            startedAt: new Date("2026-12-03T12:00:00.000Z"),
            endedAt: null,
            result: "failed",
            failureKind: privateRecord,
            failureHttpStatus: null,
            customersSaved: -1,
            productsSaved: 0,
            receivablesSaved: 0,
            rateLimitWaits: 0,
            outageRetries: 0,
          },
        ],
      }),
    });

    const response = await request(app).get("/api/v1/erp-sync/runs");

    expectSafeFault(response, log, "/api/v1/erp-sync/runs", ["recordsSaved"]);
  });

  it("keeps invalid paging at 400 without reading runs", async () => {
    const { app, readRuns } = routeApp({});

    const response = await request(app).get("/api/v1/erp-sync/runs?page=abc");

    expect(response.status).toBe(400);
    expect(readRuns).not.toHaveBeenCalled();
  });
});
