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
        "open: the week has not closed yet in Recife time or is in the future. not_covered: the week ends before the first loaded receivable (the earliest spreadsheet receivable, or 2026-10-01 without spreadsheet history).",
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
      "MANAGER and FINANCE only. Sums the receivables issued from Monday to Sunday in Recife time, compared with the previous week, by the customer's current seller and by state, in cents. Receivables issued before 2026-10-01 come from the loaded spreadsheet history and later ones from the ERP copy, each title number counted once. A week is available when it ends on or after the first loaded receivable.",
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
          "weekStart is not a Monday date, the week is not closed, or the week ends before the first loaded receivable.",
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
