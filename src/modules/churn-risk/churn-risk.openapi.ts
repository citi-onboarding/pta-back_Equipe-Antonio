import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import { unexpectedErrorResponse } from "../../shared/http/openapi.js";
import {
  problemSchema,
  validationProblemSchema,
} from "../../shared/http/problem.js";
import {
  churnContactClearedResponseSchema,
  churnContactParamsSchema,
  churnContactResponseSchema,
  churnRiskListResponseSchema,
  churnRiskQuerySchema,
} from "./churn-risk.schemas.js";

/**
 * Documents the churn risk routes. `sessionScheme` names the security scheme
 * the authentication module registers; it is passed in because a module does
 * not import another module.
 */
export function registerChurnRiskOpenApi(
  registry: OpenAPIRegistry,
  sessionScheme: string,
): void {
  const problem = (description: string) => ({
    description,
    content: { "application/problem+json": { schema: problemSchema } },
  });
  const badRequest = (description: string) => ({
    description,
    content: {
      "application/problem+json": { schema: validationProblemSchema },
    },
  });
  const security = [{ [sessionScheme]: [] }];

  registry.registerPath({
    method: "get",
    path: "/api/v1/churn-risk",
    summary: "List customers at high or medium churn risk",
    description:
      "A manager reads every active customer at risk; a seller only the own portfolio. " +
      "With imported model scores, source is model and band and reason are the imported ones; " +
      "otherwise source is days_rule: 60 to 89 days since the last issued title is high, 30 to 59 is medium, " +
      "and 90 or more is a lost customer, left out of the list and the counts. " +
      "counts follow the portfolio and the seller and segment filters, and ignore the band filter. " +
      "The seller filter never widens a seller's portfolio: another name gives an empty list. " +
      "High comes first, then the oldest last purchase (null last), the larger 12-month revenue and the customer code.",
    security,
    request: { query: churnRiskQuerySchema },
    responses: {
      200: {
        description: "The customers at risk, possibly none.",
        content: {
          "application/json": { schema: churnRiskListResponseSchema },
        },
      },
      400: badRequest("An invalid or repeated filter."),
      401: problem("A valid session is required."),
      403: problem("Only a seller or a manager may read the list."),
      500: unexpectedErrorResponse,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/churn-risk/{customerCode}/contact",
    summary: "Record that a customer was contacted",
    description:
      "A seller marks a customer of the own portfolio; a manager marks any customer. " +
      "Each call adds a mark with the user and the time. The request has no body.",
    security,
    request: { params: churnContactParamsSchema },
    responses: {
      201: {
        description: "The mark was recorded.",
        content: {
          "application/json": { schema: churnContactResponseSchema },
        },
      },
      400: badRequest("An invalid customer code."),
      401: problem("A valid session is required."),
      403: problem("Only a seller or a manager may record a contact."),
      404: problem(
        "No such customer, or one outside the seller's portfolio; the two are not told apart.",
      ),
      500: unexpectedErrorResponse,
    },
  });

  registry.registerPath({
    method: "delete",
    path: "/api/v1/churn-risk/{customerCode}/contact",
    summary: "Clear the contact shown for a customer",
    description:
      "A seller unmarks a customer of the own portfolio; a manager unmarks any customer. " +
      "Every mark of the customer, by any user, stops being shown and stays stored; " +
      "a later mark is shown again. Unmarking a customer with nothing marked answers the same. " +
      "The request has no body.",
    security,
    request: { params: churnContactParamsSchema },
    responses: {
      200: {
        description: "The customer has no contact shown.",
        content: {
          "application/json": { schema: churnContactClearedResponseSchema },
        },
      },
      400: badRequest("An invalid customer code."),
      401: problem("A valid session is required."),
      403: problem("Only a seller or a manager may clear a contact."),
      404: problem(
        "No such customer, or one outside the seller's portfolio; the two are not told apart.",
      ),
      500: unexpectedErrorResponse,
    },
  });
}
