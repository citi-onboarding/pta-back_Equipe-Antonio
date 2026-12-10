import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../../shared/database/create-database.js";
import type {
  OrderStatus,
  Role,
} from "../../shared/database/generated/enums.js";
import { createMonitoringMetricsRepository } from "./monitoring-metrics.repository.js";

let postgres: TestPostgres | undefined;
let database: Database | undefined;

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

function connected(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

beforeEach(async () => {
  await connected().$executeRawUnsafe(
    `TRUNCATE order_status_changes, order_items, order_import_lines, contract_proposals,
      order_imports, orders, churn_contacts, receivables, history_receivables,
      erp_sync_status, products, customers, sessions, users CASCADE`,
  );
});

// Synthetic data only: no real customer, product or person.
async function user(role: Role): Promise<string> {
  const created = await connected().user.create({
    data: {
      email: `${role.toLowerCase()}-${randomUUID()}@example.com`,
      passwordHash: "not-used-by-these-tests",
      role,
      sellerCode: role === "SELLER" ? "Synthetic Seller" : null,
    },
  });
  return created.id;
}

async function customer(erpCode: string): Promise<void> {
  await connected().customer.create({
    data: {
      erpCode,
      companyName: `Synthetic ${erpCode}`,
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
}

async function product(erpCode: string): Promise<void> {
  await connected().product.create({
    data: {
      erpCode,
      description: `Synthetic ${erpCode}`,
      category: "Cabos",
      unit: "UN",
      listPriceCents: 1_000,
      active: true,
      erpUpdatedAt: new Date("2026-11-01T12:00:00Z"),
    },
  });
}

interface Fixture {
  seller: string;
  finance: string;
  manager: string;
}

async function fixture(): Promise<Fixture> {
  await customer("C0001");
  await product("P0001");
  await product("P0002");
  await product("P0003");
  return {
    seller: await user("SELLER"),
    finance: await user("FINANCE"),
    manager: await user("MANAGER"),
  };
}

/**
 * An order with its history: each step is [status, ISO instant, user]. The
 * order ends in the last status; it is created at the first instant.
 */
async function order(
  { seller }: Fixture,
  steps: [OrderStatus, string, string?][],
  productCodes: string[] = ["P0001"],
): Promise<string> {
  const [first] = steps;
  const last = steps.at(-1);
  if (first === undefined || last === undefined)
    throw new Error("An order needs at least one step.");
  const created = await connected().order.create({
    data: {
      customerCode: "C0001",
      createdByUserId: seller,
      sellerCode: "Synthetic Seller",
      status: last[0],
      createdAt: new Date(first[1]),
      items: {
        create: productCodes.map((productCode) => ({
          productCode,
          quantity: 1,
          unitPriceCents: 1_000,
          needsReview: false,
        })),
      },
    },
  });
  let previous: OrderStatus | null = null;
  for (const [status, at, by] of steps) {
    await connected().orderStatusChange.create({
      data: {
        orderId: created.id,
        fromStatus: previous,
        toStatus: status,
        changedByUserId: by ?? seller,
        changedAt: new Date(at),
      },
    });
    previous = status;
  }
  return created.id;
}

async function title(
  erpNumber: number,
  customerCode: string,
  issuedOn: string,
): Promise<void> {
  await connected().receivable.create({
    data: {
      erpNumber,
      customerCode,
      erpOrderNumber: erpNumber,
      installment: "1/1",
      amountCents: 10_000,
      issuedOn: new Date(`${issuedOn}T00:00:00Z`),
      dueOn: new Date(`${issuedOn}T00:00:00Z`),
      paidOn: null,
      status: "EM_ABERTO",
      erpUpdatedAt: new Date(`${issuedOn}T12:00:00Z`),
    },
  });
}

async function contact(
  customerCode: string,
  userId: string,
  contactedAt: string,
): Promise<void> {
  await connected().churnContact.create({
    data: { customerCode, userId, contactedAt: new Date(contactedAt) },
  });
}

function repository() {
  return createMonitoringMetricsRepository(connected());
}

describe("portal orders confirmed in the ERP", () => {
  it("counts distinct orders with an accepted send, once per order (T01, T02)", async () => {
    const people = await fixture();
    for (let index = 0; index < 8; index += 1)
      await order(people, [
        ["DRAFT", "2026-12-02T12:00:00Z"],
        ["SENDING", "2026-12-02T12:01:00Z"],
        ["SENT", "2026-12-02T12:02:00Z"],
      ]);
    // A retry after an error: one SENT row.
    await order(people, [
      ["DRAFT", "2026-12-03T12:00:00Z"],
      ["SENDING", "2026-12-03T12:01:00Z"],
      ["SEND_ERROR", "2026-12-03T12:02:00Z"],
      ["SENDING", "2026-12-03T13:00:00Z"],
      ["SENT", "2026-12-03T13:01:00Z"],
    ]);
    // Three items and two billed titles: still one order.
    await order(
      people,
      [
        ["DRAFT", "2026-12-04T12:00:00Z"],
        ["SENDING", "2026-12-04T12:01:00Z"],
        ["SENT", "2026-12-04T12:02:00Z"],
      ],
      ["P0001", "P0002", "P0003"],
    );
    await title(9001, "C0001", "2026-12-05");
    await title(9002, "C0001", "2026-12-06");
    // Uncertain, still sending, or approved without a send: not counted.
    await order(people, [
      ["DRAFT", "2026-12-05T12:00:00Z"],
      ["SENDING", "2026-12-05T12:01:00Z"],
      ["SEND_ERROR", "2026-12-05T12:02:00Z"],
    ]);
    await order(people, [
      ["DRAFT", "2026-12-05T12:00:00Z"],
      ["SENDING", "2026-12-05T12:01:00Z"],
    ]);
    await order(people, [
      ["DRAFT", "2026-12-05T12:00:00Z"],
      ["AWAITING_FINANCE", "2026-12-05T12:01:00Z"],
      ["APPROVED", "2026-12-05T13:00:00Z", people.finance],
    ]);

    const rows = await repository().readMetrics({
      from: "2026-12",
      to: "2026-12",
      today: "2026-12-09",
    });

    expect(rows.portalOrders).toEqual([{ month: "2026-12", portalOrders: 10 }]);
  });

  it("attributes a send to its Recife month (T05)", async () => {
    const people = await fixture();
    // 2026-11-30 23:30 in Recife.
    await order(people, [
      ["DRAFT", "2026-12-01T02:00:00Z"],
      ["SENDING", "2026-12-01T02:29:00Z"],
      ["SENT", "2026-12-01T02:30:00Z"],
    ]);
    // 2026-12-01 00:00 in Recife.
    await order(people, [
      ["DRAFT", "2026-12-01T02:50:00Z"],
      ["SENDING", "2026-12-01T02:59:00Z"],
      ["SENT", "2026-12-01T03:00:00Z"],
    ]);

    const rows = await repository().readMetrics({
      from: "2026-11",
      to: "2026-12",
      today: "2026-12-09",
    });

    expect(rows.portalOrders).toEqual([
      { month: "2026-11", portalOrders: 1 },
      { month: "2026-12", portalOrders: 1 },
    ]);
  });

  it("reads only the asked period", async () => {
    const people = await fixture();
    await order(people, [
      ["DRAFT", "2026-10-02T12:00:00Z"],
      ["SENDING", "2026-10-02T12:01:00Z"],
      ["SENT", "2026-10-02T12:02:00Z"],
    ]);

    const rows = await repository().readMetrics({
      from: "2026-11",
      to: "2026-12",
      today: "2026-12-09",
    });

    expect(rows.portalOrders).toEqual([]);
  });
});

describe("credit blocks and finance decisions", () => {
  it("counts blocked orders once, decisions per event and by role (T04)", async () => {
    const people = await fixture();
    // Blocked, back to draft (S3-12) and blocked again.
    await order(people, [
      ["DRAFT", "2026-12-02T12:00:00Z"],
      ["CREDIT_BLOCKED", "2026-12-02T12:01:00Z"],
      ["DRAFT", "2026-12-02T13:00:00Z"],
      ["CREDIT_BLOCKED", "2026-12-02T13:01:00Z"],
    ]);
    await order(people, [
      ["DRAFT", "2026-12-03T12:00:00Z"],
      ["AWAITING_FINANCE", "2026-12-03T12:01:00Z"],
      ["APPROVED", "2026-12-03T14:00:00Z", people.finance],
    ]);
    await order(people, [
      ["DRAFT", "2026-12-03T12:00:00Z"],
      ["AWAITING_FINANCE", "2026-12-03T12:01:00Z"],
      ["REJECTED", "2026-12-03T14:00:00Z", people.manager],
    ]);
    // Rejected, back to draft, then approved.
    await order(people, [
      ["DRAFT", "2026-12-04T12:00:00Z"],
      ["AWAITING_FINANCE", "2026-12-04T12:01:00Z"],
      ["REJECTED", "2026-12-04T14:00:00Z", people.finance],
      ["DRAFT", "2026-12-04T15:00:00Z"],
      ["AWAITING_FINANCE", "2026-12-04T15:01:00Z"],
      ["APPROVED", "2026-12-04T16:00:00Z", people.finance],
    ]);
    // Waiting now: one since November, one since December.
    await order(people, [
      ["DRAFT", "2026-11-20T12:00:00Z"],
      ["AWAITING_FINANCE", "2026-11-20T12:01:00Z"],
    ]);
    await order(people, [
      ["DRAFT", "2026-12-05T12:00:00Z"],
      ["AWAITING_FINANCE", "2026-12-05T12:01:00Z"],
    ]);

    const rows = await repository().readMetrics({
      from: "2026-11",
      to: "2026-12",
      today: "2026-12-09",
    });

    expect(rows.credit).toEqual([
      {
        month: "2026-12",
        blockedOrders: 1,
        approvedByFinance: 2,
        rejectedByFinance: 1,
        approvedByManager: 0,
        rejectedByManager: 1,
        decidedOrders: 3,
      },
    ]);
    expect(rows.pendingFinanceNow).toBe(2);
  });

  it("does not count a block that keeps the draft (T04)", async () => {
    const people = await fixture();
    // Blocked by the credit limit alone.
    await order(people, [
      ["DRAFT", "2026-12-02T12:00:00Z"],
      ["CREDIT_BLOCKED", "2026-12-02T12:01:00Z"],
    ]);
    // Refused for an overdue title: the order stays in draft, no event.
    await order(people, [["DRAFT", "2026-12-03T12:00:00Z"]]);

    const rows = await repository().readMetrics({
      from: "2026-12",
      to: "2026-12",
      today: "2026-12-09",
    });

    expect(rows.credit).toEqual([
      expect.objectContaining({ month: "2026-12", blockedOrders: 1 }),
    ]);
  });
});

describe("churn contacts and later purchases", () => {
  it("counts a return only after the contact day, within 90 days (T08)", async () => {
    const people = await fixture();
    // A: bought before the contact. B: on the contact day. C: the day after.
    await contact("CA", people.seller, "2026-12-03T15:00:00Z");
    await title(1, "CA", "2026-12-01");
    await contact("CB", people.seller, "2026-12-03T15:00:00Z");
    await title(2, "CB", "2026-12-03");
    await contact("CC", people.seller, "2026-12-03T15:00:00Z");
    await title(3, "CC", "2026-12-04");
    // D: contacted twice, no purchase, 90 days not over.
    await contact("CD", people.manager, "2026-11-29T15:00:00Z");
    await contact("CD", people.seller, "2026-12-02T15:00:00Z");
    await contact("CD", people.seller, "2026-12-06T15:00:00Z");
    // E: contacted in October, bought 91 days later: not returned, 90 days over.
    await contact("CE", people.seller, "2026-09-01T15:00:00Z");
    await title(4, "CE", "2026-12-01");

    const rows = await repository().readMetrics({
      from: "2026-09",
      to: "2026-12",
      today: "2026-12-09",
    });

    expect(rows.churnContacts).toEqual([
      {
        month: "2026-09",
        contactedCustomers: 1,
        returnedCustomers: 0,
        stillObserving: 0,
      },
      {
        month: "2026-11",
        contactedCustomers: 1,
        returnedCustomers: 0,
        stillObserving: 1,
      },
      {
        month: "2026-12",
        contactedCustomers: 4,
        returnedCustomers: 1,
        stillObserving: 3,
      },
    ]);
  });

  it("uses the Recife date of the contact", async () => {
    const people = await fixture();
    // 2026-12-03 22:00 in Recife, already 12-04 in UTC; title on 12-04.
    await contact("CF", people.seller, "2026-12-04T01:00:00Z");
    await title(5, "CF", "2026-12-04");

    const rows = await repository().readMetrics({
      from: "2026-12",
      to: "2026-12",
      today: "2026-12-09",
    });

    expect(rows.churnContacts).toEqual([
      {
        month: "2026-12",
        contactedCustomers: 1,
        returnedCustomers: 1,
        stillObserving: 0,
      },
    ]);
  });
});

describe("measurement start and synchronization", () => {
  it("answers null starts and no rows without data (T09)", async () => {
    const rows = await repository().readMetrics({
      from: "2026-12",
      to: "2026-12",
      today: "2026-12-09",
    });

    expect(rows).toMatchObject({
      portalOrders: [],
      credit: [],
      churnContacts: [],
      pendingFinanceNow: 0,
      lastErpSyncAt: null,
      measuredSince: {
        orders: null,
        orderImports: null,
        contractCorrections: null,
        churnContacts: null,
      },
    });
  });

  it("answers the Recife date of the first record of each source (T09)", async () => {
    const people = await fixture();
    // 2026-11-30 22:00 in Recife.
    const first = await order(people, [["DRAFT", "2026-12-01T01:00:00Z"]]);
    await order(people, [["DRAFT", "2026-12-05T12:00:00Z"]]);
    await connected().orderImport.create({
      data: {
        triageDocumentId: randomUUID(),
        orderId: first,
        claimToken: randomUUID(),
        claimedAt: new Date("2026-12-08T12:00:00Z"),
        completedAt: new Date("2026-12-08T12:00:01Z"),
      },
    });
    await contact("CA", people.seller, "2026-12-07T12:00:00Z");
    await contact("CB", people.seller, "2026-12-08T12:00:00Z");
    await connected().erpSyncStatus.create({
      data: {
        lastSucceededAt: new Date("2026-12-09T11:00:00Z"),
        lastAttemptAt: new Date("2026-12-09T11:00:00Z"),
        lastOutcome: "completed",
      },
    });

    const rows = await repository().readMetrics({
      from: "2026-12",
      to: "2026-12",
      today: "2026-12-09",
    });

    expect(rows.measuredSince).toEqual({
      orders: "2026-11-30",
      orderImports: "2026-12-08",
      contractCorrections: null,
      churnContacts: "2026-12-07",
    });
    expect(rows.lastErpSyncAt).toEqual(new Date("2026-12-09T11:00:00Z"));
  });
});

describe("triage corrections", () => {
  async function pdfOrder(
    people: Fixture,
    statuses: [OrderStatus, string][],
    items: { productCode: string; quantity: number }[],
    lines: { productCode: string | null; quantity: number | null }[],
  ): Promise<string> {
    const id = await order(people, statuses, []);
    for (const item of items)
      await connected().orderItem.create({
        data: {
          orderId: id,
          productCode: item.productCode,
          quantity: item.quantity,
          unitPriceCents: 1_000,
          needsReview: false,
        },
      });
    const triageDocumentId = randomUUID();
    await connected().orderImport.create({
      data: {
        triageDocumentId,
        orderId: id,
        claimToken: randomUUID(),
        claimedAt: new Date("2026-12-01T12:00:00Z"),
        completedAt: new Date("2026-12-01T12:00:01Z"),
      },
    });
    for (const [index, line] of lines.entries())
      await connected().orderImportLine.create({
        data: {
          orderId: id,
          triageDocumentId,
          lineNumber: index + 1,
          productCode: line.productCode,
          quantity: line.quantity,
          status: line.productCode === null ? "not_found" : "matched",
        },
      });
    return id;
  }

  it("counts the extracted fields a person corrected before the order left draft (T06)", async () => {
    const people = await fixture();
    await product("P0004");
    // P0001 replaced by P0004, P0002's quantity changed, P0003 kept; one
    // line without a product is not an extracted field.
    await pdfOrder(
      people,
      [
        ["DRAFT", "2026-12-02T12:00:00Z"],
        ["SENDING", "2026-12-02T13:00:00Z"],
        ["SENT", "2026-12-02T13:01:00Z"],
      ],
      [
        { productCode: "P0004", quantity: 2 },
        { productCode: "P0002", quantity: 5 },
        { productCode: "P0003", quantity: 1 },
      ],
      [
        { productCode: "P0001", quantity: 2 },
        { productCode: "P0002", quantity: 3 },
        { productCode: "P0003", quantity: 1 },
        { productCode: null, quantity: null },
      ],
    );
    // Still in draft: not counted.
    await pdfOrder(
      people,
      [["DRAFT", "2026-12-03T12:00:00Z"]],
      [{ productCode: "P0001", quantity: 9 }],
      [{ productCode: "P0001", quantity: 1 }],
    );

    const rows = await repository().readMetrics({
      from: "2026-12",
      to: "2026-12",
      today: "2026-12-09",
    });

    expect(rows.orderCorrections).toEqual([
      {
        month: "2026-12",
        orderDrafts: 1,
        orderFieldsExtracted: 6,
        orderFieldsCorrected: 3,
      },
    ]);
    // Counts only: no product code or quantity of the order.
    expect(JSON.stringify(rows)).not.toMatch(/P000\d/);
  });

  it("counts measured and unmeasured contract confirmations by month (T07)", async () => {
    const people = await fixture();
    const proposal = async (
      decidedAt: string | null,
      correctedFields: number | null,
    ) => {
      const created = await connected().contractProposal.create({
        data: {
          triageDocumentId: randomUUID(),
          customerCode: "C0001",
          status: decidedAt === null ? "pending" : "confirmed",
          createdByUserId: people.manager,
          decidedByUserId: decidedAt === null ? null : people.manager,
          decidedAt: decidedAt === null ? null : new Date(decidedAt),
        },
      });
      await connected().$executeRaw`
        UPDATE contract_proposals SET corrected_fields = ${correctedFields}
         WHERE id = ${created.id}::uuid`;
    };
    // Confirmed before corrections were recorded.
    await proposal("2026-12-04T12:00:00Z", null);
    await proposal("2026-12-05T12:00:00Z", 2);
    await proposal("2026-12-06T12:00:00Z", 0);
    await proposal(null, null);

    const rows = await repository().readMetrics({
      from: "2026-12",
      to: "2026-12",
      today: "2026-12-09",
    });

    expect(rows.contractCorrections).toEqual([
      {
        month: "2026-12",
        contractsMeasured: 2,
        contractFieldsCorrected: 2,
        contractsNotMeasured: 1,
      },
    ]);
    expect(rows.measuredSince.contractCorrections).toBe("2026-12-05");
  });
});
