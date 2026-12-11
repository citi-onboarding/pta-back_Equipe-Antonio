import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import {
  jsonBodyBadRequestDescription,
  jsonBodyBadRequestSchema,
  problemSchema,
  unreadableBodyResponses,
  validationProblemSchema,
} from "../../shared/http/problem.js";
import { z } from "../../shared/http/openapi-zod.js";
import { SCHEDULER_SECRET_HEADER } from "../../shared/http/scheduler-secret.js";
import {
  orderDraftBodySchema,
  importReviewBodySchema,
  orderImportResponseSchema,
  triageIdParamSchema,
  triageListResponseSchema,
  triagePageQuerySchema,
  triagePurgeResponseSchema,
  triageResultSchema,
} from "./document-triage.schemas.js";
import { unexpectedErrorResponse } from "../../shared/http/openapi.js";

const pdfUploadSchema = z.object({
  file: z.string().openapi({ format: "binary", description: "One PDF file." }),
});

export function registerDocumentTriageOpenApi(
  registry: OpenAPIRegistry,
  sessionScheme: string,
): void {
  const security = [{ [sessionScheme]: [] }];
  const purgeSecret = registry.registerComponent(
    "securitySchemes",
    "documentTriagePurgeSecret",
    { type: "apiKey", in: "header", name: SCHEDULER_SECRET_HEADER },
  );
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
  const unexpectedTriageError = {
    ...unexpectedErrorResponse,
    description:
      "An unexpected server fault, including a server-built triage result that does not match its schema.",
  };
  const unauthorized = problem("A valid session is required.");
  const forbidden = problem("The role may not use document triage.");
  const missing = problem("The triage does not exist in this reader's scope.");

  registry.registerPath({
    method: "post",
    path: "/api/v1/document-triage/purge-expired",
    summary: "Purge expired triage PDF files",
    description:
      "Scheduler-only daily operation. Clears due PDF bytes and replaces filenames while preserving triage and AI execution history.",
    security: [{ [purgeSecret.name]: [] }],
    responses: {
      200: {
        description: "Count of PDFs purged in this invocation.",
        content: { "application/json": { schema: triagePurgeResponseSchema } },
      },
      401: problem("The scheduler secret is missing, wrong, or unconfigured."),
      500: unexpectedErrorResponse,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/document-triage",
    summary: "Upload a PDF for reviewable AI triage",
    description:
      "A classified, unreadable or model-failed PDF remains stored for 90 days. The result is provisional and creates no business action. AI execution depends on the configured provider and run governance.",
    security,
    request: {
      body: {
        required: true,
        content: { "multipart/form-data": { schema: pdfUploadSchema } },
      },
    },
    responses: {
      201: {
        description: "Stored classified, unreadable or failed triage.",
        content: { "application/json": { schema: triageResultSchema } },
      },
      400: problem("The multipart upload is malformed or has no single file."),
      401: unauthorized,
      403: forbidden,
      413: problem(
        "The PDF exceeds the byte or page limit, or an unavailable service receives a body larger than 10,065,536 bytes.",
      ),
      415: problem("The file is not a PDF."),
      429: problem(
        "The user reached the hourly upload limit. An upload counts once its file passed the upload checks.",
      ),
      500: unexpectedTriageError,
      503: problem(
        "Triage is unavailable and the upload body was discarded without opening or storing a PDF, or the AI spending limit is reached.",
      ),
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/document-triage",
    summary: "List visible document triages",
    security,
    request: { query: triagePageQuerySchema },
    responses: {
      200: {
        description:
          "Only terminal, non-expired or purged triages in the reader's scope.",
        content: { "application/json": { schema: triageListResponseSchema } },
      },
      400: invalid("Page must be a positive integer."),
      401: unauthorized,
      403: forbidden,
      500: unexpectedErrorResponse,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/document-triage/{id}",
    summary: "Read a document triage result",
    security,
    request: { params: triageIdParamSchema },
    responses: {
      200: {
        description: "Result and safe execution steps.",
        content: { "application/json": { schema: triageResultSchema } },
      },
      400: invalid("The triage ID is invalid."),
      401: unauthorized,
      403: forbidden,
      404: missing,
      500: unexpectedErrorResponse,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/document-triage/{id}/file",
    summary: "Download the original PDF",
    security,
    request: { params: triageIdParamSchema },
    responses: {
      200: {
        description: "Original PDF as an attachment.",
        content: {
          "application/pdf": {
            schema: z.string().openapi({ format: "binary" }),
          },
        },
      },
      400: invalid("The triage ID is invalid."),
      401: unauthorized,
      403: forbidden,
      404: missing,
      410: problem("The PDF was purged after 90 days."),
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/document-triage/{id}/order-draft",
    summary: "Create a draft order from an own order PDF",
    description:
      "SELLER only. Reads the lines with the AI and creates one DRAFT with portal list prices; nothing is submitted. Repeating it returns the same draft without a new reading. The body is needed only when triage identified no customer.",
    security,
    request: {
      params: triageIdParamSchema,
      body: {
        required: false,
        content: { "application/json": { schema: orderDraftBodySchema } },
      },
    },
    responses: {
      ...unreadableBodyResponses,
      201: {
        description: "The draft and every printed line.",
        content: { "application/json": { schema: orderImportResponseSchema } },
      },
      400: {
        description: jsonBodyBadRequestDescription(
          "The ID or the body is invalid.",
        ),
        content: {
          "application/problem+json": { schema: jsonBodyBadRequestSchema },
        },
      },
      401: unauthorized,
      403: problem(
        "The role does not allow it, or the seller reads the linked order but does not own it.",
      ),
      404: problem(
        "The document does not exist, or the customer does not exist or is outside the seller's current portfolio; both customer answers are the same.",
      ),
      409: problem(
        "Type document-not-order, document-customer-required, document-customer-fixed, customer-not-eligible (with reasons), order-not-draft or order-import-in-progress.",
      ),
      410: problem("The PDF was purged after 90 days."),
      422: problem(
        "Type order-lines-not-found, or product-not-available when the catalog changed during the request (repeat it).",
      ),
      429: problem("The hourly limit of paid analyses, shared with uploads."),
      500: unexpectedErrorResponse,
      503: problem(
        "The AI is off, its budget is exhausted, or type order-extraction-failed.",
      ),
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/orders/{id}/import-lines",
    summary: "Read the printed lines of an order made from a PDF",
    security,
    request: { params: triageIdParamSchema },
    responses: {
      200: {
        description:
          "Empty lines for an order not made from a PDF; printedText becomes null once the source PDF's 90-day retention expires or the PDF is deleted.",
        content: { "application/json": { schema: orderImportResponseSchema } },
      },
      400: invalid("The order ID is invalid."),
      401: unauthorized,
      403: problem("Only SELLER and MANAGER may read document text."),
      404: problem("The order does not exist in this reader's scope."),
      500: unexpectedErrorResponse,
    },
  });

  registry.registerPath({
    method: "put",
    path: "/api/v1/orders/{id}/import-review",
    summary: "Store the seller's decision on every imported PDF line",
    description:
      "Only the SELLER who owns the DRAFT. `items` are the items the screen showed; a draft that changed since is refused. A new review replaces the previous one.",
    security,
    request: {
      params: triageIdParamSchema,
      body: {
        required: true,
        content: {
          "application/json": { schema: importReviewBodySchema },
        },
      },
    },
    responses: {
      ...unreadableBodyResponses,
      200: {
        description: "The imported lines with their decisions.",
        content: { "application/json": { schema: orderImportResponseSchema } },
      },
      400: {
        description: jsonBodyBadRequestDescription(
          "The ID or the body is invalid.",
        ),
        content: {
          "application/problem+json": { schema: jsonBodyBadRequestSchema },
        },
      },
      401: unauthorized,
      403: problem(
        "Not a SELLER, or the order is not the seller's own or the customer left the portfolio.",
      ),
      404: problem(
        "The order does not exist in this reader's scope, or it has no imported PDF lines.",
      ),
      409: problem("Type order-not-draft or import-review-stale-items."),
      422: problem(
        "Type import-review-invalid: a line missing, repeated or unknown, or an included product outside the order.",
      ),
      500: unexpectedErrorResponse,
    },
  });
}
