import { describe, expect, it, vi } from "vitest";

import {
  createSalesDashboardService,
  type MonthRevenueRow,
  type OverdueRow,
  type RevenueRow,
  type SalesDashboardRepository,
  WeekNotAvailableError,
} from "./sales-dashboard.service.js";

/** Monthly reads the weekly and overdue tests never reach. */
function unusedMonthlyReads() {
  return {
    readMonthlyRevenue: vi.fn().mockResolvedValue([]),
    readHistoryPending: vi.fn().mockResolvedValue(null),
  };
}

const SUNDAY_22H_RECIFE = Date.parse("2026-11-30T01:00:00Z");
const MONDAY_00H_RECIFE = Date.parse("2026-11-30T03:00:00Z");

function serviceAt(
  instant: number,
  earliestHistoryIssue: string | null = null,
) {
  const repository: SalesDashboardRepository = {
    readWeeklyRevenue: vi.fn().mockResolvedValue([]),
    readEarliestHistoryIssueDate: vi
      .fn()
      .mockResolvedValue(earliestHistoryIssue),
    readOverdueReceivables: vi.fn().mockResolvedValue([]),
    ...unusedMonthlyReads(),
  };
  const service = createSalesDashboardService({
    repository,
    now: () => instant,
  });
  return { service, repository };
}

describe("weekly revenue week selection", () => {
  it("uses the week that ended on Sunday when Monday starts in Recife", async () => {
    const { service, repository } = serviceAt(MONDAY_00H_RECIFE);

    const result = await service.weeklyRevenue();

    const weeks = {
      week: { start: "2026-11-23", end: "2026-11-29" },
      previousWeek: { start: "2026-11-16", end: "2026-11-22" },
    };
    expect(result).toMatchObject(weeks);
    expect(repository.readWeeklyRevenue).toHaveBeenCalledWith(weeks);
  });

  it("keeps the earlier week on Sunday night in Recife", async () => {
    const { service } = serviceAt(SUNDAY_22H_RECIFE);

    await expect(service.weeklyRevenue()).resolves.toMatchObject({
      week: { start: "2026-11-16", end: "2026-11-22" },
      previousWeek: { start: "2026-11-09", end: "2026-11-15" },
    });
  });

  it("reads another closed week chosen by weekStart", async () => {
    const { service, repository } = serviceAt(MONDAY_00H_RECIFE);

    const result = await service.weeklyRevenue("2026-11-09");

    const weeks = {
      week: { start: "2026-11-09", end: "2026-11-15" },
      previousWeek: { start: "2026-11-02", end: "2026-11-08" },
    };
    expect(result).toMatchObject(weeks);
    expect(repository.readWeeklyRevenue).toHaveBeenCalledWith(weeks);
  });

  it.each([
    ["2026-10-12", "2026-10-05"],
    ["2026-10-05", "2026-09-28"],
    ["2026-09-28", "2026-09-21"],
  ])(
    "accepts %s without spreadsheet history, since its week ends on or after 2026-10-01",
    async (weekStart, previousStart) => {
      const { service, repository } = serviceAt(MONDAY_00H_RECIFE);

      await expect(service.weeklyRevenue(weekStart)).resolves.toMatchObject({
        week: { start: weekStart },
        previousWeek: { start: previousStart },
      });
      expect(repository.readWeeklyRevenue).toHaveBeenCalledOnce();
    },
  );

  async function refusal(
    service: ReturnType<typeof serviceAt>["service"],
    weekStart: string,
  ) {
    return service.weeklyRevenue(weekStart).then(
      () => undefined,
      (error: unknown) => error,
    );
  }

  it("refuses a week that ends before 2026-10-01 without spreadsheet history, naming that date", async () => {
    const { service, repository } = serviceAt(MONDAY_00H_RECIFE);

    const failure = await refusal(service, "2026-09-21");

    expect(failure).toBeInstanceOf(WeekNotAvailableError);
    expect(failure).toMatchObject({ reason: "not_covered" });
    expect((failure as Error).message).toContain("2026-10-01");
    expect((failure as Error).message).not.toContain("2026-10-12");
    expect(repository.readWeeklyRevenue).not.toHaveBeenCalled();
  });

  it.each(["2026-09-21", "2025-01-06"])(
    "accepts %s when the spreadsheet history starts on Monday 2025-01-06",
    async (weekStart) => {
      const { service } = serviceAt(MONDAY_00H_RECIFE, "2025-01-06");

      await expect(service.weeklyRevenue(weekStart)).resolves.toMatchObject({
        week: { start: weekStart },
      });
    },
  );

  it("refuses the week that ends the day before the history starts, naming its first day", async () => {
    const { service, repository } = serviceAt(MONDAY_00H_RECIFE, "2025-01-06");

    const failure = await refusal(service, "2024-12-30");

    expect(failure).toBeInstanceOf(WeekNotAvailableError);
    expect(failure).toMatchObject({ reason: "not_covered" });
    expect((failure as Error).message).toContain("2025-01-06");
    expect(repository.readWeeklyRevenue).not.toHaveBeenCalled();
  });

  it("accepts the week that contains a mid-week history start and refuses the one before", async () => {
    const { service } = serviceAt(MONDAY_00H_RECIFE, "2025-01-02");

    await expect(service.weeklyRevenue("2024-12-30")).resolves.toMatchObject({
      week: { start: "2024-12-30", end: "2025-01-05" },
      previousWeek: { start: "2024-12-23", end: "2024-12-29" },
    });
    await expect(refusal(service, "2024-12-23")).resolves.toMatchObject({
      reason: "not_covered",
    });
  });

  it("follows a history load made between two requests", async () => {
    const { service, repository } = serviceAt(MONDAY_00H_RECIFE);

    await expect(refusal(service, "2026-09-14")).resolves.toMatchObject({
      reason: "not_covered",
    });
    vi.mocked(repository.readEarliestHistoryIssueDate).mockResolvedValue(
      "2026-09-15",
    );

    await expect(service.weeklyRevenue("2026-09-14")).resolves.toMatchObject({
      week: { start: "2026-09-14" },
    });
  });

  it.each([
    ["the week still open on Sunday night", SUNDAY_22H_RECIFE, "2026-11-23"],
    ["a future week", MONDAY_00H_RECIFE, "2026-12-07"],
    ["the week that starts today", MONDAY_00H_RECIFE, "2026-11-30"],
  ])("rejects %s", async (_label, instant, weekStart) => {
    const { service, repository } = serviceAt(instant);

    const failure = await service.weeklyRevenue(weekStart).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(WeekNotAvailableError);
    expect(failure).toMatchObject({ reason: "open" });
    expect(repository.readWeeklyRevenue).not.toHaveBeenCalled();
    expect(repository.readEarliestHistoryIssueDate).not.toHaveBeenCalled();
  });
});

describe("weekly revenue aggregation", () => {
  function serviceWith(rows: RevenueRow[]) {
    const repository: SalesDashboardRepository = {
      readWeeklyRevenue: vi.fn().mockResolvedValue(rows),
      readEarliestHistoryIssueDate: vi.fn().mockResolvedValue(null),
      readOverdueReceivables: vi.fn().mockResolvedValue([]),
      ...unusedMonthlyReads(),
    };
    return createSalesDashboardService({
      repository,
      now: () => MONDAY_00H_RECIFE,
    });
  }

  it("totals both weeks and breaks them down by seller and by state", async () => {
    const service = serviceWith([
      {
        seller: "Juliana Freitas",
        state: "PE",
        totalCents: 100_000,
        previousTotalCents: 30_000,
      },
      {
        seller: "Juliana Freitas",
        state: "PB",
        totalCents: 50_000,
        previousTotalCents: 0,
      },
      {
        seller: "Carla Menezes",
        state: "PE",
        totalCents: 20_000,
        previousTotalCents: 70_000,
      },
    ]);

    await expect(service.weeklyRevenue()).resolves.toEqual({
      week: { start: "2026-11-23", end: "2026-11-29" },
      previousWeek: { start: "2026-11-16", end: "2026-11-22" },
      totalCents: 170_000,
      previousTotalCents: 100_000,
      bySeller: [
        {
          seller: "Juliana Freitas",
          totalCents: 150_000,
          previousTotalCents: 30_000,
        },
        {
          seller: "Carla Menezes",
          totalCents: 20_000,
          previousTotalCents: 70_000,
        },
      ],
      byState: [
        { state: "PE", totalCents: 120_000, previousTotalCents: 100_000 },
        { state: "PB", totalCents: 50_000, previousTotalCents: 0 },
      ],
    });
  });

  it("keeps a seller with revenue only in the previous week", async () => {
    const service = serviceWith([
      {
        seller: "Marcos Viana",
        state: "AL",
        totalCents: 0,
        previousTotalCents: 40_000,
      },
    ]);

    const result = await service.weeklyRevenue();

    expect(result.bySeller).toEqual([
      { seller: "Marcos Viana", totalCents: 0, previousTotalCents: 40_000 },
    ]);
    expect(result.previousTotalCents).toBe(40_000);
  });

  it("orders tied entries by name", async () => {
    const service = serviceWith([
      {
        seller: "Rodrigo Albuquerque",
        state: "SE",
        totalCents: 10_000,
        previousTotalCents: 0,
      },
      {
        seller: "Patrícia Lins",
        state: "BA",
        totalCents: 10_000,
        previousTotalCents: 0,
      },
      {
        seller: "Carla Menezes",
        state: "CE",
        totalCents: 25_000,
        previousTotalCents: 0,
      },
    ]);

    const result = await service.weeklyRevenue();

    expect(result.bySeller.map((entry) => entry.seller)).toEqual([
      "Carla Menezes",
      "Patrícia Lins",
      "Rodrigo Albuquerque",
    ]);
    expect(result.byState.map((entry) => entry.state)).toEqual([
      "CE",
      "BA",
      "SE",
    ]);
  });

  it("returns zeros and empty lists for weeks without receivables", async () => {
    await expect(serviceWith([]).weeklyRevenue()).resolves.toMatchObject({
      totalCents: 0,
      previousTotalCents: 0,
      bySeller: [],
      byState: [],
    });
  });
});

describe("overdue customers", () => {
  const manager = { id: "manager-id", role: "MANAGER" as const };

  function overdueRow(overrides: Partial<OverdueRow>): OverdueRow {
    return {
      customerCode: "C0001",
      companyName: "Synthetic Builder",
      seller: "Juliana Freitas",
      state: "PE",
      number: 1,
      amountCents: 1_000,
      dueOn: "2026-11-01",
      ...overrides,
    };
  }

  function serviceWith(rows: OverdueRow[], instant = MONDAY_00H_RECIFE) {
    const repository: SalesDashboardRepository = {
      readWeeklyRevenue: vi.fn().mockResolvedValue([]),
      readEarliestHistoryIssueDate: vi.fn().mockResolvedValue(null),
      readOverdueReceivables: vi.fn().mockResolvedValue(rows),
      ...unusedMonthlyReads(),
    };
    const service = createSalesDashboardService({
      repository,
      now: () => instant,
    });
    return { service, repository };
  }

  it("lists an unpaid past-due receivable with its days overdue", async () => {
    const { service, repository } = serviceWith([
      overdueRow({ number: 7781, amountCents: 1_234_500, dueOn: "2026-10-24" }),
    ]);

    await expect(service.overdueCustomers(manager)).resolves.toEqual({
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
    });
    expect(repository.readOverdueReceivables).toHaveBeenCalledWith({
      asOf: "2026-11-30",
    });
  });

  it("dates the list on Recife's calendar on Sunday night", async () => {
    const { service, repository } = serviceWith(
      [overdueRow({ dueOn: "2026-11-28" })],
      SUNDAY_22H_RECIFE,
    );

    const result = await service.overdueCustomers(manager);

    expect(result.asOf).toBe("2026-11-29");
    expect(result.customers[0]?.receivables[0]?.daysOverdue).toBe(1);
    expect(repository.readOverdueReceivables).toHaveBeenCalledWith({
      asOf: "2026-11-29",
    });
  });

  it("groups one customer's receivables, largest delay first", async () => {
    const { service } = serviceWith([
      overdueRow({ number: 3, amountCents: 2_000, dueOn: "2026-11-20" }),
      overdueRow({ number: 2, amountCents: 5_000, dueOn: "2026-10-21" }),
      overdueRow({ number: 1, amountCents: 1_000, dueOn: "2026-11-20" }),
    ]);

    const { customers } = await service.overdueCustomers(manager);

    expect(customers).toHaveLength(1);
    expect(customers[0]).toMatchObject({
      overdueCents: 8_000,
      maxDaysOverdue: 40,
    });
    expect(customers[0]?.receivables.map((item) => item.number)).toEqual([
      2, 1, 3,
    ]);
  });

  it("orders customers by largest delay, then largest amount, then code", async () => {
    const { service } = serviceWith([
      overdueRow({
        customerCode: "A",
        amountCents: 1_000,
        dueOn: "2026-10-11",
      }),
      overdueRow({
        customerCode: "B",
        amountCents: 9_000,
        dueOn: "2026-10-11",
      }),
      overdueRow({ customerCode: "C", amountCents: 500, dueOn: "2026-09-11" }),
      overdueRow({
        customerCode: "E",
        amountCents: 1_000,
        dueOn: "2026-10-11",
      }),
      overdueRow({
        customerCode: "D",
        amountCents: 1_000,
        dueOn: "2026-10-11",
      }),
    ]);

    const { customers } = await service.overdueCustomers(manager);

    expect(customers.map((customer) => customer.customerCode)).toEqual([
      "C",
      "B",
      "A",
      "D",
      "E",
    ]);
  });

  it("answers an empty list when nothing is overdue", async () => {
    const { service } = serviceWith([]);

    await expect(service.overdueCustomers(manager)).resolves.toEqual({
      asOf: "2026-11-30",
      customers: [],
    });
  });
});

describe("overdue portfolio scope", () => {
  function serviceWithRepository() {
    const repository: SalesDashboardRepository = {
      readWeeklyRevenue: vi.fn().mockResolvedValue([]),
      readEarliestHistoryIssueDate: vi.fn().mockResolvedValue(null),
      readOverdueReceivables: vi.fn().mockResolvedValue([]),
      ...unusedMonthlyReads(),
    };
    const service = createSalesDashboardService({
      repository,
      now: () => MONDAY_00H_RECIFE,
    });
    return { service, repository };
  }

  it("restricts a seller to the portfolio of their own user record", async () => {
    const { service, repository } = serviceWithRepository();

    await service.overdueCustomers({ id: "seller-id", role: "SELLER" });

    expect(repository.readOverdueReceivables).toHaveBeenCalledWith({
      asOf: "2026-11-30",
      sellerUserId: "seller-id",
    });
  });

  it.each(["MANAGER", "FINANCE"] as const)(
    "reads every portfolio for %s",
    async (role) => {
      const { service, repository } = serviceWithRepository();

      await service.overdueCustomers({ id: "user-id", role });

      expect(repository.readOverdueReceivables).toHaveBeenCalledWith({
        asOf: "2026-11-30",
      });
    },
  );
});

const SUNDAY_06_DEC_RECIFE = Date.parse("2026-12-06T15:00:00Z");

function monthlyServiceAt(
  instant: number,
  rows: MonthRevenueRow[] = [],
  historyPending: number | null = null,
) {
  const repository: SalesDashboardRepository = {
    readWeeklyRevenue: vi.fn().mockResolvedValue([]),
    readEarliestHistoryIssueDate: vi.fn().mockResolvedValue(null),
    readOverdueReceivables: vi.fn().mockResolvedValue([]),
    readMonthlyRevenue: vi.fn().mockResolvedValue(rows),
    readHistoryPending: vi.fn().mockResolvedValue(historyPending),
  };
  const service = createSalesDashboardService({
    repository,
    now: () => instant,
  });
  return { service, repository };
}

describe("monthly revenue series", () => {
  it("lists every month from 2025-01 to the current month in Recife", async () => {
    const { service, repository } = monthlyServiceAt(SUNDAY_06_DEC_RECIFE);

    const result = await service.monthlyRevenue();

    expect(result.currentMonth).toBe("2026-12");
    expect(result.currentMonthPartial).toBe(true);
    expect(result.months).toHaveLength(24);
    expect(result.months[0]?.month).toBe("2025-01");
    expect(result.months[12]?.month).toBe("2026-01");
    expect(result.months[23]?.month).toBe("2026-12");
    expect(repository.readMonthlyRevenue).toHaveBeenCalledWith({
      start: "2025-01-01",
      end: "2026-12-31",
    });
  });

  it("puts the same month of the year before beside each month, null before 2026", async () => {
    const { service } = monthlyServiceAt(SUNDAY_06_DEC_RECIFE, [
      { month: "2025-10", totalCents: 41_230_000 },
      { month: "2026-10", totalCents: 39_815_000 },
    ]);

    const { months } = await service.monthlyRevenue();

    expect(months.find((entry) => entry.month === "2025-10")).toEqual({
      month: "2025-10",
      totalCents: 41_230_000,
      previousYearCents: null,
    });
    expect(months.find((entry) => entry.month === "2026-10")).toEqual({
      month: "2026-10",
      totalCents: 39_815_000,
      previousYearCents: 41_230_000,
    });
  });

  it("answers zero for a month without revenue, and zero beside it in 2026", async () => {
    const { service } = monthlyServiceAt(SUNDAY_06_DEC_RECIFE, [
      { month: "2026-04", totalCents: 5_000 },
    ]);

    const { months } = await service.monthlyRevenue();

    expect(months.find((entry) => entry.month === "2025-05")).toEqual({
      month: "2025-05",
      totalCents: 0,
      previousYearCents: null,
    });
    expect(months.find((entry) => entry.month === "2026-05")).toEqual({
      month: "2026-05",
      totalCents: 0,
      previousYearCents: 0,
    });
    expect(months.find((entry) => entry.month === "2026-04")).toEqual({
      month: "2026-04",
      totalCents: 5_000,
      previousYearCents: 0,
    });
  });

  it("keeps November as the current month on its last night in Recife", async () => {
    const { service, repository } = monthlyServiceAt(
      Date.parse("2026-12-01T02:00:00Z"),
    );

    const result = await service.monthlyRevenue();

    expect(result.currentMonth).toBe("2026-11");
    expect(result.months).toHaveLength(23);
    expect(result.months.at(-1)?.month).toBe("2026-11");
    expect(repository.readMonthlyRevenue).toHaveBeenCalledWith({
      start: "2025-01-01",
      end: "2026-11-30",
    });
  });

  it.each([12, 0, null])(
    "passes the history pending count %s through",
    async (historyPending) => {
      const { service } = monthlyServiceAt(
        SUNDAY_06_DEC_RECIFE,
        [],
        historyPending,
      );

      await expect(service.monthlyRevenue()).resolves.toMatchObject({
        historyPending,
      });
    },
  );
});
