import { type RequestHandler, Router } from "express";

import { HttpProblem } from "../../shared/http/problem.js";
import { sendValidated } from "../../shared/http/send-validated.js";
import {
  monitoringMetricsQuerySchema,
  monitoringMetricsResponseSchema,
} from "./monitoring-metrics.schemas.js";
import {
  type createMonitoringMetricsService,
  PeriodNotAvailableError,
} from "./monitoring-metrics.service.js";

export interface MonitoringMetricsHttpDependencies {
  service: ReturnType<typeof createMonitoringMetricsService>;
  /** Role guard of the metrics, mounted after the session middleware. */
  requireMetricsRole: RequestHandler;
}

export function createMonitoringMetricsRouter({
  service,
  requireMetricsRole,
}: MonitoringMetricsHttpDependencies): Router {
  const router = Router();
  router.get("/", requireMetricsRole, async (request, response) => {
    // Express 5 exposes request.query as a getter, so it is parsed, not replaced.
    const { from, to } = monitoringMetricsQuerySchema.parse(request.query);
    const period =
      from !== undefined && to !== undefined ? { from, to } : undefined;
    try {
      const metrics = await service.metrics(period);
      sendValidated(response, monitoringMetricsResponseSchema, metrics);
    } catch (error) {
      if (error instanceof PeriodNotAvailableError)
        throw new HttpProblem(
          400,
          "Bad Request",
          error.message,
          "about:blank",
          {
            reason: error.reason,
          },
        );
      throw error;
    }
  });
  return router;
}
