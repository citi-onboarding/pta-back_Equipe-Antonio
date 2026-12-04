import { readFile } from "node:fs/promises";

import {
  importContracts,
  parseContractImport,
  type ContractsImportRepository,
} from "../modules/contracts/contracts.import.js";

export const defaultContractsFile = "analysis/data/contracts.json";

const confirmOption = "--confirm-production";
const usage = `Usage: pnpm import:contracts [<file>] [${confirmOption}]`;

export type ImportContractsArguments =
  { ok: true; filePath: string; confirmed: boolean } | { ok: false };

/**
 * One optional file path and `--confirm-production`, in any order. Anything
 * else (an unknown or repeated option, a second path) is invalid.
 */
export function parseImportContractsArguments(
  args: string[],
): ImportContractsArguments {
  let filePath: string | undefined;
  let confirmed = false;
  for (const argument of args) {
    if (argument === confirmOption && !confirmed) {
      confirmed = true;
    } else if (
      argument === "" ||
      argument.startsWith("-") ||
      filePath !== undefined
    ) {
      return { ok: false };
    } else {
      filePath = argument;
    }
  }
  return { ok: true, filePath: filePath ?? defaultContractsFile, confirmed };
}

interface ImportContractsCommandOptions {
  repository: ContractsImportRepository;
  /** The command line arguments after the script name. */
  args: string[];
  nodeEnv: string | undefined;
  write: (line: string) => void;
}

// The file holds real contract data: every message below names a kind of
// problem, a count or a field path, never a value from the file.
function failure(reason: string): string {
  return `Contract import failed: ${reason}. Nothing was written.`;
}

/** Loads a contracts file for operators and returns the process exit code. */
export async function runImportContractsCommand({
  repository,
  args,
  nodeEnv,
  write,
}: ImportContractsCommandOptions): Promise<number> {
  const parsedArguments = parseImportContractsArguments(args);
  if (!parsedArguments.ok) {
    write(usage);
    return 1;
  }
  // Production writes need the same explicit confirmation as the other
  // production commands, checked before the file or the database is read.
  if (nodeEnv === "production" && !parsedArguments.confirmed) {
    write("Production requires --confirm-production.");
    return 1;
  }
  const { filePath } = parsedArguments;

  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch {
    write(failure("the file could not be read"));
    return 1;
  }

  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    write(failure("the file is not valid JSON"));
    return 1;
  }

  const parsed = parseContractImport(content);
  if (!parsed.ok) {
    write(failure(`invalid file (fields: ${parsed.issues.join(", ")})`));
    return 1;
  }

  try {
    const result = await importContracts(repository, parsed.rows);
    if (!result.ok) {
      write(
        failure(
          `${String(result.unknownCustomers)} customer code(s) are not in the database`,
        ),
      );
      return 1;
    }
    write(`Imported ${String(result.written)} contracts.`);
    return 0;
  } catch {
    write(failure("the database could not be read or written"));
    return 1;
  }
}
