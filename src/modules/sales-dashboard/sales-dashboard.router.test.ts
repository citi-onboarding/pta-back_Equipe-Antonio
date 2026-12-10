import express, { type RequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { createSalesDashboardRouter } from "./sales-dashboard.router.js";
import { HttpProblem, problemHandler } from "../../shared/http/problem.js";
import {
  type createSalesDashboardService,
  MonthNotAvailableError,
  type MonthlyRevenue,
  type MonthlyRevenueDetail,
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
  bySellerAndState: [
    {
      seller: "Juliana Freitas",
      state: "PE",
      totalCents: 30_000,
      previousTotalCents: 0,
    },
  ],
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

const monthly: MonthlyRevenue = {
  currentMonth: "2026-12",
  currentMonthPartial: true,
  coverageStart: "2025-01-06",
  historyPending: 12,
  months: [
    { month: "2025-01", totalCents: 41_230_000, previousYearCents: null },
    { month: "2026-01", totalCents: 39_815_000, previousYearCents: 41_230_000 },
  ],
};

const detail: MonthlyRevenueDetail = {
  month: "2026-03",
  totalCents: 17_760_000,
  bySeller: [
    { seller: "Juliana Freitas", totalCents: 9_640_000 },
    { seller: "Patrícia Lins", totalCents: 8_120_000 },
  ],
  byCategory: [
    { category: "Cabos", totalCents: 14_010_000 },
    { category: "Disjuntores", totalCents: 3_750_000 },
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
        monthlyRevenue: vi.fn().mockResolvedValue(monthly),
        monthlyRevenueDetail: vi.fn().mockResolvedValue(detail),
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

describe("monthly revenue routes", () => {
  it("answers the monthly series", async () => {
    const monthlyRevenue = vi.fn().mockResolvedValue(monthly);

    const response = await request(appWith({ monthlyRevenue }))
      .get("/api/v1/sales-dashboard/monthly-revenue")
      .expect(200);

    expect(response.body).toEqual(monthly);
    expect(monthlyRevenue).toHaveBeenCalledOnce();
  });

  it("answers a series whose months before the coverage are empty", async () => {
    const withoutHistory: MonthlyRevenue = {
      ...monthly,
      coverageStart: "2026-10-01",
      historyPending: null,
      months: [
        { month: "2026-09", totalCents: null, previousYearCents: null },
        { month: "2026-10", totalCents: 39_815_000, previousYearCents: null },
      ],
    };
    const monthlyRevenue = vi.fn().mockResolvedValue(withoutHistory);

    const response = await request(appWith({ monthlyRevenue }))
      .get("/api/v1/sales-dashboard/monthly-revenue")
      .expect(200);

    expect(response.body).toEqual(withoutHistory);
  });

  it("refuses a month before the loaded history with reason not_covered", async () => {
    const monthlyRevenueDetail = vi
      .fn()
      .mockRejectedValue(
        new MonthNotAvailableError(
          "Revenue is available only for months from 2026-10 to 2026-12.",
        ),
      );

    const response = await request(appWith({ monthlyRevenueDetail }))
      .get("/api/v1/sales-dashboard/monthly-revenue/2026-03")
      .expect(400);

    expect(response.body.reason).toBe("not_covered");
    expect(response.body.detail).toContain("2026-10");
    expect(response.body).not.toHaveProperty("totalCents");
  });

  it("answers the detail of the chosen month", async () => {
    const monthlyRevenueDetail = vi.fn().mockResolvedValue(detail);

    const response = await request(appWith({ monthlyRevenueDetail }))
      .get("/api/v1/sales-dashboard/monthly-revenue/2026-03")
      .expect(200);

    expect(response.body).toEqual(detail);
    expect(monthlyRevenueDetail).toHaveBeenCalledWith("2026-03");
  });

  it("answers a month of the ERP period with byCategory null", async () => {
    const erpMonth = { ...detail, month: "2026-10", byCategory: null };
    const monthlyRevenueDetail = vi.fn().mockResolvedValue(erpMonth);

    const response = await request(appWith({ monthlyRevenueDetail }))
      .get("/api/v1/sales-dashboard/monthly-revenue/2026-10")
      .expect(200);

    expect(response.body).toEqual(erpMonth);
  });

  it.each([
    ["a thirteenth month", "2026-13"],
    ["month zero", "2026-00"],
    ["a one-digit month", "2026-3"],
    ["a word", "mar%C3%A7o"],
    ["a full date", "2026-03-01"],
  ])(
    "refuses %s with 400 validation Problem Details",
    async (_label, month) => {
      const monthlyRevenueDetail = vi.fn().mockResolvedValue(detail);

      const response = await request(appWith({ monthlyRevenueDetail }))
        .get(`/api/v1/sales-dashboard/monthly-revenue/${month}`)
        .expect(400);

      expect(response.type).toBe("application/problem+json");
      expect(response.body.errors).toEqual(expect.any(Array));
      expect(response.body).not.toHaveProperty("reason");
      expect(response.body).not.toHaveProperty("totalCents");
      expect(monthlyRevenueDetail).not.toHaveBeenCalled();
    },
  );

  it("refuses a month outside the series with reason not_covered", async () => {
    const monthlyRevenueDetail = vi
      .fn()
      .mockRejectedValue(
        new MonthNotAvailableError(
          "Revenue is available only for months from 2025-01 to 2026-12.",
        ),
      );

    const response = await request(appWith({ monthlyRevenueDetail }))
      .get("/api/v1/sales-dashboard/monthly-revenue/2024-12")
      .expect(400);

    expect(response.type).toBe("application/problem+json");
    expect(response.body.reason).toBe("not_covered");
    expect(response.body.detail).toBe(
      "Revenue is available only for months from 2025-01 to 2026-12.",
    );
  });

  it.each([
    ["the series", "monthly-revenue", { monthlyRevenue: vi.fn() }],
    [
      "the detail",
      "monthly-revenue/2026-03",
      { monthlyRevenueDetail: vi.fn() },
    ],
  ])(
    "stops %s at a refusing revenue guard before the service",
    async (_label, path, service) => {
      const refuse: RequestHandler = () => {
        throw new HttpProblem(403, "Forbidden", "Not allowed.");
      };
      const app = express();
      app.use(
        "/api/v1/sales-dashboard",
        createSalesDashboardRouter({
          service: {
            weeklyRevenue: vi.fn(),
            monthlyRevenue: vi.fn(),
            monthlyRevenueDetail: vi.fn(),
            overdueCustomers: vi.fn(),
            ...service,
          },
          requireRevenueRole: refuse,
          requireOverdueRole: refuse,
        }),
      );
      app.use(problemHandler);

      const response = await request(app)
        .get(`/api/v1/sales-dashboard/${path}`)
        .expect(403);

      expect(response.body).not.toHaveProperty("months");
      expect(response.body).not.toHaveProperty("totalCents");
      for (const spy of Object.values(service))
        expect(spy).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["the series", "monthly-revenue", { monthlyRevenue: true }, "months"],
    [
      "the detail",
      "monthly-revenue/2026-03",
      { monthlyRevenueDetail: true },
      "bySeller",
    ],
  ])(
    "refuses to send %s outside the contract",
    async (_label, path, which, field) => {
      const body =
        "monthlyRevenue" in which
          ? {
              monthlyRevenue: vi
                .fn()
                .mockResolvedValue({ ...monthly, historyPending: 1.5 }),
            }
          : {
              monthlyRevenueDetail: vi
                .fn()
                .mockResolvedValue({ ...detail, totalCents: 1.5 }),
            };
      const logError = vi.fn();

      const response = await request(appWith(body, logError))
        .get(`/api/v1/sales-dashboard/${path}`)
        .expect(500);

      expect(response.type).toBe("application/problem+json");
      expect(response.body).not.toHaveProperty(field);
      expect(JSON.stringify(response.body)).not.toContain("Juliana");
      expect(logError).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["the series", "monthly-revenue", "monthlyRevenue"],
    ["the detail", "monthly-revenue/2026-03", "monthlyRevenueDetail"],
  ] as const)(
    "answers a generic 500 when %s fails to read",
    async (_label, path, method) => {
      const failure = vi
        .fn()
        .mockRejectedValue(
          new Error(
            "relation history_order_items failed: SELECT category 1401000 FROM products",
          ),
        );

      const response = await request(appWith({ [method]: failure }))
        .get(`/api/v1/sales-dashboard/${path}`)
        .expect(500);

      expect(response.type).toBe("application/problem+json");
      const text = JSON.stringify(response.body);
      expect(text).not.toContain("SELECT");
      expect(text).not.toContain("1401000");
      expect(text).not.toContain("history_order_items");
    },
  );

  it("answers a generic 500 when the month breakdowns do not add up", async () => {
    const monthlyRevenueDetail = vi
      .fn()
      .mockRejectedValue(
        new Error("The month breakdowns do not add up to the same total."),
      );

    const response = await request(appWith({ monthlyRevenueDetail }))
      .get("/api/v1/sales-dashboard/monthly-revenue/2026-03")
      .expect(500);

    expect(response.body).not.toHaveProperty("bySeller");
    expect(JSON.stringify(response.body)).not.toContain("add up");
  });
});
