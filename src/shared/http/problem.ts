import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";

import { z } from "./openapi-zod.js";

export const problemSchema = z.looseObject({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string(),
  instance: z.string(),
  requestId: z.string().optional(),
});

export const validationProblemSchema = problemSchema.extend({
  errors: z.array(z.object({ path: z.string(), message: z.string() })),
});

export class HttpProblem extends Error {
  constructor(
    public readonly status: number,
    public readonly title: string,
    detail: string,
    public readonly type = "about:blank",
    public readonly extensions: Record<string, unknown> = {},
  ) {
    super(detail);
    this.name = "HttpProblem";
  }
}

export class SafeOperationalError extends Error {}

export const notFoundHandler: RequestHandler = (request, _response, next) => {
  next(
    new HttpProblem(
      404,
      "Not Found",
      `Route ${request.method} ${request.path} was not found.`,
    ),
  );
};

export const problemHandler: ErrorRequestHandler = (
  error: unknown,
  request,
  response,
  _next,
) => {
  const instance = request.originalUrl.startsWith("/api/v1/document-triage")
    ? "/api/v1/document-triage"
    : request.originalUrl;
  if (error instanceof ZodError) {
    response
      .status(400)
      .type("application/problem+json")
      .json(
        validationProblemSchema.parse({
          type: "https://node-boilerplate.dev/problems/validation-error",
          title: "Validation Error",
          status: 400,
          detail: "The request did not satisfy the expected contract.",
          instance,
          requestId: request.id,
          errors: error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        }),
      );
    return;
  }

  const problem =
    error instanceof HttpProblem
      ? error
      : new HttpProblem(
          500,
          "Internal Server Error",
          "An unexpected error occurred.",
        );

  if (
    !(error instanceof HttpProblem) &&
    !(error instanceof SafeOperationalError)
  ) {
    request.log.error({ err: error }, "Unhandled request error");
  }

  response
    .status(problem.status)
    .type("application/problem+json")
    .json(
      problemSchema.parse({
        type: problem.type,
        title: problem.title,
        status: problem.status,
        detail: problem.message,
        instance,
        requestId: request.id,
        ...problem.extensions,
      }),
    );
};
