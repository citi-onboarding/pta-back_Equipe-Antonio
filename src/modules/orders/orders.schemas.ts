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
    credit: orderResponseSchema.shape.credit.nullable(),
    history: z.array(statusChangeSchema),
  })
  .openapi("OrderDetail");
