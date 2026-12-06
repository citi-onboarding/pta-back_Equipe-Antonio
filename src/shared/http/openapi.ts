import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
} from "@asteasolutions/zod-to-openapi";
import type { OpenAPIObject } from "openapi3-ts/oas31";

import { PROJECT_DISPLAY_NAME } from "../project.js";
import { problemSchema } from "./problem.js";

export const openApiRegistry = new OpenAPIRegistry();

/**
 * The 500 of a route whose body passes sendValidated: a body that breaks its
 * schema, or any other unexpected fault, is answered with this generic problem.
 * Its requestId leads to the log line with the fixed message.
 */
export const unexpectedErrorResponse = {
  description:
    "An unexpected error occurred, such as a response that did not match its schema. The requestId leads to the log entry.",
  content: { "application/problem+json": { schema: problemSchema } },
};

export function createOpenApiDocument(
  registry = openApiRegistry,
): OpenAPIObject {
  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: "3.1.0",
    info: {
      title: `${PROJECT_DISPLAY_NAME} API`,
      version: "0.1.0",
      description:
        "Contract generated from the same Zod schemas used at runtime.",
    },
    servers: [
      { url: "http://localhost:3001", description: "Local development" },
    ],
  });
}
