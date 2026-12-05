import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ContractsImportRepository } from "../modules/contracts/contracts.import.js";
import {
  defaultContractsFile,
  parseImportContractsArguments,
  runImportContractsCommand,
} from "./run-import-contracts-command.js";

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
let missingFile = "";

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "run-import-contracts-"));
  validFile = join(directory, "contracts.json");
  missingFile = join(directory, "missing.json");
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

const localUrl = "postgresql://user:password@localhost:5432/distrilux";
const remoteUrl = "postgresql://user:password@db.example.com:5432/postgres";

async function run(
  repository: ContractsImportRepository,
  args: string[] = [validFile],
  nodeEnv: string | undefined = "test",
  databaseUrl: string | undefined = localUrl,
) {
  const lines: string[] = [];
  const code = await runImportContractsCommand({
    repository,
    args,
    environment: { NODE_ENV: nodeEnv, DATABASE_URL: databaseUrl },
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

describe("runImportContractsCommand in production", () => {
  it("exits 1 without the confirmation before reading the file", async () => {
    const repository = fakeRepository();

    // A missing file proves the guard answers before any read.
    const result = await run(repository, [missingFile], "production");

    expect(result.code).toBe(1);
    expect(result.lines).toEqual(["Production requires --confirm-production."]);
    expect(repository.findExistingCustomerCodes).not.toHaveBeenCalled();
    expect(repository.upsertContracts).not.toHaveBeenCalled();
  });

  it.each([
    {
      order: "after the file",
      args: () => [validFile, "--confirm-production"],
    },
    {
      order: "before the file",
      args: () => ["--confirm-production", validFile],
    },
  ])("imports with the confirmation $order", async ({ args }) => {
    const repository = fakeRepository();

    const result = await run(repository, args(), "production");

    expect(result.code).toBe(0);
    expect(result.lines).toEqual(["Imported 1 contracts."]);
    expect(repository.upsertContracts).toHaveBeenCalledOnce();
  });

  it("does not ask for the confirmation outside production on a local host", async () => {
    const repository = fakeRepository();

    const result = await run(repository, [validFile], "development");

    expect(result.code).toBe(0);
    expect(repository.upsertContracts).toHaveBeenCalledOnce();
  });

  it.each(["localhost", "127.0.0.1", "[::1]"])(
    "writes without the confirmation when the database host is %s",
    async (host) => {
      const repository = fakeRepository();

      const result = await run(
        repository,
        [validFile],
        "development",
        `postgresql://user:password@${host}:5432/distrilux`,
      );

      expect(result.code).toBe(0);
      expect(repository.upsertContracts).toHaveBeenCalledOnce();
    },
  );
});

describe("runImportContractsCommand against a remote database", () => {
  it("exits 1 without the confirmation outside production and reads nothing", async () => {
    const repository = fakeRepository();

    // Staging is remote too: a non-local host counts as production.
    const result = await run(
      repository,
      [missingFile],
      "development",
      remoteUrl,
    );

    expect(result.code).toBe(1);
    expect(result.lines).toEqual(["Production requires --confirm-production."]);
    expect(repository.findExistingCustomerCodes).not.toHaveBeenCalled();
    expect(repository.upsertContracts).not.toHaveBeenCalled();
  });

  it("imports with the confirmation", async () => {
    const repository = fakeRepository();

    const result = await run(
      repository,
      [validFile, "--confirm-production"],
      "development",
      remoteUrl,
    );

    expect(result).toEqual({ code: 0, lines: ["Imported 1 contracts."] });
    expect(repository.upsertContracts).toHaveBeenCalledOnce();
  });
});

describe("parseImportContractsArguments", () => {
  it("uses secrets/contracts.json, the path of the production guide, by default", () => {
    expect(defaultContractsFile).toBe("secrets/contracts.json");
  });

  it.each([
    { args: [], filePath: "secrets/contracts.json", confirmed: false },
    {
      args: ["--confirm-production"],
      filePath: "secrets/contracts.json",
      confirmed: true,
    },
    {
      args: ["other/contracts.json"],
      filePath: "other/contracts.json",
      confirmed: false,
    },
    {
      args: ["--confirm-production", "other/contracts.json"],
      filePath: "other/contracts.json",
      confirmed: true,
    },
  ])("reads $args", ({ args, filePath, confirmed }) => {
    expect(parseImportContractsArguments(args)).toEqual({
      ok: true,
      filePath,
      confirmed,
    });
  });

  it.each([
    { name: "an unknown option", args: ["--force"] },
    {
      name: "a repeated confirmation",
      args: ["--confirm-production", "--confirm-production"],
    },
    { name: "two files", args: ["a.json", "b.json"] },
    { name: "an empty file name", args: [""] },
  ])("rejects $name", ({ args }) => {
    expect(parseImportContractsArguments(args)).toEqual({ ok: false });
  });

  it("exits 2 with the usage line before reading the file for invalid arguments", async () => {
    const repository = fakeRepository();

    const result = await run(
      repository,
      [missingFile, "--force"],
      "production",
    );

    expect(result.code).toBe(2);
    expect(result.lines).toEqual([
      "Usage: pnpm import:contracts [<file>] [--confirm-production]",
    ]);
    expect(repository.findExistingCustomerCodes).not.toHaveBeenCalled();
  });
});
