import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import {
  problemSchema,
  jsonBodyBadRequestSchema,
  unreadableBodyResponses,
} from "../../shared/http/problem.js";
import { unexpectedErrorResponse } from "../../shared/http/openapi.js";
import {
  confirmBodySchema,
  contractCreatedResponseSchema,
  proposalIdParamSchema,
  proposalResponseSchema,
} from "./contract-proposals.schemas.js";

export function registerContractProposalsOpenApi(
  registry: OpenAPIRegistry,
  sessionScheme: string,
): void {
  const security = [{ [sessionScheme]: [] }];
  const problem = (description: string) => ({
    description,
    content: { "application/problem+json": { schema: problemSchema } },
  });
  const common = {
    400: problem("Invalid proposal ID."),
    401: problem("A valid session is required."),
    403: problem("Only a manager may use contract proposals."),
    404: problem("The proposal or eligible document was not found."),
    500: unexpectedErrorResponse,
  };
  registry.registerPath({
    method: "post",
    path: "/api/v1/document-triage/{id}/contract-proposal",
    summary: "Propose contract fields from a classified PDF",
    description:
      "Creates only a provisional manager-reviewed proposal with source excerpts. A pending proposal is returned again without another analysis.",
    security,
    request: { params: proposalIdParamSchema },
    responses: {
      201: {
        description: "Pending proposal.",
        content: { "application/json": { schema: proposalResponseSchema } },
      },
      ...common,
      409: problem(
        "This document already has a decided proposal, or type contract-proposal-in-progress: another server instance is reading it.",
      ),
      429: problem(
        "The hourly limit of paid analyses, shared with uploads and order drafts. Counted only when the read may be paid: a stored proposal or a 409 does not count.",
      ),
      503: problem("Contract extraction or its budget is unavailable."),
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/contract-proposals/{id}",
    summary: "Read a contract proposal",
    security,
    request: { params: proposalIdParamSchema },
    responses: {
      200: {
        description: "Proposal and source excerpts.",
        content: { "application/json": { schema: proposalResponseSchema } },
      },
      ...common,
    },
  });
  registry.registerPath({
    method: "post",
    path: "/api/v1/contract-proposals/{id}/confirm",
    summary: "Confirm corrected contract fields",
    security,
    description:
      "The only proposal operation that creates a contract. When the proposal has noticeDays, the body must send noticeDays (422 otherwise); without one, 30 days apply when it is omitted. The contract write and proposal decision are atomic.",
    request: {
      params: proposalIdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: confirmBodySchema } },
      },
    },
    responses: {
      201: {
        description: "Confirmed contract.",
        content: {
          "application/json": { schema: contractCreatedResponseSchema },
        },
      },
      ...common,
      400: {
        description: "Malformed JSON or invalid proposal ID.",
        content: {
          "application/problem+json": { schema: jsonBodyBadRequestSchema },
        },
      },
      409: problem(
        "The proposal was already decided or its contract number exists.",
      ),
      422: problem(
        "The final fields, customer, dates or notice period are invalid.",
      ),
      ...unreadableBodyResponses,
    },
  });
  registry.registerPath({
    method: "post",
    path: "/api/v1/contract-proposals/{id}/discard",
    summary: "Discard a pending contract proposal",
    security,
    request: { params: proposalIdParamSchema },
    responses: {
      204: { description: "Proposal discarded; no contract created." },
      ...common,
      409: problem("The proposal was already decided."),
    },
  });
}
