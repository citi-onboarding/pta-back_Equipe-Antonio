import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import { problemSchema } from "../../shared/http/problem.js";
import { contractListResponseSchema } from "./contracts.schemas.js";
import { unexpectedErrorResponse } from "../../shared/http/openapi.js";

/**
 * Documents the contract list. `sessionScheme` names the security scheme the
 * authentication module registers for signed-in users; it is passed in because
 * a module does not import another module.
 */
export function registerContractsOpenApi(
  registry: OpenAPIRegistry,
  sessionScheme: string,
): void {
  const problem = (description: string) => ({
    description,
    content: { "application/problem+json": { schema: problemSchema } },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/contracts",
    summary: "List supply contracts with their notice deadline",
    description:
      "Every contract with the notice deadline (end of validity minus the notice days) and its situation on today's date in Recife. Ordered by ascending notice deadline, so past deadlines come first, then by number. Only a manager may read it.",
    security: [{ [sessionScheme]: [] }],
    responses: {
      200: {
        description: "The contracts, possibly none.",
        content: {
          "application/json": { schema: contractListResponseSchema },
        },
      },
      401: problem("A valid session is required."),
      403: problem("Only a manager may read the contracts."),
      500: unexpectedErrorResponse,
    },
  });
}
