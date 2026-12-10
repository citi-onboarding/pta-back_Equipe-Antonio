import { describe, expect, it, vi } from "vitest";

import {
  createMonitoringMetricsService,
  type MonitoringMetricsRepository,
  type MonitoringMetricsRows,
  PeriodNotAvailableError,
} from "./monitoring-metrics.service.js";

// 2026-12-09 09:00 in Recife: December is the current, partial month.
const NOW = Date.parse("2026-12-09T12:00:00Z");

function rows(overrides: Partial<MonitoringMetricsRows> = {}) {
  const base: MonitoringMetricsRows = {
    portalOrders: [],
    erpMonthCounts: [],
    erpCountState: null,
    credit: [],
    orderCorrections: [],
    contractCorrections: [],
    churnContacts: [],
    pendingFinanceNow: 0,
    lastErpSyncAt: null,
    measuredSince: {
      orders: "2026-10-01",
      orderImports: "2026-10-01",
      contractCorrections: "2026-10-01",
      churnContacts: "2026-10-01",
    },
  };
  return { ...base, ...overrides };
}

// Counting started before November and has reached January: November and
// December (as counts) are complete unless a reason says otherwise.
const countingSinceOctober = {
  countingStartedAt: new Date("2026-10-15T12:00:00Z"),
  countedThrough: new Date("2027-01-02T12:00:00Z"),
};

function serviceWith(
  data: MonitoringMetricsRows,
  {
    erpOrderWrites = "on",
    now = NOW,
  }: { erpOrderWrites?: "on" | "off"; now?: number } = {},
) {
  const repository: MonitoringMetricsRepository = {
    readMetrics: vi.fn().mockResolvedValue(data),
  };
  const service = createMonitoringMetricsService({
    repository,
    erpOrderWrites,
    now: () => now,
  });
  return { service, repository };
}

describe("monitoring metrics period", () => {
  it("defaults to the last closed month", async () => {
    const { service, repository } = serviceWith(rows());

    const result = await service.metrics();

    expect(result.from).toBe("2026-11");
    expect(result.to).toBe("2026-11");
    expect(result.months.map((month) => month.month)).toEqual(["2026-11"]);
    expect(result.months[0]?.coverage).toBe("complete");
    expect(repository.readMetrics).toHaveBeenCalledWith({
      from: "2026-11",
      to: "2026-11",
      today: "2026-12-09",
    });
  });

  it("lists the months in order, the current one partial", async () => {
    const { service } = serviceWith(rows());

    const result = await service.metrics({ from: "2026-10", to: "2026-12" });

    expect(
      result.months.map(({ month, coverage }) => ({ month, coverage })),
    ).toEqual([
      { month: "2026-10", coverage: "complete" },
      { month: "2026-11", coverage: "complete" },
      { month: "2026-12", coverage: "partial" },
    ]);
    expect(result.timezone).toBe("America/Recife");
    expect(result.generatedAt).toBe("2026-12-09T12:00:00.000Z");
  });

  it("follows Recife for the current month near midnight", async () => {
    // 2026-12-01 02:30Z is still 2026-11-30 in Recife.
    const { service } = serviceWith(rows(), {
      now: Date.parse("2026-12-01T02:30:00Z"),
    });

    const result = await service.metrics();

    expect(result.from).toBe("2026-10");
  });

  it("refuses a month after the current one, before reading", async () => {
    const { service, repository } = serviceWith(rows());

    await expect(
      service.metrics({ from: "2026-12", to: "2027-01" }),
    ).rejects.toBeInstanceOf(PeriodNotAvailableError);
    expect(repository.readMetrics).not.toHaveBeenCalled();
  });
});

describe("monitoring metrics portal share", () => {
  it("answers 5000 basis points for 10 portal orders over 20 ERP orders", async () => {
    const { service } = serviceWith(
      rows({
        portalOrders: [{ month: "2026-11", portalOrders: 10 }],
        erpMonthCounts: [
          {
            month: "2026-11",
            orders: 20,
            withPortalReference: 9,
            reason: null,
          },
        ],
        erpCountState: countingSinceOctober,
      }),
    );

    const [november] = (await service.metrics()).months;

    expect(november?.portalShare).toEqual({
      portalOrders: 10,
      erpOrders: 20,
      erpOrdersWithPortalReference: 9,
      shareBasisPoints: 5000,
      erpCoverage: "complete",
      reason: null,
    });
  });

  it("rounds the basis points down", async () => {
    const { service } = serviceWith(
      rows({
        portalOrders: [{ month: "2026-11", portalOrders: 1 }],
        erpMonthCounts: [
          { month: "2026-11", orders: 3, withPortalReference: 1, reason: null },
        ],
        erpCountState: countingSinceOctober,
      }),
    );

    const [november] = (await service.metrics()).months;

    expect(november?.portalShare?.shareBasisPoints).toBe(3333);
  });

  it("has no share and no ERP count before counting started", async () => {
    const { service } = serviceWith(
      rows({ portalOrders: [{ month: "2026-11", portalOrders: 10 }] }),
    );

    const [november] = (await service.metrics()).months;

    expect(november?.portalShare).toEqual({
      portalOrders: 10,
      erpOrders: null,
      erpOrdersWithPortalReference: null,
      shareBasisPoints: null,
      erpCoverage: "unavailable",
      reason: "erp_count_not_started",
    });
  });

  it("has no share for a month that ended before counting started", async () => {
    const { service } = serviceWith(
      rows({
        portalOrders: [{ month: "2026-10", portalOrders: 4 }],
        erpCountState: {
          countingStartedAt: new Date("2026-11-15T12:00:00Z"),
          countedThrough: new Date("2026-12-08T12:00:00Z"),
        },
      }),
    );

    const [october, november, december] = (
      await service.metrics({ from: "2026-10", to: "2026-12" })
    ).months;

    expect(october?.portalShare).toMatchObject({
      erpOrders: null,
      erpCoverage: "unavailable",
      reason: "erp_count_not_started",
    });
    // Counting started inside November: partial for ever.
    expect(november?.portalShare).toMatchObject({
      erpOrders: 0,
      erpCoverage: "partial",
      shareBasisPoints: null,
      reason: "erp_count_partial",
    });
    expect(december?.portalShare).toMatchObject({
      erpCoverage: "partial",
      reason: "erp_count_partial",
    });
  });

  it("keeps a month partial until the count reaches past its end", async () => {
    const counts = [
      { month: "2026-11", orders: 20, withPortalReference: 0, reason: null },
    ];
    const reachedEnd = serviceWith(
      rows({
        erpMonthCounts: counts,
        erpCountState: {
          countingStartedAt: new Date("2026-10-15T12:00:00Z"),
          // 2026-11-30T23:00 Recife: November has not ended in the count.
          countedThrough: new Date("2026-12-01T02:00:00Z"),
        },
      }),
    );
    const pastEnd = serviceWith(
      rows({
        erpMonthCounts: counts,
        erpCountState: {
          countingStartedAt: new Date("2026-10-15T12:00:00Z"),
          // 2026-12-01T00:00 Recife.
          countedThrough: new Date("2026-12-01T03:00:00Z"),
        },
      }),
    );

    const [before] = (await reachedEnd.service.metrics()).months;
    const [after] = (await pastEnd.service.metrics()).months;

    expect(before?.portalShare).toMatchObject({
      erpCoverage: "partial",
      reason: "erp_count_partial",
    });
    expect(after?.portalShare).toMatchObject({
      erpCoverage: "complete",
      reason: null,
    });
  });

  it.each([
    ["a zero count", 0, 0, "erp_count_zero"],
    ["a count below the portal", 8, 10, "erp_count_below_portal"],
  ] as const)(
    "has no share for %s",
    async (_label, erpOrders, portalOrders, reason) => {
      const { service } = serviceWith(
        rows({
          portalOrders: [{ month: "2026-11", portalOrders }],
          erpMonthCounts: [
            {
              month: "2026-11",
              orders: erpOrders,
              withPortalReference: 0,
              reason: null,
            },
          ],
          erpCountState: countingSinceOctober,
        }),
      );

      const [november] = (await service.metrics()).months;

      expect(november?.portalShare).toMatchObject({
        portalOrders,
        erpOrders,
        erpCoverage: "complete",
        shareBasisPoints: null,
        reason,
      });
    },
  );

  it.each([
    ["erp_order_listing_unordered"],
    ["erp_order_date_missing"],
  ] as const)(
    "keeps a month with the recorded reason %s partial",
    async (reason) => {
      const { service } = serviceWith(
        rows({
          portalOrders: [{ month: "2026-11", portalOrders: 10 }],
          erpMonthCounts: [
            { month: "2026-11", orders: 20, withPortalReference: 0, reason },
          ],
          erpCountState: countingSinceOctober,
        }),
      );

      const [november] = (await service.metrics()).months;

      expect(november?.portalShare).toMatchObject({
        erpOrders: 20,
        erpCoverage: "partial",
        shareBasisPoints: null,
        reason,
      });
    },
  );

  it("answers portal_writes_off first while sending is off, keeping the counts", async () => {
    const { service } = serviceWith(
      rows({
        portalOrders: [{ month: "2026-11", portalOrders: 10 }],
        erpMonthCounts: [
          {
            month: "2026-11",
            orders: 20,
            withPortalReference: 0,
            reason: "erp_order_date_missing",
          },
        ],
        erpCountState: countingSinceOctober,
      }),
      { erpOrderWrites: "off" },
    );

    const [october, november, december] = (
      await service.metrics({ from: "2026-10", to: "2026-12" })
    ).months;

    for (const month of [october, november, december]) {
      expect(month?.portalShare).toMatchObject({
        shareBasisPoints: null,
        reason: "portal_writes_off",
      });
    }
    expect(november?.portalShare).toMatchObject({
      portalOrders: 10,
      erpOrders: 20,
      erpCoverage: "partial",
    });
  });
});

describe("monitoring metrics blocks and measurement start", () => {
  it("fills the other blocks from the rows and zeros for months without rows", async () => {
    const { service } = serviceWith(
      rows({
        credit: [
          {
            month: "2026-11",
            blockedOrders: 1,
            approvedByFinance: 2,
            rejectedByFinance: 1,
            approvedByManager: 0,
            rejectedByManager: 1,
            decidedOrders: 3,
          },
        ],
        orderCorrections: [
          {
            month: "2026-11",
            orderDrafts: 1,
            orderFieldsExtracted: 6,
            orderFieldsCorrected: 3,
          },
        ],
        contractCorrections: [
          {
            month: "2026-11",
            contractsMeasured: 1,
            contractFieldsCorrected: 2,
            contractsNotMeasured: 1,
          },
        ],
        churnContacts: [
          {
            month: "2026-11",
            contactedCustomers: 3,
            returnedCustomers: 1,
            stillObserving: 1,
          },
        ],
        pendingFinanceNow: 2,
      }),
    );

    const result = await service.metrics({ from: "2026-10", to: "2026-11" });
    const [october, november] = result.months;

    expect(november).toMatchObject({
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
        contractsNotMeasured: 1,
      },
      churnContacts: {
        contactedCustomers: 3,
        returnedCustomers: 1,
        stillObserving: 1,
      },
    });
    expect(october).toMatchObject({
      credit: {
        blockedOrders: 0,
        decisions: {
          approvedByFinance: 0,
          rejectedByFinance: 0,
          approvedByManager: 0,
          rejectedByManager: 0,
        },
        decidedOrders: 0,
      },
      churnContacts: {
        contactedCustomers: 0,
        returnedCustomers: 0,
        stillObserving: 0,
      },
    });
    expect(result.pendingFinanceNow).toBe(2);
  });

  it("answers null blocks for months that ended before each source started", async () => {
    const { service } = serviceWith(
      rows({
        measuredSince: {
          orders: "2026-11-30",
          orderImports: null,
          contractCorrections: "2026-12-08",
          churnContacts: "2026-12-07",
        },
      }),
    );

    const [october, november, december] = (
      await service.metrics({ from: "2026-10", to: "2026-12" })
    ).months;

    expect(october).toMatchObject({
      portalShare: null,
      credit: null,
      triageCorrections: null,
      churnContacts: null,
    });
    expect(november?.portalShare).not.toBeNull();
    expect(november?.credit).not.toBeNull();
    expect(november?.triageCorrections).toBeNull();
    expect(november?.churnContacts).toBeNull();
    expect(december?.churnContacts).not.toBeNull();
    // Order imports were never measured: their fields stay null.
    expect(december?.triageCorrections).toEqual({
      orderDrafts: null,
      orderFieldsExtracted: null,
      orderFieldsCorrected: null,
      contractsMeasured: 0,
      contractFieldsProposed: 0,
      contractFieldsCorrected: 0,
      contractsNotMeasured: 0,
    });
  });

  it("answers every block null when nothing was ever stored", async () => {
    const { service } = serviceWith(
      rows({
        measuredSince: {
          orders: null,
          orderImports: null,
          contractCorrections: null,
          churnContacts: null,
        },
      }),
    );

    const result = await service.metrics({ from: "2026-11", to: "2026-12" });

    expect(result.measuredSince).toEqual({
      orders: null,
      erpOrderCount: null,
      orderImports: null,
      contractCorrections: null,
      churnContacts: null,
    });
    for (const month of result.months) {
      expect(month).toMatchObject({
        portalShare: null,
        credit: null,
        triageCorrections: null,
        churnContacts: null,
      });
    }
  });

  it("reports the counting position, the last round and the ERP count start", async () => {
    const { service } = serviceWith(
      rows({
        erpCountState: countingSinceOctober,
        lastErpSyncAt: new Date("2026-12-09T11:00:00Z"),
      }),
    );

    const result = await service.metrics();

    expect(result.erpCountedThrough).toBe("2027-01-02T12:00:00.000Z");
    expect(result.lastErpSyncAt).toBe("2026-12-09T11:00:00.000Z");
    expect(result.measuredSince.erpOrderCount).toBe("2026-10-15");
  });
});
