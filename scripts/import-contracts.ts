import "dotenv/config";

import { runImportContractsCommand } from "../src/app/run-import-contracts-command.js";
import { createContractsImportRepository } from "../src/modules/contracts/contracts.repository.js";
import { createDatabase } from "../src/shared/database/create-database.js";

const database = createDatabase();

try {
  process.exitCode = await runImportContractsCommand({
    repository: createContractsImportRepository(database),
    args: process.argv.slice(2),
    environment: {
      NODE_ENV: process.env.NODE_ENV,
      DATABASE_URL: process.env.DATABASE_URL,
    },
    write: (line) => {
      process.stdout.write(`${line}\n`);
    },
  });
} finally {
  await database.$disconnect();
}
