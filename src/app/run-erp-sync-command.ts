import type {
  RoundLog,
  RoundResult,
} from "../modules/erp-sync/erp-sync.service.js";
import type { Environment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
import { createErpSyncRound } from "./create-erp-sync-round.js";

interface ErpSyncCommandOptions {
  database: Database;
  environment: Environment;
  write: (line: string) => void;
  /** Receives the round result for the operator's terminal or log. */
  log?: RoundLog;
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
    case "session_rate_limited":
      return `ERP synchronization skipped: retry in ${String(result.retryAfter)} seconds.`;
    case "failed":
      return `ERP synchronization failed (${result.kind}).`;
  }
}

/** Runs one round for operators and returns the process exit code. */
export async function runErpSyncCommand({
  database,
  environment,
  write,
  log,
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

  const result = await createErpSyncRound(
    database,
    environment,
    log === undefined ? {} : { log },
  )();
  write(describe(result));
  return result.status === "failed" || result.status === "already_running"
    ? 1
    : 0;
}
