import express, { type RequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { problemHandler } from "../../shared/http/problem.js";
import { createSalesDashboardRouter } from "./sales-dashboard.router.js";
import {
  type createSalesDashboardService,
  type OverdueCustomers,
  WeekNotAvailableError,
  type WeeklyRevenue,
} from "./sales-dashboard.service.js";

type Service = ReturnType<typeof createSalesDashboardService>;

const revenue: WeeklyRevenue = {
  week: { start: "2026-11-23", end: "2026-11-29" },
  previousWeek: { start: "2026-11-16", end: "2026-11-22" },
  totalCents: 30_000,
  previousTotalCents: 0,
  bySeller: [
    { seller: "Juliana Freitas", totalCents: 30_000, previousTotalCents: 0 },
  ],
  byState: [{ state: "PE", totalCents: 30_000, previousTotalCents: 0 }],
};

const overdue: OverdueCustomers = {
  asOf: "2026-11-30",
  customers: [
    {
      customerCode: "C0001",
      companyName: "Synthetic Builder",
      seller: "Juliana Freitas",
      state: "PE",
      overdueCents: 1_234_500,
      maxDaysOverdue: 37,
      receivables: [
        {
          number: 7781,
          amountCents: 1_234_500,
          dueOn: "2026-10-24",
          daysOverdue: 37,
        },
      ],
    },
  ],
};

const user = { id: "user-id", email: "manager@example.com", role: "MANAGER" };

function appWith(service: Partial<Service>, logError = vi.fn()) {
  const signedIn: RequestHandler = (request, response, next) => {
    Object.assign(request, { id: "request-id", log: { error: logError } });
    response.locals.authenticatedUser = user as never;
    next();
  };
  const allow: RequestHandler = (_request, _response, next) => {
    next();
  };
  const app = express();
  app.use(signedIn);
  app.use(
    "/api/v1/sales-dashboard",
    createSalesDashboardRouter({
      service: {
        weeklyRevenue: vi.fn().mockResolvedValue(revenue),
        monthlyRevenue: vi.fn(),
        monthlyRevenueDetail: vi.fn(),
        overdueCustomers: vi.fn().mockResolvedValue(overdue),
        ...service,
      },
      requireRevenueRole: allow,
      requireOverdueRole: allow,
    }),
  );
  app.use(problemHandler);
  return app;
}

describe("weekly revenue route", () => {
  it("answers the revenue body for the chosen week", async () => {
    const weeklyRevenue = vi.fn().mockResolvedValue(revenue);

    const response = await request(appWith({ weeklyRevenue }))
      .get("/api/v1/sales-dashboard/weekly-revenue?weekStart=2026-11-23")
      .expect(200);

    expect(response.body).toEqual(revenue);
    expect(weeklyRevenue).toHaveBeenCalledWith("2026-11-23");
  });

  it.each([
    ["a Wednesday", "weekStart=2026-11-25"],
    ["a short day", "weekStart=2026-11-2"],
    ["a Brazilian date", "weekStart=23%2F11%2F2026"],
    ["text", "weekStart=abc"],
    ["an empty value", "weekStart="],
    ["a non-existent date", "weekStart=2026-02-30"],
    ["a repeated parameter", "weekStart=2026-11-09&weekStart=2026-11-16"],
  ])("refuses %s with 400 Problem Details", async (_label, query) => {
    const weeklyRevenue = vi.fn().mockResolvedValue(revenue);

    const response = await request(appWith({ weeklyRevenue }))
      .get(`/api/v1/sales-dashboard/weekly-revenue?${query}`)
      .expect(400);

    expect(response.type).toBe("application/problem+json");
    expect(response.body).not.toHaveProperty("reason");
    expect(weeklyRevenue).not.toHaveBeenCalled();
  });

  it("refuses a week before the first loaded receivable, naming its date", async () => {
    const weeklyRevenue = vi
      .fn()
      .mockRejectedValue(
        new WeekNotAvailableError(
          "not_covered",
          "Revenue is available only for weeks that end on or after 2025-01-06.",
        ),
      );

    const response = await request(appWith({ weeklyRevenue }))
      .get("/api/v1/sales-dashboard/weekly-revenue?weekStart=2024-12-30")
      .expect(400);

    expect(response.type).toBe("application/problem+json");
    expect(response.body.detail).toContain("2025-01-06");
    expect(response.body.reason).toBe("not_covered");
  });

  it("refuses a week that has not closed, with a stable reason", async () => {
    const weeklyRevenue = vi
      .fn()
      .mockRejectedValue(
        new WeekNotAvailableError(
          "open",
          "The chosen week has not closed yet in Recife time.",
        ),
      );

    const response = await request(appWith({ weeklyRevenue }))
      .get("/api/v1/sales-dashboard/weekly-revenue?weekStart=2026-11-23")
      .expect(400);

    expect(response.type).toBe("application/problem+json");
    expect(response.body.reason).toBe("open");
  });

  it("refuses to send a body outside the contract", async () => {
    const weeklyRevenue = vi
      .fn()
      .mockResolvedValue({ ...revenue, totalCents: 1.5 });

    const logError = vi.fn();

    const response = await request(appWith({ weeklyRevenue }, logError))
      .get("/api/v1/sales-dashboard/weekly-revenue")
      .expect(500);

    expect(response.body).not.toHaveProperty("totalCents");
    expect(logError).toHaveBeenCalledOnce();
  });
});

describe("overdue customers route", () => {
  it("answers the overdue body for the signed-in user", async () => {
    const overdueCustomers = vi.fn().mockResolvedValue(overdue);

    const response = await request(appWith({ overdueCustomers }))
      .get("/api/v1/sales-dashboard/overdue-customers")
      .expect(200);

    expect(response.body).toEqual(overdue);
    expect(overdueCustomers).toHaveBeenCalledWith(user);
  });

  it("refuses to send a body outside the contract", async () => {
    const overdueCustomers = vi
      .fn()
      .mockResolvedValue({ ...overdue, asOf: undefined });

    const logError = vi.fn();

    const response = await request(appWith({ overdueCustomers }, logError))
      .get("/api/v1/sales-dashboard/overdue-customers")
      .expect(500);

    expect(response.body).not.toHaveProperty("customers");
    expect(logError).toHaveBeenCalledOnce();
  });
});

describe("database failure", () => {
  it.each([
    ["weekly-revenue", { weeklyRevenue: true }],
    ["overdue-customers", { overdueCustomers: true }],
  ])("answers a generic 500 on %s", async (path, failing) => {
    const failure = vi
      .fn()
      .mockRejectedValue(
        new Error(
          'relation "receivables" failed: SELECT amount_cents 1234500 FROM receivables',
        ),
      );
    const service =
      "weeklyRevenue" in failing
        ? { weeklyRevenue: failure }
        : { overdueCustomers: failure };

    const response = await request(appWith(service))
      .get(`/api/v1/sales-dashboard/${path}`)
      .expect(500);

    expect(response.type).toBe("application/problem+json");
    const body = JSON.stringify(response.body);
    expect(body).not.toContain("SELECT");
    expect(body).not.toContain("1234500");
    expect(body).not.toContain("receivables");
  });
});
