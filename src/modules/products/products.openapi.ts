import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import {
  problemSchema,
  validationProblemSchema,
} from "../../shared/http/problem.js";
import {
  productSearchResponseSchema,
  searchQuerySchema,
} from "./products.schemas.js";
import { unexpectedErrorResponse } from "../../shared/http/openapi.js";

/**
 * Documents the product search. `sessionScheme` names the security scheme the
 * authentication module registers for signed-in users; it is passed in because
 * a module does not import another module.
 */
export function registerProductsOpenApi(
  registry: OpenAPIRegistry,
  sessionScheme: string,
): void {
  const problem = (description: string) => ({
    description,
    content: { "application/problem+json": { schema: problemSchema } },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/products",
    summary: "Search active products",
    description:
      "Finds active products by part of the code or description, ignoring case and accents. Each result carries the ERP list price in cents. At most 20 results, ordered by description and then code.",
    security: [{ [sessionScheme]: [] }],
    request: { query: searchQuerySchema },
    responses: {
      200: {
        description: "The active products that match, possibly none.",
        content: {
          "application/json": { schema: productSearchResponseSchema },
        },
      },
      400: {
        description: "The search text is missing or not 2 to 100 characters.",
        content: {
          "application/problem+json": { schema: validationProblemSchema },
        },
      },
      401: problem("A valid session is required."),
      403: problem("The signed-in user may not search products."),
      500: unexpectedErrorResponse,
    },
  });
}
