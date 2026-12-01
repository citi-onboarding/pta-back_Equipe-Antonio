import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import { registerAuthOpenApi } from "../modules/auth/auth.openapi.js";
import { registerCustomersOpenApi } from "../modules/customers/customers.openapi.js";
import { registerDocumentTriageOpenApi } from "../modules/document-triage/document-triage.openapi.js";
import { registerErpSyncOpenApi } from "../modules/erp-sync/erp-sync.openapi.js";
import { registerSalesDashboardOpenApi } from "../modules/sales-dashboard/sales-dashboard.openapi.js";
import {
  createOpenApiDocument,
  openApiRegistry,
} from "../shared/http/openapi.js";

export function createApiContract() {
  const registry = new OpenAPIRegistry([openApiRegistry]);
  registerAuthOpenApi(registry);
  // The bearer scheme registered by the authentication module.
  registerErpSyncOpenApi(registry, "bearerAuth");
  registerCustomersOpenApi(registry, "bearerAuth");
  registerDocumentTriageOpenApi(registry, "bearerAuth");
  registerSalesDashboardOpenApi(registry, "bearerAuth");
  return createOpenApiDocument(registry);
}
