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

/** The part of the session this module needs; the e-mail is dropped. */
export const orderSessionSchema = z.object({
  id: z.string(),
  role: z.enum(["SELLER", "MANAGER", "FINANCE", "ADMIN"]),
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

export const submitOrderBodySchema = z
  .strictObject({
    confirmPrices: z.boolean().optional().openapi({
      description: "Acknowledges the current Order-Price-Quote.",
    }),
  })
  .openapi("SubmitOrderRequest");

export const submitOrderAcceptedSchema = z
  .object({ status: z.literal("SENDING") })
  .openapi("SubmitOrderAccepted");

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

export const submitOrderResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("accepted") }),
  orderBlockedDetailsSchema.extend({ kind: z.literal("blocked") }),
  orderPriceChangesSchema.extend({
    kind: z.literal("prices_changed"),
    quote: z.string().regex(/^[A-Za-z0-9_-]+$/),
  }),
]);

export type SubmitOrderResult = z.infer<typeof submitOrderResultSchema>;

export const submitOrderConflictSchema = z.union([
  problemSchema
    .extend({
      type: z.literal(orderSubmitBlockedType),
      status: z.literal(409),
      ...orderBlockedDetailsSchema.shape,
    })
    .openapi("OrderSubmitBlockedProblem"),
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
]);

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
    customer: z.object({ code: z.string(), companyName: z.string() }),
    items: z.array(orderItemSchema),
    totalCents: z.int(),
    credit: z.object({
      availableCents: z.int(),
      exceedsCents: z.int().min(0),
    }),
  })
  .openapi("Order");
