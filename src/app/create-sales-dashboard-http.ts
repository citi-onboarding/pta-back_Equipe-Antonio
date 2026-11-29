import { createSalesDashboardRepository } from "../modules/sales-dashboard/sales-dashboard.repository.js";
import type { SalesDashboardHttpDependencies } from "../modules/sales-dashboard/sales-dashboard.router.js";
import { createSalesDashboardService } from "../modules/sales-dashboard/sales-dashboard.service.js";
import type { Database } from "../shared/database/create-database.js";
import { requireRole } from "../shared/http/require-role.js";

export interface SalesDashboardOptions {
  /** Request clock; tests fix it to cross Recife's midnight. */
  now?: () => number;
}

/**
 * Composes the sales dashboard routes. They mount after `authenticate`, so the
 * guards only check the role: revenue for MANAGER and FINANCE, overdue
 * customers also for SELLER, whose portfolio the service restricts.
 */
export function createSalesDashboardHttpDependencies(
  database: Database,
  { now = Date.now }: SalesDashboardOptions = {},
): SalesDashboardHttpDependencies {
  return {
    service: createSalesDashboardService({
      repository: createSalesDashboardRepository(database),
      now,
    }),
    requireRevenueRole: requireRole("MANAGER", "FINANCE"),
    requireOverdueRole: requireRole("SELLER", "MANAGER", "FINANCE"),
  };
}
