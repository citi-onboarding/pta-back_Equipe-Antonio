import { describe, expect, it, vi } from "vitest";

import {
  createChurnRiskService,
  type ChurnCustomerRow,
  type ChurnRiskSnapshot,
} from "./churn-risk.service.js";

// 2026-12-07 in Recife.
const NOW = new Date("2026-12-07T15:00:00Z");
const manager = { id: "manager-id", role: "MANAGER" as const };
const seller = { id: "seller-id", role: "SELLER" as const };

function customer(
  customerCode: string,
  overrides: Partial<ChurnCustomerRow> = {},
): ChurnCustomerRow {
  return {
    customerCode,
    companyName: `Synthetic ${customerCode}`,
    seller: "Seller One",
    segment: "Revenda",
    lastPurchaseOn: "2026-09-20",
    revenue12mCents: 1_000,
    contactedAt: null,
    score: null,
    ...overrides,
  };
}

function scored(
  customerCode: string,
  band: "high" | "medium" | "low",
  overrides: Partial<ChurnCustomerRow> = {},
): ChurnCustomerRow {
  return customer(customerCode, {
    score: { band, mainReason: `Reason ${customerCode}` },
    ...overrides,
  });
}

function serviceWith(snapshot: ChurnRiskSnapshot, now = NOW) {
  const readRisk = vi.fn().mockResolvedValue(snapshot);
  return {
    readRisk,
    service: createChurnRiskService(
      { readRisk, recordContact: vi.fn(), clearContact: vi.fn() },
      () => now,
    ),
  };
}

const byDays = (customers: ChurnCustomerRow[]) => ({
  modelScoredOn: null,
  customers,
});

const codesOf = (list: { customers: { customerCode: string }[] }) =>
  list.customers.map((entry) => entry.customerCode);

describe("churn risk list by the days rule (T02)", () => {
  it("cuts at 30, 60 and 90 days and orders by band and last purchase", async () => {
    const { service } = serviceWith(
      byDays([
        customer("D29", { lastPurchaseOn: "2026-11-08" }),
        customer("D30", { lastPurchaseOn: "2026-11-07" }),
        customer("D59", { lastPurchaseOn: "2026-10-09" }),
        customer("D60", { lastPurchaseOn: "2026-10-08" }),
        customer("D89", { lastPurchaseOn: "2026-09-09" }),
        customer("D90", { lastPurchaseOn: "2026-09-08" }),
        customer("D95", { lastPurchaseOn: "2026-09-03" }),
        customer("NEVER", { lastPurchaseOn: null }),
      ]),
    );

    const list = await service.list(manager, {});

    expect(list).toMatchObject({
      asOf: "2026-12-07",
      source: "days_rule",
      scoredOn: "2026-12-07",
      counts: { high: 2, medium: 2 },
    });
    expect(
      list.customers.map((entry) => [
        entry.customerCode,
        entry.band,
        entry.mainReason,
      ]),
    ).toEqual([
      ["D89", "high", "Sem comprar há 89 dias"],
      ["D60", "high", "Sem comprar há 60 dias"],
      ["D59", "medium", "Sem comprar há 59 dias"],
      ["D30", "medium", "Sem comprar há 30 dias"],
    ]);
  });

  it("returns the contract fields, with the contact time in ISO form", async () => {
    const { service } = serviceWith(
      byDays([
        customer("C1", {
          contactedAt: new Date("2026-12-01T13:30:00Z"),
          revenue12mCents: 4_820_000,
        }),
      ]),
    );

    const list = await service.list(manager, {});

    expect(list.customers).toStrictEqual([
      {
        customerCode: "C1",
        companyName: "Synthetic C1",
        seller: "Seller One",
        segment: "Revenda",
        band: "high",
        mainReason: "Sem comprar há 78 dias",
        lastPurchaseOn: "2026-09-20",
        revenue12mCents: 4_820_000,
        contactedAt: "2026-12-01T13:30:00.000Z",
      },
    ]);
  });

  it("counts the days on the Recife calendar at 22:00 (T14)", async () => {
    // 2026-12-08 01:00 UTC is still 2026-12-07 in Recife.
    const { service, readRisk } = serviceWith(
      byDays([customer("D59", { lastPurchaseOn: "2026-10-09" })]),
      new Date("2026-12-08T01:00:00Z"),
    );

    const list = await service.list(manager, {});

    expect(list.asOf).toBe("2026-12-07");
    expect(list.customers[0]).toMatchObject({
      band: "medium",
      mainReason: "Sem comprar há 59 dias",
    });
    expect(readRisk).toHaveBeenCalledWith({ asOf: "2026-12-07" });
  });
});

describe("churn risk list by the model (T04)", () => {
  it("serves the stored band and reason and leaves out low and unscored customers", async () => {
    const { service } = serviceWith({
      modelScoredOn: "2026-12-01",
      customers: [
        scored("HIGH", "high", { lastPurchaseOn: "2026-12-06" }),
        scored("MEDIUM", "medium"),
        scored("LOW", "low"),
        customer("UNSCORED"),
      ],
    });

    const list = await service.list(manager, {});

    expect(list).toMatchObject({
      source: "model",
      scoredOn: "2026-12-01",
      counts: { high: 1, medium: 1 },
    });
    expect(
      list.customers.map((entry) => [
        entry.customerCode,
        entry.band,
        entry.mainReason,
      ]),
    ).toEqual([
      ["HIGH", "high", "Reason HIGH"],
      ["MEDIUM", "medium", "Reason MEDIUM"],
    ]);
  });

  it("stays on the model when no customer of the caller has a score (T06)", async () => {
    const { service } = serviceWith({
      modelScoredOn: "2026-12-01",
      customers: [customer("UNSCORED")],
    });

    await expect(service.list(seller, {})).resolves.toEqual({
      asOf: "2026-12-07",
      source: "model",
      scoredOn: "2026-12-01",
      counts: { high: 0, medium: 0 },
      customers: [],
    });
  });
});

describe("churn risk list order (T17)", () => {
  it("orders by band, oldest purchase, larger revenue and code, with no purchase last", async () => {
    const { service } = serviceWith({
      modelScoredOn: "2026-12-01",
      customers: [
        scored("MEDIUM-OLD", "medium", { lastPurchaseOn: "2025-01-01" }),
        scored("NEVER", "high", { lastPurchaseOn: null, revenue12mCents: 0 }),
        scored("b", "high", { revenue12mCents: 500 }),
        scored("RECENT", "high", { lastPurchaseOn: "2026-11-30" }),
        scored("a", "high", { revenue12mCents: 500 }),
        scored("B", "high", { revenue12mCents: 500 }),
        scored("RICH", "high", { revenue12mCents: 900 }),
      ],
    });

    const list = await service.list(manager, {});

    expect(codesOf(list)).toEqual([
      "RICH",
      "B",
      "a",
      "b",
      "RECENT",
      "NEVER",
      "MEDIUM-OLD",
    ]);
  });
});

describe("churn risk list filters (T05)", () => {
  const snapshot = {
    modelScoredOn: "2026-12-01",
    customers: [scored("HIGH", "high"), scored("MEDIUM", "medium")],
  };

  it("filters the customers by band but not the counts", async () => {
    const { service } = serviceWith(snapshot);

    const list = await service.list(manager, { band: "medium" });

    expect(codesOf(list)).toEqual(["MEDIUM"]);
    expect(list.counts).toEqual({ high: 1, medium: 1 });
  });

  it("asks storage for the seller and segment filters", async () => {
    const { service, readRisk } = serviceWith(snapshot);

    await service.list(manager, {
      seller: "Seller One",
      segment: "Revenda",
      band: "high",
    });

    expect(readRisk).toHaveBeenCalledWith({
      asOf: "2026-12-07",
      seller: "Seller One",
      segment: "Revenda",
    });
  });

  it("restricts a seller to the own user, whatever the filter (T06)", async () => {
    const { service, readRisk } = serviceWith(snapshot);

    await service.list(seller, { seller: "Someone Else" });

    expect(readRisk).toHaveBeenCalledWith({
      asOf: "2026-12-07",
      sellerUserId: "seller-id",
      seller: "Someone Else",
    });
  });
});
