import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from "testcontainers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";

const prismaCli = "node_modules/prisma/build/index.js";
const customerCodes = ["C0001", "C0002", "C0003", "C0004", "C0005", "C0006"];

describe("demo contract seed", () => {
  let container: StartedTestContainer | undefined;
  let database: Database;
  let databaseUrl: string;
  const password = randomBytes(24).toString("base64url");

  beforeAll(async () => {
    container = await new GenericContainer("postgres:17-alpine")
      .withEnvironment({
        POSTGRES_USER: "postgres",
        POSTGRES_PASSWORD: "postgres",
        POSTGRES_DB: "integration",
      })
      .withExposedPorts(5432)
      .withWaitStrategy(
        Wait.forLogMessage(/database system is ready to accept connections/, 2),
      )
      .start();

    const connectionString = new URL(
      "postgresql://postgres:postgres@localhost/integration",
    );
    connectionString.hostname = container.getHost();
    connectionString.port = String(container.getMappedPort(5432));
    databaseUrl = connectionString.href;
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
    });
    database = createDatabase(databaseUrl);
  }, 120_000);

  beforeEach(async () => {
    await database.contract.deleteMany();
    await database.customer.deleteMany();
    await database.user.deleteMany();
  });

  afterAll(async () => {
    try {
      await database?.$disconnect();
    } finally {
      await container?.stop();
    }
  });

  function runSeed() {
    const result = spawnSync(process.execPath, [prismaCli, "db", "seed"], {
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        DOTENV_CONFIG_PATH: "tests/seed-integration-no-dotenv",
        SEED_DEFAULT_PASSWORD: password,
      },
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    return result;
  }

  it("creates 6 contracts and the users, and a second run changes nothing (T18)", async () => {
    const first = runSeed();
    expect(first.status, first.stderr).toBe(0);
    expect(await database.contract.count()).toBe(6);
    expect(await database.user.count()).toBe(4);
    const original = await database.contract.findMany({
      orderBy: { number: "asc" },
    });
    expect(original.map(({ number }) => number)).toEqual([
      "DEMO-001",
      "DEMO-002",
      "DEMO-003",
      "DEMO-004",
      "DEMO-005",
      "DEMO-006",
    ]);

    const second = runSeed();
    expect(second.status, second.stderr).toBe(0);
    expect(
      await database.contract.findMany({ orderBy: { number: "asc" } }),
    ).toEqual(original);
  });

  it("links all demo contracts to dedicated demo customers", async () => {
    const result = runSeed();
    expect(result.status, result.stderr).toBe(0);
    const contracts = await database.contract.findMany({
      include: { customer: true },
      orderBy: { number: "asc" },
    });
    expect(contracts.map(({ customer }) => customer.erpCode)).toEqual(
      customerCodes.map((_, index) => `DEMO-CUSTOMER-00${index + 1}`),
    );
  });
});
