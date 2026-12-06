import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import { z } from "../../shared/http/openapi-zod.js";
import {
  problemSchema,
  validationProblemSchema,
} from "../../shared/http/problem.js";
import {
  overdueCustomersResponseSchema,
  weeklyRevenueQuerySchema,
  weeklyRevenueResponseSchema,
} from "./sales-dashboard.schemas.js";
import { unexpectedErrorResponse } from "../../shared/http/openapi.js";

const weekNotAvailableProblemSchema = problemSchema
  .extend({
    reason: z.enum(["open", "not_covered"]).openapi({
      description:
        "open: the week has not closed yet in Recife time or is in the future. not_covered: the ERP does not cover the week or its previous week.",
    }),
  })
  .openapi("WeekNotAvailableProblem");

/**
 * Documents the sales dashboard routes. `sessionScheme` names the security
 * scheme the authentication module registers; it is passed in because a
 * module does not import another module.
 */
export function registerSalesDashboardOpenApi(
  registry: OpenAPIRegistry,
  sessionScheme: string,
): void {
  const session = { [sessionScheme]: [] };
  const problem = (description: string) => ({
    description,
    content: { "application/problem+json": { schema: problemSchema } },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/sales-dashboard/weekly-revenue",
    summary: "Read the revenue of a closed week",
    description:
      "MANAGER and FINANCE only. Sums the receivables issued from Monday to Sunday in Recife time, compared with the previous week, by the customer's current seller and by state, in cents. Weeks are available from 2026-10-12.",
    security: [session],
    request: { query: weeklyRevenueQuerySchema },
    responses: {
      200: {
        description: "Revenue of the chosen or last closed week.",
        content: {
          "application/json": { schema: weeklyRevenueResponseSchema },
        },
      },
      400: {
        description:
          "weekStart is not a Monday date, the week is not closed, or the ERP does not cover it or its previous week.",
        content: {
          "application/problem+json": {
            schema: validationProblemSchema.or(weekNotAvailableProblemSchema),
          },
        },
      },
      401: problem("A valid session is required."),
      403: problem("The signed-in user is not a manager or finance user."),
      500: unexpectedErrorResponse,
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/sales-dashboard/overdue-customers",
    summary: "List customers with overdue receivables",
    description:
      "SELLER sees only the portfolio of their user record; MANAGER and FINANCE see every portfolio. A receivable is overdue when it is unpaid and due before today in Recife.",
    security: [session],
    responses: {
      200: {
        description:
          "Customers ordered by largest delay, then largest overdue amount.",
        content: {
          "application/json": { schema: overdueCustomersResponseSchema },
        },
      },
      401: problem("A valid session is required."),
      403: problem("The signed-in user is an administrator."),
      500: unexpectedErrorResponse,
    },
  });
}
