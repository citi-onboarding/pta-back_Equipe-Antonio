import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from "testcontainers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  buildSeedContracts,
  seedDemoContracts,
} from "../../prisma/seed-contracts.js";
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

  async function insertCustomers(codes: string[]) {
    for (const erpCode of codes) {
      await database.customer.create({
        data: {
          erpCode,
          companyName: `Fictional Company ${erpCode}`,
          cnpj: "00000000000100",
          city: "Recife",
          state: "PE",
          segment: "Revenda",
          creditLimitCents: 5_000_000,
          sellerCode: "Seller One",
          registeredOn: new Date("2026-01-01T00:00:00Z"),
          status: "ATIVO",
          erpUpdatedAt: new Date("2026-11-24T00:00:00Z"),
        },
      });
    }
  }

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

  it("creates 6 contracts for C0001 to C0006 and the users, adds no customer, and a second run changes nothing (T18)", async () => {
    await insertCustomers(customerCodes);

    const first = runSeed();
    expect(first.status, first.stderr).toBe(0);
    expect(await database.contract.count()).toBe(6);
    expect(await database.user.count()).toBe(4);
    expect(await database.customer.count()).toBe(6);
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
    expect(original.map(({ customerCode }) => customerCode)).toEqual(
      customerCodes,
    );

    const second = runSeed();
    expect(second.status, second.stderr).toBe(0);
    expect(
      await database.contract.findMany({ orderBy: { number: "asc" } }),
    ).toEqual(original);
    expect(await database.customer.count()).toBe(6);
  });

  it("exits 1 with no contract when one ERP customer is missing, after creating the users (T18)", async () => {
    await insertCustomers(customerCodes.slice(0, 5));

    const result = runSeed();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "Demo contracts need ERP customers C0001 to C0006; 1 are missing. Run pnpm sync:erp before pnpm db:seed.",
    );
    expect(await database.contract.count()).toBe(0);
    expect(await database.user.count()).toBe(4);
    expect(await database.customer.count()).toBe(5);
  });

  it("rejects before writing any contract when no ERP customer exists", async () => {
    await expect(
      database.$transaction((transaction) =>
        seedDemoContracts(transaction, "2026-12-04"),
      ),
    ).rejects.toThrow(
      "Demo contracts need ERP customers C0001 to C0006; 6 are missing. Run pnpm sync:erp before pnpm db:seed.",
    );
    expect(await database.contract.count()).toBe(0);
    expect(await database.customer.count()).toBe(0);
  });

  function seedFor(today: string) {
    return database.$transaction((transaction) =>
      seedDemoContracts(transaction, today),
    );
  }

  async function storedDemoTerms() {
    const rows = await database.contract.findMany({
      where: { number: { startsWith: "DEMO-" } },
      orderBy: { number: "asc" },
    });
    return rows.map(({ id: _id, createdAt: _createdAt, ...row }) => ({
      ...row,
      startsOn: row.startsOn.toISOString().slice(0, 10),
      endsOn: row.endsOn.toISOString().slice(0, 10),
    }));
  }

  it("rewrites every term of the demo contracts with the terms of the seed day", async () => {
    await insertCustomers(customerCodes);
    await seedFor("2026-10-01");
    await database.contract.update({
      where: { number: "DEMO-001" },
      // Every term that does not depend on the day is changed too.
      data: {
        customerCode: "C0006",
        noticeDays: 7,
        autoRenewal: true,
        paymentTermsDays: 99,
        minimumMonthlyCents: 1,
        hasAmendment: true,
      },
    });

    await seedFor("2026-12-04");

    expect(await storedDemoTerms()).toEqual(buildSeedContracts("2026-12-04"));
  });

  it("never changes a contract whose number is not a demo number", async () => {
    await insertCustomers(customerCodes);
    await database.contract.create({
      data: {
        number: "IMP-001",
        customerCode: "C0001",
        startsOn: new Date("2025-01-01T00:00:00Z"),
        endsOn: new Date("2026-01-01T00:00:00Z"),
        noticeDays: 90,
        autoRenewal: true,
        paymentTermsDays: 60,
        minimumMonthlyCents: 7,
        hasAmendment: true,
      },
    });
    const original = await database.contract.findUniqueOrThrow({
      where: { number: "IMP-001" },
    });

    await seedFor("2026-12-04");

    expect(
      await database.contract.findUniqueOrThrow({
        where: { number: "IMP-001" },
      }),
    ).toEqual(original);
    expect(await database.contract.count()).toBe(7);
  });

  it("gives the same rows when it runs twice on the same day", async () => {
    await insertCustomers(customerCodes);
    await seedFor("2026-12-04");
    const first = await database.contract.findMany({
      orderBy: { number: "asc" },
    });

    await seedFor("2026-12-04");

    expect(
      await database.contract.findMany({ orderBy: { number: "asc" } }),
    ).toEqual(first);
  });
});
