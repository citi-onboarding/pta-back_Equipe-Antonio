import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import {
  problemSchema,
  validationProblemSchema,
} from "../../shared/http/problem.js";
import { z } from "../../shared/http/openapi-zod.js";
import {
  triageIdParamSchema,
  triageListResponseSchema,
  triagePageQuerySchema,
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
          "Only terminal, non-expired triages in the reader's scope.",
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
    },
  });
}
