import { z } from "../../shared/http/openapi-zod.js";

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
  })
  .openapi("CustomerSummary");

export const customerSearchResponseSchema = z
  .object({ customers: z.array(customerSummarySchema) })
  .openapi("CustomerSearchResult");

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

export const customerRecordResponseSchema = z
  .object({
    code: z.string(),
    companyName: z.string(),
    cnpj: z.string(),
    city: z.string(),
    state: z.string(),
    segment: z.string(),
    seller: z.string(),
    status: customerStatusSchema,
    access: z.enum(["FULL", "FORMER_SELLER"]),
    titles: z.array(customerTitleSchema),
    creditLimitCents: z.int().nullable(),
    openCents: z.int().nullable(),
    overdueCents: z.int().nullable(),
    availableCents: z.int().nullable(),
    overdueReceivables: z.array(overdueReceivableSchema).nullable(),
    newOrder: z.union([newOrderSchema, z.null()]),
    asOf: z.iso.date(),
  })
  .refine(
    (record) =>
      [
        record.creditLimitCents,
        record.openCents,
        record.overdueCents,
        record.availableCents,
        record.overdueReceivables,
        record.newOrder,
      ].every(
        (value) => (value === null) === (record.access === "FORMER_SELLER"),
      ),
    { message: "Credit fields must match the access mode." },
  )
  .openapi("CustomerRecord");
