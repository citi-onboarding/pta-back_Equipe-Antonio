import "dotenv/config";

import {
  defaultContractsFile,
  runImportContractsCommand,
} from "../src/app/run-import-contracts-command.js";
import { createContractsImportRepository } from "../src/modules/contracts/contracts.repository.js";
import { createDatabase } from "../src/shared/database/create-database.js";

const database = createDatabase();

try {
  process.exitCode = await runImportContractsCommand({
    repository: createContractsImportRepository(database),
    filePath: process.argv[2] ?? defaultContractsFile,
    write: (line) => {
      process.stdout.write(`${line}\n`);
    },
  });
} finally {
  await database.$disconnect();
}
