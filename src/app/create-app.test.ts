import type { IncomingMessage, ServerResponse } from "node:http";
import { Writable } from "node:stream";
import zlib, { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";

import type { RequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import type { ErpSyncHttpDependencies } from "../modules/erp-sync/erp-sync.router.js";
import type { Environment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
import { HttpProblem } from "../shared/http/problem.js";
import * as logging from "../shared/logging/logger.js";
import { createApp } from "./create-app.js";

const environment: Environment = {
  NODE_ENV: "test",
  SERVER_HOST: "0.0.0.0",
  SERVER_PORT: 3001,
  LOG_LEVEL: "silent",
  CORS_ORIGINS: "http://localhost:5173",
  SESSION_TTL_HOURS: 2,
  TRUST_PROXY_HOPS: 0,
  DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/test",
  DATABASE_CONNECTION_TIMEOUT_MS: 5_000,
  CONTRACT_NOTICE_WARNING_DAYS: 30,
  AI_PRICE_INPUT_PER_MTOK_MICROS: 4_000_000,
  AI_PRICE_OUTPUT_PER_MTOK_MICROS: 20_000_000,
  AI_SPEND_LIMIT_MICROS: 18_000_000,
  AI_RUN_RESERVE_MICROS: 1_000_000,
  AI_TRIAGE_USER_LIMIT_PER_HOUR: 10,
  AI_TRIAGE_ENABLED: false,
  ERP_ORDER_WRITES: "off",
  corsOrigins: ["http://localhost:5173"],
};

/**
 * Posts `payload` as a JSON body with a content encoding, byte for byte.
 * Superagent turns a Buffer sent as application/json into JSON text
 * (`{"type":"Buffer","data":[...]}`); it writes whatever the serializer
 * returns, so the identity serializer keeps the compressed bytes.
 */
function postCompressed(
  target: Parameters<typeof request>[0],
  path: string,
  encoding: string,
  payload: Buffer,
) {
  return request(target)
    .post(path)
    .set("Content-Type", "application/json")
    .set("Content-Encoding", encoding)
    .serialize((body: Buffer) => body as unknown as string)
    .send(payload);
}

function createDatabaseDouble() {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ result: 1 }]),
  } as unknown as Database;
}

describe("createApp", () => {
  it("exposes the order price quote to an allowed browser origin", async () => {
    const app = createApp({ database: createDatabaseDouble(), environment });
    const origin = "http://localhost:5173";
    const path = "/api/v1/orders/22222222-2222-4222-8222-222222222222/submit";

    await request(app)
      .options(path)
      .set("Origin", origin)
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "content-type,order-price-quote")
      .expect(204)
      .expect("Access-Control-Allow-Headers", /order-price-quote/i);
    await request(app)
      .post(path)
      .set("Origin", origin)
      .expect(401)
      .expect("Access-Control-Allow-Origin", origin)
      .expect("Access-Control-Expose-Headers", /\border-price-quote\b/i)
      // 35.3: the browser can read how long to wait before a retry.
      .expect("Access-Control-Expose-Headers", /\bretry-after\b/i);

    const denied = await request(app)
      .post(path)
      .set("Origin", "https://other-origin.example")
      .expect(401);
    expect(denied.headers).not.toHaveProperty("access-control-expose-headers");
  });

  it("logs only the request path when the URL contains a query string", async () => {
    let output = "";
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        output += chunk.toString();
        callback();
      },
    });
    const logger = logging.createLogger({ LOG_LEVEL: "info" }, destination);
    const loggerFactory = vi
      .spyOn(logging, "createLogger")
      .mockReturnValue(logger);
    try {
      const app = createApp({ database: createDatabaseDouble(), environment });
      await request(app)
        .get("/health/live?email=log-test%40example.com&token=query-secret")
        .expect(200);

      const entries: unknown[] = output
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(entries).toContainEqual(
        expect.objectContaining({
          req: expect.objectContaining({ url: "/health/live" }),
        }),
      );
      expect(output).not.toContain("query-secret");
      expect(output).not.toContain("log-test");
    } finally {
      loggerFactory.mockRestore();
    }
  });

  it.each([
    { writes: "off" as const, settings: {}, message: /off/ },
    {
      writes: "on" as const,
      settings: {
        ERP_API_URL: "https://erp.example.test",
        ERP_API_KEY: "synthetic-erp-key",
        ORDER_PRICE_QUOTE_SECRET: "synthetic-quote-secret-with-32-characters",
      },
      message: /ON/,
    },
  ])(
    "says at startup that the ERP order writes are $writes",
    ({ writes, settings, message }) => {
      let output = "";
      const destination = new Writable({
        write(chunk, _encoding, callback) {
          output += chunk.toString();
          callback();
        },
      });
      const logger = logging.createLogger({ LOG_LEVEL: "info" }, destination);

      createApp({
        database: createDatabaseDouble(),
        environment: { ...environment, ...settings, ERP_ORDER_WRITES: writes },
        logger,
      });

      const lines = output
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const startup = lines.filter((line) => line.code === "ERP_ORDER_WRITES");
      expect(startup).toHaveLength(1);
      expect(startup[0]).toMatchObject({ level: 30, erpOrderWrites: writes });
      expect(String(startup[0]?.msg)).toMatch(message);
      expect(output).not.toContain("synthetic-erp-key");
      expect(output).not.toContain("erp.example.test");
    },
  );

  it.each([
    {
      name: "invalid email",
      body: { email: "invalid", password: "sample" },
      field: "email",
    },
    {
      name: "missing password",
      body: { email: "seller@example.com" },
      field: "password",
    },
    {
      name: "empty password",
      body: { email: "seller@example.com", password: "" },
      field: "password",
    },
  ])("rejects a login with $name", async ({ body, field }) => {
    const app = createApp({ database: createDatabaseDouble(), environment });
    const response = await request(app)
      .post("/api/v1/auth/login")
      .send(body)
      .expect(400)
      .expect("Content-Type", /application\/problem\+json/);

    expect(response.body).toMatchObject({
      status: 400,
      errors: expect.arrayContaining([
        expect.objectContaining({ path: field }),
      ]),
    });
  });

  it("serves liveness, readiness, and OpenAPI", async () => {
    const app = createApp({ database: createDatabaseDouble(), environment });
    await request(app).get("/health/live").expect(200, { status: "ok" });
    await request(app).get("/health/ready").expect(200, { status: "ready" });
    const contract = await request(app).get("/openapi.json").expect(200);
    expect(contract.body.openapi).toBe("3.1.0");
  });

  it("documents the authentication routes and bearer security", async () => {
    const app = createApp({ database: createDatabaseDouble(), environment });
    const contract = await request(app).get("/openapi.json").expect(200);
    const json = "application/json";
    const problem = "application/problem+json";
    const jsonSchema = { content: { [json]: { schema: expect.any(Object) } } };
    const problemSchema = {
      content: { [problem]: { schema: expect.any(Object) } },
    };

    expect(contract.body).toMatchObject({
      components: {
        securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
      },
      paths: {
        "/api/v1/auth/login": {
          post: {
            requestBody: { required: true, ...jsonSchema },
            responses: {
              200: jsonSchema,
              400: problemSchema,
              401: problemSchema,
            },
          },
        },
        "/api/v1/auth/me": {
          get: {
            security: [{ bearerAuth: [] }],
            responses: { 200: jsonSchema, 401: problemSchema },
          },
        },
        "/api/v1/auth/logout": {
          post: {
            security: [{ bearerAuth: [] }],
            responses: {
              204: { description: expect.any(String) },
              401: problemSchema,
            },
          },
        },
      },
    });
    expect(
      contract.body.paths["/api/v1/auth/logout"].post.responses["204"],
    ).not.toHaveProperty("content");
  });

  it("documents the session security of the ERP synchronization routes", async () => {
    const app = createApp({ database: createDatabaseDouble(), environment });
    const contract = await request(app).get("/openapi.json").expect(200);
    const paths = contract.body.paths;

    expect(paths["/api/v1/erp-sync/status"].get.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(paths["/api/v1/erp-sync/run"].post.security).toEqual([
      { erpSyncSchedulerSecret: [] },
      { bearerAuth: [] },
    ]);
  });

  it("documents both sales dashboard routes with their parameter and responses", async () => {
    const app = createApp({ database: createDatabaseDouble(), environment });
    const contract = await request(app).get("/openapi.json").expect(200);
    const revenue =
      contract.body.paths["/api/v1/sales-dashboard/weekly-revenue"]?.get;
    const overdue =
      contract.body.paths["/api/v1/sales-dashboard/overdue-customers"]?.get;

    expect(revenue?.security).toEqual([{ bearerAuth: [] }]);
    expect(
      (
        revenue?.parameters as
          { name: string; in: string; required?: boolean }[] | undefined
      )?.map(({ name, in: location, required }) => ({
        name,
        location,
        required: required ?? false,
      })),
    ).toEqual([{ name: "weekStart", location: "query", required: false }]);
    expect(Object.keys(revenue?.responses ?? {}).sort()).toEqual([
      "200",
      "400",
      "401",
      "403",
      "500",
    ]);
    expect(
      revenue?.responses["200"].content["application/json"].schema,
    ).toEqual({ $ref: "#/components/schemas/WeeklyRevenue" });
    expect(JSON.stringify(revenue?.responses["400"])).toContain(
      "#/components/schemas/WeekNotAvailableProblem",
    );
    expect(
      contract.body.components.schemas.WeekNotAvailableProblem.properties.reason
        .enum,
    ).toEqual(["open", "not_covered"]);
    // S2-22: coverage follows the loaded receivables, not a fixed week.
    const revenueContract = JSON.stringify({
      revenue,
      problem: contract.body.components.schemas.WeekNotAvailableProblem,
    });
    expect(revenueContract).not.toContain("2026-10-12");
    expect(revenueContract).toContain("spreadsheet");
    expect(overdue?.security).toEqual([{ bearerAuth: [] }]);
    expect(Object.keys(overdue?.responses ?? {}).sort()).toEqual([
      "200",
      "401",
      "403",
      "500",
    ]);
    expect(
      overdue?.responses["200"].content["application/json"].schema,
    ).toEqual({ $ref: "#/components/schemas/OverdueCustomers" });
  });

  it("documents both monthly revenue routes with their parameter and responses", async () => {
    const app = createApp({ database: createDatabaseDouble(), environment });
    const contract = await request(app).get("/openapi.json").expect(200);
    const series =
      contract.body.paths["/api/v1/sales-dashboard/monthly-revenue"]?.get;
    const detail =
      contract.body.paths["/api/v1/sales-dashboard/monthly-revenue/{month}"]
        ?.get;
    const schemas = contract.body.components.schemas;

    expect(series?.security).toEqual([{ bearerAuth: [] }]);
    expect(series?.parameters ?? []).toEqual([]);
    expect(Object.keys(series?.responses ?? {}).sort()).toEqual([
      "200",
      "401",
      "403",
      "500",
    ]);
    expect(series?.responses["200"].content["application/json"].schema).toEqual(
      { $ref: "#/components/schemas/MonthlyRevenue" },
    );
    expect(
      schemas.MonthlyRevenue.properties.currentMonthPartial.description,
    ).toContain("Always true");
    expect(schemas.MonthlyRevenue.required).toContain("coverageStart");
    expect(
      schemas.MonthlyRevenue.properties.coverageStart.description,
    ).toContain("first day the loaded receivables cover");
    expect(
      JSON.stringify(
        schemas.MonthlyRevenue.properties.months.items.properties.totalCents,
      ),
    ).toContain("Null for a month before coverageStart");

    expect(detail?.security).toEqual([{ bearerAuth: [] }]);
    expect(
      (
        detail?.parameters as
          { name: string; in: string; required?: boolean }[] | undefined
      )?.map(({ name, in: location, required }) => ({
        name,
        location,
        required: required ?? false,
      })),
    ).toEqual([{ name: "month", location: "path", required: true }]);
    expect(Object.keys(detail?.responses ?? {}).sort()).toEqual([
      "200",
      "400",
      "401",
      "403",
      "500",
    ]);
    expect(detail?.responses["200"].content["application/json"].schema).toEqual(
      { $ref: "#/components/schemas/MonthlyRevenueDetail" },
    );
    expect(JSON.stringify(detail?.responses["400"])).toContain(
      "#/components/schemas/MonthNotAvailableProblem",
    );
    expect(schemas.MonthNotAvailableProblem.properties.reason.enum).toEqual([
      "not_covered",
    ]);
    expect(
      JSON.stringify(schemas.MonthlyRevenueDetail.properties.byCategory),
    ).toContain("Null for months from 2026-10");
    expect(
      JSON.stringify(schemas.MonthlyRevenueDetail.properties.bySeller),
    ).toContain("can be negative");
    for (const operation of [series, detail])
      expect(
        operation?.responses["500"].content["application/problem+json"],
      ).toBeDefined();
  });

  it("documents the run history route with session security only and both run kinds", async () => {
    const app = createApp({ database: createDatabaseDouble(), environment });
    const contract = await request(app).get("/openapi.json").expect(200);
    const runs = contract.body.paths["/api/v1/erp-sync/runs"]?.get;

    expect(runs?.security).toEqual([{ bearerAuth: [] }]);
    expect(
      (runs?.parameters as { name: string; in: string }[] | undefined)?.map(
        ({ name, in: location }) => `${location}:${name}`,
      ),
    ).toEqual(["query:page", "query:pageSize"]);
    expect(Object.keys(runs?.responses ?? {}).sort()).toEqual([
      "200",
      "400",
      "401",
      "403",
      "500",
    ]);
    expect(
      contract.body.components.schemas.ErpSyncRun?.properties.kind,
    ).toEqual({ type: "string", enum: ["erp_sync", "history_load"] });
  });

  it("documents the customer search and record with the session security", async () => {
    const app = createApp({ database: createDatabaseDouble(), environment });
    const contract = await request(app).get("/openapi.json").expect(200);
    const paths = contract.body.paths;

    expect(paths["/api/v1/customers"]?.get.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(paths["/api/v1/customers/{code}"]?.get.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(
      Object.keys(paths["/api/v1/customers/{code}"]?.get.responses ?? {}),
    ).toContain("404");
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

  const sessionToken = "a".repeat(43);

  /** A database double whose sessions table knows one signed-in user. */
  function createSignedInDatabaseDouble(role: "SELLER" | "ADMIN" = "SELLER") {
    const transaction = {
      session: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({
          user: { id: "user-1", email: "user@example.test", role },
        }),
      },
    };
    return {
      $queryRaw: vi.fn().mockResolvedValue([{ result: 1 }]),
      $transaction: vi.fn((work: (client: typeof transaction) => unknown) =>
        Promise.resolve(work(transaction)),
      ),
    } as unknown as Database;
  }

  function syncApp(
    overrides: Partial<ErpSyncHttpDependencies> = {},
    env: Environment = syncEnvironment,
    role: "SELLER" | "ADMIN" = "SELLER",
  ) {
    const runRound = vi.fn().mockResolvedValue({ status: "completed" });
    const readStatus = vi.fn().mockResolvedValue(null);
    const app = createApp({
      database: createSignedInDatabaseDouble(role),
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

  it("reports the last success and latest attempt to a user signed in through S1-01", async () => {
    const { app } = syncApp({
      readStatus: vi.fn().mockResolvedValue({
        lastSucceededAt: new Date("2026-11-24T13:40:00.000Z"),
        lastAttemptAt: new Date("2026-11-24T14:40:00.000Z"),
        lastOutcome: "failed",
        lastFailureKind: "rate_limited",
        cooldownUntil: new Date("2026-11-24T14:50:00.000Z"),
      }),
    });
    await request(app)
      .get("/api/v1/erp-sync/status")
      .set("Authorization", `Bearer ${sessionToken}`)
      .expect(200, {
        lastSucceededAt: "2026-11-24T13:40:00.000Z",
        lastAttemptAt: "2026-11-24T14:40:00.000Z",
        lastOutcome: "failed",
        lastFailureKind: "rate_limited",
        cooldownUntil: "2026-11-24T14:50:00.000Z",
      });
  });

  it("reports that no round has completed yet", async () => {
    const { app } = syncApp();
    await request(app)
      .get("/api/v1/erp-sync/status")
      .set("Authorization", `Bearer ${sessionToken}`)
      .expect(200, {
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

  it("lets an injected administrator guard start a round without the scheduler secret", async () => {
    const { app, runRound } = syncApp({ requireAdmin: allow });
    await request(app)
      .post("/api/v1/erp-sync/run")
      .expect(200, { status: "completed" });
    expect(runRound).toHaveBeenCalledTimes(1);
  });

  it("refuses a user the injected administrator guard rejects", async () => {
    const { app, runRound } = syncApp({ requireAdmin: forbid });
    await request(app).post("/api/v1/erp-sync/run").expect(403);
    expect(runRound).not.toHaveBeenCalled();
  });

  it("lets an administrator signed in through S1-01 start a round without the scheduler secret", async () => {
    const { app, runRound } = syncApp({}, syncEnvironment, "ADMIN");
    await request(app)
      .post("/api/v1/erp-sync/run")
      .set("Authorization", `Bearer ${sessionToken}`)
      .expect(200, { status: "completed" });
    expect(runRound).toHaveBeenCalledTimes(1);
  });

  it("refuses a seller signed in through S1-01 who tries to start a round", async () => {
    const { app, runRound } = syncApp({}, syncEnvironment, "SELLER");
    const response = await request(app)
      .post("/api/v1/erp-sync/run")
      .set("Authorization", `Bearer ${sessionToken}`)
      .expect(403);
    expect(response.type).toBe("application/problem+json");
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

describe("API access policy", () => {
  const app = createApp({ database: createDatabaseDouble(), environment });
  it.each(["/api/v1/unknown", "/api/v1/auth/me"])(
    "requires a session at %s",
    async (path) => {
      await request(app)
        .get(path)
        .expect(401)
        .expect("Content-Type", /problem\+json/);
    },
  );
  it("serves public documentation", async () => {
    await request(app).get("/docs/").expect(200);
  });
  it.each(["http://localhost:5173", "https://evil.example"])(
    "handles preflight from %s",
    async (origin) => {
      const result = await request(app)
        .options("/api/v1/auth/me")
        .set("Origin", origin)
        .set("Access-Control-Request-Method", "GET")
        .set("Access-Control-Request-Headers", "authorization");
      if (origin === "http://localhost:5173") {
        expect(result.status).toBe(204);
        expect(result.headers["access-control-allow-headers"]).toMatch(
          /authorization/i,
        );
      } else
        expect(result.headers["access-control-allow-origin"]).toBeUndefined();
    },
  );
  it("documents sign-in throttling", async () => {
    const result = await request(app).get("/openapi.json");
    const response =
      result.body.paths["/api/v1/auth/login"].post.responses["429"];
    expect(response).toBeDefined();
    expect(response.content["application/problem+json"]).toBeDefined();
    expect(response.headers["Retry-After"].schema).toMatchObject({
      type: "integer",
      minimum: 1,
    });
  });
});

describe("API documentation in production", () => {
  const app = createApp({
    database: createDatabaseDouble(),
    environment: {
      ...environment,
      NODE_ENV: "production",
      TRUST_PROXY_HOPS: 1,
    },
  });

  it.each(["/openapi.json", "/docs/"])(
    "answers %s like an unknown path",
    async (path) => {
      const response = await request(app).get(path).expect(404);

      expect(response.type).toBe("application/problem+json");
      expect(response.body).toMatchObject({ status: 404 });
      expect(response.body).not.toHaveProperty("openapi");
      expect(response.text).not.toMatch(/swagger/i);
    },
  );

  it("keeps health and session checks unchanged", async () => {
    await request(app).get("/health/live").expect(200, { status: "ok" });
    await request(app)
      .get("/api/v1/auth/me")
      .expect(401)
      .expect("Content-Type", /problem\+json/);
  });
});

describe("a request body that cannot be read, in the API documentation", () => {
  it.each([
    ["post", "/api/v1/orders"],
    ["post", "/api/v1/orders/{id}/submit"],
    ["put", "/api/v1/orders/{id}/items"],
    ["post", "/api/v1/auth/login"],
  ])(
    "documents 413 and 415 as Problem Details on %s %s",
    async (method, path) => {
      const app = createApp({ database: createDatabaseDouble(), environment });

      const result = await request(app).get("/openapi.json");

      const responses = result.body.paths[path][method].responses;
      for (const status of ["413", "415"]) {
        expect(responses[status]).toBeDefined();
        expect(
          responses[status].content["application/problem+json"].schema,
        ).toBeDefined();
      }
    },
  );

  it.each([
    ["post", "/api/v1/orders", "/api/v1/orders"],
    [
      "put",
      "/api/v1/orders/{id}/items",
      "/api/v1/orders/00000000-0000-4000-8000-000000000000/items",
    ],
    ["post", "/api/v1/auth/login", "/api/v1/auth/login"],
  ])(
    "documents a 400 that accepts the answer to a body that is not valid JSON on %s %s",
    async (method, path, url) => {
      const app = createApp({ database: createDatabaseDouble(), environment });
      const call =
        method === "put" ? request(app).put(url) : request(app).post(url);

      const answer = await call
        .set("Content-Type", "application/json")
        .send('{"items":');
      const contract = await request(app).get("/openapi.json");

      expect(answer.status).toBe(400);
      const body = answer.body as Record<string, unknown>;
      const schema = contract.body.paths[path][method].responses["400"].content[
        "application/problem+json"
      ].schema as {
        anyOf?: { required?: string[] }[];
        required?: string[];
      };
      const options = schema.anyOf ?? [schema];
      // The documented 400 must accept the answer: some option of the schema
      // requires only keys the answer has (it carries no `errors`).
      expect(
        options.some((option) =>
          (option.required ?? []).every((key) => key in body),
        ),
      ).toBe(true);
    },
  );
});

describe("a request body that cannot be read", () => {
  function captureLogs() {
    let output = "";
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        output += chunk.toString();
        callback();
      },
    });
    const logger = logging.createLogger({ LOG_LEVEL: "info" }, destination);
    const factory = vi.spyOn(logging, "createLogger").mockReturnValue(logger);
    return {
      output: () => output,
      stop: () => {
        factory.mockRestore();
      },
    };
  }

  it.each([
    {
      label: "malformed JSON",
      payload: '{"confirmPrices":',
      headers: { "Content-Type": "application/json" },
      status: 400,
    },
    {
      label: "oversized JSON",
      payload: JSON.stringify({ secret: "x".repeat(1_048_576) }),
      headers: { "Content-Type": "application/json" },
      status: 413,
    },
    {
      label: "unsupported charset",
      payload: "{}",
      headers: { "Content-Type": "application/json; charset=iso-8859-1" },
      status: 415,
    },
    {
      label: "unsupported encoding",
      payload: "{}",
      headers: {
        "Content-Type": "application/json",
        "Content-Encoding": "unknown",
      },
      status: 415,
    },
  ])(
    "order submit reports $label as safe Problem Details",
    async ({ payload, headers, status }) => {
      const app = createApp({ database: createDatabaseDouble(), environment });
      const response = await request(app)
        .post("/api/v1/orders/22222222-2222-4222-8222-222222222222/submit")
        .set(headers)
        .send(payload);

      expect(response.status).toBe(status);
      expect(response.type).toBe("application/problem+json");
      expect(response.body).toMatchObject({ type: "about:blank", status });
      expect(response.body).not.toHaveProperty("errors");
      expect(response.body).not.toHaveProperty("secret");
    },
  );

  it("answers a login body cut in the middle with 400 and logs no part of it", async () => {
    const logs = captureLogs();
    try {
      const app = createApp({
        database: createDatabaseDouble(),
        environment: { ...environment, LOG_LEVEL: "info" },
      });

      const response = await request(app)
        .post("/api/v1/auth/login")
        .set("Content-Type", "application/json")
        .send('{"email":"alvo@example.com","password":"segredo123",');

      expect(response.status).toBe(400);
      expect(response.type).toBe("application/problem+json");
      expect((response.body as { detail: string }).detail).toBe(
        "The request body is not valid JSON.",
      );
      expect(JSON.stringify(response.body)).not.toContain("segredo123");
      const output = logs.output();
      expect(output).toContain("/api/v1/auth/login");
      expect(output).not.toContain("segredo123");
      expect(output).not.toContain("alvo@example.com");
      expect(output).not.toContain("Unhandled request error");
    } finally {
      logs.stop();
    }
  });

  it("answers a body above the size limit with 413 and logs no part of it", async () => {
    const logs = captureLogs();
    try {
      const app = createApp({
        database: createDatabaseDouble(),
        environment: { ...environment, LOG_LEVEL: "info" },
      });

      const response = await request(app)
        .post("/api/v1/auth/login")
        .set("Content-Type", "application/json")
        .send(
          JSON.stringify({
            email: "alvo@example.com",
            password: "x".repeat(1_100_000),
          }),
        );

      expect(response.status).toBe(413);
      expect(response.type).toBe("application/problem+json");
      expect((response.body as { detail: string }).detail).toBe(
        "The request body is too large.",
      );
      const output = logs.output();
      expect(output).toContain("/api/v1/auth/login");
      expect(output).not.toContain("alvo@example.com");
      expect(output).not.toContain("xxxxxxxxxx");
      expect(output).not.toContain("Unhandled request error");
    } finally {
      logs.stop();
    }
  });

  it("answers a body in an unsupported charset with 415 and logs no part of it", async () => {
    const logs = captureLogs();
    try {
      const app = createApp({
        database: createDatabaseDouble(),
        environment: { ...environment, LOG_LEVEL: "info" },
      });

      const response = await request(app)
        .post("/api/v1/auth/login")
        .set("Content-Type", "application/json; charset=iso-8859-1")
        .send('{"email":"alvo@example.com","password":"segredo123"}');

      expect(response.status).toBe(415);
      expect(response.type).toBe("application/problem+json");
      expect((response.body as { detail: string }).detail).toBe(
        "The request body uses an unsupported charset or content encoding.",
      );
      expect(JSON.stringify(response.body)).not.toContain("segredo123");
      expect(JSON.stringify(response.body)).not.toMatch(/iso-8859-1/i);
      const output = logs.output();
      expect(output).toContain("/api/v1/auth/login");
      expect(output).not.toContain("segredo123");
      expect(output).not.toContain("alvo@example.com");
      expect(output).not.toContain("Unhandled request error");
    } finally {
      logs.stop();
    }
  });

  describe("a compressed body", () => {
    const login = Buffer.from(
      JSON.stringify({ email: "alvo@example.com", password: "segredo123" }),
    );
    const gzipped = gzipSync(login);
    const compressedBodies = [
      { label: "gzip", encoding: "gzip", payload: gzipped },
      { label: "gzip in capitals", encoding: "GZIP", payload: gzipped },
      { label: "deflate", encoding: "deflate", payload: deflateSync(login) },
      { label: "brotli", encoding: "br", payload: brotliCompressSync(login) },
      {
        label: "corrupted gzip",
        encoding: "gzip",
        payload: Buffer.concat([
          gzipped.subarray(0, 10),
          Buffer.from("not a deflate stream"),
        ]),
      },
      {
        label: "gzip followed by extra bytes",
        encoding: "gzip",
        payload: Buffer.concat([gzipped, Buffer.from("TRAILING-BYTES")]),
      },
    ];

    it.each(compressedBodies)(
      "sends the $label bytes as they are",
      async ({ encoding, payload }) => {
        const echo = (incoming: IncomingMessage, outgoing: ServerResponse) => {
          const chunks: Buffer[] = [];
          incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
          incoming.on("end", () => {
            outgoing.setHeader("Content-Type", "application/json");
            outgoing.end(
              JSON.stringify({
                encoding: incoming.headers["content-encoding"],
                hex: Buffer.concat(chunks).toString("hex"),
              }),
            );
          });
        };

        const response = await postCompressed(echo, "/", encoding, payload);

        expect(response.body).toEqual({
          encoding,
          hex: payload.toString("hex"),
        });
      },
    );

    it.each(compressedBodies)(
      "answers $label with 415 without inflating or logging it",
      async ({ encoding, payload }) => {
        const logs = captureLogs();
        const inflaters = [
          vi.spyOn(zlib, "createGunzip"),
          vi.spyOn(zlib, "createInflate"),
          vi.spyOn(zlib, "createBrotliDecompress"),
        ];
        try {
          const app = createApp({
            database: createDatabaseDouble(),
            environment: { ...environment, LOG_LEVEL: "info" },
          });

          const response = await postCompressed(
            app,
            "/api/v1/auth/login",
            encoding,
            payload,
          );

          expect(response.status).toBe(415);
          expect(response.type).toBe("application/problem+json");
          expect(response.body).toMatchObject({
            type: "about:blank",
            status: 415,
            detail:
              "The request body uses an unsupported charset or content encoding.",
          });
          expect(JSON.stringify(response.body)).not.toContain(encoding);
          for (const inflater of inflaters) {
            expect(inflater).not.toHaveBeenCalled();
          }
          const output = logs.output();
          expect(output).toContain("/api/v1/auth/login");
          expect(output).not.toContain("segredo123");
          expect(output).not.toContain("alvo@example.com");
          expect(output).not.toContain("Unhandled request error");
          expect(output).not.toContain('"level":50');
        } finally {
          for (const inflater of inflaters) inflater.mockRestore();
          logs.stop();
        }
      },
    );

    it.each([
      { label: "without a content encoding", headers: {} },
      {
        label: "with the identity encoding",
        headers: { "Content-Encoding": "identity" },
      },
    ])("still reads a plain JSON body $label", async ({ headers }) => {
      const app = createApp({
        database: createDatabaseDouble(),
        environment,
      });
      const route = "/api/v1/orders/22222222-2222-4222-8222-222222222222";

      // A body read as JSON reaches the session check (401); a body that
      // cannot be read stops at the reader (400).
      await request(app)
        .post(`${route}/submit`)
        .set("Content-Type", "application/json")
        .set(headers)
        .send('{"confirmPrices":true}')
        .expect(401);
      await request(app)
        .post(`${route}/submit`)
        .set("Content-Type", "application/json")
        .set(headers)
        .send('{"confirmPrices":')
        .expect(400);
    });
  });
});

describe("the request limit", () => {
  // The limiter is mounted outside the test environment only.
  function createLimitedApp() {
    return createApp({
      database: createDatabaseDouble(),
      environment: { ...environment, NODE_ENV: "production" },
    });
  }

  async function spendTheLimit(app: ReturnType<typeof createLimitedApp>) {
    for (let count = 0; count < 100; count += 1) {
      await request(app).get("/health/live").expect(200);
    }
  }

  it("refuses a body that is not valid JSON with 429 once the limit is spent", async () => {
    const app = createLimitedApp();
    await spendTheLimit(app);

    const response = await request(app)
      .post("/api/v1/auth/login")
      .set("Content-Type", "application/json")
      .send('{"email":"alvo@example.com","password":');

    expect(response.status).toBe(429);
  });

  it("refuses a compressed body with 429 once the limit is spent", async () => {
    const app = createLimitedApp();
    await spendTheLimit(app);

    const response = await postCompressed(
      app,
      "/api/v1/auth/login",
      "gzip",
      gzipSync(Buffer.from('{"email":"alvo@example.com"}')),
    );

    expect(response.status).toBe(429);
  });

  it("counts a body that cannot be read against the limit", async () => {
    const app = createLimitedApp();
    for (let count = 0; count < 100; count += 1) {
      await request(app)
        .post("/api/v1/auth/login")
        .set("Content-Type", "application/json")
        .send('{"email":')
        .expect(400);
    }

    await request(app).get("/health/live").expect(429);
  });
});
