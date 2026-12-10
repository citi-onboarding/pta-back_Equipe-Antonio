import { describe, expect, it, vi } from "vitest";
import type { MonthBounds } from "../../shared/time/business-date.js";

import {
  type CategoryShareRow,
  createSalesDashboardService,
  MonthNotAvailableError,
  type MonthRevenueRow,
  type SellerRevenueRow,
  type OverdueRow,
  type RevenueRow,
  type SalesDashboardRepository,
  WeekNotAvailableError,
} from "./sales-dashboard.service.js";

/** Monthly reads the weekly and overdue tests never reach. */
function unusedMonthlyReads() {
  return {
    readMonthlyRevenue: vi.fn().mockResolvedValue([]),
    readMonthDetail: vi.fn().mockResolvedValue({ sellers: [], shares: null }),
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

  it("accepts 2026-10-12 without spreadsheet history, the first week whose previous week is all ERP", async () => {
    const { service, repository } = serviceAt(MONDAY_00H_RECIFE);

    await expect(service.weeklyRevenue("2026-10-12")).resolves.toMatchObject({
      week: { start: "2026-10-12" },
      previousWeek: { start: "2026-10-05" },
    });
    expect(repository.readWeeklyRevenue).toHaveBeenCalledOnce();
  });

  async function refusal(
    service: ReturnType<typeof serviceAt>["service"],
    weekStart: string,
  ) {
    return service.weeklyRevenue(weekStart).then(
      () => undefined,
      (error: unknown) => error,
    );
  }

  // Without spreadsheet history a week before 2026-10-12 would sum or compare
  // with a partial week that starts on Thursday 2026-10-01.
  it.each(["2026-10-05", "2026-09-28", "2026-09-21"])(
    "refuses %s without spreadsheet history, naming 2026-10-12",
    async (weekStart) => {
      const { service, repository } = serviceAt(MONDAY_00H_RECIFE);

      const failure = await refusal(service, weekStart);

      expect(failure).toBeInstanceOf(WeekNotAvailableError);
      expect(failure).toMatchObject({ reason: "not_covered" });
      expect((failure as Error).message).toContain("2026-10-12");
      expect(repository.readWeeklyRevenue).not.toHaveBeenCalled();
    },
  );

  it("refuses 2026-10-05 when the only spreadsheet receivables start on or after 2026-10-01", async () => {
    const { service } = serviceAt(MONDAY_00H_RECIFE, "2026-10-02");

    await expect(refusal(service, "2026-10-05")).resolves.toMatchObject({
      reason: "not_covered",
    });
  });

  it.each(["2026-10-05", "2026-09-28", "2026-09-21", "2025-01-06"])(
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
      bySellerAndState: [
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
      ],
    });
  });

  it("crosses seller and state so the crossing adds up to the other cuts", async () => {
    const service = serviceWith([
      {
        seller: "Carla Menezes",
        state: "PE",
        totalCents: 40_000,
        previousTotalCents: 10_000,
      },
      {
        seller: "Carla Menezes",
        state: "AL",
        totalCents: 25_000,
        previousTotalCents: 5_000,
      },
      {
        seller: "Marcos Viana",
        state: "PE",
        totalCents: 15_000,
        previousTotalCents: 20_000,
      },
      {
        seller: "Carla Menezes",
        state: "PE",
        totalCents: 5_000,
        previousTotalCents: 0,
      },
    ]);

    const result = await service.weeklyRevenue();

    const sum = (
      key: "seller" | "state",
      name: string,
      field: "totalCents" | "previousTotalCents",
    ) =>
      result.bySellerAndState
        .filter((entry) => entry[key] === name)
        .reduce((total, entry) => total + entry[field], 0);
    for (const entry of result.bySeller) {
      expect(sum("seller", entry.seller, "totalCents")).toBe(entry.totalCents);
      expect(sum("seller", entry.seller, "previousTotalCents")).toBe(
        entry.previousTotalCents,
      );
    }
    for (const entry of result.byState) {
      expect(sum("state", entry.state, "totalCents")).toBe(entry.totalCents);
      expect(sum("state", entry.state, "previousTotalCents")).toBe(
        entry.previousTotalCents,
      );
    }
    expect(result.bySellerAndState).toHaveLength(3);
  });

  it("keeps a seller and state pair with revenue only in the previous week", async () => {
    const result = await serviceWith([
      {
        seller: "Marcos Viana",
        state: "AL",
        totalCents: 0,
        previousTotalCents: 40_000,
      },
    ]).weeklyRevenue();

    expect(result.bySellerAndState).toEqual([
      {
        seller: "Marcos Viana",
        state: "AL",
        totalCents: 0,
        previousTotalCents: 40_000,
      },
    ]);
  });

  it("orders the crossing by amount, then by seller, then by state", async () => {
    const result = await serviceWith([
      {
        seller: "Rodrigo Albuquerque",
        state: "SE",
        totalCents: 10_000,
        previousTotalCents: 0,
      },
      {
        seller: "Carla Menezes",
        state: "PE",
        totalCents: 10_000,
        previousTotalCents: 0,
      },
      {
        seller: "Carla Menezes",
        state: "AL",
        totalCents: 10_000,
        previousTotalCents: 0,
      },
      {
        seller: "Patrícia Lins",
        state: "BA",
        totalCents: 25_000,
        previousTotalCents: 0,
      },
    ]).weeklyRevenue();

    expect(
      result.bySellerAndState.map((entry) => `${entry.seller}/${entry.state}`),
    ).toEqual([
      "Patrícia Lins/BA",
      "Carla Menezes/AL",
      "Carla Menezes/PE",
      "Rodrigo Albuquerque/SE",
    ]);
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
      bySellerAndState: [],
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

/** A spreadsheet history that covers every month of the series. */
const HISTORY_FROM_JANUARY_2025 = "2025-01-02";

function monthlyServiceAt(
  instant: number,
  rows: MonthRevenueRow[] = [],
  historyPending: number | null = null,
  earliestHistoryIssue: string | null = HISTORY_FROM_JANUARY_2025,
) {
  const repository: SalesDashboardRepository = {
    readWeeklyRevenue: vi.fn().mockResolvedValue([]),
    readEarliestHistoryIssueDate: vi
      .fn()
      .mockResolvedValue(earliestHistoryIssue),
    readOverdueReceivables: vi.fn().mockResolvedValue([]),
    readMonthlyRevenue: vi.fn().mockResolvedValue(rows),
    readMonthDetail: vi.fn().mockResolvedValue({ sellers: [], shares: null }),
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

describe("monthly revenue coverage", () => {
  function entry(months: { month: string }[], month: string) {
    return months.find((item) => item.month === month);
  }

  it("starts the coverage on the first loaded spreadsheet receivable", async () => {
    const { service } = monthlyServiceAt(SUNDAY_06_DEC_RECIFE);

    await expect(service.monthlyRevenue()).resolves.toMatchObject({
      coverageStart: "2025-01-02",
    });
  });

  it.each([null, "2026-10-02"])(
    "leaves the months before 2026-10 empty, not zero, when the spreadsheet history before 2026-10-01 is %s",
    async (earliest) => {
      const { service } = monthlyServiceAt(
        SUNDAY_06_DEC_RECIFE,
        [{ month: "2026-10", totalCents: 39_815_000 }],
        null,
        earliest,
      );

      const result = await service.monthlyRevenue();

      expect(result.coverageStart).toBe("2026-10-01");
      expect(result.months).toHaveLength(24);
      expect(entry(result.months, "2025-01")).toEqual({
        month: "2025-01",
        totalCents: null,
        previousYearCents: null,
      });
      expect(entry(result.months, "2026-09")).toEqual({
        month: "2026-09",
        totalCents: null,
        previousYearCents: null,
      });
      expect(entry(result.months, "2026-10")).toEqual({
        month: "2026-10",
        totalCents: 39_815_000,
        previousYearCents: null,
      });
      expect(entry(result.months, "2026-11")).toEqual({
        month: "2026-11",
        totalCents: 0,
        previousYearCents: null,
      });
    },
  );

  it("shows the partial sum of the month that holds the first loaded receivable", async () => {
    const { service } = monthlyServiceAt(
      SUNDAY_06_DEC_RECIFE,
      [
        { month: "2026-03", totalCents: 15_001 },
        { month: "2026-04", totalCents: 100 },
      ],
      null,
      "2026-03-05",
    );

    const result = await service.monthlyRevenue();

    expect(result.coverageStart).toBe("2026-03-05");
    expect(entry(result.months, "2026-02")).toEqual({
      month: "2026-02",
      totalCents: null,
      previousYearCents: null,
    });
    expect(entry(result.months, "2026-03")).toEqual({
      month: "2026-03",
      totalCents: 15_001,
      previousYearCents: null,
    });
    expect(entry(result.months, "2026-05")).toEqual({
      month: "2026-05",
      totalCents: 0,
      previousYearCents: null,
    });
  });

  it("floors the coverage at 2025-01-01 when the history starts earlier", async () => {
    const { service } = monthlyServiceAt(
      SUNDAY_06_DEC_RECIFE,
      [{ month: "2025-01", totalCents: 700 }],
      null,
      "2024-12-31",
    );

    const result = await service.monthlyRevenue();

    expect(result.coverageStart).toBe("2025-01-01");
    expect(result.months.every((item) => item.totalCents !== null)).toBe(true);
    expect(entry(result.months, "2026-01")).toEqual({
      month: "2026-01",
      totalCents: 0,
      previousYearCents: 700,
    });
  });
});

function detailServiceAt(
  instant: number,
  sellers: SellerRevenueRow[] = [],
  shares: CategoryShareRow[] = [],
  earliestHistoryIssue: string | null = HISTORY_FROM_JANUARY_2025,
) {
  const repository: SalesDashboardRepository = {
    readWeeklyRevenue: vi.fn().mockResolvedValue([]),
    readEarliestHistoryIssueDate: vi
      .fn()
      .mockResolvedValue(earliestHistoryIssue),
    readOverdueReceivables: vi.fn().mockResolvedValue([]),
    readMonthlyRevenue: vi.fn().mockResolvedValue([]),
    readMonthDetail: vi.fn(
      (_period: MonthBounds, { categories }: { categories: boolean }) =>
        Promise.resolve({ sellers, shares: categories ? shares : null }),
    ),
    readHistoryPending: vi.fn().mockResolvedValue(null),
  };
  const service = createSalesDashboardService({
    repository,
    now: () => instant,
  });
  return { service, repository };
}

/** One seller that holds the whole month, so the two breakdowns agree. */
function marchDetail(shares: CategoryShareRow[]) {
  const totalCents = new Map(
    shares.map((share) => [share.number, share.amountCents]),
  );
  const sum = [...totalCents.values()].reduce((a, b) => a + b, 0);
  return detailServiceAt(
    SUNDAY_06_DEC_RECIFE,
    [{ seller: "Juliana Freitas", totalCents: sum }],
    shares,
  ).service.monthlyRevenueDetail("2026-03");
}

describe("month detail coverage", () => {
  it.each(["2024-12", "2027-01"])(
    "refuses %s as not covered without reading revenue",
    async (month) => {
      const { service, repository } = detailServiceAt(SUNDAY_06_DEC_RECIFE);

      const failure: unknown = await service
        .monthlyRevenueDetail(month)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(MonthNotAvailableError);
      expect((failure as MonthNotAvailableError).reason).toBe("not_covered");
      expect((failure as Error).message).toBe(
        "Revenue is available only for months from 2025-01 to 2026-12.",
      );
      expect(repository.readMonthDetail).not.toHaveBeenCalled();
    },
  );

  it("refuses the month after the current one on the last night of November in Recife", async () => {
    const { service } = detailServiceAt(Date.parse("2026-12-01T02:00:00Z"));

    await expect(
      service.monthlyRevenueDetail("2026-12"),
    ).rejects.toBeInstanceOf(MonthNotAvailableError);
  });

  it("answers the first month of the series with its categories", async () => {
    const { service, repository } = detailServiceAt(SUNDAY_06_DEC_RECIFE);

    await expect(service.monthlyRevenueDetail("2025-01")).resolves.toEqual({
      month: "2025-01",
      totalCents: 0,
      bySeller: [],
      byCategory: [],
    });
    expect(repository.readMonthDetail).toHaveBeenCalledWith(
      { start: "2025-01-01", end: "2025-01-31" },
      { categories: true },
    );
  });

  it("refuses a month before 2026-10 without spreadsheet history, naming 2026-10, without reading revenue", async () => {
    const { service, repository } = detailServiceAt(
      SUNDAY_06_DEC_RECIFE,
      [],
      [],
      null,
    );

    const failure: unknown = await service
      .monthlyRevenueDetail("2026-09")
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(MonthNotAvailableError);
    expect((failure as Error).message).toBe(
      "Revenue is available only for months from 2026-10 to 2026-12.",
    );
    expect(repository.readMonthDetail).not.toHaveBeenCalled();
  });

  it("refuses the month before the first loaded receivable and answers the month that holds it", async () => {
    const { service, repository } = detailServiceAt(
      SUNDAY_06_DEC_RECIFE,
      [],
      [],
      "2026-03-05",
    );

    await expect(service.monthlyRevenueDetail("2026-02")).rejects.toThrow(
      "Revenue is available only for months from 2026-03 to 2026-12.",
    );
    await expect(service.monthlyRevenueDetail("2026-03")).resolves.toEqual({
      month: "2026-03",
      totalCents: 0,
      bySeller: [],
      byCategory: [],
    });
    expect(repository.readMonthDetail).toHaveBeenCalledOnce();
  });

  it("answers the current month, which is in the ERP period, without categories", async () => {
    const { service, repository } = detailServiceAt(SUNDAY_06_DEC_RECIFE, [
      { seller: "Carla Menezes", totalCents: 1_500 },
    ]);

    await expect(service.monthlyRevenueDetail("2026-12")).resolves.toEqual({
      month: "2026-12",
      totalCents: 1_500,
      bySeller: [{ seller: "Carla Menezes", totalCents: 1_500 }],
      byCategory: null,
    });
    expect(repository.readMonthDetail).toHaveBeenCalledWith(
      { start: "2026-12-01", end: "2026-12-31" },
      { categories: false },
    );
  });
});

describe("month detail by seller", () => {
  it("orders the sellers by amount and then by name, adding up to the total", async () => {
    const { service, repository } = detailServiceAt(
      SUNDAY_06_DEC_RECIFE,
      [
        { seller: "Patrícia Lins", totalCents: 8_120_000 },
        { seller: "Juliana Freitas", totalCents: 9_640_000 },
        { seller: "Carla Menezes", totalCents: 8_120_000 },
      ],
      [{ number: 1, amountCents: 25_880_000, category: "Cabos", itemCents: 1 }],
    );

    const detail = await service.monthlyRevenueDetail("2026-03");

    expect(detail.totalCents).toBe(25_880_000);
    expect(detail.bySeller).toEqual([
      { seller: "Juliana Freitas", totalCents: 9_640_000 },
      { seller: "Carla Menezes", totalCents: 8_120_000 },
      { seller: "Patrícia Lins", totalCents: 8_120_000 },
    ]);
    expect(repository.readMonthDetail).toHaveBeenCalledWith(
      { start: "2026-03-01", end: "2026-03-31" },
      { categories: true },
    );
  });

  it("answers the ERP month of October 2026 with sellers and without categories", async () => {
    const { service, repository } = detailServiceAt(SUNDAY_06_DEC_RECIFE, [
      { seller: "Juliana Freitas", totalCents: 39_815_000 },
    ]);

    const detail = await service.monthlyRevenueDetail("2026-10");

    expect(detail).toEqual({
      month: "2026-10",
      totalCents: 39_815_000,
      bySeller: [{ seller: "Juliana Freitas", totalCents: 39_815_000 }],
      byCategory: null,
    });
    expect(repository.readMonthDetail).toHaveBeenCalledWith(
      { start: "2026-10-01", end: "2026-10-31" },
      { categories: false },
    );
  });

  it("keeps a seller whose month adds up to a negative amount, so the total matches the series", async () => {
    const { service } = detailServiceAt(SUNDAY_06_DEC_RECIFE, [
      { seller: "Carla Menezes", totalCents: -200 },
      { seller: "Patrícia Lins", totalCents: 0 },
      { seller: "Juliana Freitas", totalCents: 1_000 },
    ]);

    const detail = await service.monthlyRevenueDetail("2026-11");

    expect(detail).toEqual({
      month: "2026-11",
      totalCents: 800,
      bySeller: [
        { seller: "Juliana Freitas", totalCents: 1_000 },
        { seller: "Carla Menezes", totalCents: -200 },
      ],
      byCategory: null,
    });
  });
});

describe("month detail by product category", () => {
  it("splits a receivable among its order categories in whole cents", async () => {
    const detail = await marchDetail([
      { number: 1, amountCents: 10_001, category: "Cabos", itemCents: 6_000 },
      {
        number: 1,
        amountCents: 10_001,
        category: "Disjuntores",
        itemCents: 4_000,
      },
    ]);

    expect(detail.byCategory).toEqual([
      { category: "Cabos", totalCents: 6_001 },
      { category: "Disjuntores", totalCents: 4_000 },
    ]);
  });

  it("gives the rounding cent to the first category by name on a tie", async () => {
    const detail = await marchDetail([
      { number: 1, amountCents: 100, category: "Tomadas", itemCents: 1 },
      { number: 1, amountCents: 100, category: "Cabos", itemCents: 1 },
      { number: 1, amountCents: 100, category: "Disjuntores", itemCents: 1 },
    ]);

    expect(detail.byCategory).toEqual([
      { category: "Cabos", totalCents: 34 },
      { category: "Disjuntores", totalCents: 33 },
      { category: "Tomadas", totalCents: 33 },
    ]);
  });

  it("gives the rounding cent to the largest category, not the first by name", async () => {
    const detail = await marchDetail([
      { number: 1, amountCents: 1_000, category: "Cabos", itemCents: 1 },
      { number: 1, amountCents: 1_000, category: "Tomadas", itemCents: 2 },
    ]);

    expect(detail.byCategory).toEqual([
      { category: "Tomadas", totalCents: 667 },
      { category: "Cabos", totalCents: 333 },
    ]);
  });

  it("counts under Sem categoria a receivable without items, an unknown product and items worth zero", async () => {
    const detail = await marchDetail([
      { number: 1, amountCents: 500, category: null, itemCents: 0 },
      { number: 2, amountCents: 1_000, category: "Cabos", itemCents: 300 },
      { number: 2, amountCents: 1_000, category: null, itemCents: 100 },
      { number: 3, amountCents: 200, category: "Cabos", itemCents: 0 },
    ]);

    expect(detail.byCategory).toEqual([
      { category: "Sem categoria", totalCents: 950 },
      { category: "Cabos", totalCents: 750 },
    ]);
    expect(detail.totalCents).toBe(1_700);
  });

  it("adds the parts of several receivables and orders equal categories by name", async () => {
    const detail = await marchDetail([
      { number: 1, amountCents: 300, category: "Disjuntores", itemCents: 10 },
      { number: 2, amountCents: 200, category: "Cabos", itemCents: 10 },
      { number: 3, amountCents: 100, category: "Cabos", itemCents: 10 },
    ]);

    expect(detail.byCategory).toEqual([
      { category: "Cabos", totalCents: 300 },
      { category: "Disjuntores", totalCents: 300 },
    ]);
  });

  it("leaves out sellers and categories without revenue in the month", async () => {
    const { service } = detailServiceAt(
      SUNDAY_06_DEC_RECIFE,
      [
        { seller: "Juliana Freitas", totalCents: 300 },
        { seller: "Carla Menezes", totalCents: 0 },
      ],
      [
        { number: 1, amountCents: 300, category: "Cabos", itemCents: 10 },
        { number: 1, amountCents: 300, category: "Disjuntores", itemCents: 0 },
        { number: 2, amountCents: 0, category: "Tomadas", itemCents: 10 },
      ],
    );

    const detail = await service.monthlyRevenueDetail("2026-03");

    expect(detail.bySeller).toEqual([
      { seller: "Juliana Freitas", totalCents: 300 },
    ]);
    expect(detail.byCategory).toEqual([{ category: "Cabos", totalCents: 300 }]);
  });

  it("keeps large amounts exact", async () => {
    const detail = await marchDetail([
      {
        number: 1,
        amountCents: 2_147_483_647,
        category: "Disjuntores",
        itemCents: 1_000_000_384,
      },
      {
        number: 1,
        amountCents: 2_147_483_647,
        category: "Cabos",
        itemCents: 1_147_483_263,
      },
    ]);

    expect(detail.byCategory).toEqual([
      { category: "Cabos", totalCents: 1_147_483_263 },
      { category: "Disjuntores", totalCents: 1_000_000_384 },
    ]);
  });

  it("refuses a category sum beyond the exact integer range instead of rounding it", async () => {
    const { service } = detailServiceAt(
      SUNDAY_06_DEC_RECIFE,
      [{ seller: "Juliana Freitas", totalCents: Number.MAX_SAFE_INTEGER }],
      [1, 2].map((number) => ({
        number,
        amountCents: Number.MAX_SAFE_INTEGER,
        category: "Cabos",
        itemCents: 1,
      })),
    );

    await expect(service.monthlyRevenueDetail("2026-03")).rejects.toThrow(
      RangeError,
    );
  });

  it("refuses breakdowns that do not add up to the same total", async () => {
    const { service } = detailServiceAt(
      SUNDAY_06_DEC_RECIFE,
      [{ seller: "Juliana Freitas", totalCents: 1_000 }],
      [{ number: 1, amountCents: 900, category: "Cabos", itemCents: 1 }],
    );

    await expect(service.monthlyRevenueDetail("2026-03")).rejects.toThrow(
      "The month breakdowns do not add up to the same total.",
    );
  });
});
