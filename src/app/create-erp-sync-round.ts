import { createErpSyncRepository } from "../modules/erp-sync/erp-sync.repository.js";
import {
  createErpSyncService,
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

export function createErpSyncRound(
  database: Database,
  environment: Environment,
  now: () => number = Date.now,
): () => Promise<RoundResult> {
  return async () => {
    if (!environment.ERP_API_URL || !environment.ERP_API_KEY) {
      throw new HttpProblem(
        503,
        "Service Unavailable",
        "ERP synchronization is not configured.",
      );
    }
    const service = createErpSyncService({
      client: createErpClient({
        baseUrl: environment.ERP_API_URL,
        apiKey: environment.ERP_API_KEY,
        fetch: globalThis.fetch,
        now,
      }),
      repository: createErpSyncRepository(database, now),
      now,
      maxDurationMs: ROUND_BUDGET_MS,
      overlapMs: FILTER_OVERLAP_MS,
      pageSize: PAGE_SIZE,
    });
    return service.run();
  };
}
