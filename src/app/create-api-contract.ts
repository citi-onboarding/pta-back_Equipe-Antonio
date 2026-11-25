import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import { registerErpSyncOpenApi } from "../modules/erp-sync/erp-sync.openapi.js";
import {
  createOpenApiDocument,
  openApiRegistry,
} from "../shared/http/openapi.js";

export function createApiContract() {
  const registry = new OpenAPIRegistry([openApiRegistry]);
  registerErpSyncOpenApi(registry);
  return createOpenApiDocument(registry);
}
