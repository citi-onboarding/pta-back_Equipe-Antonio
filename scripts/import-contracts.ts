import "dotenv/config";

import { runImportContractsCommand } from "../src/app/run-import-contracts-command.js";
import { createContractsImportRepository } from "../src/modules/contracts/contracts.repository.js";
import { createDatabase } from "../src/shared/database/create-database.js";

const database = createDatabase();

try {
  process.exitCode = await runImportContractsCommand({
    repository: createContractsImportRepository(database),
    args: process.argv.slice(2),
    nodeEnv: process.env.NODE_ENV,
    write: (line) => {
      process.stdout.write(`${line}\n`);
    },
  });
} finally {
  await database.$disconnect();
}
