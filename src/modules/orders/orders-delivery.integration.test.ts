import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import {
  createDatabase,
  type Database,
} from "../../shared/database/create-database.js";
import type { OrderStatus } from "../../shared/database/generated/enums.js";
import { createOrdersDeliveryRepository } from "./orders-delivery.repository.js";

let postgres: TestPostgres | undefined;
let database: Database | undefined;
let sellerId = "";
let financeId = "";

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
});

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
});

function db(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

const repository = () => createOrdersDeliveryRepository(db());

const claimedAt = new Date("2026-12-04T15:00:00.000Z");
const later = (ms: number) => new Date(claimedAt.getTime() + ms);

beforeEach(async () => {
  await db().$executeRawUnsafe(
    "TRUNCATE order_status_changes, order_items, orders, receivables, customers, products, users CASCADE",
  );
  const seller = await db().user.create({
    data: {
      email: "seller@example.com",
      passwordHash: "x",
      role: "SELLER",
      sellerCode: "Patrícia Lins",
    },
  });
  const finance = await db().user.create({
    data: { email: "finance@example.com", passwordHash: "x", role: "FINANCE" },
  });
  sellerId = seller.id;
  financeId = finance.id;
  await db().customer.create({
    data: {
      erpCode: "C0010",
      companyName: "Synthetic customer",
      cnpj: "00000000000191",
      city: "Recife",
      state: "PE",
      segment: "Construtoras",
      creditLimitCents: 2_000_000,
      sellerCode: "Patrícia Lins",
      registeredOn: new Date("2026-10-01T00:00:00Z"),
      status: "ATIVO",
      erpUpdatedAt: claimedAt,
    },
  });
  for (const erpCode of ["P00012", "P00099"]) {
    await db().product.create({
      data: {
        erpCode,
        description: `Product ${erpCode}`,
        category: "Cabos",
        unit: "UN",
        listPriceCents: 1_000,
        active: true,
        erpUpdatedAt: claimedAt,
      },
    });
  }
});

/** An order of 2 x P00012 at 1890 and 1 x P00099 at 500, total 4280. */
async function insertOrder(
  status: OrderStatus,
  {
    history = [],
    erpOrderNumber,
  }: { history?: OrderStatus[]; erpOrderNumber?: number } = {},
) {
  const order = await db().order.create({
    data: {
      customerCode: "C0010",
      createdByUserId: sellerId,
      sellerCode: "Patrícia Lins",
      status,
      totalCents: 4_280,
      updatedAt: claimedAt,
      ...(erpOrderNumber === undefined ? {} : { erpOrderNumber }),
      items: {
        create: [
          {
            productCode: "P00099",
            quantity: 1,
            unitPriceCents: 500,
            needsReview: false,
          },
          {
            productCode: "P00012",
            quantity: 2,
            unitPriceCents: 1_890,
            needsReview: false,
          },
        ],
      },
    },
  });
  for (const toStatus of history) {
    await db().orderStatusChange.create({
      data: {
        orderId: order.id,
        toStatus,
        changedByUserId: sellerId,
        changedAt: claimedAt,
      },
    });
  }
  return order.id;
}

async function read(id: string) {
  const order = await db().order.findUniqueOrThrow({
    where: { id },
    include: {
      items: { orderBy: { productCode: "asc" } },
      statusChanges: { orderBy: { id: "asc" } },
    },
  });
  return {
    status: order.status,
    erpOrderNumber: order.erpOrderNumber,
    totalCents: order.totalCents,
    updatedAt: order.updatedAt,
    items: order.items.map((item) => [
      item.productCode,
      item.quantity,
      item.unitPriceCents,
    ]),
    history: order.statusChanges.map((change) => ({
      from: change.fromStatus,
      to: change.toStatus,
      by: change.changedByUserId,
      at: change.changedAt,
      note: change.note,
    })),
  };
}

async function failingHistory(run: () => Promise<void>) {
  await db().$executeRawUnsafe(`
    CREATE FUNCTION fail_delivery_audit() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'synthetic-database-secret'; END;
    $$ LANGUAGE plpgsql`);
  await db().$executeRawUnsafe(`
    CREATE TRIGGER fail_delivery_audit BEFORE INSERT ON order_status_changes
    FOR EACH ROW EXECUTE FUNCTION fail_delivery_audit()`);
  try {
    await run();
  } finally {
    await db().$executeRawUnsafe(
      "DROP TRIGGER fail_delivery_audit ON order_status_changes",
    );
    await db().$executeRawUnsafe("DROP FUNCTION fail_delivery_audit()");
  }
}

describe("send snapshot", () => {
  it("reads the stored content, the claim time and how often a send failed", async () => {
    const id = await insertOrder("SENDING", {
      history: ["DRAFT", "SENDING", "SEND_ERROR", "SENDING"],
    });

    await expect(repository().readSendSnapshot(id)).resolves.toEqual({
      status: "SENDING",
      customerCode: "C0010",
      erpOrderNumber: null,
      items: [
        { productCode: "P00012", quantity: 2, unitPriceCents: 1_890 },
        { productCode: "P00099", quantity: 1, unitPriceCents: 500 },
      ],
      totalCents: 4_280,
      claimedAt,
      firstSendingAt: claimedAt,
      sendErrorCount: 1,
    });
  });

  // 35.1: the anchor of the ERP search is the first entry into SENDING,
  // by time, whatever order the history lines were written in.
  it("reads the first entry into SENDING", async () => {
    const id = await insertOrder("SENDING");
    const first = later(-3 * 60 * 60 * 1000);
    for (const [toStatus, changedAt] of [
      ["SENDING", later(-60_000)],
      ["SENDING", first],
      ["SEND_ERROR", later(-2 * 60 * 60 * 1000)],
      ["DRAFT", later(-4 * 60 * 60 * 1000)],
    ] as const) {
      await db().orderStatusChange.create({
        data: { orderId: id, toStatus, changedByUserId: sellerId, changedAt },
      });
    }

    await expect(repository().readSendSnapshot(id)).resolves.toMatchObject({
      firstSendingAt: first,
    });
    await expect(repository().readFirstSendingAt(id)).resolves.toEqual(first);
  });

  it("reads no first entry into SENDING for an order never sent", async () => {
    const id = await insertOrder("SENDING", { history: ["DRAFT"] });

    await expect(repository().readSendSnapshot(id)).resolves.toMatchObject({
      firstSendingAt: null,
    });
    await expect(repository().readFirstSendingAt(id)).resolves.toBeNull();
    await expect(
      repository().readFirstSendingAt("99999999-9999-4999-8999-999999999999"),
    ).resolves.toBeNull();
  });

  // 35.2: a refusal created nothing in the ERP, so it is not counted.
  it("counts no failure for an order sent again after a refusal", async () => {
    const id = await insertOrder("SENDING", {
      history: ["DRAFT", "SENDING", "DRAFT", "SENDING"],
    });

    await expect(repository().readSendSnapshot(id)).resolves.toMatchObject({
      sendErrorCount: 0,
    });
  });

  it("returns nothing for an unknown order", async () => {
    await expect(
      repository().readSendSnapshot("99999999-9999-4999-8999-999999999999"),
    ).resolves.toBeNull();
  });
});

describe("claiming an order for sending", () => {
  const changedAt = later(30_000);

  it("lets a retry claim a SEND_ERROR order", async () => {
    const id = await insertOrder("SEND_ERROR");

    await expect(
      repository().claimForSending({
        orderId: id,
        changedByUserId: financeId,
        changedAt,
      }),
    ).resolves.toBe(true);

    expect(await read(id)).toMatchObject({
      status: "SENDING",
      updatedAt: changedAt,
      history: [
        { from: "SEND_ERROR", to: "SENDING", by: financeId, at: changedAt },
      ],
    });
  });

  it.each([
    "DRAFT",
    "APPROVED",
    "AWAITING_FINANCE",
    "SENT",
    "CREDIT_BLOCKED",
  ] as const)("refuses a claim of a %s order", async (status) => {
    const id = await insertOrder(status);

    await expect(
      repository().claimForSending({
        orderId: id,
        changedByUserId: sellerId,
        changedAt: later(600_000),
      }),
    ).resolves.toBe(false);

    expect(await read(id)).toMatchObject({ status, history: [] });
  });

  it("leaves a failed delivery alone for 30 seconds", async () => {
    const id = await insertOrder("SEND_ERROR");

    await expect(
      repository().claimForSending({
        orderId: id,
        changedByUserId: sellerId,
        changedAt: later(29_999),
      }),
    ).resolves.toBe(false);

    expect(await read(id)).toMatchObject({
      status: "SEND_ERROR",
      updatedAt: claimedAt,
      history: [],
    });
  });

  it("leaves a delivery in progress alone for 2 minutes", async () => {
    const id = await insertOrder("SENDING");

    await expect(
      repository().claimForSending({
        orderId: id,
        changedByUserId: sellerId,
        changedAt: later(120_000),
      }),
    ).resolves.toBe(false);

    expect(await read(id)).toMatchObject({
      status: "SENDING",
      updatedAt: claimedAt,
      history: [],
    });
  });

  it("takes over a delivery stuck for more than 2 minutes", async () => {
    const id = await insertOrder("SENDING");
    const takenAt = later(120_001);

    await expect(
      repository().claimForSending({
        orderId: id,
        changedByUserId: sellerId,
        changedAt: takenAt,
      }),
    ).resolves.toBe(true);

    expect(await read(id)).toMatchObject({
      status: "SENDING",
      updatedAt: takenAt,
      // 8.4: the history does not suggest that the seller caused the error.
      history: [
        {
          from: "SENDING",
          to: "SEND_ERROR",
          by: sellerId,
          at: takenAt,
          note: "Registrado pelo sistema: o envio anterior ficou sem resposta e foi retomado.",
        },
        {
          from: "SEND_ERROR",
          to: "SENDING",
          by: sellerId,
          at: takenAt,
          note: null,
        },
      ],
    });
  });

  it.each([
    ["SEND_ERROR", 1],
    ["SENDING", 2],
  ] as const)(
    "gives only one of two concurrent claims of a %s order",
    async (status, rows) => {
      const id = await insertOrder(status);
      const claim = () =>
        repository().claimForSending({
          orderId: id,
          changedByUserId: sellerId,
          changedAt: later(600_000),
        });

      const results = await Promise.all([claim(), claim()]);

      expect(results.sort()).toEqual([false, true]);
      expect((await read(id)).history).toHaveLength(rows);
    },
  );

  it("changes nothing when the history cannot be written", async () => {
    const id = await insertOrder("SEND_ERROR");

    await failingHistory(async () => {
      await expect(
        repository().claimForSending({
          orderId: id,
          changedByUserId: sellerId,
          changedAt,
        }),
      ).rejects.toThrow(/^Order data could not be read or saved\.$/);
    });

    expect(await read(id)).toMatchObject({
      status: "SEND_ERROR",
      updatedAt: claimedAt,
    });
  });
});

describe("storing an accepted delivery", () => {
  const changedAt = later(1_000);
  const cablePrice = { productCode: "P00012", unitPriceCents: 1_890 };
  const otherPrice = { productCode: "P00099", unitPriceCents: 500 };
  const samePrices = [cablePrice, otherPrice];
  const accepted = (orderId: string) => ({
    orderId,
    changedByUserId: sellerId,
    changedAt,
    erpOrderNumber: 70_001,
    unitPrices: samePrices,
    totalCents: 4_280,
  });

  it.each(["SENDING", "SEND_ERROR"] as const)(
    "marks a %s order as sent",
    async (status) => {
      const id = await insertOrder(status);

      await expect(repository().markSent(accepted(id))).resolves.toEqual({
        kind: "stored",
        valuesDiffer: false,
      });

      expect(await read(id)).toMatchObject({
        status: "SENT",
        erpOrderNumber: 70_001,
        totalCents: 4_280,
        history: [
          { from: status, to: "SENT", by: sellerId, at: changedAt, note: null },
        ],
      });
    },
  );

  it.each([
    [
      "prices and total",
      [{ productCode: "P00012", unitPriceCents: 1_940 }, otherPrice],
      4_380,
      1_940,
    ],
    ["the total alone", samePrices, 4_281, 1_890],
  ])(
    "keeps the ERP values when %s differ",
    async (_case, unitPrices, totalCents, price) => {
      const id = await insertOrder("SENDING");

      await expect(
        repository().markSent({ ...accepted(id), unitPrices, totalCents }),
      ).resolves.toEqual({ kind: "stored", valuesDiffer: true });

      expect(await read(id)).toMatchObject({
        status: "SENT",
        totalCents,
        items: [
          ["P00012", 2, price],
          ["P00099", 1, 500],
        ],
        history: [
          {
            note: "O ERP aplicou preços diferentes dos do portal; os valores do pedido foram atualizados.",
          },
        ],
      });
    },
  );

  it("returns the stored number of an order already sent", async () => {
    const id = await insertOrder("SENT", { erpOrderNumber: 70_002 });

    await expect(repository().markSent(accepted(id))).resolves.toEqual({
      kind: "already_sent",
      erpOrderNumber: 70_002,
    });

    expect(await read(id)).toMatchObject({
      erpOrderNumber: 70_002,
      history: [],
    });
  });

  it("does not mark an order that went back to draft", async () => {
    const id = await insertOrder("DRAFT");

    await expect(repository().markSent(accepted(id))).resolves.toEqual({
      kind: "stale",
    });

    expect(await read(id)).toMatchObject({
      status: "DRAFT",
      erpOrderNumber: null,
      history: [],
    });
  });

  it("stores nothing when the history cannot be written", async () => {
    const id = await insertOrder("SENDING");

    await failingHistory(async () => {
      await expect(
        repository().markSent({ ...accepted(id), totalCents: 9_999 }),
      ).rejects.toThrow(/^Order data could not be read or saved\.$/);
    });

    expect(await read(id)).toMatchObject({
      status: "SENDING",
      erpOrderNumber: null,
      totalCents: 4_280,
    });
  });
});

describe("storing a refused or failed delivery", () => {
  const changedAt = later(1_000);
  const note = "O ERP recusou o produto P00099.";
  const outcomes = [
    {
      name: "refusal",
      to: "DRAFT",
      note,
      write: (orderId: string, claim: Date) =>
        repository().markRefused({
          orderId,
          claimedAt: claim,
          changedByUserId: sellerId,
          changedAt,
          note,
        }),
    },
    {
      name: "failure",
      to: "SEND_ERROR",
      note: null,
      write: (orderId: string, claim: Date) =>
        repository().markSendFailed({
          orderId,
          claimedAt: claim,
          changedByUserId: sellerId,
          changedAt,
        }),
    },
  ];

  it.each(outcomes)("stores a $name of the current claim", async (outcome) => {
    const id = await insertOrder("SENDING");

    await expect(outcome.write(id, claimedAt)).resolves.toBe(true);

    expect(await read(id)).toMatchObject({
      status: outcome.to,
      updatedAt: changedAt,
      history: [
        {
          from: "SENDING",
          to: outcome.to,
          by: sellerId,
          at: changedAt,
          note: outcome.note,
        },
      ],
    });
  });

  it.each(outcomes)(
    "ignores a $name of a claim that was taken over",
    async (outcome) => {
      const id = await insertOrder("SENDING");

      await expect(outcome.write(id, later(-1))).resolves.toBe(false);

      expect(await read(id)).toMatchObject({
        status: "SENDING",
        updatedAt: claimedAt,
        history: [],
      });
    },
  );

  it.each(outcomes)("ignores a $name of a sent order", async (outcome) => {
    const id = await insertOrder("SENT", { erpOrderNumber: 70_002 });

    await expect(outcome.write(id, claimedAt)).resolves.toBe(false);

    expect(await read(id)).toMatchObject({ status: "SENT", history: [] });
  });
});

// S3-38-A3: the ERP's 429 wait is stored with the failure, and the claim in
// the database enforces it on its own, whatever instance checked before.
describe("holding a failed delivery for the ERP wait", () => {
  const deadline = later(3_600_000);
  const fail = (orderId: string, claim: Date, retryNotBefore?: Date) =>
    repository().markSendFailed({
      orderId,
      claimedAt: claim,
      changedByUserId: sellerId,
      changedAt: claimedAt,
      ...(retryNotBefore === undefined ? {} : { retryNotBefore }),
    });
  const claim = (orderId: string, changedAt: Date) =>
    repository().claimForSending({
      orderId,
      changedByUserId: sellerId,
      changedAt,
    });

  it("refuses a claim before the stored wait and accepts one at it", async () => {
    const id = await insertOrder("SENDING");
    await expect(fail(id, claimedAt, deadline)).resolves.toBe(true);
    const failed = await read(id);

    await expect(claim(id, later(31_000))).resolves.toBe(false);
    await expect(claim(id, new Date(deadline.getTime() - 1))).resolves.toBe(
      false,
    );
    expect(await read(id)).toEqual(failed);

    await expect(claim(id, deadline)).resolves.toBe(true);
    expect((await read(id)).status).toBe("SENDING");
  });

  it("stores the wait with the failure and clears it on a failure without one", async () => {
    const stored = async (orderId: string) =>
      (
        await db().order.findUniqueOrThrow({
          where: { id: orderId },
          select: { erpRetryNotBefore: true },
        })
      ).erpRetryNotBefore;
    const id = await insertOrder("SENDING");
    await expect(fail(id, claimedAt, deadline)).resolves.toBe(true);
    expect(await stored(id)).toEqual(deadline);

    // A leftover wait on a SENDING row is overwritten by the failure itself.
    const other = await insertOrder("SENDING");
    await db().order.update({
      where: { id: other },
      data: { erpRetryNotBefore: deadline, updatedAt: claimedAt },
    });
    await expect(fail(other, claimedAt)).resolves.toBe(true);
    expect(await stored(other)).toBeNull();
  });

  it("stores no wait from a superseded attempt", async () => {
    const id = await insertOrder("SENDING");

    await expect(fail(id, later(-1), deadline)).resolves.toBe(false);
    await expect(fail(id, claimedAt)).resolves.toBe(true);

    await expect(claim(id, later(30_000))).resolves.toBe(true);
  });
});
