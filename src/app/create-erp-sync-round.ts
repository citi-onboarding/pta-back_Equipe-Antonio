import { createErpSyncRepository } from "../modules/erp-sync/erp-sync.repository.js";
import {
  createErpSyncService,
  type RoundLog,
  type RoundResult,
} from "../modules/erp-sync/erp-sync.service.js";
import type { Environment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
import { createErpClient } from "../shared/erp/erp-client.js";
import { HttpProblem } from "../shared/http/problem.js";

/** Leaves time to answer before a five-minute function limit. */
const ROUND_BUDGET_MS = 270_000;
/** Replays changes near the previous boundary of the incremental filter. */
const FILTER_OVERLAP_MS = 60_000;
/** The documented default page size; the ERP does not publish a maximum. */
const PAGE_SIZE = 20;

export interface ErpSyncRoundOptions {
  /** Receives every round result; silent when absent. */
  log?: RoundLog;
  now?: () => number;
}

export function createErpSyncRound(
  database: Database,
  environment: Environment,
  { log, now = Date.now }: ErpSyncRoundOptions = {},
): (startedBySession?: boolean) => Promise<RoundResult> {
  return async (startedBySession) => {
    if (!environment.ERP_API_URL || !environment.ERP_API_KEY) {
      throw new HttpProblem(
        503,
        "Service Unavailable",
        "ERP synchronization is not configured.",
      );
    }
    const client = createErpClient({
      baseUrl: environment.ERP_API_URL,
      apiKey: environment.ERP_API_KEY,
      fetch: globalThis.fetch,
      now,
    });
    const repository = createErpSyncRepository(database, now);
    const service = createErpSyncService({
      client,
      repository,
      // S3-19: the same client and repository count the ERP orders.
      orderCount: { client, store: repository },
      now,
      maxDurationMs: ROUND_BUDGET_MS,
      overlapMs: FILTER_OVERLAP_MS,
      pageSize: PAGE_SIZE,
      ...(log === undefined ? {} : { log }),
    });
    return service.run(startedBySession);
  };
}
