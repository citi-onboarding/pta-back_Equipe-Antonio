import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import { createDatabase, type Database } from "./create-database.js";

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
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

const migrationsDir = fileURLToPath(
  new URL("../../../prisma/migrations/", import.meta.url),
);

function ordersMigrationSql(): string {
  const names = readdirSync(migrationsDir).filter((name) =>
    name.endsWith("_add_orders"),
  );
  expect(names).toHaveLength(1);
  return readFileSync(
    `${migrationsDir}${names[0] ?? ""}/migration.sql`,
    "utf8",
  );
}

const eightStatuses = [
  "DRAFT",
  "SENDING",
  "SENT",
  "SEND_ERROR",
  "CREDIT_BLOCKED",
  "AWAITING_FINANCE",
  "APPROVED",
  "REJECTED",
];

describe("order tables", () => {
  it("creates the three tables and an order status with exactly the eight states", async () => {
    const tables = await db().$queryRawUnsafe<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name IN ('orders', 'order_items', 'order_status_changes')
       ORDER BY table_name`,
    );
    expect(tables.map((row) => row.table_name)).toEqual([
      "order_items",
      "order_status_changes",
      "orders",
    ]);

    const values = await db().$queryRawUnsafe<{ label: string }[]>(
      `SELECT e.enumlabel AS label FROM pg_enum e
       JOIN pg_type t ON t.oid = e.enumtypid
       WHERE t.typname = 'OrderStatus' ORDER BY e.enumsortorder`,
    );
    expect(values.map((row) => row.label)).toEqual(eightStatuses);
  });

  it("lets the first status change have no previous status", async () => {
    const rows = await db().$queryRawUnsafe<{ is_nullable: string }[]>(
      `SELECT is_nullable FROM information_schema.columns
       WHERE table_name = 'order_status_changes' AND column_name = 'from_status'`,
    );
    expect(rows).toEqual([{ is_nullable: "YES" }]);
  });

  it("refuses a repeated product, a bad quantity and a negative total", async () => {
    const userId = "11111111-1111-4111-8111-111111111111";
    const orderId = "22222222-2222-4222-8222-222222222222";
    await db().user.create({
      data: {
        id: userId,
        email: "patricia@example.com",
        passwordHash: "x",
        role: "SELLER",
        sellerCode: "Patrícia Lins",
      },
    });
    await db().customer.create({
      data: {
        erpCode: "C0007",
        companyName: "Construtora Maracatu",
        cnpj: "12.345.678/0001-90",
        city: "Recife",
        state: "PE",
        segment: "Construtoras",
        creditLimitCents: 5_000_000,
        sellerCode: "Patrícia Lins",
        registeredOn: new Date("2026-10-01T00:00:00Z"),
        status: "ATIVO",
        erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
      },
    });
    await db().product.create({
      data: {
        erpCode: "P00012",
        description: "Disjuntor 20A",
        category: "Proteção",
        unit: "UN",
        listPriceCents: 1890,
        active: true,
        erpUpdatedAt: new Date("2026-11-24T13:00:00Z"),
      },
    });
    await db().$executeRawUnsafe(
      `INSERT INTO orders (id, customer_code, created_by_user_id, seller_code, updated_at)
       VALUES ('${orderId}', 'C0007', '${userId}', 'Patrícia Lins', now())`,
    );

    const insertItem = (quantity: number) =>
      db().$executeRawUnsafe(
        `INSERT INTO order_items (order_id, product_code, quantity, unit_price_cents, needs_review)
         VALUES ('${orderId}', 'P00012', ${String(quantity)}, 1890, false)`,
      );

    await expect(insertItem(0)).rejects.toThrow();
    await expect(insertItem(10_000)).rejects.toThrow();
    await expect(insertItem(9_999)).resolves.toBe(1);
    await expect(insertItem(1)).rejects.toThrow();
    await expect(
      db().$executeRawUnsafe(
        `UPDATE orders SET total_cents = -1 WHERE id = '${orderId}'`,
      ),
    ).rejects.toThrow();
  });

  it("has a migration that only creates and never drops or alters other tables", () => {
    const sql = ordersMigrationSql();
    expect(sql).not.toMatch(/\bDROP\b/i);
    const alters = [...sql.matchAll(/ALTER\s+TABLE\s+"?(\w+)"?/gi)].map(
      (match) => match[1],
    );
    for (const table of alters) {
      expect(["orders", "order_items", "order_status_changes"]).toContain(
        table,
      );
    }
  });
});
