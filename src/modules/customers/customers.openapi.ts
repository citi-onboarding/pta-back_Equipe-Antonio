import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";

import {
  problemSchema,
  validationProblemSchema,
} from "../../shared/http/problem.js";
import {
  customerCodeParamSchema,
  customerRecentResponseSchema,
  customerRecordResponseSchema,
  customerRefreshResponseSchema,
  customerRefreshTooSoonSchema,
  customerRefreshTooSoonType,
  customerRefreshUnavailableSchema,
  customerRefreshUnavailableType,
  customerRefreshUserRateLimitSchema,
  customerRefreshUserRateLimitType,
  customerSearchResponseSchema,
  searchQuerySchema,
} from "./customers.schemas.js";
import { unexpectedErrorResponse } from "../../shared/http/openapi.js";

/**
 * Documents customer lists, records and the record refresh. `sessionScheme`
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
      "Finds customers by part of the company name or of the code, ignoring case and accents, or by CNPJ digits when the text is numeric. A seller finds customers in the current portfolio or with a recorded transfer from that seller. At most 20 results, in alphabetical order. Each summary includes hasOverdue, which is false for customers outside the seller's current portfolio.",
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
    path: "/api/v1/customers/recent",
    summary: "List recent customers",
    description:
      "Returns up to five customers ranked by the latest Recife calendar day of a non-draft portal order or issued billing title, with ties broken by customer code ascending. Sellers see their current portfolio. Managers and finance see all portfolios.",
    security: [session],
    responses: {
      200: {
        description: "The customers with recent activity, possibly none.",
        content: {
          "application/json": { schema: customerRecentResponseSchema },
        },
      },
      401: unauthorized,
      403: problem("The signed-in user may not list recent customers."),
      500: unexpectedErrorResponse,
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/customers/{code}",
    summary: "Read a customer record",
    description:
      "Returns ERP titles ordered by issue date and title number descending. The current seller, managers and finance receive FULL access with all titles, credit figures in cents, overdue receivables and new-order eligibility. A former seller receives FORMER_SELLER access with titles from periods they served and null for all six credit fields.",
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
        "An administrator, or a seller without a seller code, also for a code that does not exist.",
      ),
      404: problem(
        "No customer has this code, or it is outside the seller's portfolio; both answers are the same.",
      ),
      500: unexpectedErrorResponse,
    },
  });
  registry.registerPath({
    method: "post",
    path: "/api/v1/customers/{code}/refresh",
    summary: "Refresh a customer from the ERP",
    description:
      "Reads the customer and its titles from the ERP, stores them and answers the recalculated record. A seller refreshes only customers of the current portfolio. One refresh per customer every 120 seconds, with at most 4 ERP reads. Each user can start five refreshes per rolling minute. It can take about 15 seconds.",
    security: [session],
    request: { params: customerCodeParamSchema },
    responses: {
      200: {
        description:
          "The refreshed record. FORMER_SELLER when the ERP moved the customer to another seller.",
        content: {
          "application/json": { schema: customerRefreshResponseSchema },
        },
      },
      400: invalidInput("The customer code is not 1 to 64 characters."),
      401: unauthorized,
      403: problem("The signed-in user may not refresh customers."),
      404: problem(
        "No customer has this code, or it is not in the seller's current portfolio.",
      ),
      429: {
        description: `The customer was refreshed less than 120 seconds ago (${customerRefreshTooSoonType}) or the user reached five refresh starts per minute (${customerRefreshUserRateLimitType}). Retry-After and retryAfter give the seconds to wait.`,
        headers: { "Retry-After": { schema: { type: "integer", minimum: 1 } } },
        content: {
          "application/problem+json": {
            schema: z.union([
              customerRefreshTooSoonSchema,
              customerRefreshUserRateLimitSchema,
            ]),
          },
        },
      },
      500: unexpectedErrorResponse,
      503: {
        description: `The ERP cannot be used now (type ${customerRefreshUnavailableType}). record is the stored record.`,
        content: {
          "application/problem+json": {
            schema: customerRefreshUnavailableSchema,
          },
        },
      },
    },
  });
}
