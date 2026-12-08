import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { captureLog } from "../../tests/support/captured-log.js";

import { parseEnvironment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
import type { Role } from "../shared/database/generated/enums.js";
import { todayInRecife } from "../shared/time/business-date.js";
import { createApp } from "./create-app.js";

const path = "/api/v1/notices";
const authorization = "Bearer " + "a".repeat(43);

function application(
  role: Role,
  expired = false,
  log?: ReturnType<typeof captureLog>,
) {
  const query = vi.fn().mockResolvedValue([]);
  const listContracts = vi.fn().mockResolvedValue([]);
  const listOrders = vi.fn().mockResolvedValue([]);
  const renew = vi.fn().mockResolvedValue({ count: expired ? 0 : 1 });
  const database = {
    $queryRaw: query,
    contract: { findMany: listContracts },
    order: { findMany: listOrders },
    $transaction: (work: (client: unknown) => unknown) =>
      Promise.resolve(
        work({
          session: {
            updateMany: renew,
            findUniqueOrThrow: () =>
              Promise.resolve({
                user: {
                  id: "00000000-0000-4000-8000-000000000001",
                  email: "test@example.test",
                  role,
                },
              }),
          },
          contract: { findMany: listContracts },
          order: { findMany: listOrders },
          $queryRaw: query,
        }),
      ),
  } as unknown as Database;
  return {
    app: createApp({
      database,
      ...(log && { logger: log.logger }),
      environment: parseEnvironment({
        NODE_ENV: "test",
        DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/test",
        LOG_LEVEL: "silent",
      }),
    }),
    query,
    listContracts,
    listOrders,
    renew,
  };
}

describe("GET /api/v1/notices", () => {
  it.each(["MANAGER", "FINANCE", "SELLER"] as const)(
    "returns an empty feed for %s with no qualifying records",
    async (role) => {
      const { app, listContracts, listOrders } = application(role);
      const response = await request(app)
        .get(path)
        .set("Authorization", authorization);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        asOf: todayInRecife(new Date()),
        notices: [],
      });
      if (role === "SELLER") expect(listOrders).not.toHaveBeenCalled();
      if (role === "FINANCE") expect(listContracts).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["without a session", "MANAGER", undefined, false, 401],
    ["with an expired session", "MANAGER", authorization, true, 401],
    ["as an admin", "ADMIN", authorization, false, 403],
  ] as const)(
    "rejects requests %s before reading notices",
    async (_label, role, token, expired, status) => {
      const { app, query, listContracts, listOrders } = application(
        role,
        expired,
      );
      const call = request(app).get(path);
      if (token) call.set("Authorization", token);
      const response = await call;
      expect(response.status).toBe(status);
      expect(response.body).toMatchObject({ status });
      expect(query).not.toHaveBeenCalled();
      expect(listContracts).not.toHaveBeenCalled();
      expect(listOrders).not.toHaveBeenCalled();
    },
  );

  it("returns a safe problem on contract storage failure and succeeds on retry", async () => {
    const log = captureLog();
    const { app, listContracts, listOrders } = application(
      "MANAGER",
      false,
      log,
    );
    const privateDetail = "Synthetic customer appears in an internal error";
    listContracts.mockRejectedValueOnce(new Error(privateDetail));
    listOrders.mockResolvedValue([
      {
        id: "00000000-0000-4000-8000-000000000002",
        totalCents: 1_840_000,
        customer: { companyName: "Synthetic customer" },
        statusChanges: [{ changedAt: new Date("2026-01-05T13:00:00Z") }],
      },
    ]);

    const failed = await request(app)
      .get(path)
      .set("Authorization", authorization);
    expect(failed.status).toBe(500);
    expect(failed.body).toMatchObject({ status: 500 });
    expect(failed.body).not.toHaveProperty("notices");
    expect(failed.text).not.toContain(privateDetail);
    expect(log.output()).toContain("Contract data could not be read.");
    expect(log.output()).not.toContain(privateDetail);

    const retry = await request(app)
      .get(path)
      .set("Authorization", authorization);
    expect(retry.status).toBe(200);
    expect(retry.body.notices).toHaveLength(1);
    expect(retry.body.notices[0]).toMatchObject({
      kind: "order_waiting_finance",
    });

    const repeated = await request(app)
      .get(path)
      .set("Authorization", authorization)
      .expect(200);
    expect(repeated.body).toEqual(retry.body);
  });
});
