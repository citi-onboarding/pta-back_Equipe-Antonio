import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import {
  problemSchema,
  validationProblemSchema,
} from "../../shared/http/problem.js";
import {
  historyLoadIssueListSchema,
  historyLoadIssuesQuerySchema,
  historyLoadReportSchema,
} from "./history-load.schemas.js";
import { unexpectedErrorResponse } from "../../shared/http/openapi.js";

export function registerHistoryLoadOpenApi(
  registry: OpenAPIRegistry,
  sessionScheme: string,
): void {
  const problem = (description: string) => ({
    description,
    content: { "application/problem+json": { schema: problemSchema } },
  });
  const security = [{ [sessionScheme]: [] }];
  registry.registerPath({
    method: "get",
    path: "/api/v1/history-load/report",
    summary: "Summarize the latest completed history load for administrators",
    security,
    responses: {
      200: {
        description:
          "Per-file counts and problems of the latest completed load, or no run before any load completes.",
        content: { "application/json": { schema: historyLoadReportSchema } },
      },
      401: problem("A valid session is required."),
      403: problem("Administrator access is required."),
      500: unexpectedErrorResponse,
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/history-load/issues",
    summary:
      "List the corrected, discarded and pending lines of the latest completed history load",
    security,
    request: { query: historyLoadIssuesQuerySchema },
    responses: {
      200: {
        description:
          "One page of lines ordered by file, line, action and reason; empty before any load completes.",
        content: {
          "application/json": { schema: historyLoadIssueListSchema },
        },
      },
      400: {
        description: "Invalid query parameters.",
        content: {
          "application/problem+json": { schema: validationProblemSchema },
        },
      },
      401: problem("A valid session is required."),
      403: problem("Administrator access is required."),
      500: unexpectedErrorResponse,
    },
  });
}
