import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import {
  problemSchema,
  validationProblemSchema,
} from "../../shared/http/problem.js";
import {
  agentRunDetailResponseSchema,
  agentRunIdParamSchema,
  agentRunListResponseSchema,
  agentRunsQuerySchema,
} from "./agent-runs.schemas.js";
import { unexpectedErrorResponse } from "../../shared/http/openapi.js";

export function registerAgentRunsOpenApi(
  registry: OpenAPIRegistry,
  sessionScheme: string,
): void {
  const problem = (description: string) => ({
    description,
    content: { "application/problem+json": { schema: problemSchema } },
  });
  const invalid = {
    description: "Invalid request parameters.",
    content: {
      "application/problem+json": { schema: validationProblemSchema },
    },
  };
  const security = [{ [sessionScheme]: [] }];
  registry.registerPath({
    method: "get",
    path: "/api/v1/agent-runs",
    summary: "List AI agent executions for administrators",
    security,
    request: { query: agentRunsQuerySchema },
    responses: {
      200: {
        description: "A page of safe execution records and spending totals.",
        content: { "application/json": { schema: agentRunListResponseSchema } },
      },
      400: invalid,
      401: problem("A valid session is required."),
      403: problem("Administrator access is required."),
      500: unexpectedErrorResponse,
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/agent-runs/{id}",
    summary: "Read one AI agent execution for administrators",
    security,
    request: { params: agentRunIdParamSchema },
    responses: {
      200: {
        description:
          "One safe execution record, its steps and spending totals.",
        content: {
          "application/json": { schema: agentRunDetailResponseSchema },
        },
      },
      400: invalid,
      401: problem("A valid session is required."),
      403: problem("Administrator access is required."),
      404: problem("The execution does not exist."),
      500: unexpectedErrorResponse,
    },
  });
}
