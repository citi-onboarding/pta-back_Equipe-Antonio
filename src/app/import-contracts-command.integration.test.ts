import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  startMigratedPostgres,
  type TestPostgres,
} from "../../tests/integration/start-postgres.js";
import { createContractsImportRepository } from "../modules/contracts/contracts.repository.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import {
  defaultContractsFile,
  runImportContractsCommand,
} from "./run-import-contracts-command.js";

let postgres: TestPostgres | undefined;
let database: Database | undefined;
let directory = "";

function db(): Database {
  if (database === undefined) throw new Error("Database was not started.");
  return database;
}

beforeAll(async () => {
  postgres = await startMigratedPostgres();
  database = createDatabase(postgres.url);
  directory = await mkdtemp(join(tmpdir(), "import-contracts-"));
}, 120_000);

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
  if (directory !== "") await rm(directory, { recursive: true, force: true });
});

beforeEach(async () => {
  await db().contract.deleteMany();
  await db().customer.deleteMany();
  for (const erpCode of ["C9001", "C9002"]) {
    await db().customer.create({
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
});

function row(index: number, overrides: Record<string, unknown> = {}) {
  return {
    number: `IMP-${String(index).padStart(3, "0")}`,
    customerCode: index === 3 ? "C9002" : "C9001",
    startsOn: "2026-01-01",
    endsOn: `2027-0${String(index)}-15`,
    noticeDays: 30,
    autoRenewal: false,
    paymentTermsDays: 28,
    minimumMonthlyCents: 100_000,
    hasAmendment: false,
    ...overrides,
  };
}

let fileCount = 0;
async function writeFileOf(content: unknown): Promise<string> {
  fileCount += 1;
  const path = join(directory, `contracts-${String(fileCount)}.json`);
  await writeFile(
    path,
    typeof content === "string" ? content : JSON.stringify(content),
  );
  return path;
}

async function runCommand(
  filePath: string,
  repository = createContractsImportRepository(db()),
) {
  const lines: string[] = [];
  const code = await runImportContractsCommand({
    repository,
    args: [filePath],
    environment: { NODE_ENV: "test", DATABASE_URL: postgres?.url },
    write: (line) => {
      lines.push(line);
    },
  });
  return { code, lines, output: lines.join("\n") };
}

describe("import contracts command", () => {
  it("uses secrets/contracts.json, the path of the production guide, by default", () => {
    expect(defaultContractsFile).toBe("secrets/contracts.json");
  });

  it("loads a valid file, and loading it again duplicates nothing (T16)", async () => {
    const path = await writeFileOf([row(1), row(2), row(3)]);

    const first = await runCommand(path);
    expect(first.code).toBe(0);
    expect(first.lines).toHaveLength(1);
    expect(first.output).toContain("3");
    expect(await db().contract.count()).toBe(3);
    const original = await db().contract.findMany({
      orderBy: { number: "asc" },
    });

    const second = await runCommand(path);
    expect(second.code).toBe(0);
    expect(
      await db().contract.findMany({ orderBy: { number: "asc" } }),
    ).toEqual(original);
  });

  it("reads the dates back as the same days written in the file (T16)", async () => {
    await runCommand(await writeFileOf([row(1)]));

    const stored = await db().contract.findUniqueOrThrow({
      where: { number: "IMP-001" },
    });
    expect(stored.startsOn.toISOString().slice(0, 10)).toBe("2026-01-01");
    expect(stored.endsOn.toISOString().slice(0, 10)).toBe("2027-01-15");
  });

  it("updates the row with the same number when the file changes (T16)", async () => {
    await runCommand(await writeFileOf([row(1), row(2)]));

    const changed = await runCommand(
      await writeFileOf([
        row(1, { noticeDays: 90, hasAmendment: true }),
        row(2),
      ]),
    );

    expect(changed.code).toBe(0);
    expect(await db().contract.count()).toBe(2);
    const stored = await db().contract.findUniqueOrThrow({
      where: { number: "IMP-001" },
    });
    expect(stored.noticeDays).toBe(90);
    expect(stored.hasAmendment).toBe(true);
  });

  it("answers a write failure with a generic error that holds no contract number (T16)", async () => {
    const failing = {
      contract: { upsert: vi.fn() },
      $transaction: vi
        .fn()
        .mockRejectedValue(new Error("duplicate key IMP-001 SECRET-NUMBER-99")),
    } as unknown as Database;
    const repository = createContractsImportRepository(failing);

    const failure = await repository
      .upsertContracts([row(1)] as never)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).not.toContain("IMP-001");
    expect((failure as Error).cause).toBeUndefined();

    const result = await runCommand(await writeFileOf([row(1)]), repository);
    expect(result.code).toBe(1);
    expect(result.output).not.toContain("IMP-001");
    expect(result.output).not.toContain("SECRET");
  });

  it.each([
    {
      name: "a bad date in one row",
      content: () => [row(1), row(2, { startsOn: "SECRET-DATE" }), row(3)],
      fragment: "1.startsOn",
    },
    {
      name: "an unknown key",
      content: () => [row(1), row(2, { secretKey: "SECRET-VALUE" })],
      fragment: "invalid file",
    },
    {
      name: "a minimum volume out of range",
      content: () => [row(1), row(2, { minimumMonthlyCents: 2_147_483_648 })],
      fragment: "1.minimumMonthlyCents",
    },
    {
      name: "a repeated number",
      content: () => [
        row(1, { number: "SECRET-NUMBER" }),
        row(2, { number: "SECRET-NUMBER" }),
      ],
      fragment: "1.number",
    },
    {
      name: "a customer code that is not in the database",
      content: () => [row(1), row(2, { customerCode: "SECRET-CUSTOMER" })],
      fragment: "1 customer code",
    },
    {
      name: "invalid JSON",
      content: () => "[ { SECRET-NOT-JSON ",
      fragment: "not valid JSON",
    },
  ])(
    "exits 1 and writes nothing for $name (T17)",
    async ({ content, fragment }) => {
      const result = await runCommand(await writeFileOf(content()));

      expect(result.code).toBe(1);
      expect(result.output).toContain(fragment);
      expect(result.output).not.toContain("SECRET");
      expect(await db().contract.count()).toBe(0);
    },
  );

  it("exits 1 and writes nothing when the file is missing (T17)", async () => {
    const result = await runCommand(join(directory, "does-not-exist.json"));

    expect(result.code).toBe(1);
    expect(result.output).toBe(
      "Contract import failed: the file could not be read. Nothing was written.",
    );
    expect(await db().contract.count()).toBe(0);
  });
});

describe("import:contracts script", () => {
  function runScript(args: string[], environment: NodeJS.ProcessEnv = {}) {
    return spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/import-contracts.ts", ...args],
      {
        env: {
          ...process.env,
          DATABASE_URL: postgres?.url ?? "",
          DOTENV_CONFIG_PATH: "tests/seed-integration-no-dotenv",
          ...environment,
        },
        encoding: "utf8",
      },
    );
  }

  it("runs against a local database host, so only NODE_ENV asks for the confirmation here", () => {
    // A remote host counts as production; the cases below without the flag
    // would then need it.
    expect(["localhost", "127.0.0.1", "[::1]"]).toContain(
      new URL(postgres?.url ?? "").hostname,
    );
  });

  it("loads a file given as the first argument and exits 0 (T16)", async () => {
    const result = runScript([await writeFileOf([row(1), row(2)])]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim().split("\n")).toHaveLength(1);
    expect(await db().contract.count()).toBe(2);
  });

  it("exits 1 without echoing the file when it is invalid (T17)", async () => {
    const result = runScript([
      await writeFileOf([
        row(1, { number: "SECRET-NUMBER-99", startsOn: "x" }),
      ]),
    ]);

    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).not.toContain("SECRET");
    expect(await db().contract.count()).toBe(0);
  });

  it("exits 1 in production without --confirm-production and writes nothing", async () => {
    const result = runScript([await writeFileOf([row(1), row(2)])], {
      NODE_ENV: "production",
      TRUST_PROXY_HOPS: "0",
    });

    expect(result.status).toBe(1);
    expect(result.stdout.trim()).toBe(
      "Production requires --confirm-production.",
    );
    expect(await db().contract.count()).toBe(0);
  });

  it("imports in production with --confirm-production and exits 0", async () => {
    const result = runScript(
      [await writeFileOf([row(1), row(2)]), "--confirm-production"],
      { NODE_ENV: "production", TRUST_PROXY_HOPS: "0" },
    );

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe("Imported 2 contracts.");
    expect(await db().contract.count()).toBe(2);
  });

  it("exits 2 with the usage line for an unknown option and writes nothing", async () => {
    const result = runScript([await writeFileOf([row(1)]), "--force"]);

    expect(result.status).toBe(2);
    expect(result.stdout.trim()).toBe(
      "Usage: pnpm import:contracts [<file>] [--confirm-production]",
    );
    expect(await db().contract.count()).toBe(0);
  });

  it("accepts --confirm-production before the file", async () => {
    const result = runScript([
      "--confirm-production",
      await writeFileOf([row(1), row(2)]),
    ]);

    expect(result.status, result.stderr).toBe(0);
    expect(await db().contract.count()).toBe(2);
  });
});
