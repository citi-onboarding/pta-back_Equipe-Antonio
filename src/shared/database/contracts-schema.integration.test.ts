import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import { createDatabase, type Database } from "./create-database.js";

interface ColumnInfo {
  column_name: string;
  data_type: string;
  is_nullable: string;
  column_default: string | null;
}

const validContract = {
  number: "T-001",
  customerCode: "C9001",
  startsOn: "2026-01-01",
  endsOn: "2026-12-31",
  noticeDays: 30,
  paymentTermsDays: 28,
  minimumMonthlyCents: 100_000,
};

describe("contracts table", () => {
  let postgres: TestPostgres;
  let database: Database;

  async function insertContract(overrides: Partial<typeof validContract>) {
    const row = { ...validContract, ...overrides };
    await database.$executeRaw`
      INSERT INTO contracts
        (number, customer_code, starts_on, ends_on, notice_days, auto_renewal,
         payment_terms_days, minimum_monthly_cents, has_amendment)
      VALUES
        (${row.number}, ${row.customerCode}, ${row.startsOn}::date,
         ${row.endsOn}::date, ${row.noticeDays}, false,
         ${row.paymentTermsDays}, ${row.minimumMonthlyCents}, false)`;
  }

  beforeAll(async () => {
    postgres = await startMigratedPostgres();
    database = createDatabase(postgres.url);
    await database.$executeRaw`
      INSERT INTO customers
        (erp_code, company_name, cnpj, city, state, segment, credit_limit_cents,
         seller_code, registered_on, status, erp_updated_at)
      VALUES
        ('C9001', 'Synthetic Customer', '00000000000100', 'Recife', 'PE',
         'Revenda', 500000, 'V01', '2026-01-01'::date, 'ATIVO', now())`;
  }, 120_000);

  afterAll(async () => {
    await database.$disconnect();
    await postgres.stop();
  });

  it("has the columns of the task with the expected types", async () => {
    const columns = await database.$queryRaw<ColumnInfo[]>`
      SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_name = 'contracts'`;
    const typeOf = Object.fromEntries(
      columns.map((column) => [column.column_name, column.data_type]),
    );

    expect(typeOf).toEqual({
      id: "integer",
      number: "text",
      customer_code: "text",
      starts_on: "date",
      ends_on: "date",
      notice_days: "integer",
      auto_renewal: "boolean",
      payment_terms_days: "integer",
      minimum_monthly_cents: "integer",
      has_amendment: "boolean",
      created_at: "timestamp with time zone",
    });
    const createdAt = columns.find(
      (column) => column.column_name === "created_at",
    );
    expect(createdAt?.is_nullable).toBe("NO");
    expect(createdAt?.column_default).toContain("CURRENT_TIMESTAMP");
  });

  it("accepts a valid contract", async () => {
    await insertContract({});

    const rows = await database.$queryRaw<{ total: number }[]>`
      SELECT count(*)::int AS total FROM contracts WHERE number = 'T-001'`;
    expect(rows[0]?.total).toBe(1);
  });

  // Postgres error codes: 23505 unique, 23503 foreign key, 23514 check.
  it.each([
    {
      name: "a repeated number",
      overrides: { number: "T-001" },
      code: "23505",
    },
    {
      name: "an unknown customer",
      overrides: { number: "T-002", customerCode: "C0000" },
      code: "23503",
    },
    {
      name: "an end date before the start date",
      overrides: {
        number: "T-003",
        startsOn: "2026-06-01",
        endsOn: "2026-05-31",
      },
      code: "23514",
    },
    {
      name: "negative notice days",
      overrides: { number: "T-004", noticeDays: -1 },
      code: "23514",
    },
    {
      name: "negative payment terms",
      overrides: { number: "T-005", paymentTermsDays: -1 },
      code: "23514",
    },
    {
      name: "a negative minimum volume",
      overrides: { number: "T-006", minimumMonthlyCents: -1 },
      code: "23514",
    },
  ])("rejects $name", async ({ overrides, code }) => {
    await expect(insertContract(overrides)).rejects.toThrow(code);
  });
  it("rejects a deadline before the supported date range", async () => {
    await expect(
      insertContract({
        number: "T-RANGE-1",
        startsOn: "0001-01-01",
        endsOn: "0001-01-01",
        noticeDays: 1,
      }),
    ).rejects.toThrow("23514");
  });

  it("rejects an extreme notice period", async () => {
    await expect(
      insertContract({ number: "T-RANGE-2", noticeDays: 2_147_483_647 }),
    ).rejects.toThrow("23514");
  });

  it("accepts the earliest supported deadline", async () => {
    await expect(
      insertContract({
        number: "T-RANGE-3",
        startsOn: "0001-01-01",
        endsOn: "0001-01-02",
        noticeDays: 1,
      }),
    ).resolves.toBeUndefined();
  });
});
