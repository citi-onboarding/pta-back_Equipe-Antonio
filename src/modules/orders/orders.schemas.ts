import { problemSchema } from "../../shared/http/problem.js";
import { z } from "../../shared/http/openapi-zod.js";

export const orderStatusSchema = z
  .enum([
    "DRAFT",
    "SENDING",
    "SENT",
    "SEND_ERROR",
    "CREDIT_BLOCKED",
    "AWAITING_FINANCE",
    "APPROVED",
    "REJECTED",
  ])
  .openapi("OrderStatus");

const roleSchema = z.enum(["SELLER", "MANAGER", "FINANCE", "ADMIN"]);

const orderCustomerSchema = z.object({
  code: z.string(),
  companyName: z.string(),
});

/** The part of the session this module needs; the e-mail is dropped. */
export const orderSessionSchema = z.object({
  id: z.string(),
  role: roleSchema,
});

export const orderIdParamSchema = z.object({
  id: z.uuid().openapi({ description: "Order id." }),
});

// Strict: a price, a subtotal, a total or a discount is never accepted.
export const createOrderBodySchema = z
  .strictObject({
    customerCode: z.string().min(1).max(64).openapi({
      description: "ERP code of a customer of the signed-in seller.",
      example: "C0007",
    }),
  })
  .openapi("CreateOrderRequest");

// Strict: no price, subtotal, total or discount is ever accepted from the
// client; the server reads the price from the product table.
export const replaceItemsBodySchema = z
  .strictObject({
    items: z
      .array(
        z.strictObject({
          productCode: z.string().min(1).max(64).openapi({ example: "P00012" }),
          quantity: z.int().min(1).max(9999).openapi({ example: 40 }),
        }),
      )
      .max(50),
  })
  .openapi("ReplaceOrderItemsRequest");

export const orderPriceQuoteHeader = "Order-Price-Quote";
export const orderNotDraftType =
  "https://node-boilerplate.dev/problems/order-not-draft";
export const orderSubmissionStaleType =
  "https://node-boilerplate.dev/problems/order-submission-stale";
export const orderSubmitBlockedType =
  "https://node-boilerplate.dev/problems/order-submit-blocked";
export const orderPricesChangedType =
  "https://node-boilerplate.dev/problems/order-prices-changed";
export const orderSendFailedType =
  "https://node-boilerplate.dev/problems/order-send-failed";
export const orderBeingSentType =
  "https://node-boilerplate.dev/problems/order-being-sent";
export const orderNotRetryableType =
  "https://node-boilerplate.dev/problems/order-not-retryable";
export const orderRefusedByErpType =
  "https://node-boilerplate.dev/problems/order-refused-by-erp";
export const orderNotForwardableType =
  "https://node-boilerplate.dev/problems/order-not-forwardable";
export const orderNotAwaitingFinanceType =
  "https://node-boilerplate.dev/problems/order-not-awaiting-finance";
export const orderReviewRequiredType =
  "https://node-boilerplate.dev/problems/order-review-required";
export const importReviewRequiredType =
  "https://node-boilerplate.dev/problems/import-review-required";
export const customerNotEligibleType =
  "https://node-boilerplate.dev/problems/customer-not-eligible";

export const submitOrderBodySchema = z
  .strictObject({
    confirmPrices: z.boolean().optional().openapi({
      description: "Acknowledges the current Order-Price-Quote.",
    }),
    reviewConfirmed: z.boolean().optional().openapi({
      description:
        "The seller reviewed the lines marked for review. Required for an order not made from a PDF that has a metre item or an item marked for review; not stored. PDF orders use the stored line review instead.",
    }),
  })
  .openapi("SubmitOrderRequest");

export const submitOrderSentSchema = z
  .object({
    status: z.literal("SENT"),
    erpOrderNumber: z.int().positive(),
    valuesChanged: z.boolean().openapi({
      description:
        "True when the ERP applied other prices than the confirmed ones; the order now holds the ERP values, and the seller should be told (D67).",
    }),
  })
  .openapi("SubmitOrderSent");

// Free text kept as a history note; PostgreSQL cannot store the NUL character.
function noteText(min: number, max: number) {
  return z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((text) => !text.includes("\u0000"), "Invalid character.");
}

export const forwardOrderBodySchema = z
  .strictObject({ justification: noteText(10, 500) })
  .openapi("ForwardOrderRequest");

export const forwardOrderResponseSchema = z
  .object({ status: z.literal("AWAITING_FINANCE") })
  .openapi("OrderAwaitingFinance");

export const rejectOrderBodySchema = z
  .strictObject({ reason: noteText(10, 500) })
  .openapi("RejectOrderRequest");

export const rejectOrderResponseSchema = z
  .object({ status: z.literal("REJECTED") })
  .openapi("OrderRejected");

export const approveOrderBodySchema = z
  .strictObject({
    authorizedBy: noteText(1, 120).optional().openapi({
      description: 'Who authorized it, such as "Diretoria – fulano".',
    }),
  })
  .openapi("ApproveOrderRequest");

const financeQueueItemSchema = z
  .object({
    id: z.uuid(),
    customer: orderCustomerSchema,
    seller: z.string(),
    totalCents: z.int().nonnegative(),
    availableCents: z.int().openapi({
      description:
        "Synchronized credit limit minus unpaid receivables and other orders in transit; may be negative.",
    }),
    exceedsCents: z.int().nonnegative(),
    creditLimitCents: z.int().openapi({
      description: "Synchronized customer credit limit in cents.",
    }),
    exceedsBasisPoints: z.int().nonnegative().nullable().openapi({
      description:
        "Excess as a share of the credit limit, rounded up to basis points. Null when the limit is zero or negative.",
    }),
    withinApprovalCeiling: z.boolean().openapi({
      description:
        "Whether the synchronized figures satisfy the 20% approval ceiling.",
    }),
    justification: z.string(),
    forwardedAt: z.iso.datetime(),
  })
  .openapi("FinanceQueueItem");

export const financeQueueResponseSchema = z
  .object({ orders: z.array(financeQueueItemSchema) })
  .openapi("FinanceQueue");

// A retry takes no field; an empty object is the same as no body.
export const retryOrderBodySchema = z
  .strictObject({})
  .openapi("RetryOrderRequest");

export const orderSentResultSchema = z.object({
  kind: z.literal("sent"),
  erpOrderNumber: z.int().positive(),
  valuesChanged: z.boolean(),
});

export type OrderSentResult = z.infer<typeof orderSentResultSchema>;

// Two members, not a refinement: each one is a closed shape the OpenAPI
// union can tell apart (D48).
const orderBlockedDetailsSchema = z.object({
  reasons: z
    .array(
      z.enum([
        "CREDIT_LIMIT",
        "OVERDUE_RECEIVABLES",
        "CUSTOMER_INACTIVE",
        "CUSTOMER_BLOCKED",
      ]),
    )
    .min(1),
  credit: z.object({
    availableCents: z.int(),
    totalCents: z.int().min(0),
    exceedsCents: z.int().min(0),
  }),
});

// The ERP no longer has the customer: no credit figure exists.
const customerNotFoundDetailsSchema = z.object({
  reasons: z.array(z.literal("CUSTOMER_NOT_FOUND")).length(1),
  credit: z.null(),
});

const orderPriceChangesSchema = z.object({
  items: z.array(
    z.object({
      productCode: z.string(),
      oldUnitPriceCents: z.int().min(0),
      newUnitPriceCents: z.int().min(0),
    }),
  ),
  newTotalCents: z.int().min(0),
});

export const submitOrderResultSchema = z.union([
  orderSentResultSchema,
  orderBlockedDetailsSchema.extend({ kind: z.literal("blocked") }),
  customerNotFoundDetailsSchema.extend({ kind: z.literal("blocked") }),
  orderPriceChangesSchema.extend({
    kind: z.literal("prices_changed"),
    quote: z.string().regex(/^[A-Za-z0-9_-]+$/),
  }),
]);

export type SubmitOrderResult = z.infer<typeof submitOrderResultSchema>;

// Why the ERP recheck of a retry or an approval refuses the customer.
const recheckReasons = [
  "OVERDUE_RECEIVABLES",
  "CUSTOMER_BLOCKED",
  "CUSTOMER_INACTIVE",
  "CUSTOMER_NOT_FOUND",
] as const;

const orderBeingSentProblemSchema = problemSchema
  .extend({ type: z.literal(orderBeingSentType), status: z.literal(409) })
  .openapi("OrderBeingSentProblem");

export const retryOrderConflictSchema = z
  .union([
    orderBeingSentProblemSchema,
    problemSchema
      .extend({
        type: z.literal(orderNotRetryableType),
        status: z.literal(409),
      })
      .openapi("OrderNotRetryableProblem"),
    // D68: the retry checks the customer in the ERP again; the order stays
    // in SEND_ERROR.
    problemSchema
      .extend({
        type: z.literal(customerNotEligibleType),
        status: z.literal(409),
        reasons: z.array(z.enum(recheckReasons)).min(1),
      })
      .openapi("OrderRetryCustomerNotEligibleProblem"),
  ])
  .openapi({}, { unionPreferredType: "oneOf" });

export const orderRefusedByErpProblemSchema = problemSchema
  .extend({
    type: z.literal(orderRefusedByErpType),
    status: z.literal(422),
    // The refused products among those the portal sent; empty when unknown.
    productCodes: z.array(z.string()),
  })
  .openapi("OrderRefusedByErpProblem");

export const orderReviewRequiredProblemSchema = problemSchema
  .extend({
    type: z.literal(orderReviewRequiredType),
    status: z.literal(422),
  })
  .openapi("OrderReviewRequiredProblem");

// The members exclude each other, so the published union is a oneOf.
export const submitOrderConflictSchema = z
  .union([
    problemSchema
      .extend({
        type: z.literal(orderSubmitBlockedType),
        status: z.literal(409),
        ...orderBlockedDetailsSchema.shape,
      })
      .openapi("OrderSubmitBlockedProblem"),
    problemSchema
      .extend({
        type: z.literal(orderSubmitBlockedType),
        status: z.literal(409),
        ...customerNotFoundDetailsSchema.shape,
      })
      .openapi("OrderSubmitCustomerNotFoundProblem"),
    problemSchema
      .extend({
        type: z.literal(orderPricesChangedType),
        status: z.literal(409),
        ...orderPriceChangesSchema.shape,
      })
      .openapi("OrderPricesChangedProblem"),
    problemSchema
      .extend({
        type: z.literal(orderNotDraftType),
        status: z.literal(409),
      })
      .openapi("OrderNotDraftProblem"),
    problemSchema
      .extend({
        type: z.literal(orderSubmissionStaleType),
        status: z.literal(409),
      })
      .openapi("OrderSubmissionStaleProblem"),
    problemSchema
      .extend({
        type: z.literal(importReviewRequiredType),
        status: z.literal(409),
        reason: z.enum(["missing", "stale"]),
      })
      .openapi("OrderImportReviewRequiredProblem"),
    orderBeingSentProblemSchema,
  ])
  .openapi({}, { unionPreferredType: "oneOf" });

const orderItemSchema = z
  .object({
    productCode: z.string(),
    description: z.string(),
    unit: z.string(),
    quantity: z.int(),
    unitPriceCents: z.int(),
    subtotalCents: z.int(),
    needsReview: z.boolean(),
  })
  .openapi("OrderItem");

export const orderResponseSchema = z
  .object({
    id: z.uuid(),
    status: orderStatusSchema,
    customer: orderCustomerSchema,
    items: z.array(orderItemSchema),
    totalCents: z.int(),
    credit: z.object({
      availableCents: z.int(),
      exceedsCents: z.int().min(0),
    }),
  })
  .openapi("Order");

export const listOrdersQuerySchema = z.object({
  customer: z.string().min(1).max(64).optional().openapi({
    description: "ERP customer code, matched exactly.",
    example: "C0007",
  }),
  status: orderStatusSchema.optional(),
  seller: z.string().min(1).max(100).optional().openapi({
    description:
      "Seller code stored when the order was created, matched exactly. A portfolio transfer does not change it. Not allowed for a SELLER.",
    example: "Juliana Freitas",
  }),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});

export const orderListResponseSchema = z
  .object({
    orders: z.array(
      z.object({
        id: z.uuid(),
        customer: orderCustomerSchema,
        seller: z.string(),
        createdAt: z.iso.datetime(),
        totalCents: z.int(),
        status: orderStatusSchema,
        erpOrderNumber: z.int().nullable(),
      }),
    ),
    page: z.int().min(1),
    totalPages: z.int().min(0),
  })
  .openapi("OrderList");

// Who made a change: a name (the seller code, when the user has one) and a
// role. Never the e-mail.
const statusChangeSchema = z.object({
  fromStatus: orderStatusSchema.nullable(),
  toStatus: orderStatusSchema,
  changedBy: z.object({
    name: z.string().nullable(),
    role: roleSchema,
  }),
  changedAt: z.iso.datetime(),
  note: z.string().nullable(),
});

// Only reading differs from the order body: it has the history, and a seller
// gets no credit position for a customer outside the own portfolio.
export const orderDetailResponseSchema = z
  .object({
    ...orderResponseSchema.shape,
    credit: orderResponseSchema.shape.credit
      .extend({ source: z.enum(["erp", "synced"]) })
      .nullable(),
    canReturnToDraft: z.boolean(),
    // 8.2: "Enviado ao ERP" with the number, also after a reload.
    erpOrderNumber: z.int().positive().nullable(),
    history: z.array(statusChangeSchema),
    isOwner: z.boolean().openapi({
      description:
        "True only for the seller who created the order, while its customer is in that seller's portfolio.",
    }),
    // S2-06: the web offers send and retry by the server switch (D64).
    submissionEnabled: z.boolean().openapi({
      description:
        "True when the server delivers orders to the ERP (ERP_ORDER_WRITES is on); the same for every reader.",
    }),
  })
  .openapi("OrderDetail");

export const rejectOrderConflictSchema = problemSchema
  .extend({
    type: z.literal(orderNotAwaitingFinanceType),
    status: z.literal(409),
  })
  .openapi("OrderNotAwaitingFinanceProblem");

export const forwardOrderConflictSchema = problemSchema
  .extend({
    type: z.literal(orderNotForwardableType),
    status: z.literal(409),
  })
  .openapi("OrderNotForwardableProblem");

export const orderOverApprovalCeilingType =
  "https://node-boilerplate.dev/problems/order-over-approval-ceiling";

export const orderNotReturnableType =
  "https://node-boilerplate.dev/problems/order-not-returnable";
export const orderInErpType =
  "https://node-boilerplate.dev/problems/order-in-erp";
export const orderErpPresenceUnknownType =
  "https://node-boilerplate.dev/problems/order-erp-presence-unknown";

export const returnToDraftBodySchema = z
  .strictObject({})
  .openapi("ReturnToDraftRequest");
export const returnToDraftResponseSchema = z
  .object({ status: z.literal("DRAFT") })
  .openapi("ReturnToDraft");
export const returnToDraftConflictSchema = z
  .union([
    orderBeingSentProblemSchema,
    problemSchema.extend({
      status: z.literal(409),
      type: z.literal(orderNotReturnableType),
    }),
    problemSchema.extend({
      status: z.literal(409),
      type: z.literal(orderInErpType),
    }),
    problemSchema.extend({
      status: z.literal(409),
      type: z.literal(orderErpPresenceUnknownType),
    }),
  ])
  .openapi("ReturnToDraftConflict");
export const approveOrderConflictSchema = z
  .union([
    rejectOrderConflictSchema,
    problemSchema.extend({
      type: z.literal(orderOverApprovalCeilingType),
      status: z.literal(409),
      creditLimitCents: z.int(),
      totalCents: z.int().nonnegative(),
      exceedsCents: z.int().nonnegative(),
      exceedsBasisPoints: z.int().nonnegative().nullable(),
    }),
    orderBeingSentProblemSchema,
    // D1 and D2: the order stays AWAITING_FINANCE.
    problemSchema
      .extend({
        type: z.literal(customerNotEligibleType),
        status: z.literal(409),
        reasons: z
          .array(z.enum([...recheckReasons, "CUSTOMER_TRANSFERRED"]))
          .min(1),
      })
      .openapi("OrderApprovalCustomerNotEligibleProblem"),
  ])
  .openapi({}, { unionPreferredType: "oneOf" });
