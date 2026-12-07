import "dotenv/config";

import { runImportChurnScoresCommand } from "../src/app/run-import-churn-scores-command.js";
import { createChurnScoresImportRepository } from "../src/modules/churn-risk/churn-risk.repository.js";
import { createDatabase } from "../src/shared/database/create-database.js";

const database = createDatabase();

try {
  process.exitCode = await runImportChurnScoresCommand({
    repository: createChurnScoresImportRepository(database),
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
