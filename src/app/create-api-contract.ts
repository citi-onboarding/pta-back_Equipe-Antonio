import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import { registerAuthOpenApi } from "../modules/auth/auth.openapi.js";
import { registerAgentRunsOpenApi } from "../modules/agent-runs/agent-runs.openapi.js";
import { registerChurnRiskOpenApi } from "../modules/churn-risk/churn-risk.openapi.js";
import { registerContractsOpenApi } from "../modules/contracts/contracts.openapi.js";
import { registerContractProposalsOpenApi } from "../modules/contract-proposals/contract-proposals.openapi.js";
import { registerCustomersOpenApi } from "../modules/customers/customers.openapi.js";
import { registerDocumentForwardsOpenApi } from "../modules/document-triage/document-triage.forwards.openapi.js";
import { registerDocumentTriageOpenApi } from "../modules/document-triage/document-triage.openapi.js";
import { registerErpSyncOpenApi } from "../modules/erp-sync/erp-sync.openapi.js";
import { registerHistoryLoadOpenApi } from "../modules/history-load/history-load.openapi.js";
import { registerMonitoringMetricsOpenApi } from "../modules/monitoring-metrics/monitoring-metrics.openapi.js";
import { registerNoticesOpenApi } from "../modules/notices/notices.openapi.js";
import { registerOrdersOpenApi } from "../modules/orders/orders.openapi.js";
import { registerProductsOpenApi } from "../modules/products/products.openapi.js";
import { registerSalesDashboardOpenApi } from "../modules/sales-dashboard/sales-dashboard.openapi.js";
import { registerUsersOpenApi } from "../modules/users/users.openapi.js";
import {
  createOpenApiDocument,
  openApiRegistry,
} from "../shared/http/openapi.js";

export function createApiContract() {
  const registry = new OpenAPIRegistry([openApiRegistry]);
  registerAuthOpenApi(registry);
  registerAgentRunsOpenApi(registry, "bearerAuth");
  // The bearer scheme registered by the authentication module.
  registerErpSyncOpenApi(registry, "bearerAuth");
  registerCustomersOpenApi(registry, "bearerAuth");
  registerContractsOpenApi(registry, "bearerAuth");
  registerContractProposalsOpenApi(registry, "bearerAuth");
  registerChurnRiskOpenApi(registry, "bearerAuth");
  registerDocumentTriageOpenApi(registry, "bearerAuth");
  registerDocumentForwardsOpenApi(registry, "bearerAuth");
  registerProductsOpenApi(registry, "bearerAuth");
  registerNoticesOpenApi(registry, "bearerAuth");
  registerOrdersOpenApi(registry, "bearerAuth");
  registerSalesDashboardOpenApi(registry, "bearerAuth");
  registerHistoryLoadOpenApi(registry, "bearerAuth");
  registerMonitoringMetricsOpenApi(registry, "bearerAuth");
  registerUsersOpenApi(registry, "bearerAuth");
  return createOpenApiDocument(registry);
}
