import "dotenv/config";

import pino from "pino";

import { runTriagePurgeCommand } from "../src/app/run-triage-purge-command.js";
import { purgeExpiredTriageData } from "../src/app/purge-expired-triage-data.js";
import { createContractProposalsRepository } from "../src/modules/contract-proposals/contract-proposals.repository.js";
import { createDocumentForwardsRepository } from "../src/modules/document-triage/document-triage.forwards.repository.js";
import { createOrderImportRepository } from "../src/modules/document-triage/document-triage.order-imports.repository.js";
import { createDocumentTriageRepository } from "../src/modules/document-triage/document-triage.repository.js";
import { env } from "../src/shared/config/env.js";
import { createDatabase } from "../src/shared/database/create-database.js";
import { createLogger } from "../src/shared/logging/logger.js";

const database = createDatabase();
const documents = createDocumentTriageRepository(database);
const imports = createOrderImportRepository(database);
const proposals = createContractProposalsRepository(database);
const forwards = createDocumentForwardsRepository(database);

try {
  await runTriagePurgeCommand({
    purge: (at) =>
      purgeExpiredTriageData({ documents, imports, proposals, forwards }, at),
    now: () => new Date(),
    log: createLogger(env, pino.destination(2)).child({
      module: "document-triage",
    }),
    write: (line) => process.stdout.write(`${line}\n`),
  });
} catch {
  process.stderr.write(
    "Triage PDF purge failed. Check the database and retry.\n",
  );
  process.exitCode = 1;
} finally {
  await database.$disconnect();
}
