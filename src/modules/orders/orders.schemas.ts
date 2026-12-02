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
