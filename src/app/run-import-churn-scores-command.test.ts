import { describe, expect, it, vi } from "vitest";

import {
  parseImportChurnScoresArguments,
  runImportChurnScoresCommand,
} from "./run-import-churn-scores-command.js";

const defaultFile = "analysis/data/churn/churn-scores.csv";
const remote = "postgresql://user:password@db.example.com:5432/portal";

function run(args: string[], environment: Record<string, string> = {}) {
  const repository = {
    findExistingCustomerCodes: vi.fn(),
    replaceScores: vi.fn(),
  };
  const lines: string[] = [];
  const code = runImportChurnScoresCommand({
    repository,
    args,
    environment,
    write: (line) => {
      lines.push(line);
    },
  });
  return { code, lines, repository };
}

describe("churn:import command arguments (T15)", () => {
  it("reads the file the model writes when no path is given", () => {
    expect(parseImportChurnScoresArguments([])).toEqual({
      ok: true,
      filePath: defaultFile,
      confirmed: false,
    });
  });

  it.each([
    [["scores.csv", "--confirm-production"]],
    [["--confirm-production", "scores.csv"]],
  ])("accepts the path and the confirmation as %j", (args) => {
    expect(parseImportChurnScoresArguments(args)).toEqual({
      ok: true,
      filePath: "scores.csv",
      confirmed: true,
    });
  });

  it.each([
    [["--force"]],
    [["--confirm-production", "--confirm-production"]],
    [["first.csv", "second.csv"]],
    [[""]],
  ])("exits 2 with the usage line for %j", async (args) => {
    const { code, lines, repository } = run(args);

    await expect(code).resolves.toBe(2);
    expect(lines).toEqual([
      "Usage: pnpm churn:import [<file>] [--confirm-production]",
    ]);
    expect(repository.findExistingCustomerCodes).not.toHaveBeenCalled();
  });

  it.each([
    ["a remote database", { DATABASE_URL: remote }],
    ["NODE_ENV=production", { NODE_ENV: "production" }],
  ])(
    "refuses %s without the confirmation, before reading anything",
    async (_name, environment) => {
      const { code, lines, repository } = run(
        ["does-not-exist.csv"],
        environment,
      );

      await expect(code).resolves.toBe(1);
      expect(lines).toEqual(["Production requires --confirm-production."]);
      expect(repository.findExistingCustomerCodes).not.toHaveBeenCalled();
      expect(repository.replaceScores).not.toHaveBeenCalled();
    },
  );

  it("reads the file on a remote database once confirmed", async () => {
    const { code, lines } = run(
      ["does-not-exist.csv", "--confirm-production"],
      { DATABASE_URL: remote },
    );

    await expect(code).resolves.toBe(1);
    expect(lines).toEqual([
      "Churn score import failed: the file could not be read. Nothing was written.",
    ]);
  });
});
