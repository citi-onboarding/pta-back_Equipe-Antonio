import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "pg";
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
import { createChurnScoresImportRepository } from "../modules/churn-risk/churn-risk.repository.js";
import {
  createDatabase,
  type Database,
} from "../shared/database/create-database.js";
import { databaseDateToIsoDay } from "../shared/time/business-date.js";
import { runImportChurnScoresCommand } from "./run-import-churn-scores-command.js";

const header = "customer_code,band,reason,reason_text,computed_on";
const loadedAt = new Date("2026-12-07T12:00:00Z");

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
  directory = await mkdtemp(join(tmpdir(), "import-churn-scores-"));
  for (const erpCode of ["C9001", "C9002", "C9003", "C9004"]) {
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
}, 120_000);

afterAll(async () => {
  await database?.$disconnect();
  await postgres?.stop();
  if (directory !== "") await rm(directory, { recursive: true, force: true });
});

function score(customerCode: string, band: "high" | "medium" | "low") {
  return {
    customerCode,
    band,
    mainReason: "Previous reason",
    scoredOn: "2026-11-30",
  };
}

beforeEach(async () => {
  await db().churnScore.deleteMany();
  await createChurnScoresImportRepository(db()).replaceScores(
    [score("C9001", "high"), score("C9002", "low")],
    loadedAt,
  );
});

async function storedScores() {
  const rows = await db().churnScore.findMany({
    orderBy: { customerCode: "asc" },
  });
  return rows.map((row) => ({
    customerCode: row.customerCode,
    band: row.band,
    mainReason: row.mainReason,
    scoredOn: databaseDateToIsoDay(row.scoredOn),
    source: row.source,
  }));
}

const previous = [
  { ...score("C9001", "high"), source: "model" },
  { ...score("C9002", "low"), source: "model" },
];

let fileCount = 0;
async function writeCsv(...lines: string[]): Promise<string> {
  fileCount += 1;
  const path = join(directory, `scores-${String(fileCount)}.csv`);
  await writeFile(path, `${[header, ...lines].join("\n")}\n`);
  return path;
}

const fileB = () =>
  writeCsv(
    'C9003,medium,overdue_titles,"há 2 títulos vencidos, somando atraso",2026-12-01',
    "C9004,high,spend_drop,comprou menos,2026-12-01",
  );

const storedB = [
  {
    customerCode: "C9003",
    band: "medium",
    mainReason: "Há 2 títulos vencidos, somando atraso",
    scoredOn: "2026-12-01",
    source: "model",
  },
  {
    customerCode: "C9004",
    band: "high",
    mainReason: "Comprou menos",
    scoredOn: "2026-12-01",
    source: "model",
  },
];

async function runCommand(filePath: string) {
  const lines: string[] = [];
  const code = await runImportChurnScoresCommand({
    repository: createChurnScoresImportRepository(db()),
    args: [filePath],
    environment: { NODE_ENV: "test", DATABASE_URL: postgres?.url },
    write: (line) => {
      lines.push(line);
    },
  });
  return { code, output: lines.join("\n") };
}

describe("churn score import", () => {
  it("replaces the previous scores with the file, and repeating changes nothing (T12, T13)", async () => {
    const path = await fileB();

    await expect(runCommand(path)).resolves.toEqual({
      code: 0,
      output: "Imported 2 churn scores.",
    });
    expect(await storedScores()).toEqual(storedB);

    expect((await runCommand(path)).code).toBe(0);
    expect(await storedScores()).toEqual(storedB);
  });

  it.each([
    {
      name: "an unknown band on the last row",
      lines: [
        "C9003,high,spend_drop,SECRET,2026-12-01",
        "C9004,altíssimo,spend_drop,SECRET,2026-12-01",
      ],
      fragment: "line 3 band",
    },
    {
      name: "a customer that does not exist",
      lines: ["SECRET-CODE,high,spend_drop,motivo,2026-12-01"],
      fragment: "1 customer code",
    },
    { name: "no data row", lines: [], fragment: "(rows)" },
  ])(
    "exits 1 and keeps the previous scores for $name (T11)",
    async ({ lines, fragment }) => {
      const result = await runCommand(await writeCsv(...lines));

      expect(result.code).toBe(1);
      expect(result.output).toContain(fragment);
      expect(result.output).toContain("Nothing was written.");
      expect(result.output).not.toMatch(/SECRET|altíssimo/);
      expect(await storedScores()).toEqual(previous);
    },
  );

  it("exits 1 and keeps the previous scores when the file is missing (T11)", async () => {
    const result = await runCommand(join(directory, "does-not-exist.csv"));

    expect(result).toEqual({
      code: 1,
      output:
        "Churn score import failed: the file could not be read. Nothing was written.",
    });
    expect(await storedScores()).toEqual(previous);
  });

  it("keeps the previous scores when the insert fails after the delete (T11)", async () => {
    const failure = await createChurnScoresImportRepository(db())
      .replaceScores([score("C9003", "high"), score("C9003", "low")], loadedAt)
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).not.toContain("C9003");
    expect((failure as Error).cause).toBeUndefined();
    expect(await storedScores()).toEqual(previous);
  });

  it("waits for a concurrent replacement and leaves only its own scores (T12)", async () => {
    const other = new Client({ connectionString: postgres?.url });
    await other.connect();
    try {
      // The other writer takes no table lock: only the import's own lock can
      // keep its rows from surviving next to the imported ones.
      await other.query("BEGIN");
      await other.query("DELETE FROM churn_scores");
      await other.query(
        `INSERT INTO churn_scores
           (customer_code, band, main_reason, scored_on, source, loaded_at)
         VALUES ('C9003', 'high', 'Other', '2026-12-01', 'model', now())`,
      );

      const replacing = createChurnScoresImportRepository(db()).replaceScores(
        [score("C9004", "medium")],
        loadedAt,
      );
      await vi.waitFor(
        async () => {
          const [waiting] = await db().$queryRaw<{ total: number }[]>`
            SELECT count(*)::int AS total
              FROM pg_stat_activity
             WHERE datname = current_database()
               AND wait_event_type = 'Lock'`;
          expect(waiting?.total).toBe(1);
        },
        { timeout: 3_000, interval: 50 },
      );
      await other.query("COMMIT");
      await replacing;
    } finally {
      await other.end();
    }

    expect(await storedScores()).toEqual([
      { ...score("C9004", "medium"), source: "model" },
    ]);
  });
});

describe("churn:import script", () => {
  function runScript(args: string[], environment: NodeJS.ProcessEnv = {}) {
    return spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/import-churn-scores.ts", ...args],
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

  it("imports the given file and exits 0", async () => {
    const result = runScript([await fileB()]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe("Imported 2 churn scores.");
    expect(await storedScores()).toEqual(storedB);
  });

  it("exits 1 in production without the confirmation (T15)", async () => {
    const result = runScript([await fileB()], {
      NODE_ENV: "production",
      TRUST_PROXY_HOPS: "0",
    });

    expect(result.status).toBe(1);
    expect(result.stdout.trim()).toBe(
      "Production requires --confirm-production.",
    );
    expect(await storedScores()).toEqual(previous);
  });
});
