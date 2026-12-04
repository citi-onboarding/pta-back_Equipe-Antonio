import { readFile } from "node:fs/promises";

import {
  importContracts,
  parseContractImport,
  type ContractsImportRepository,
} from "../modules/contracts/contracts.import.js";

export const defaultContractsFile = "analysis/data/contracts.json";

interface ImportContractsCommandOptions {
  repository: ContractsImportRepository;
  filePath: string;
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
  filePath,
  write,
}: ImportContractsCommandOptions): Promise<number> {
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
