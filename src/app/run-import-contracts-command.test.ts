import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ContractsImportRepository } from "../modules/contracts/contracts.import.js";
import { runImportContractsCommand } from "./run-import-contracts-command.js";

const databaseFailure =
  "Contract import failed: the database could not be read or written. Nothing was written.";

const validRow = {
  number: "IMP-001",
  customerCode: "C9001",
  startsOn: "2026-01-01",
  endsOn: "2026-12-31",
  noticeDays: 30,
  autoRenewal: false,
  paymentTermsDays: 28,
  minimumMonthlyCents: 100_000,
  hasAmendment: false,
};

let directory = "";
let validFile = "";

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "run-import-contracts-"));
  validFile = join(directory, "contracts.json");
  await writeFile(validFile, JSON.stringify([validRow]));
});

afterAll(async () => {
  if (directory !== "") await rm(directory, { recursive: true, force: true });
});

function fakeRepository(
  overrides: Partial<ContractsImportRepository> = {},
): ContractsImportRepository {
  return {
    findExistingCustomerCodes: vi.fn().mockResolvedValue(["C9001"]),
    upsertContracts: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

async function run(repository: ContractsImportRepository) {
  const lines: string[] = [];
  const code = await runImportContractsCommand({
    repository,
    filePath: validFile,
    write: (line) => {
      lines.push(line);
    },
  });
  return { code, lines };
}

describe("runImportContractsCommand database failures", () => {
  it("answers a failed customer read with the generic database message and no detail", async () => {
    const repository = fakeRepository({
      findExistingCustomerCodes: vi
        .fn()
        .mockRejectedValue(new Error("connection to SECRET-HOST refused")),
    });

    const result = await run(repository);

    expect(result.code).toBe(1);
    expect(result.lines).toEqual([databaseFailure]);
    expect(repository.upsertContracts).not.toHaveBeenCalled();
  });

  it("answers a failed write with the same message and no detail", async () => {
    const repository = fakeRepository({
      upsertContracts: vi
        .fn()
        .mockRejectedValue(new Error("duplicate key SECRET-NUMBER")),
    });

    const result = await run(repository);

    expect(result.code).toBe(1);
    expect(result.lines).toEqual([databaseFailure]);
  });
});
