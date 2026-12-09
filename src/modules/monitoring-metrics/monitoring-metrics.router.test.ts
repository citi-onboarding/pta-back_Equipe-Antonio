import express, { type RequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { problemHandler } from "../../shared/http/problem.js";
import { requireRole } from "../../shared/http/require-role.js";
import { createMonitoringMetricsRouter } from "./monitoring-metrics.router.js";
import {
  type createMonitoringMetricsService,
  type MonitoringMetrics,
  PeriodNotAvailableError,
} from "./monitoring-metrics.service.js";

type Service = ReturnType<typeof createMonitoringMetricsService>;

const metrics: MonitoringMetrics = {
  generatedAt: "2026-12-09T12:00:00.000Z",
  timezone: "America/Recife",
  from: "2026-11",
  to: "2026-11",
  months: [
    {
      month: "2026-11",
      coverage: "complete",
      portalShare: {
        portalOrders: 10,
        erpOrders: 20,
        erpOrdersWithPortalReference: 9,
        shareBasisPoints: 5000,
        erpCoverage: "complete",
        reason: null,
      },
      credit: {
        blockedOrders: 1,
        decisions: {
          approvedByFinance: 2,
          rejectedByFinance: 1,
          approvedByManager: 0,
          rejectedByManager: 1,
        },
        decidedOrders: 3,
      },
      triageCorrections: {
        orderDrafts: 1,
        orderFieldsExtracted: 6,
        orderFieldsCorrected: 3,
        contractsMeasured: 1,
        contractFieldsProposed: 9,
        contractFieldsCorrected: 2,
        contractsNotMeasured: 0,
      },
      churnContacts: null,
    },
  ],
  pendingFinanceNow: 2,
  erpCountedThrough: "2026-12-09T11:00:00.000Z",
  lastErpSyncAt: null,
  measuredSince: {
    orders: "2026-10-01",
    erpOrderCount: "2026-10-15",
    orderImports: "2026-12-08",
    contractCorrections: "2026-12-09",
    churnContacts: null,
  },
};

function appWith(
  service: Partial<Service>,
  role: string | null = "MANAGER",
  logError = vi.fn(),
) {
  const signedIn: RequestHandler = (request, response, next) => {
    Object.assign(request, { id: "request-id", log: { error: logError } });
    if (role !== null)
      response.locals.authenticatedUser = {
        id: "user-id",
        email: "user@example.com",
        role,
      } as never;
    next();
  };
  const app = express();
  app.use(signedIn);
  app.use(
    "/api/v1/monitoring-metrics",
    createMonitoringMetricsRouter({
      service: {
        metrics: vi.fn().mockResolvedValue(metrics),
        ...service,
      },
      requireMetricsRole: requireRole("MANAGER"),
    }),
  );
  app.use(problemHandler);
  return app;
}

describe("monitoring metrics route", () => {
  it("answers the metrics of the chosen period to a manager", async () => {
    const read = vi.fn().mockResolvedValue(metrics);

    const response = await request(appWith({ metrics: read }))
      .get("/api/v1/monitoring-metrics?from=2026-11&to=2026-11")
      .expect(200);

    expect(response.body).toEqual(metrics);
    expect(read).toHaveBeenCalledWith({ from: "2026-11", to: "2026-11" });
  });

  it("reads the default period without a query", async () => {
    const read = vi.fn().mockResolvedValue(metrics);

    await request(appWith({ metrics: read }))
      .get("/api/v1/monitoring-metrics")
      .expect(200);

    expect(read).toHaveBeenCalledWith(undefined);
  });

  it.each(["SELLER", "FINANCE", "ADMIN"])(
    "refuses %s with 403 before reading",
    async (role) => {
      const read = vi.fn().mockResolvedValue(metrics);

      const response = await request(appWith({ metrics: read }, role))
        .get("/api/v1/monitoring-metrics")
        .expect(403);

      expect(response.type).toBe("application/problem+json");
      expect(response.body).not.toHaveProperty("months");
      expect(read).not.toHaveBeenCalled();
    },
  );

  it("refuses a request without a session with 401", async () => {
    const read = vi.fn().mockResolvedValue(metrics);

    await request(appWith({ metrics: read }, null))
      .get("/api/v1/monitoring-metrics")
      .expect(401);

    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    ["from after to", "from=2026-12&to=2026-11"],
    ["a 13-month period", "from=2025-11&to=2026-11"],
    ["a month before 2025-01", "from=2024-12&to=2025-01"],
    ["a malformed month", "from=2026-13&to=2026-12"],
    ["a day instead of a month", "from=2026-11-01&to=2026-11"],
    ["only from", "from=2026-11"],
    ["only to", "to=2026-11"],
    ["an extra key", "from=2026-11&to=2026-11&seller=X"],
    ["a repeated parameter", "from=2026-10&from=2026-11&to=2026-11"],
  ])("refuses %s with 400 before reading", async (_label, query) => {
    const read = vi.fn().mockResolvedValue(metrics);

    const response = await request(appWith({ metrics: read }))
      .get(`/api/v1/monitoring-metrics?${query}`)
      .expect(400);

    expect(response.type).toBe("application/problem+json");
    expect(read).not.toHaveBeenCalled();
  });

  it("answers 400 when the period ends after the current month", async () => {
    const read = vi.fn().mockRejectedValue(new PeriodNotAvailableError());

    const response = await request(appWith({ metrics: read }))
      .get("/api/v1/monitoring-metrics?from=2026-12&to=2027-01")
      .expect(400);

    expect(response.type).toBe("application/problem+json");
    expect(response.body.reason).toBe("future_month");
  });

  it("answers a generic 500 when the answer is outside the contract", async () => {
    const read = vi
      .fn()
      .mockResolvedValue({ ...metrics, pendingFinanceNow: "2" });

    const response = await request(appWith({ metrics: read }))
      .get("/api/v1/monitoring-metrics")
      .expect(500);

    expect(JSON.stringify(response.body)).not.toContain("pendingFinanceNow");
  });
});
