import { type RequestHandler, Router } from "express";

import { HttpProblem } from "../../shared/http/problem.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import {
  overdueCustomersResponseSchema,
  weeklyRevenueQuerySchema,
  weeklyRevenueResponseSchema,
} from "./sales-dashboard.schemas.js";
import {
  type createSalesDashboardService,
  WeekNotAvailableError,
} from "./sales-dashboard.service.js";

export interface SalesDashboardHttpDependencies {
  service: ReturnType<typeof createSalesDashboardService>;
  /** Role guard for the weekly revenue, mounted after the session middleware. */
  requireRevenueRole: RequestHandler;
  /** Role guard for the overdue customers, mounted after the session middleware. */
  requireOverdueRole: RequestHandler;
}

export function createSalesDashboardRouter({
  service,
  requireRevenueRole,
  requireOverdueRole,
}: SalesDashboardHttpDependencies): Router {
  const router = Router();
  router.get(
    "/weekly-revenue",
    requireRevenueRole,
    async (request, response) => {
      // Express 5 exposes request.query as a getter, so it is parsed, not replaced.
      const { weekStart } = weeklyRevenueQuerySchema.parse(request.query);
      try {
        const revenue = await service.weeklyRevenue(weekStart);
        sendValidated(response, weeklyRevenueResponseSchema, revenue);
      } catch (error) {
        if (error instanceof WeekNotAvailableError)
          throw new HttpProblem(
            400,
            "Bad Request",
            error.message,
            "about:blank",
            { reason: error.reason },
          );
        throw error;
      }
    },
  );
  router.get(
    "/overdue-customers",
    requireOverdueRole,
    async (_request, response) => {
      const user = response.locals.authenticatedUser;
      if (!user)
        throw new HttpProblem(
          401,
          "Unauthorized",
          "A valid session is required.",
        );
      const overdue = await service.overdueCustomers(user);
      sendValidated(response, overdueCustomersResponseSchema, overdue);
    },
  );
  return router;
}
