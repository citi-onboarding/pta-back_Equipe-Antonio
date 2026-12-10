import { readFile } from "node:fs/promises";

import {
  importChurnScores,
  parseChurnScoresFile,
  type ChurnScoresImportRepository,
} from "../modules/churn-risk/churn-risk.import.js";
import {
  parseImportContractsArguments,
  targetsProduction,
} from "./run-import-contracts-command.js";

// Where analysis/churn/score.py writes, ignored by Git.
const defaultChurnScoresFile = "analysis/data/churn/churn-scores.csv";

const confirmOption = "--confirm-production";
const usage = `Usage: pnpm churn:import [<file>] [${confirmOption}]`;

/** The arguments of import:contracts, with the model's file as the default. */
export function parseImportChurnScoresArguments(args: string[]) {
  return parseImportContractsArguments(args, defaultChurnScoresFile);
}

interface ImportChurnScoresCommandOptions {
  repository: ChurnScoresImportRepository;
  /** The command line arguments after the script name. */
  args: string[];
  environment: {
    NODE_ENV?: string | undefined;
    DATABASE_URL?: string | undefined;
  };
  write: (line: string) => void;
}

// The file holds customer data: every message below names a kind of problem, a
// count or a line and column, never a value from the file.
function failure(reason: string): string {
  return `Churn score import failed: ${reason}. Nothing was written.`;
}

/** Loads the model's score file for operators and returns the exit code. */
export async function runImportChurnScoresCommand({
  repository,
  args,
  environment,
  write,
}: ImportChurnScoresCommandOptions): Promise<number> {
  const parsedArguments = parseImportChurnScoresArguments(args);
  if (!parsedArguments.ok) {
    write(usage);
    return 2;
  }
  // Checked before the file or the database is read.
  if (targetsProduction(environment) && !parsedArguments.confirmed) {
    write("Production requires --confirm-production.");
    return 1;
  }

  let content: Buffer;
  try {
    content = await readFile(parsedArguments.filePath);
  } catch {
    write(failure("the file could not be read"));
    return 1;
  }

  const parsed = parseChurnScoresFile(content);
  if (!parsed.ok) {
    write(failure(`invalid file (${parsed.issues.join(", ")})`));
    return 1;
  }

  try {
    const result = await importChurnScores(repository, parsed.rows, new Date());
    if (!result.ok) {
      write(
        failure(
          `${String(result.unknownCustomers)} customer code(s) are not in the database`,
        ),
      );
      return 1;
    }
    write(`Imported ${String(result.written)} churn scores.`);
    return 0;
  } catch {
    write(failure("the database could not be read or written"));
    return 1;
  }
}
