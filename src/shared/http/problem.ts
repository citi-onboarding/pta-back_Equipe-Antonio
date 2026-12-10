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

/**
 * The 400 of a route that takes a JSON body: a validation problem with
 * `errors`, or a body that is not valid JSON, answered without `errors`
 * (ADR-0014).
 */
export const jsonBodyBadRequestSchema =
  validationProblemSchema.or(problemSchema);

const notValidJsonNote = " Also a body that is not valid JSON, without errors.";
export function jsonBodyBadRequestDescription(description: string): string {
  return `${description}${notValidJsonNote}`;
}

export const validationProblemType =
  "https://node-boilerplate.dev/problems/validation-error";

export class HttpProblem extends Error {
  constructor(
    public readonly status: number,
    public readonly title: string,
    detail: string,
    public readonly type = "about:blank",
    public readonly extensions: Record<string, unknown> = {},
    /** Response headers, so a service can say, for example, Retry-After. */
    public readonly headers: Readonly<Record<string, string>> = {},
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

// The JSON body reader of Express raises these errors for a body that cannot
// be read. The parse error carries the raw text of the body in `body`, which
// can hold a password, so the error is answered with a fixed detail and is
// never written to the log.
const unsupportedMediaDetail =
  "The request body uses an unsupported charset or content encoding.";
const unreadableBodyProblems: Record<
  string,
  { status: number; title: string; detail: string }
> = {
  "entity.parse.failed": {
    status: 400,
    title: "Bad Request",
    detail: "The request body is not valid JSON.",
  },
  "entity.too.large": {
    status: 413,
    title: "Payload Too Large",
    detail: "The request body is too large.",
  },
  "charset.unsupported": {
    status: 415,
    title: "Unsupported Media Type",
    detail: unsupportedMediaDetail,
  },
  "encoding.unsupported": {
    status: 415,
    title: "Unsupported Media Type",
    detail: unsupportedMediaDetail,
  },
};

/**
 * The OpenAPI answers of a body that cannot be read, shared by every route that
 * takes a JSON body. The detail is fixed and never carries the body.
 */
export const unreadableBodyResponses = {
  413: {
    description: "The request body is larger than the limit.",
    content: { "application/problem+json": { schema: problemSchema } },
  },
  415: {
    description: unsupportedMediaDetail,
    content: { "application/problem+json": { schema: problemSchema } },
  },
};

function unreadableBodyProblem(error: unknown): HttpProblem | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const { type, status } = error as { type?: unknown; status?: unknown };
  // `Object.hasOwn` keeps an inherited member such as "constructor" from
  // matching, because a plain object lookup would return it.
  const known =
    typeof type === "string" && Object.hasOwn(unreadableBodyProblems, type)
      ? unreadableBodyProblems[type]
      : undefined;
  if (known === undefined || known.status !== status) {
    return undefined;
  }
  return new HttpProblem(known.status, known.title, known.detail);
}

export const problemHandler: ErrorRequestHandler = (
  error: unknown,
  request,
  response,
  _next,
) => {
  // Customer list queries can carry a company name or CNPJ.
  const [pathname = request.originalUrl] = request.originalUrl.split("?", 1);
  const instance = request.originalUrl.startsWith("/api/v1/document-triage")
    ? "/api/v1/document-triage"
    : request.originalUrl.startsWith("/api/v1/document-forwards")
      ? "/api/v1/document-forwards"
      : /^\/api\/v1\/customers(?:\/recent)?\/?$/i.test(pathname)
        ? pathname
        : request.originalUrl;
  if (error instanceof ZodError) {
    response
      .status(400)
      .type("application/problem+json")
      .json(
        validationProblemSchema.parse({
          type: validationProblemType,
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

  const expected =
    error instanceof HttpProblem ? error : unreadableBodyProblem(error);
  const problem =
    expected ??
    new HttpProblem(
      500,
      "Internal Server Error",
      "An unexpected error occurred.",
    );

  if (expected === undefined && !(error instanceof SafeOperationalError)) {
    request.log.error({ err: error }, "Unhandled request error");
  }
  for (const [name, value] of Object.entries(problem.headers)) {
    response.setHeader(name, value);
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
