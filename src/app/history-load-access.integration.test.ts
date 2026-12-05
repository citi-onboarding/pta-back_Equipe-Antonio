import { createHash, randomBytes } from "node:crypto";

import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import { parseEnvironment } from "../shared/config/env.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import { createApp } from "./create-app.js";

let postgres: TestPostgres | undefined;
let database: Database | undefined;
let app: ReturnType<typeof createApp>;
const tokens = { ADMIN: "", SELLER: "", MANAGER: "", FINANCE: "", EXPIRED: "" };
const generation = "c".repeat(64);
const ORDERS = "Pedidos 2025-2026 - Comercial.xlsx";

async function signIn(
  email: string,
  role: "ADMIN" | "SELLER" | "MANAGER" | "FINANCE",
  expiresAt: Date,
): Promise<string> {
  if (!database) throw new Error("Database was not started.");
  const user = await database.user.create({
    data: { email, passwordHash: "not-used", role },
  });
  const token = randomBytes(32).toString("base64url");
  await database.session.create({
    data: {
      userId: user.id,
      tokenDigest: createHash("sha256").update(token).digest("hex"),
      expiresAt,
    },
  });
  return token;
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  const until = new Date(Date.now() + 3_600_000);
  for (const role of ["ADMIN", "SELLER", "MANAGER", "FINANCE"] as const)
    tokens[role] = await signIn(
      `history-${role.toLowerCase()}@example.test`,
      role,
      until,
    );
  tokens.EXPIRED = await signIn(
    "history-expired-admin@example.test",
    "ADMIN",
    new Date(Date.now() - 60_000),
  );
  const run = await database.syncRun.create({
    data: {
      kind: "history_load",
      startedAt: new Date("2026-12-03T10:00:00Z"),
      endedAt: new Date("2026-12-03T10:02:00Z"),
      result: "completed",
    },
  });
  await database.historyLoadCount.create({
    data: {
      runId: run.id,
      generationDigest: generation,
      sourceFile: ORDERS,
      read: 15_359,
      loaded: 15_311,
      discarded: 30,
      pending: 18,
      corrected: 412,
    },
  });
  await database.historyLoadIssue.create({
    data: {
      generationDigest: generation,
      sourceFile: ORDERS,
      sourceLine: 8_231,
      action: "pending",
      reason: "customer_unmatched",
    },
  });
  app = createApp({
    database,
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgres.url,
      CORS_ORIGINS: "http://localhost:5173",
      LOG_LEVEL: "silent",
    }),
  });
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

describe("mounted history load routes", () => {
  it("serves the summary and the list to ADMIN after session authentication", async () => {
    const report = await request(app)
      .get("/api/v1/history-load/report")
      .set("Authorization", `Bearer ${tokens.ADMIN}`)
      .expect(200);
    const issues = await request(app)
      .get("/api/v1/history-load/issues")
      .query({ type: "customer_unmatched" })
      .set("Authorization", `Bearer ${tokens.ADMIN}`)
      .expect(200);

    expect(report.body.files).toEqual([
      {
        sourceFile: ORDERS,
        read: 15_359,
        loaded: 15_311,
        corrected: 412,
        discarded: 30,
        pending: 18,
        problems: [
          { action: "pending", reason: "customer_unmatched", count: 1 },
        ],
      },
    ]);
    expect(issues.body).toMatchObject({
      items: [
        {
          sourceFile: ORDERS,
          sourceLine: 8_231,
          action: "pending",
          reason: "customer_unmatched",
        },
      ],
      total: 1,
    });
  });

  it.each(["SELLER", "MANAGER", "FINANCE"] as const)(
    "refuses %s on both routes",
    async (role) => {
      for (const path of ["report", "issues"]) {
        const response = await request(app)
          .get(`/api/v1/history-load/${path}`)
          .set("Authorization", `Bearer ${tokens[role]}`)
          .expect(403);
        expect(response.type).toBe("application/problem+json");
        expect(response.text).not.toContain(ORDERS);
      }
    },
  );

  it.each([
    { name: "no session", headers: (): Record<string, string> => ({}) },
    {
      name: "an unknown token",
      headers: () => ({ Authorization: "Bearer not-a-session" }),
    },
    {
      name: "an expired session",
      headers: () => ({ Authorization: `Bearer ${tokens.EXPIRED}` }),
    },
  ])("refuses $name on both routes", async ({ headers }) => {
    for (const path of ["report", "issues"]) {
      const response = await request(app)
        .get(`/api/v1/history-load/${path}`)
        .set(headers())
        .expect(401);
      expect(response.type).toBe("application/problem+json");
      expect(response.text).not.toContain(ORDERS);
    }
  });
});
