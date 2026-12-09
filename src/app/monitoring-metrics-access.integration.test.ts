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
import type { Role } from "../shared/database/generated/enums.js";
import { createApp } from "./create-app.js";

// 2026-12-09 09:00 in Recife.
const NOW = Date.parse("2026-12-09T12:00:00Z");

let postgres: TestPostgres | undefined;
let database: Database | undefined;
let app: ReturnType<typeof createApp>;
const tokens: Record<string, string> = {};

function connected(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

async function signIn(role: Role): Promise<string> {
  const user = await connected().user.create({
    data: {
      email: `${role.toLowerCase()}@example.com`,
      passwordHash: "not-used-by-these-tests",
      role,
      sellerCode: role === "SELLER" ? "Synthetic Seller" : null,
    },
  });
  const token = randomBytes(32).toString("base64url");
  await connected().session.create({
    data: {
      userId: user.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      tokenDigest: createHash("sha256").update(token).digest("hex"),
    },
  });
  tokens[role] = token;
  return user.id;
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  const sellerId = await signIn("SELLER");
  await signIn("MANAGER");
  await signIn("FINANCE");
  await signIn("ADMIN");
  // Synthetic data: one draft from October makes orders a measured source.
  await connected().customer.create({
    data: {
      erpCode: "C0001",
      companyName: "Synthetic C0001",
      cnpj: "00000000000191",
      city: "Recife",
      state: "PE",
      segment: "Construtora",
      creditLimitCents: 5_000_000,
      sellerCode: "Synthetic Seller",
      registeredOn: new Date("2025-01-01T00:00:00Z"),
      status: "ATIVO",
      erpUpdatedAt: new Date("2026-11-01T12:00:00Z"),
    },
  });
  await connected().order.create({
    data: {
      customerCode: "C0001",
      createdByUserId: sellerId,
      sellerCode: "Synthetic Seller",
      createdAt: new Date("2026-10-05T12:00:00Z"),
    },
  });
  app = createApp({
    database,
    // ERP_ORDER_WRITES stays off, as in production.
    environment: parseEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: postgres.url,
      LOG_LEVEL: "silent",
    }),
    monitoringMetrics: { now: () => NOW },
  });
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

function get(path: string, role?: Role) {
  const call = request(app).get(path).timeout(5_000);
  return role === undefined
    ? call
    : call.set("Authorization", `Bearer ${tokens[role] ?? ""}`);
}

describe("monitoring metrics in the application", () => {
  it("answers the last closed month to a manager, with no share while sending is off (T14)", async () => {
    const response = await get("/api/v1/monitoring-metrics", "MANAGER").expect(
      200,
    );

    expect(response.body).toMatchObject({
      timezone: "America/Recife",
      from: "2026-11",
      to: "2026-11",
      months: [
        {
          month: "2026-11",
          coverage: "complete",
          portalShare: {
            portalOrders: 0,
            erpOrders: null,
            shareBasisPoints: null,
            erpCoverage: "unavailable",
            reason: "portal_writes_off",
          },
          churnContacts: null,
        },
      ],
      measuredSince: { orders: "2026-10-05", churnContacts: null },
    });
  });

  it.each(["SELLER", "FINANCE", "ADMIN"] as const)(
    "refuses %s with 403 (T10)",
    async (role) => {
      const response = await get("/api/v1/monitoring-metrics", role).expect(
        403,
      );

      expect(response.body).not.toHaveProperty("months");
    },
  );

  it("refuses a request without a session with 401 (T10)", async () => {
    await get("/api/v1/monitoring-metrics").expect(401);
  });

  it("refuses an invalid period with 400 (T10)", async () => {
    await get(
      "/api/v1/monitoring-metrics?from=2026-12&to=2026-11",
      "MANAGER",
    ).expect(400);
    const future = await get(
      "/api/v1/monitoring-metrics?from=2026-12&to=2027-01",
      "MANAGER",
    ).expect(400);
    expect(future.body).toMatchObject({ reason: "future_month" });
  });
});
