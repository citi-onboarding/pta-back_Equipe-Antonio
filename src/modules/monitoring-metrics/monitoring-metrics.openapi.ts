import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";

import { unexpectedErrorResponse } from "../../shared/http/openapi.js";
import {
  problemSchema,
  validationProblemSchema,
} from "../../shared/http/problem.js";
import {
  MAX_METRICS_MONTHS,
  monitoringMetricsQuerySchema,
  monitoringMetricsResponseSchema,
} from "./monitoring-metrics.schemas.js";

/** The 400 of a month that has not started: a problem with its reason. */
const futureMonthProblemSchema = problemSchema.extend({
  reason: z.literal("future_month"),
});

/**
 * Documents the monitoring metrics route. `sessionScheme` names the security
 * scheme the authentication module registers; it is passed in because a module
 * does not import another module.
 */
export function registerMonitoringMetricsOpenApi(
  registry: OpenAPIRegistry,
  sessionScheme: string,
): void {
  registry.registerPath({
    method: "get",
    path: "/api/v1/monitoring-metrics",
    summary: "Read the monthly monitoring metrics of the portal",
    description:
      "Only a manager may read it. The metrics are per Recife month, from `from` to `to` " +
      `(both or neither, at most ${String(MAX_METRICS_MONTHS)} months, none before 2025-01); ` +
      "without them the response is the last closed month. A month that has not started answers 400 with reason future_month. " +
      "A block is null for a month before its source started being measured; erpCoverage tells whether the ERP order count of the month is complete, partial or unavailable. " +
      "The response carries counts only: no customer, order, seller or contract data.",
    security: [{ [sessionScheme]: [] }],
    request: { query: monitoringMetricsQuerySchema },
    responses: {
      200: {
        description: "The metrics of each month of the period.",
        content: {
          "application/json": { schema: monitoringMetricsResponseSchema },
        },
      },
      400: {
        description:
          "An invalid or repeated period, or a month that has not started (reason future_month).",
        content: {
          "application/problem+json": {
            schema: z.union([
              validationProblemSchema,
              futureMonthProblemSchema,
            ]),
          },
        },
      },
      401: {
        description: "A valid session is required.",
        content: { "application/problem+json": { schema: problemSchema } },
      },
      403: {
        description: "Only a manager may read the metrics.",
        content: { "application/problem+json": { schema: problemSchema } },
      },
      500: unexpectedErrorResponse,
    },
  });
}
