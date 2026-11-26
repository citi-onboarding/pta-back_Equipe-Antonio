import "dotenv/config";

import pino from "pino";

import { runErpSyncCommand } from "../src/app/run-erp-sync-command.js";
import { env } from "../src/shared/config/env.js";
import { createDatabase } from "../src/shared/database/create-database.js";
import { createLogger } from "../src/shared/logging/logger.js";

const database = createDatabase();

try {
  process.exitCode = await runErpSyncCommand({
    database,
    environment: env,
    write: (line) => {
      process.stdout.write(`${line}\n`);
    },
    // JSON log lines go to stderr, so stdout keeps the one-line summary.
    log: createLogger(env, pino.destination(2)).child({ module: "erp-sync" }),
  });
} finally {
  await database.$disconnect();
}
