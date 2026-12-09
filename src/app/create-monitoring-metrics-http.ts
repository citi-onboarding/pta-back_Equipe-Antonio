import { createMonitoringMetricsRepository } from "../modules/monitoring-metrics/monitoring-metrics.repository.js";
import type { MonitoringMetricsHttpDependencies } from "../modules/monitoring-metrics/monitoring-metrics.router.js";
import { createMonitoringMetricsService } from "../modules/monitoring-metrics/monitoring-metrics.service.js";
import type { Environment } from "../shared/config/env.js";
import type { Database } from "../shared/database/create-database.js";
import { requireRole } from "../shared/http/require-role.js";

export interface MonitoringMetricsOptions {
  /** Request clock; tests fix it to cross Recife's midnight. */
  now?: () => number;
}

/**
 * Composes the monitoring metrics route. It mounts after `authenticate`, so
 * the guard only checks the role: MANAGER alone (RN-08). Whether the portal
 * sends orders to the ERP is read from the environment, as the server knows
 * no history of that switch.
 */
export function createMonitoringMetricsHttpDependencies(
  database: Database,
  environment: Pick<Environment, "ERP_ORDER_WRITES">,
  { now = Date.now }: MonitoringMetricsOptions = {},
): MonitoringMetricsHttpDependencies {
  return {
    service: createMonitoringMetricsService({
      repository: createMonitoringMetricsRepository(database),
      erpOrderWrites: environment.ERP_ORDER_WRITES,
      now,
    }),
    requireMetricsRole: requireRole("MANAGER"),
  };
}
