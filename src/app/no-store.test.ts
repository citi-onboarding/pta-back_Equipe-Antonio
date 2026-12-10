import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { parseEnvironment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
import { createApp } from "./create-app.js";

/** Stands in for the external database, which fails whenever it is asked. */
function buildApp() {
  const database = {
    $queryRaw: vi.fn().mockResolvedValue([{ result: 1 }]),
    $transaction: vi.fn().mockRejectedValue(new Error("database is down")),
  } as unknown as Database;
  return createApp({
    database,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/test",
      LOG_LEVEL: "silent",
    }),
  });
}

describe("API responses are not cached", () => {
  it.each([
    ["an invalid sign-in body", "post", "/api/v1/auth/login", 400],
    ["a private route without a session", "get", "/api/v1/customers", 401],
    [
      "the synchronization run without a caller",
      "post",
      "/api/v1/erp-sync/run",
      401,
    ],
  ] as const)("forbids caching %s", async (_case, method, path, status) => {
    const response = await request(buildApp())[method](path).expect(status);

    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("forbids caching a server error", async () => {
    const response = await request(buildApp())
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${"a".repeat(43)}`)
      .expect(500);

    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("leaves a route outside the API as it was", async () => {
    const response = await request(buildApp()).get("/health/live").expect(200);

    expect(response.headers).not.toHaveProperty("cache-control");
  });
});
