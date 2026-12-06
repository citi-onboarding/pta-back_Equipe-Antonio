import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import {
  jsonBodyBadRequestDescription,
  jsonBodyBadRequestSchema,
  problemSchema,
  unreadableBodyResponses,
} from "../../shared/http/problem.js";
import {
  currentUserSchema,
  loginRequestSchema,
  loginResponseSchema,
} from "./auth.schemas.js";
import { unexpectedErrorResponse } from "../../shared/http/openapi.js";

export function registerAuthOpenApi(registry: OpenAPIRegistry): void {
  const bearer = registry.registerComponent("securitySchemes", "bearerAuth", {
    type: "http",
    scheme: "bearer",
  });
  const security = [{ [bearer.name]: [] }];
  const unauthorized = {
    description: "A valid session is required.",
    content: { "application/problem+json": { schema: problemSchema } },
  };

  registry.registerPath({
    method: "post",
    path: "/api/v1/auth/login",
    summary: "Sign in",
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: loginRequestSchema } },
      },
    },
    responses: {
      200: {
        description: "Session and current user.",
        content: { "application/json": { schema: loginResponseSchema } },
      },
      429: {
        ...unauthorized,
        description: "Too many sign-in attempts.",
        headers: {
          "Retry-After": {
            description: "Seconds until a new sign-in attempt is evaluated.",
            schema: { type: "integer", minimum: 1 },
          },
        },
      },
      400: {
        description: jsonBodyBadRequestDescription("Invalid login request."),
        content: {
          "application/problem+json": { schema: jsonBodyBadRequestSchema },
        },
      },
      401: { ...unauthorized, description: "Invalid email or password." },
      ...unreadableBodyResponses,
      500: unexpectedErrorResponse,
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/auth/me",
    summary: "Get the current user",
    security,
    responses: {
      200: {
        description: "Current user. The session idle deadline is renewed.",
        content: { "application/json": { schema: currentUserSchema } },
      },
      401: unauthorized,
      500: unexpectedErrorResponse,
    },
  });
  registry.registerPath({
    method: "post",
    path: "/api/v1/auth/logout",
    summary: "Sign out",
    security,
    responses: {
      204: { description: "The current session was revoked." },
      401: {
        ...unauthorized,
        description:
          "A valid session is required. Also returned when the session has already expired; clients should discard the stored token.",
      },
    },
  });
}
