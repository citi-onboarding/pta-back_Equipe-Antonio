import type { RequestHandler } from "express";

import { createErpSyncRepository } from "../modules/erp-sync/erp-sync.repository.js";
import type { ErpSyncHttpDependencies } from "../modules/erp-sync/erp-sync.router.js";
import type { RoundLog } from "../modules/erp-sync/erp-sync.service.js";
import type { Environment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
import { requireRole } from "../shared/http/require-role.js";
import { createErpSyncRound } from "./create-erp-sync-round.js";

/** Any signed-in user may read the synchronization freshness. */
const requireSignedInUser = requireRole(
  "SELLER",
  "MANAGER",
  "FINANCE",
  "ADMIN",
);

const requireAdminRole = requireRole("ADMIN");

/**
 * Composes the ERP synchronization routes with S1-01 authentication.
 *
 * The status route mounts after `authenticate`, so its guard only requires a
 * signed-in user. The run route mounts before it, so the scheduler can prove
 * itself with `X-Sync-Secret`; without the secret, the administrator path
 * signs the session in first and then requires the ADMIN role.
 */
export function createErpSyncHttpDependencies(
  database: Database,
  environment: Environment,
  authenticate: RequestHandler,
  log: RoundLog,
): ErpSyncHttpDependencies {
  return {
    runRound: createErpSyncRound(database, environment, { log }),
    readStatus: () => createErpSyncRepository(database).findStatus(),
    readRuns: (paging) => createErpSyncRepository(database).listRuns(paging),
    requireAdminRole,
    schedulerSecret: environment.SYNC_CRON_SECRET,
    requireSession: requireSignedInUser,
    requireAdmin: (request, response, next) =>
      authenticate(request, response, () =>
        requireAdminRole(request, response, next),
      ),
  };
}
