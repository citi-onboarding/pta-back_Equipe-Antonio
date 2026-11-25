import type { RoundResult } from "../modules/erp-sync/erp-sync.service.js";
import type { Environment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
import { createErpSyncRound } from "./create-erp-sync-round.js";

interface ErpSyncCommandOptions {
  database: Database;
  environment: Environment;
  write: (line: string) => void;
}

function describe(result: RoundResult): string {
  switch (result.status) {
    case "completed":
      return "ERP synchronization completed.";
    case "interrupted":
      return "ERP synchronization interrupted by the time budget; run it again to resume.";
    case "cooling_down":
      return `ERP synchronization skipped: the ERP rate limit lasts until ${result.until.toISOString()}.`;
    case "already_running":
      return "ERP synchronization skipped: another round is running.";
    case "failed":
      return `ERP synchronization failed (${result.kind}).`;
  }
}

/** Runs one round for operators and returns the process exit code. */
export async function runErpSyncCommand({
  database,
  environment,
  write,
}: ErpSyncCommandOptions): Promise<number> {
  const missing = [
    environment.ERP_API_URL ? undefined : "ERP_API_URL",
    environment.ERP_API_KEY ? undefined : "ERP_API_KEY",
  ].filter((name) => name !== undefined);
  if (missing.length > 0) {
    write(
      `ERP synchronization is not configured. Set ${missing.join(" and ")} in the server environment.`,
    );
    return 1;
  }

  const result = await createErpSyncRound(database, environment)();
  write(describe(result));
  return result.status === "failed" || result.status === "already_running"
    ? 1
    : 0;
}
