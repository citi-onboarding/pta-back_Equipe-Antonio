import "dotenv/config";

import { runErpSyncCommand } from "../src/app/run-erp-sync-command.js";
import { env } from "../src/shared/config/env.js";
import { createDatabase } from "../src/shared/database/create-database.js";

const database = createDatabase();

try {
  process.exitCode = await runErpSyncCommand({
    database,
    environment: env,
    write: (line) => {
      process.stdout.write(`${line}\n`);
    },
  });
} finally {
  await database.$disconnect();
}
