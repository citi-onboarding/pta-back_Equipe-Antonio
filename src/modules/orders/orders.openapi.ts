import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import {
  jsonBodyBadRequestDescription,
  jsonBodyBadRequestSchema,
  problemSchema,
  unreadableBodyResponses,
  validationProblemSchema,
  validationProblemType,
} from "../../shared/http/problem.js";
import { z } from "../../shared/http/openapi-zod.js";
import {
  approveOrderBodySchema,
  approveOrderConflictSchema,
  createOrderBodySchema,
  financeQueueResponseSchema,
  forwardOrderBodySchema,
  forwardOrderConflictSchema,
  forwardOrderResponseSchema,
  rejectOrderBodySchema,
  rejectOrderConflictSchema,
  rejectOrderResponseSchema,
  listOrdersQuerySchema,
  orderDetailResponseSchema,
  orderIdParamSchema,
  orderListResponseSchema,
  orderPriceQuoteHeader,
  orderResponseSchema,
  orderRefusedByErpProblemSchema,
  orderReviewRequiredProblemSchema,
  replaceItemsBodySchema,
  retryOrderBodySchema,
  retryOrderConflictSchema,
  returnToDraftBodySchema,
  returnToDraftConflictSchema,
  returnToDraftResponseSchema,
  submitOrderBodySchema,
  submitOrderConflictSchema,
  submitOrderSentSchema,
} from "./orders.schemas.js";
import { unexpectedErrorResponse } from "../../shared/http/openapi.js";

const notEligibleProblemSchema = problemSchema
  .extend({
    reasons: z.array(
      z.enum(["OVERDUE_RECEIVABLES", "CUSTOMER_BLOCKED", "CUSTOMER_INACTIVE"]),
    ),
  })
  .openapi("CustomerNotEligibleProblem");

// Replacing can also fail because the order is not a DRAFT (type
// order-not-draft), which carries no reasons.
const orderConflictProblemSchema = problemSchema
  .extend({
    reasons: z
      .array(
        z.enum([
          "OVERDUE_RECEIVABLES",
          "CUSTOMER_BLOCKED",
          "CUSTOMER_INACTIVE",
        ]),
      )
      .optional(),
  })
  .openapi("OrderConflictProblem");

// The 422 of the replacement: for products (type product-not-available) and
// for a summed quantity (type quantity-too-large) it names every product code
// that caused it; the 422 for more than 50 lines and for the total has none.
const orderRuleProblemSchema = problemSchema
  .extend({ productCodes: z.array(z.string()).optional() })
  .openapi("OrderRuleProblem");

/**
 * Documents the order routes. `sessionScheme` names the security scheme
 * the authentication module registers for signed-in users; it is passed in
 * because a module does not import another module.
 */
export function registerOrdersOpenApi(
  registry: OpenAPIRegistry,
  sessionScheme: string,
): void {
  const session = { [sessionScheme]: [] };
  const problem = (description: string) => ({
    description,
    content: { "application/problem+json": { schema: problemSchema } },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/orders",
    summary: "Create an order draft",
    description:
      "Creates an empty draft for a customer of the signed-in seller's portfolio. A customer with an overdue receivable, blocked or inactive cannot get a new order, even with credit left. Two requests create two drafts.",
    security: [session],
    request: {
      body: {
        content: { "application/json": { schema: createOrderBodySchema } },
      },
    },
    responses: {
      201: {
        description: "The new draft.",
        content: { "application/json": { schema: orderResponseSchema } },
      },
      400: {
        description: jsonBodyBadRequestDescription(
          "The body is not a customer code of 1 to 64 characters.",
        ),
        content: {
          "application/problem+json": { schema: jsonBodyBadRequestSchema },
        },
      },
      401: problem("A valid session is required."),
      403: problem("Only a seller with a seller code may create orders."),
      404: problem(
        "No customer has this code, or it is outside the seller's current portfolio; both answers are the same.",
      ),
      409: {
        description:
          "The customer cannot get a new order; the reasons say why.",
        content: {
          "application/problem+json": { schema: notEligibleProblemSchema },
        },
      },
      ...unreadableBodyResponses,
      500: unexpectedErrorResponse,
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/orders",
    summary: "List orders",
    description:
      "Returns the orders the signed-in user may see, newest first, 20 per page. A SELLER sees the orders the seller created and those of customers currently in the seller's portfolio; MANAGER and FINANCE see all. Filters combine and never widen what the user may see.",
    security: [session],
    request: { query: listOrdersQuerySchema },
    responses: {
      200: {
        description: "One page of orders.",
        content: { "application/json": { schema: orderListResponseSchema } },
      },
      400: {
        description:
          "A filter or the page is invalid, or a SELLER sent the seller filter.",
        content: {
          "application/problem+json": {
            schema: validationProblemSchema.or(problemSchema),
          },
        },
      },
      401: problem("A valid session is required."),
      403: problem("An ADMIN, or a seller without a seller code."),
      500: unexpectedErrorResponse,
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/orders/{id}",
    summary: "Read an order",
    description:
      "Returns the order with its lines ordered by product code, the total, the status history and the credit position of today. A SELLER may read the orders the seller created and those of customers currently in the seller's portfolio; MANAGER and FINANCE may read all. The credit position is null for a SELLER reading an order of a customer outside the own portfolio. Reading never checks whether the customer may still order. isOwner is true only for a SELLER who created the order while its customer is in the seller's current portfolio, the ownership that submitting, retrying and replacing items require; it does not say that a submission would succeed. submissionEnabled is true when the server delivers orders to the ERP (ERP_ORDER_WRITES is on) and false when submit and retry answer 503 because delivery is not configured; it is the same for every reader. Credit deducts other in-transit orders and reports its source: live ERP figures for DRAFT, CREDIT_BLOCKED, AWAITING_FINANCE or REJECTED when delivery is configured and the read succeeds, or synchronized figures otherwise. canReturnToDraft reports return eligibility by status and portfolio; the return request checks timing and ERP presence when needed.",
    security: [session],
    request: { params: orderIdParamSchema },
    responses: {
      200: {
        description: "The order with its status history.",
        content: { "application/json": { schema: orderDetailResponseSchema } },
      },
      400: {
        description: "The id is not a UUID.",
        content: {
          "application/problem+json": { schema: validationProblemSchema },
        },
      },
      401: problem("A valid session is required."),
      403: problem("An ADMIN, or a seller without a seller code."),
      404: problem("No order has this id, or the user may not see it."),
      500: unexpectedErrorResponse,
    },
  });
  registry.registerPath({
    method: "put",
    path: "/api/v1/orders/{id}/items",
    summary: "Replace the items of an order draft",
    description:
      "Replaces every item of the draft. The price of each line is the ERP list price read by the server; the request carries only product codes and quantities, and any other key is refused. Lines of the same product are summed. A product in metres is flagged for review and its quantity is not converted. Only the creator may change a draft, only while the order is a DRAFT and the customer can still get a new order.",
    security: [session],
    request: {
      params: orderIdParamSchema,
      body: {
        content: { "application/json": { schema: replaceItemsBodySchema } },
      },
    },
    responses: {
      200: {
        description: "The order after the replacement.",
        content: { "application/json": { schema: orderResponseSchema } },
      },
      400: {
        description: jsonBodyBadRequestDescription(
          "The id is not a UUID, or the body has an undeclared key, a quantity that is not an integer from 1 to 9,999, or more than 50 items.",
        ),
        content: {
          "application/problem+json": { schema: jsonBodyBadRequestSchema },
        },
      },
      401: problem("A valid session is required."),
      403: problem(
        "The seller reads the order but did not create it, the creator's customer left the portfolio, another role, or a seller without a seller code.",
      ),
      404: problem(
        "No order has this id, or the seller cannot read it; both answers are the same.",
      ),
      409: {
        description:
          "The order is not a DRAFT (type order-not-draft), or the customer cannot get a new order (type customer-not-eligible, with reasons).",
        content: {
          "application/problem+json": { schema: orderConflictProblemSchema },
        },
      },
      ...unreadableBodyResponses,
      422: {
        description:
          "A product is inactive or unknown (type product-not-available, with productCodes), a summed quantity is above 9,999 (type quantity-too-large, with productCodes), there are more than 50 lines, or the total does not fit.",
        content: {
          "application/problem+json": { schema: orderRuleProblemSchema },
        },
      },
      500: unexpectedErrorResponse,
    },
  });
  registry.registerPath({
    method: "post",
    path: "/api/v1/orders/{id}/submit",
    summary: "Submit an order draft",
    description:
      "Checks the seller's own draft against current ERP eligibility, credit and synchronized ERP list prices before handoff. Changed prices require an explicit confirmation of the current quote. An order with lines to review requires reviewConfirmed.",
    security: [session],
    request: {
      params: orderIdParamSchema,
      headers: z.object({
        [orderPriceQuoteHeader]: z.string().optional().openapi({
          description: "The current quote returned in a price conflict.",
        }),
      }),
      body: {
        required: false,
        content: { "application/json": { schema: submitOrderBodySchema } },
      },
    },
    responses: {
      200: {
        description: "The ERP created the order, which is SENT.",
        content: { "application/json": { schema: submitOrderSentSchema } },
      },
      400: {
        description:
          "The request body is not valid JSON, or the order id or submit body failed field validation.",
        content: {
          "application/problem+json": {
            schema: z.union([
              problemSchema.extend({
                type: z.literal("about:blank"),
                status: z.literal(400),
              }),
              validationProblemSchema.extend({
                type: z.literal(validationProblemType),
                status: z.literal(400),
              }),
            ]),
          },
        },
      },
      401: problem("A valid session is required."),
      403: problem(
        "The seller reads the order but may not submit it (not the creator, or the customer left the portfolio), another role, or a seller without a seller code.",
      ),
      404: problem(
        "No order has this id, or the seller cannot read it; both answers are the same.",
      ),
      409: {
        description:
          'The order is already being sent (type order-being-sent) or left DRAFT, its checked snapshot changed during submission, it failed eligibility or credit checks, or it needs confirmation of the current price quote. A block whose only reason is CREDIT_LIMIT stores CREDIT_BLOCKED; any other set of reasons keeps DRAFT. A customer the ERP no longer has is the block with reasons ["CUSTOMER_NOT_FOUND"] and a null credit.',
        content: {
          "application/problem+json": { schema: submitOrderConflictSchema },
        },
        headers: {
          [orderPriceQuoteHeader]: {
            description:
              "The current quote. Present only for a price conflict.",
            schema: { type: "string" },
          },
        },
      },
      ...unreadableBodyResponses,
      422: {
        description:
          "The draft has no items, an unavailable product or an invalid total, or has lines to review and reviewConfirmed is not true (type order-review-required, with a Portuguese detail), and nothing was sent; or the ERP refused the order (type order-refused-by-erp, with a Portuguese detail), which is back in DRAFT.",
        content: {
          "application/problem+json": {
            schema: z.union([
              orderRefusedByErpProblemSchema,
              orderReviewRequiredProblemSchema,
              orderRuleProblemSchema,
            ]),
          },
        },
      },
      415: problem(
        "The body uses an unsupported media type, charset or content encoding.",
      ),
      429: problem(
        "The user sent more than 10 submissions, retries, approvals, or returns to draft in a minute; nothing was read or changed.",
      ),
      500: unexpectedErrorResponse,
      503: problem(
        "Order submission or reliable ERP data is temporarily unavailable, and the order stays DRAFT; or the delivery failed after the commit (type order-send-failed), and the order is SEND_ERROR (or still SENDING when even that could not be stored).",
      ),
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/orders/{id}/retry",
    summary: "Send a failed order again",
    description:
      "Resends an order of the signed-in seller that is in SEND_ERROR for at least 30 seconds and past any wait the ERP asked for with Retry-After on a 429, or stuck in SENDING for more than 2 minutes, with the same idempotency key and content. The ERP is searched by the order reference first: an order it already holds is recorded as sent; only when it holds none is the customer read again (status, overdue titles and seller). The credit limit and the prices are not checked again. Can take up to about 65 seconds. Shares the submission limit.",
    security: [session],
    request: {
      params: orderIdParamSchema,
      body: {
        required: false,
        content: { "application/json": { schema: retryOrderBodySchema } },
      },
    },
    responses: {
      200: {
        description: "The ERP holds the order, which is SENT.",
        content: { "application/json": { schema: submitOrderSentSchema } },
      },
      400: {
        description:
          "The request body is not valid JSON, or the order id or body failed field validation.",
        content: {
          "application/problem+json": { schema: jsonBodyBadRequestSchema },
        },
      },
      401: problem("A valid session is required."),
      403: problem(
        "The seller reads the order but may not send it (not the creator, or the customer left the portfolio), another role, or the ERP now assigns the customer to another seller.",
      ),
      404: problem(
        "No order has this id, or the seller cannot read it; both answers are the same.",
      ),
      409: {
        description:
          "The order is already being sent, or failed less than 30 seconds ago or before the ERP's advertised Retry-After of a 429 (type order-being-sent, with the detail `Aguarde alguns segundos para tentar de novo.`, or `Aguarde cerca de N minutos para tentar de novo.` when more than a minute is left, and Retry-After; the ERP's wait counts for at most 24 hours); it is in a state that cannot be sent again (type order-not-retryable); or the ERP now has the customer blocked, inactive, overdue or missing (type customer-not-eligible, with reasons). The order keeps its status.",
        headers: {
          "Retry-After": {
            description:
              "Only after a recent failure: whole seconds, rounded up, until the retry is accepted, the later of 30 seconds after the failure and the ERP's advertised wait, counted for at most 24 hours.",
            schema: { type: "integer", minimum: 1 },
          },
        },
        content: {
          "application/problem+json": { schema: retryOrderConflictSchema },
        },
      },
      ...unreadableBodyResponses,
      415: problem(
        "The body uses an unsupported media type, charset or content encoding.",
      ),
      422: {
        description:
          "The ERP refused the order (type order-refused-by-erp, with a Portuguese detail), which is back in DRAFT.",
        content: {
          "application/problem+json": {
            schema: orderRefusedByErpProblemSchema,
          },
        },
      },
      429: problem(
        "The user sent more than 10 submissions, retries, approvals, or returns to draft in a minute; nothing was read or changed.",
      ),
      500: unexpectedErrorResponse,
      503: problem(
        "Delivery is not configured (ERP_ORDER_WRITES is off) or the customer could not be read from the ERP, without a type, and the order is unchanged; or the delivery failed (type order-send-failed), and the order is SEND_ERROR (or still SENDING when even that could not be stored).",
      ),
    },
  });

  const decisionPath = (name: string) => `/api/v1/orders/{id}/${name}`;
  const conflict = (description: string, schema: z.ZodType) => ({
    description,
    content: { "application/problem+json": { schema } },
  });
  const badRequest = {
    description:
      "The request body is not valid JSON, or the order id or body failed field validation.",
    content: {
      "application/problem+json": { schema: jsonBodyBadRequestSchema },
    },
  };
  const unsupportedBody = problem(
    "The body uses an unsupported media type, charset or content encoding.",
  );

  registry.registerPath({
    method: "post",
    path: decisionPath("forward"),
    summary: "Forward a credit-blocked order to finance",
    description:
      "The signed-in seller who created the order, still holding the customer, sends an order in CREDIT_BLOCKED (a block by the credit limit alone) to finance with a justification. The ERP is not called.",
    security: [session],
    request: {
      params: orderIdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: forwardOrderBodySchema } },
      },
    },
    responses: {
      200: {
        description: "The order waits for finance.",
        content: {
          "application/json": { schema: forwardOrderResponseSchema },
        },
      },
      400: badRequest,
      401: problem("A valid session is required."),
      403: problem(
        "The seller reads the order but may not forward it (not the creator, or the customer left the portfolio), another role, or a seller without a seller code.",
      ),
      404: problem(
        "No order has this id, or the seller cannot read it; both answers are the same.",
      ),
      409: conflict(
        "The order is not blocked by the credit limit (type order-not-forwardable).",
        forwardOrderConflictSchema,
      ),
      ...unreadableBodyResponses,
      415: unsupportedBody,
      500: problem("An unexpected error occurred."),
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/finance-queue",
    summary: "List the orders waiting for finance",
    description:
      "Every order in AWAITING_FINANCE, oldest forward first, for FINANCE and MANAGER. The figures are computed on read from the synchronized data, without the ERP.",
    security: [session],
    responses: {
      200: {
        description: "The waiting orders.",
        content: {
          "application/json": { schema: financeQueueResponseSchema },
        },
      },
      401: problem("A valid session is required."),
      403: problem("Only FINANCE and MANAGER read the queue."),
      500: problem("An unexpected error occurred."),
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/orders/{id}/back-to-draft",
    summary: "Return an order to draft",
    description:
      "The SELLER who created a CREDIT_BLOCKED or REJECTED order can return it while the customer remains in the seller's portfolio. The current seller of the customer can also return a SEND_ERROR order at least 30 seconds old and past any wait the ERP asked for with Retry-After on a 429, or an order in SENDING for more than two minutes, provided a search by reference confirms the ERP does not hold it. The return records the seller and server time in the status history and shares the submission limit.",
    security: [session],
    request: {
      params: orderIdParamSchema,
      body: {
        required: false,
        content: { "application/json": { schema: returnToDraftBodySchema } },
      },
    },
    responses: {
      200: {
        description: "The order is back in DRAFT.",
        content: {
          "application/json": { schema: returnToDraftResponseSchema },
        },
      },
      400: badRequest,
      401: problem("A valid session is required."),
      403: problem(
        "Another role, a seller without a seller code, or a seller who reads the order but may not return it.",
      ),
      404: problem(
        "No order has this id, or the seller cannot read it; both answers are the same.",
      ),
      409: {
        description:
          "The order cannot return (order-not-returnable), is being sent or failed too recently (order-being-sent), is already held by the ERP (order-in-erp), or its presence in the ERP could not be established (order-erp-presence-unknown).",
        headers: {
          "Retry-After": {
            description:
              "After a recent failure, the remaining whole seconds rounded up, until the later of 30 seconds after the failure and the ERP's advertised wait, counted for at most 24 hours.",
            schema: { type: "integer", minimum: 1 },
          },
        },
        content: {
          "application/problem+json": { schema: returnToDraftConflictSchema },
        },
      },
      415: unsupportedBody,
      429: problem(
        "The user sent more than 10 submissions, retries, approvals, or returns to draft in a minute; nothing was read or changed.",
      ),
      503: problem(
        "Order delivery is not configured, so an ERP check for a failed or stuck delivery cannot run.",
      ),
    },
  });
  registry.registerPath({
    method: "post",
    path: decisionPath("approve"),
    summary: "Approve a waiting order and send it",
    description:
      "FINANCE or MANAGER approves an order in AWAITING_FINANCE created by someone else. The creator must still be a seller holding the customer, and the customer is read again in the ERP (status, overdue titles and seller); the excess may be at most 20% of the credit limit. The server checks the synchronized credit position before calling the ERP and rechecks with the live credit and current in-transit orders in the approval transaction. The approval is recorded and the order is delivered like a submission, with the order id as idempotency key. Can take up to about 65 seconds. Shares the submission limit.",
    security: [session],
    request: {
      params: orderIdParamSchema,
      body: {
        required: false,
        content: { "application/json": { schema: approveOrderBodySchema } },
      },
    },
    responses: {
      200: {
        description: "The ERP holds the order, which is SENT.",
        content: { "application/json": { schema: submitOrderSentSchema } },
      },
      400: badRequest,
      401: problem("A valid session is required."),
      403: problem(
        "Only FINANCE and MANAGER approve, and nobody approves an own order.",
      ),
      404: problem("No order has this id."),
      409: conflict(
        "The order is not waiting for finance (type order-not-awaiting-finance) or is already being sent (type order-being-sent); or the customer cannot get it now (type customer-not-eligible, with reasons; CUSTOMER_TRANSFERRED comes alone), or the credit exceeds the approval ceiling (type order-over-approval-ceiling). The order keeps its status.",
        approveOrderConflictSchema,
      ),
      ...unreadableBodyResponses,
      415: unsupportedBody,
      422: {
        description:
          "The ERP refused the order (type order-refused-by-erp, with a Portuguese detail), which is back in DRAFT; the approval is spent.",
        content: {
          "application/problem+json": {
            schema: orderRefusedByErpProblemSchema,
          },
        },
      },
      429: problem(
        "The user sent more than 10 submissions, retries, approvals, or returns to draft in a minute; nothing was read or changed.",
      ),
      500: problem("An unexpected error occurred."),
      503: problem(
        "Delivery is not configured (ERP_ORDER_WRITES is off) or the customer could not be read from the ERP, without a type, and the order is unchanged; or the delivery failed (type order-send-failed), and the order is SEND_ERROR (or still SENDING when even that could not be stored), which its seller can retry.",
      ),
    },
  });

  registry.registerPath({
    method: "post",
    path: decisionPath("reject"),
    summary: "Reject a waiting order",
    description:
      "FINANCE or MANAGER may reject another user's order in AWAITING_FINANCE with a reason, which the seller reads in the order history. The creator cannot reject their own order even after changing roles. REJECTED is final. The ERP is not called.",
    security: [session],
    request: {
      params: orderIdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: rejectOrderBodySchema } },
      },
    },
    responses: {
      200: {
        description: "The order is rejected.",
        content: { "application/json": { schema: rejectOrderResponseSchema } },
      },
      400: badRequest,
      401: problem("A valid session is required."),
      403: problem(
        "Only FINANCE and MANAGER may reject, and neither may reject an order they created.",
      ),
      404: problem("No order has this id."),
      409: conflict(
        "The order is not waiting for finance (type order-not-awaiting-finance).",
        rejectOrderConflictSchema,
      ),
      ...unreadableBodyResponses,
      415: unsupportedBody,
      500: problem("An unexpected error occurred."),
    },
  });
}
