import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import { unexpectedErrorResponse } from "../../shared/http/openapi.js";
import { problemSchema } from "../../shared/http/problem.js";
import { noticesResponseSchema } from "./notices.schemas.js";

export function registerNoticesOpenApi(
  registry: OpenAPIRegistry,
  sessionScheme: string,
): void {
  const problem = (description: string) => ({
    description,
    content: { "application/problem+json": { schema: problemSchema } },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/notices",
    summary: "List operational notices",
    description:
      "Managers see contract and finance notices, sellers see contract notices for their current customers, and finance users see waiting orders.",
    security: [{ [sessionScheme]: [] }],
    responses: {
      200: {
        description: "The role-scoped notices, possibly empty.",
        content: { "application/json": { schema: noticesResponseSchema } },
      },
      401: problem("A valid session is required."),
      403: problem(
        "Only managers, sellers, and finance users may read notices.",
      ),
      500: unexpectedErrorResponse,
    },
  });
}
