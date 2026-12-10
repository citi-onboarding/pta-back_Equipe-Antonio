import "dotenv/config";

import { runRevokeUserSessionsCommand } from "../src/app/run-revoke-user-sessions-command.js";
import { createSessionRevocationRepository } from "../src/modules/auth/auth.repository.js";
import { createDatabase } from "../src/shared/database/create-database.js";

const database = createDatabase();

try {
  process.exitCode = await runRevokeUserSessionsCommand({
    repository: createSessionRevocationRepository(database),
    args: process.argv.slice(2),
    write: (line) => {
      process.stdout.write(`${line}\n`);
    },
  });
} finally {
  await database.$disconnect();
}
