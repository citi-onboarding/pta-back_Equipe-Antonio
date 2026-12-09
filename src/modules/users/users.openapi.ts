import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import { unexpectedErrorResponse } from "../../shared/http/openapi.js";
import { problemSchema } from "../../shared/http/problem.js";
import { userListSchema } from "./users.schemas.js";

export function registerUsersOpenApi(
  registry: OpenAPIRegistry,
  sessionScheme: string,
): void {
  const problem = (description: string) => ({
    description,
    content: { "application/problem+json": { schema: problemSchema } },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/users",
    summary: "List every portal account for administrators",
    security: [{ [sessionScheme]: [] }],
    responses: {
      200: {
        description: "Every account, ordered by e-mail in code point order.",
        content: { "application/json": { schema: userListSchema } },
      },
      401: problem("A valid session is required."),
      403: problem("Administrator access is required."),
      500: unexpectedErrorResponse,
    },
  });
}
