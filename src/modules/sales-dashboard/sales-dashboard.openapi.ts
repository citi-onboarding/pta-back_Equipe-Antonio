import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import { unexpectedErrorResponse } from "../../shared/http/openapi.js";
import { z } from "../../shared/http/openapi-zod.js";
import {
  problemSchema,
  validationProblemSchema,
} from "../../shared/http/problem.js";
import {
  monthlyRevenueDetailResponseSchema,
  monthlyRevenueParamsSchema,
  monthlyRevenueResponseSchema,
  overdueCustomersResponseSchema,
  weeklyRevenueQuerySchema,
  weeklyRevenueResponseSchema,
} from "./sales-dashboard.schemas.js";

const weekNotAvailableProblemSchema = problemSchema
  .extend({
    reason: z.enum(["open", "not_covered"]).openapi({
      description:
        "open: the week has not closed yet in Recife time or is in the future. not_covered: with spreadsheet history, the week ends before the first spreadsheet receivable; without it, the week or its previous week starts before 2026-10-01.",
    }),
  })
  .openapi("WeekNotAvailableProblem");

const monthNotAvailableProblemSchema = problemSchema
  .extend({
    reason: z.enum(["not_covered"]).openapi({
      description:
        "not_covered: the month is before 2025-01, after the current month in Recife, or ends before the first day the loaded receivables cover (coverageStart of the series: the first spreadsheet receivable, or 2026-10-01 without spreadsheet history). The detail names the first covered month.",
    }),
  })
  .openapi("MonthNotAvailableProblem");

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
      "MANAGER and FINANCE only. Sums the receivables issued from Monday to Sunday in Recife time, compared with the previous week, by seller and state, in cents. Receivables issued before 2026-10-01 come from the loaded spreadsheet history and later ones from the ERP copy, each title counted once. Every title, from the spreadsheet history or the ERP copy, counts for the customer's seller on its Recife issue date, taken from the recorded seller transfers; a customer without a recorded transfer keeps its current seller. With spreadsheet history, a week is available when it ends on or after the first spreadsheet receivable; without it, when the week and its previous week start on or after 2026-10-01.",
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
          "weekStart is not a Monday date, the week is not closed, or the loaded receivables do not cover the week (reason not_covered).",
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
  const monthlyDescription =
    "MANAGER and FINANCE only. Revenue is the sum of the receivables issued in each month on Recife's calendar, in cents, under the weekly revenue rule: receivables issued before 2026-10-01 come from the loaded spreadsheet history and later ones from the ERP copy, each title (number and customer) counted once with the ERP prevailing, and without receivables whose customer is not in the local copy. Every title, from the spreadsheet history or the ERP copy, counts for the customer's seller on its Recife issue date, taken from the recorded seller transfers; a customer without a recorded transfer keeps its current seller.";
  registry.registerPath({
    method: "get",
    path: "/api/v1/sales-dashboard/monthly-revenue",
    summary: "Read the revenue of each month since January 2025",
    description: `${monthlyDescription} One entry per month from 2025-01 to the current month, with the same month one year earlier beside it. Months before coverageStart, whose receivables are not loaded, carry null instead of 0.`,
    security: [session],
    responses: {
      200: {
        description:
          "Months from 2025-01 to the current month, with the history pending count.",
        content: {
          "application/json": { schema: monthlyRevenueResponseSchema },
        },
      },
      401: problem("A valid session is required."),
      403: problem("The signed-in user is not a manager or finance user."),
      500: unexpectedErrorResponse,
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/sales-dashboard/monthly-revenue/{month}",
    summary: "Read the revenue of a month by seller and by product category",
    description: `${monthlyDescription} The sellers and, for months of the spreadsheet history, the categories add up exactly to totalCents.`,
    security: [session],
    request: { params: monthlyRevenueParamsSchema },
    responses: {
      200: {
        description: "Revenue of the chosen month by seller and by category.",
        content: {
          "application/json": { schema: monthlyRevenueDetailResponseSchema },
        },
      },
      400: {
        description:
          "month is not a YYYY-MM month from 01 to 12, or it is not covered (reason not_covered): before 2025-01, after the current month, or ending before the first day the loaded receivables cover.",
        content: {
          "application/problem+json": {
            schema: validationProblemSchema.or(monthNotAvailableProblemSchema),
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
