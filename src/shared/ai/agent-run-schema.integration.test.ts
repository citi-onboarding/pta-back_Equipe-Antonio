import { afterAll, beforeAll, expect, it } from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../../tests/integration/start-postgres.js";
import { createDatabase, type Database } from "../database/create-database.js";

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

it("creates additive AI run and step tables in a fresh database", async () => {
  if (!database) throw new Error("Database was not started.");
  const tables = await database.$queryRaw<
    { runs: boolean; steps: boolean }[]
  >`SELECT to_regclass('public.agent_runs') IS NOT NULL AS runs,
           to_regclass('public.agent_run_steps') IS NOT NULL AS steps`;

  expect(tables).toEqual([{ runs: true, steps: true }]);
});
