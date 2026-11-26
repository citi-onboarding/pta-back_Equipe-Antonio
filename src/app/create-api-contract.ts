import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import { registerAuthOpenApi } from "../modules/auth/auth.openapi.js";
import {
  createOpenApiDocument,
  openApiRegistry,
} from "../shared/http/openapi.js";

export function createApiContract() {
  const registry = new OpenAPIRegistry([openApiRegistry]);
  registerAuthOpenApi(registry);
  return createOpenApiDocument(registry);
}
