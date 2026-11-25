import type { RequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import type { ErpSyncHttpDependencies } from "../modules/erp-sync/erp-sync.router.js";
import type { Environment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
import { HttpProblem } from "../shared/http/problem.js";
import { createApp } from "./create-app.js";

const environment: Environment = {
  NODE_ENV: "test",
  SERVER_HOST: "0.0.0.0",
  SERVER_PORT: 3001,
  LOG_LEVEL: "silent",
  CORS_ORIGINS: "http://localhost:5173",
  DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/test",
  corsOrigins: ["http://localhost:5173"],
};

function createDatabaseDouble() {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ result: 1 }]),
  } as unknown as Database;
}

describe("createApp", () => {
  it("serves liveness, readiness, and OpenAPI", async () => {
    const app = createApp({ database: createDatabaseDouble(), environment });
    await request(app).get("/health/live").expect(200, { status: "ok" });
    await request(app).get("/health/ready").expect(200, { status: "ready" });
    const contract = await request(app).get("/openapi.json").expect(200);
    expect(contract.body.openapi).toBe("3.1.0");
  });

  it("returns 503 when the database is unavailable", async () => {
    const database = createDatabaseDouble();
    vi.mocked(database.$queryRaw).mockRejectedValueOnce(
      new Error("unavailable"),
    );
    await request(createApp({ database, environment }))
      .get("/health/ready")
      .expect(503, { status: "not-ready" });
  });

  it("uses Problem Details for unknown requests", async () => {
    const app = createApp({ database: createDatabaseDouble(), environment });
    const missing = await request(app).get("/unknown").expect(404);
    expect(missing.body).toMatchObject({ title: "Not Found", status: 404 });
  });

  it("applies security and CORS headers", async () => {
    const response = await request(
      createApp({ database: createDatabaseDouble(), environment }),
    )
      .get("/health/live")
      .set("x-request-id", "known-request-id")
      .set("origin", "http://localhost:5173")
      .expect(200);
    expect(response.headers["access-control-allow-origin"]).toBe(
      "http://localhost:5173",
    );
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-request-id"]).toBe("known-request-id");
    expect(response.headers["x-powered-by"]).toBeUndefined();
  });
});

describe("ERP synchronization routes", () => {
  const syncEnvironment: Environment = {
    ...environment,
    ERP_API_URL: "https://erp.example.test",
    ERP_API_KEY: "test-team-key",
    SYNC_CRON_SECRET: "test-sync-secret",
  };
  const allow: RequestHandler = (_request, _response, next) => {
    next();
  };
  const forbid: RequestHandler = () => {
    throw new HttpProblem(403, "Forbidden", "Access denied.");
  };

  function syncApp(
    overrides: Partial<ErpSyncHttpDependencies> = {},
    env: Environment = syncEnvironment,
  ) {
    const runRound = vi.fn().mockResolvedValue({ status: "completed" });
    const readStatus = vi.fn().mockResolvedValue(null);
    const app = createApp({
      database: createDatabaseDouble(),
      environment: env,
      erpSync: { runRound, readStatus, ...overrides },
    });
    return { app, runRound, readStatus };
  }

  it("denies the freshness status without a session", async () => {
    const { app, readStatus } = syncApp();
    const response = await request(app)
      .get("/api/v1/erp-sync/status")
      .expect(401);
    expect(response.type).toBe("application/problem+json");
    expect(readStatus).not.toHaveBeenCalled();
  });

  it("reports the last success and latest attempt to a signed-in user", async () => {
    const { app } = syncApp({
      requireSession: allow,
      readStatus: vi.fn().mockResolvedValue({
        lastSucceededAt: new Date("2026-11-24T13:40:00.000Z"),
        lastAttemptAt: new Date("2026-11-24T14:40:00.000Z"),
        lastOutcome: "failed",
        lastFailureKind: "rate_limited",
        cooldownUntil: new Date("2026-11-24T14:50:00.000Z"),
      }),
    });
    await request(app).get("/api/v1/erp-sync/status").expect(200, {
      lastSucceededAt: "2026-11-24T13:40:00.000Z",
      lastAttemptAt: "2026-11-24T14:40:00.000Z",
      lastOutcome: "failed",
      lastFailureKind: "rate_limited",
      cooldownUntil: "2026-11-24T14:50:00.000Z",
    });
  });

  it("reports that no round has completed yet", async () => {
    const { app } = syncApp({ requireSession: allow });
    await request(app).get("/api/v1/erp-sync/status").expect(200, {
      lastSucceededAt: null,
      lastAttemptAt: null,
      lastOutcome: null,
      lastFailureKind: null,
      cooldownUntil: null,
    });
  });

  it.each([
    { scenario: "no secret", headers: {}, env: syncEnvironment },
    {
      scenario: "a wrong secret",
      headers: { "X-Sync-Secret": "wrong-secret" },
      env: syncEnvironment,
    },
    {
      scenario: "a secret sent as a bearer token",
      headers: { Authorization: "Bearer test-sync-secret" },
      env: syncEnvironment,
    },
    {
      scenario: "an unset server secret",
      headers: { "X-Sync-Secret": "" },
      env: { ...syncEnvironment, SYNC_CRON_SECRET: undefined },
    },
  ])(
    "refuses to start a round with $scenario before contacting the ERP",
    async ({ headers, env }) => {
      const { app, runRound } = syncApp({}, env);
      const response = await request(app)
        .post("/api/v1/erp-sync/run")
        .set(headers)
        .expect(401);
      expect(response.type).toBe("application/problem+json");
      expect(JSON.stringify(response.body)).not.toContain("test-sync-secret");
      expect(runRound).not.toHaveBeenCalled();
    },
  );

  it.each([
    { result: { status: "completed" }, code: 200 },
    { result: { status: "interrupted" }, code: 200 },
    {
      result: {
        status: "cooling_down",
        until: new Date("2026-11-24T14:50:00.000Z"),
      },
      code: 200,
      body: { status: "cooling_down", until: "2026-11-24T14:50:00.000Z" },
    },
    { result: { status: "already_running" }, code: 409 },
    { result: { status: "failed", kind: "rate_limited" }, code: 502 },
  ])(
    "answers $code when the scheduler round ends $result.status",
    async ({ result, code, body }) => {
      const runRound = vi.fn().mockResolvedValue(result);
      const { app } = syncApp({ runRound });
      await request(app)
        .post("/api/v1/erp-sync/run")
        .set("X-Sync-Secret", "test-sync-secret")
        .expect(code, body ?? result);
      expect(runRound).toHaveBeenCalledTimes(1);
    },
  );

  it("lets an administrator start a round without the scheduler secret", async () => {
    const { app, runRound } = syncApp({ requireAdmin: allow });
    await request(app)
      .post("/api/v1/erp-sync/run")
      .expect(200, { status: "completed" });
    expect(runRound).toHaveBeenCalledTimes(1);
  });

  it("refuses a signed-in user who is not an administrator", async () => {
    const { app, runRound } = syncApp({ requireAdmin: forbid });
    await request(app).post("/api/v1/erp-sync/run").expect(403);
    expect(runRound).not.toHaveBeenCalled();
  });

  it("answers 503 without contacting the ERP when the ERP is not configured", async () => {
    const database = createDatabaseDouble();
    const app = createApp({
      database,
      environment: { ...syncEnvironment, ERP_API_URL: undefined },
    });
    const response = await request(app)
      .post("/api/v1/erp-sync/run")
      .set("X-Sync-Secret", "test-sync-secret")
      .expect(503);
    expect(response.type).toBe("application/problem+json");
    expect(JSON.stringify(response.body)).not.toContain("test-team-key");
  });
});
