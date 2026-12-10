import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import {
  jsonBodyBadRequestDescription,
  jsonBodyBadRequestSchema,
  problemSchema,
  unreadableBodyResponses,
  validationProblemSchema,
} from "../../shared/http/problem.js";
import { z } from "../../shared/http/openapi-zod.js";
import { unexpectedErrorResponse } from "../../shared/http/openapi.js";
import {
  forwardBodySchema,
  forwardIdParamSchema,
  forwardListQuerySchema,
  forwardListResponseSchema,
  forwardResponseSchema,
  forwardStateResponseSchema,
} from "./document-triage.forwards.schemas.js";

export function registerDocumentForwardsOpenApi(
  registry: OpenAPIRegistry,
  sessionScheme: string,
): void {
  const security = [{ [sessionScheme]: [] }];
  const problem = (description: string) => ({
    description,
    content: { "application/problem+json": { schema: problemSchema } },
  });
  const invalid = (description: string) => ({
    description,
    content: {
      "application/problem+json": { schema: validationProblemSchema },
    },
  });
  const unauthorized = problem("A valid session is required.");
  const missing = problem(
    "No document of this reader's own, or none forwarded to this reader, has this ID; a foreign, missing or expired one answers the same body.",
  );

  registry.registerPath({
    method: "post",
    path: "/api/v1/document-forwards",
    summary: "Forward an own other document to finance or the manager",
    description:
      "SELLER and MANAGER, for a triage they uploaded and that was classified as other. A person confirms the destination: the AI only suggests one and never forwards on its own. One forward exists per document; changing it is not supported.",
    security,
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: forwardBodySchema } },
      },
    },
    responses: {
      ...unreadableBodyResponses,
      200: {
        description:
          "A repeat of the same destination: the existing forward, nothing new recorded.",
        content: { "application/json": { schema: forwardResponseSchema } },
      },
      201: {
        description:
          "A new forward, recorded with its sender role, destination, server time and the stored summary (null for older documents).",
        content: { "application/json": { schema: forwardResponseSchema } },
      },
      400: {
        description: jsonBodyBadRequestDescription(
          "The document ID or the destination is invalid.",
        ),
        content: {
          "application/problem+json": { schema: jsonBodyBadRequestSchema },
        },
      },
      401: unauthorized,
      403: problem("Only SELLER and MANAGER may forward a document."),
      404: missing,
      409: problem(
        "Type document-not-forwardable (the triage is not classified as other) or document-already-forwarded (it already went to another destination).",
      ),
      500: unexpectedErrorResponse,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/document-forwards",
    summary: "List the forwards received by a role or sent by the caller",
    description:
      "`received` is for MANAGER and FINANCE and lists only forwards addressed to the caller's role; `sent` is for SELLER and MANAGER and lists only the caller's own. Pages of 20, newest first. Once the 90 days pass the summary is null, the file name reads apagado and fileAvailable is false.",
    security,
    request: { query: forwardListQuerySchema },
    responses: {
      200: {
        description: "One page of forwards.",
        content: {
          "application/json": { schema: forwardListResponseSchema },
        },
      },
      400: invalid("The box or the page is invalid."),
      401: unauthorized,
      403: problem(
        "The role may not read this box, or is ADMIN. SELLER cannot read received; FINANCE cannot read sent.",
      ),
      500: unexpectedErrorResponse,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/document-forwards/{documentId}",
    summary: "Read whether an own triage can be forwarded",
    description:
      "SELLER and MANAGER, for a triage they uploaded. It keeps answering after the 90 days, with canForward false, so the sender still sees what was sent.",
    security,
    request: { params: forwardIdParamSchema },
    responses: {
      200: {
        description: "Whether the panel is offered and the forward, if any.",
        content: {
          "application/json": { schema: forwardStateResponseSchema },
        },
      },
      400: invalid("The document ID is invalid."),
      401: unauthorized,
      403: problem("Only SELLER and MANAGER may read this state."),
      404: problem(
        "The triage was not uploaded by the caller or does not exist.",
      ),
      500: unexpectedErrorResponse,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/document-forwards/{documentId}/file",
    summary: "Download the PDF of a forwarded document",
    description:
      "Only its sender and the destination role. At or after the retention deadline the file is never delivered.",
    security,
    request: { params: forwardIdParamSchema },
    responses: {
      200: {
        description: "Original PDF as an attachment.",
        content: {
          "application/pdf": {
            schema: z.string().openapi({ format: "binary" }),
          },
        },
      },
      400: invalid("The document ID is invalid."),
      401: unauthorized,
      403: problem("ADMIN may not read forwarded documents."),
      404: missing,
      410: problem("The PDF was purged after 90 days."),
      500: unexpectedErrorResponse,
    },
  });
}
