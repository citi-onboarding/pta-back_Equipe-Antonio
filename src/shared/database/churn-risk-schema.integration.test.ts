import { readFile } from "node:fs/promises";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import { createDatabase, type Database } from "./create-database.js";

const migration = new URL(
  "../../../prisma/migrations/20261207000000_add_churn_risk/migration.sql",
  import.meta.url,
);

describe("churn risk tables", () => {
  let postgres: TestPostgres;
  let database: Database;

  async function columnsOf(table: string) {
    const columns = await database.$queryRaw<
      { column_name: string; data_type: string; is_nullable: string }[]
    >`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_name = ${table}`;
    return Object.fromEntries(
      columns.map((column) => [
        column.column_name,
        `${column.data_type}${column.is_nullable === "NO" ? " not null" : ""}`,
      ]),
    );
  }

  async function insertScore(code: string, band: string, source: string) {
    await database.$executeRaw`
      INSERT INTO churn_scores
        (customer_code, band, main_reason, scored_on, source, loaded_at)
      VALUES
        (${code}, ${band}, 'Synthetic reason', '2026-12-01'::date, ${source},
         now())`;
  }

  beforeAll(async () => {
    postgres = await startMigratedPostgres();
    database = createDatabase(postgres.url);
  }, 120_000);

  afterAll(async () => {
    await database.$disconnect();
    await postgres.stop();
  });

  it("creates the score table with the expected columns", async () => {
    expect(await columnsOf("churn_scores")).toEqual({
      customer_code: "text not null",
      band: "text not null",
      main_reason: "text not null",
      scored_on: "date not null",
      source: "text not null",
      loaded_at: "timestamp with time zone not null",
    });
  });

  it("creates the contact table with the expected columns", async () => {
    expect(await columnsOf("churn_contacts")).toEqual({
      id: "integer not null",
      customer_code: "text not null",
      user_id: "uuid not null",
      contacted_at: "timestamp with time zone not null",
      // Added by the unmark migration; null while the mark is shown.
      cleared_at: "timestamp with time zone",
      cleared_by: "uuid",
    });
  });

  it.each([
    ["high", "model"],
    ["medium", "model"],
    ["low", "days_rule"],
  ])("accepts band %s from source %s", async (band, source) => {
    await expect(insertScore(`C-${band}`, band, source)).resolves.toBe(
      undefined,
    );
  });

  // Postgres error codes: 23505 unique, 23514 check.
  it.each([
    {
      name: "an unknown band",
      score: ["C-1", "urgent", "model"],
      code: "23514",
    },
    { name: "an unknown source", score: ["C-2", "high", "x"], code: "23514" },
    {
      name: "a second score for one customer",
      score: ["C-high", "low", "model"],
      code: "23505",
    },
  ])("rejects $name", async ({ score, code }) => {
    const [customerCode = "", band = "", source = ""] = score;

    await expect(insertScore(customerCode, band, source)).rejects.toThrow(code);
  });

  it("is delivered by a migration that only creates tables", async () => {
    const sql = await readFile(migration, "utf8");
    const statements = sql
      .replace(/--.*$/gm, "")
      .split(";")
      .map((statement) => statement.trim())
      .filter((statement) => statement !== "");

    expect(statements).toHaveLength(2);
    for (const statement of statements)
      expect(statement).toMatch(/^CREATE TABLE /);
  });
});
