import { Writable } from "node:stream";

import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import type { Environment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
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
  corsOrigins: ["http://localhost:5173"],
};

function createDatabaseDouble() {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ result: 1 }]),
  } as unknown as Database;
}

describe("createApp", () => {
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
