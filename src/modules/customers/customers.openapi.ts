import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import {
  problemSchema,
  validationProblemSchema,
} from "../../shared/http/problem.js";
import {
  customerCodeParamSchema,
  customerRecordResponseSchema,
  customerSearchResponseSchema,
  searchQuerySchema,
} from "./customers.schemas.js";
import { unexpectedErrorResponse } from "../../shared/http/openapi.js";

/**
 * Documents the customer search and the customer record. `sessionScheme`
 * names the security scheme the authentication module registers for signed-in
 * users; it is passed in because a module does not import another module.
 */
export function registerCustomersOpenApi(
  registry: OpenAPIRegistry,
  sessionScheme: string,
): void {
  const session = { [sessionScheme]: [] };
  const problem = (description: string) => ({
    description,
    content: { "application/problem+json": { schema: problemSchema } },
  });
  const invalidInput = (description: string) => ({
    description,
    content: {
      "application/problem+json": { schema: validationProblemSchema },
    },
  });

  const unauthorized = problem("A valid session is required.");

  registry.registerPath({
    method: "get",
    path: "/api/v1/customers",
    summary: "Search customers",
    description:
      "Finds customers by part of the company name or of the code, ignoring case and accents, or by CNPJ digits when the text is numeric. A seller only finds the customers of the own portfolio. At most 20 results, in alphabetical order.",
    security: [session],
    request: { query: searchQuerySchema },
    responses: {
      200: {
        description: "The customers that match, possibly none.",
        content: {
          "application/json": { schema: customerSearchResponseSchema },
        },
      },
      400: invalidInput(
        "The search text is missing or not 2 to 100 characters.",
      ),
      401: unauthorized,
      403: problem("The signed-in user may not search customers."),
      500: unexpectedErrorResponse,
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/customers/{code}",
    summary: "Read a customer record",
    description:
      "Returns the credit figures in cents, the overdue receivables and whether a new order is allowed, with every reason when it is not. A seller only opens the customers of the own portfolio.",
    security: [session],
    request: { params: customerCodeParamSchema },
    responses: {
      200: {
        description: "The customer record.",
        content: {
          "application/json": { schema: customerRecordResponseSchema },
        },
      },
      400: invalidInput("The customer code is not 1 to 64 characters."),
      401: unauthorized,
      403: problem(
        "The signed-in user may not open this customer, for example a seller asking for a customer of another seller.",
      ),
      404: problem("No customer has this code."),
      500: unexpectedErrorResponse,
    },
  });
}
