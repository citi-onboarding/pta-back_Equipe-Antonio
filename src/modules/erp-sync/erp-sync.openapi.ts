import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import {
  problemSchema,
  validationProblemSchema,
} from "../../shared/http/problem.js";
import {
  SYNC_SECRET_HEADER,
  syncRunListResponseSchema,
  syncRunResponseSchema,
  syncRunsQuerySchema,
  syncStatusResponseSchema,
} from "./erp-sync.schemas.js";
import { unexpectedErrorResponse } from "../../shared/http/openapi.js";

/**
 * Documents the synchronization routes. `sessionScheme` names the security
 * scheme the authentication module registers for signed-in users; it is
 * passed in because a module does not import another module.
 */
export function registerErpSyncOpenApi(
  registry: OpenAPIRegistry,
  sessionScheme: string,
): void {
  const session = { [sessionScheme]: [] };
  const schedulerSecret = registry.registerComponent(
    "securitySchemes",
    "erpSyncSchedulerSecret",
    { type: "apiKey", in: "header", name: SYNC_SECRET_HEADER },
  );
  const problem = (description: string) => ({
    description,
    content: { "application/problem+json": { schema: problemSchema } },
  });
  const roundResult = (description: string) => ({
    description,
    content: { "application/json": { schema: syncRunResponseSchema } },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/erp-sync/status",
    summary: "Read ERP synchronization freshness",
    security: [session],
    responses: {
      200: {
        description:
          "Last fully successful round, latest attempt and current cooldown.",
        content: { "application/json": { schema: syncStatusResponseSchema } },
      },
      401: problem("A valid session is required."),
      500: unexpectedErrorResponse,
    },
  });
  registry.registerPath({
    method: "post",
    path: "/api/v1/erp-sync/run",
    summary: "Run one bounded ERP synchronization round",
    security: [{ [schedulerSecret.name]: [] }, session],
    responses: {
      200: roundResult("Round completed, interrupted or cooling down."),
      401: problem(
        "Valid scheduler or administrator credentials are required.",
      ),
      403: problem("The signed-in user is not an administrator."),
      409: roundResult("Another round is already running."),
      429: {
        ...problem(
          "An administrator started a round less than five minutes ago.",
        ),
        headers: { "Retry-After": { schema: { type: "integer", minimum: 1 } } },
      },
      500: unexpectedErrorResponse,
      502: roundResult("The round failed; the body carries the failure kind."),
      503: problem("ERP synchronization is not configured."),
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/erp-sync/runs",
    summary: "Read the history of synchronization runs",
    description:
      "Administrators only. Records are listed newest first; the scheduler secret does not grant access.",
    security: [session],
    request: { query: syncRunsQuerySchema },
    responses: {
      200: {
        description: "One page of run records and the total count.",
        content: {
          "application/json": { schema: syncRunListResponseSchema },
        },
      },
      400: {
        description: "Invalid paging parameters.",
        content: {
          "application/problem+json": { schema: validationProblemSchema },
        },
      },
      401: problem("A valid session is required."),
      403: problem("The signed-in user is not an administrator."),
      500: unexpectedErrorResponse,
    },
  });
}
