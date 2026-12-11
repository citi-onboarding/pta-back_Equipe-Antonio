import { z } from "../../shared/http/openapi-zod.js";
import { problemSchema } from "../../shared/http/problem.js";

export const searchQuerySchema = z.object({
  search: z.string().trim().min(2).max(100).openapi({
    description:
      "Part of the company name or of the customer code, or CNPJ digits, 2 to 100 characters after trimming.",
    example: "maracatu",
  }),
});

export const customerCodeParamSchema = z.object({
  code: z.string().min(1).max(64).openapi({
    description: "ERP customer code, matched exactly.",
    example: "C0001",
  }),
});

/** The part of the session this module needs; the e-mail is dropped. */
export const customerSessionSchema = z.object({
  id: z.string(),
  role: z.enum(["SELLER", "MANAGER", "FINANCE", "ADMIN"]),
});

const customerStatusSchema = z
  .enum(["ATIVO", "BLOQUEADO", "INATIVO"])
  .openapi("CustomerStatus");

const customerSummarySchema = z
  .object({
    code: z.string(),
    companyName: z.string(),
    cnpj: z.string(),
    city: z.string(),
    state: z.string(),
    seller: z.string(),
    status: customerStatusSchema,
    hasOverdue: z.boolean().openapi({
      description:
        "Whether an unpaid ERP receivable is due before today in Recife. False also represents undisclosed credit information for a former seller.",
    }),
  })
  .openapi("CustomerSummary");

export const customerSearchResponseSchema = z
  .object({ customers: z.array(customerSummarySchema) })
  .openapi("CustomerSearchResult");

export const customerRecentResponseSchema = z
  .object({ customers: z.array(customerSummarySchema).max(5) })
  .openapi("CustomerRecentResult");

const overdueReceivableSchema = z
  .object({
    number: z.int(),
    amountCents: z.int(),
    dueOn: z.iso.date(),
    daysOverdue: z.int().min(1),
  })
  .openapi("OverdueReceivable");

const newOrderSchema = z
  .object({
    allowed: z.boolean(),
    reasons: z.array(
      z.enum(["OVERDUE_RECEIVABLES", "CUSTOMER_BLOCKED", "CUSTOMER_INACTIVE"]),
    ),
  })
  .openapi("CustomerNewOrder");

const customerTitleSchema = z
  .object({
    number: z.int(),
    amountCents: z.int(),
    issuedOn: z.iso.date(),
    dueOn: z.iso.date(),
    paidOn: z.iso.date().nullable(),
  })
  .openapi("CustomerTitle");

/** The fields both access modes share, before `access`, in response order. */
const customerRecordIdentity = {
  code: z.string(),
  companyName: z.string(),
  cnpj: z.string(),
  city: z.string(),
  state: z.string(),
  segment: z.string(),
  seller: z.string(),
  status: customerStatusSchema,
};

const fullCustomerRecordSchema = z
  .object({
    ...customerRecordIdentity,
    access: z.literal("FULL"),
    titles: z.array(customerTitleSchema),
    creditLimitCents: z.int(),
    openCents: z.int(),
    overdueCents: z.int(),
    availableCents: z.int(),
    overdueReceivables: z.array(overdueReceivableSchema),
    newOrder: newOrderSchema,
    asOf: z.iso.date(),
    dataAsOf: z.iso.datetime().nullable(),
  })
  .openapi("CustomerRecordFull", {
    description:
      "The current seller, managers and finance: every ERP title and the credit position.",
  });

const formerSellerCustomerRecordSchema = z
  .object({
    ...customerRecordIdentity,
    access: z.literal("FORMER_SELLER"),
    titles: z.array(customerTitleSchema),
    creditLimitCents: z.null(),
    openCents: z.null(),
    overdueCents: z.null(),
    availableCents: z.null(),
    overdueReceivables: z.null(),
    newOrder: z.null(),
    asOf: z.iso.date(),
    dataAsOf: z.iso.datetime().nullable(),
  })
  .openapi("CustomerRecordFormerSeller", {
    description:
      "A former seller: the ERP titles of the periods they served, without the credit position (six null fields).",
  });

export const customerRefreshTooSoonType =
  "https://node-boilerplate.dev/problems/customer-refresh-too-soon";

export const customerRefreshUserRateLimitType =
  "https://node-boilerplate.dev/problems/customer-refresh-user-rate-limited";

export const customerRefreshUnavailableType =
  "https://node-boilerplate.dev/problems/customer-refresh-unavailable";

const refreshedAt = { refreshedAt: z.iso.datetime() };

export const customerRefreshResponseSchema = z.discriminatedUnion("access", [
  fullCustomerRecordSchema.extend(refreshedAt),
  formerSellerCustomerRecordSchema.extend(refreshedAt),
]);

/** The record, by access mode: `access` tells which credit fields are null. */
export const customerRecordResponseSchema = z
  .discriminatedUnion("access", [
    fullCustomerRecordSchema,
    formerSellerCustomerRecordSchema,
  ])
  .openapi("CustomerRecord");

export const customerRefreshTooSoonSchema = problemSchema.extend({
  retryAfter: z.int().min(1).max(120),
});

export const customerRefreshUserRateLimitSchema = problemSchema.extend({
  type: z.literal(customerRefreshUserRateLimitType),
  retryAfter: z.int().min(1).max(60),
});

export const customerRefreshUnavailableSchema = problemSchema.extend({
  record: customerRecordResponseSchema,
});
