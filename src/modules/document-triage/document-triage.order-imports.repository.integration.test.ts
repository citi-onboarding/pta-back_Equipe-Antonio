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
import type { ImportedOrderLine } from "./document-triage.order-lines.js";
import { createOrderImportRepository } from "./document-triage.order-imports.repository.js";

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

function db(): Database {
  if (!database) throw new Error("Test database did not start.");
  return database;
}

const at = new Date("2026-12-07T12:00:00.000Z");
const minutes = (count: number) => new Date(at.getTime() + count * 60_000);
// A claim made before `staleBefore` may be taken over.
const fresh = minutes(-21);

const lines: ImportedOrderLine[] = [
  {
    lineNumber: 2,
    printedText: "disjuntor especial 3P",
    productCode: null,
    quantity: null,
    unit: null,
    printedUnitPriceCents: null,
    status: "not_found",
  },
  {
    lineNumber: 1,
    printedText: "2 un disjuntor",
    productCode: "P00001",
    quantity: 2,
    unit: "un",
    printedUnitPriceCents: 4100,
    status: "matched",
  },
];

async function createOrder(): Promise<string> {
  const order = await db().order.create({
    data: {
      customerCode: "C0001",
      sellerCode: "SELL-1",
      createdByUserId: (await db().user.findFirstOrThrow()).id,
    },
  });
  return order.id;
}

async function claimed(
  repository: ReturnType<typeof createOrderImportRepository>,
  documentId: string,
  now = at,
  staleBefore = fresh,
) {
  const claim = await repository.claim(documentId, now, staleBefore);
  expect(claim.outcome).toBe("claimed");
  return claim as Extract<typeof claim, { outcome: "claimed" }>;
}

describe("order import storage", () => {
  const repository = () => createOrderImportRepository(db());
  // Both writes join the transaction of the order write; here, their own.
  const link = (documentId: string, token: string, orderId: string) =>
    db().$transaction((transaction) =>
      repository().linkOrder(transaction, { documentId, token, orderId }),
    );
  const complete = (
    documentId: string,
    token: string,
    orderId: string,
    written: ImportedOrderLine[] = lines,
  ) =>
    db().$transaction((transaction) =>
      repository().complete(transaction, {
        documentId,
        token,
        orderId,
        lines: written,
        at,
      }),
    );

  beforeEach(async () => {
    await db().$executeRaw`TRUNCATE orders, customers, users CASCADE`;
    await db().user.create({
      data: {
        email: "order-import@example.test",
        passwordHash: "synthetic-hash",
        role: "SELLER",
        sellerCode: "SELL-1",
      },
    });
    await db().customer.create({
      data: {
        erpCode: "C0001",
        companyName: "Cliente sintetico",
        cnpj: "12.345.678/0001-90",
        city: "Recife",
        state: "PE",
        segment: "Construtoras",
        creditLimitCents: 1_000_000,
        sellerCode: "SELL-1",
        registeredOn: new Date("2026-10-01T00:00:00Z"),
        status: "ATIVO",
        erpUpdatedAt: at,
      },
    });
  });

  it("gives a document to one claimant while the claim is recent", async () => {
    const documentId = randomUUID();

    const first = await claimed(repository(), documentId);

    expect(first.orderId).toBeNull();
    await expect(
      repository().claim(documentId, minutes(20), minutes(-1)),
    ).resolves.toEqual({ outcome: "in_progress" });
    await expect(repository().find(documentId)).resolves.toEqual({
      orderId: null,
      completed: false,
    });
  });

  it("lets exactly one of two simultaneous claims win", async () => {
    const documentId = randomUUID();

    const results = await Promise.all([
      repository().claim(documentId, at, fresh),
      repository().claim(documentId, at, fresh),
    ]);

    expect(results.map(({ outcome }) => outcome).sort()).toEqual([
      "claimed",
      "in_progress",
    ]);
  });

  it("lets an old claim be taken over and stops the old one from writing", async () => {
    const documentId = randomUUID();
    const orderId = await createOrder();
    const old = await claimed(repository(), documentId);

    const next = await claimed(
      repository(),
      documentId,
      minutes(22),
      minutes(1),
    );

    expect(next.token).not.toBe(old.token);
    await expect(link(documentId, old.token, orderId)).resolves.toBe(false);
    await repository().release(documentId, old.token);
    await expect(link(documentId, next.token, orderId)).resolves.toBe(true);
    await expect(complete(documentId, old.token, orderId)).resolves.toBe(false);
    await expect(repository().lines(orderId)).resolves.toEqual([]);
    await expect(repository().find(documentId)).resolves.toEqual({
      orderId,
      completed: false,
    });
  });

  it("completes with the lines and then answers with the same order", async () => {
    const documentId = randomUUID();
    const orderId = await createOrder();
    const claim = await claimed(repository(), documentId);
    await link(documentId, claim.token, orderId);

    await expect(complete(documentId, claim.token, orderId)).resolves.toBe(
      true,
    );

    await expect(
      repository().claim(documentId, minutes(60), minutes(39)),
    ).resolves.toEqual({ outcome: "completed", orderId });
    await expect(repository().find(documentId)).resolves.toEqual({
      orderId,
      completed: true,
    });
    await expect(repository().lines(orderId)).resolves.toEqual([
      lines[1],
      lines[0],
    ]);
  });

  it("completes nothing before or for another order than the linked one", async () => {
    const documentId = randomUUID();
    const orderId = await createOrder();
    const otherId = await createOrder();
    const claim = await claimed(repository(), documentId);

    await expect(complete(documentId, claim.token, orderId)).resolves.toBe(
      false,
    );
    await link(documentId, claim.token, orderId);
    await expect(complete(documentId, claim.token, otherId)).resolves.toBe(
      false,
    );
    await expect(repository().lines(otherId)).resolves.toEqual([]);
  });

  it("links an order only once", async () => {
    const documentId = randomUUID();
    const orderId = await createOrder();
    const otherId = await createOrder();
    const claim = await claimed(repository(), documentId);

    await expect(link(documentId, claim.token, orderId)).resolves.toBe(true);
    await expect(link(documentId, claim.token, otherId)).resolves.toBe(false);
    await expect(repository().find(documentId)).resolves.toEqual({
      orderId,
      completed: false,
    });
  });

  it("stores no line and stays unfinished when a line cannot be written", async () => {
    const documentId = randomUUID();
    const orderId = await createOrder();
    const claim = await claimed(repository(), documentId);
    await link(documentId, claim.token, orderId);
    const repeated = [...lines, ...lines];

    await expect(
      complete(documentId, claim.token, orderId, repeated),
    ).rejects.toThrow();

    await expect(repository().lines(orderId)).resolves.toEqual([]);
    await expect(repository().find(documentId)).resolves.toEqual({
      orderId,
      completed: false,
    });
  });

  it("forgets a released claim that has no order", async () => {
    const documentId = randomUUID();
    const claim = await claimed(repository(), documentId);

    await repository().release(documentId, claim.token);

    await expect(repository().find(documentId)).resolves.toBeNull();
    await claimed(repository(), documentId);
  });

  it("keeps the order of a released claim and gives it out at once", async () => {
    const documentId = randomUUID();
    const orderId = await createOrder();
    const claim = await claimed(repository(), documentId);
    await link(documentId, claim.token, orderId);

    await repository().release(documentId, claim.token);

    const next = await claimed(repository(), documentId);
    expect(next.orderId).toBe(orderId);
  });

  it("never gives one order to two documents", async () => {
    const orderId = await createOrder();
    const [first, second] = [randomUUID(), randomUUID()];
    const one = await claimed(repository(), first);
    const two = await claimed(repository(), second);
    await link(first, one.token, orderId);

    await expect(link(second, two.token, orderId)).rejects.toThrow();
  });

  it("deletes the import and its lines with the order", async () => {
    const documentId = randomUUID();
    const orderId = await createOrder();
    const claim = await claimed(repository(), documentId);
    await link(documentId, claim.token, orderId);
    await complete(documentId, claim.token, orderId);
    await expect(repository().lines(orderId)).resolves.toHaveLength(2);

    await db().order.delete({ where: { id: orderId } });

    await expect(repository().find(documentId)).resolves.toBeNull();
    await expect(repository().lines(orderId)).resolves.toEqual([]);
  });
});
