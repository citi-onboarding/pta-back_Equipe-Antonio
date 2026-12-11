import { z } from "../../shared/http/openapi-zod.js";

const bandSchema = z.enum(["high", "medium"]);
// A repeated parameter arrives as an array, so it fails these strings.
const filterSchema = z.string().min(1).max(120);

export const churnRiskQuerySchema = z.object({
  seller: filterSchema.optional(),
  segment: filterSchema.optional(),
  band: bandSchema.optional(),
});

export const churnContactParamsSchema = z.object({
  customerCode: z.string().min(1).max(64),
});

export const churnContactResponseSchema = z.object({
  customerCode: z.string(),
  contactedAt: z.iso.datetime(),
});

export const churnContactClearedResponseSchema = z.object({
  customerCode: z.string(),
  contactedAt: z.null(),
});

export const churnRiskSessionSchema = z.object({
  id: z.string(),
  role: z.enum(["SELLER", "MANAGER"]),
});

const churnRiskCustomerSchema = z.object({
  customerCode: z.string(),
  companyName: z.string(),
  seller: z.string(),
  segment: z.string(),
  band: bandSchema,
  mainReason: z.string(),
  lastPurchaseOn: z.iso.date().nullable(),
  revenue12mCents: z.number().int(),
  contactedAt: z.iso.datetime().nullable(),
});

export const churnRiskListResponseSchema = z.object({
  asOf: z.iso.date(),
  source: z.enum(["model", "days_rule"]),
  scoredOn: z.iso.date(),
  counts: z.object({
    high: z.number().int(),
    medium: z.number().int(),
  }),
  customers: z.array(churnRiskCustomerSchema),
});

export type ChurnContact = z.output<typeof churnContactResponseSchema>;
export type ChurnContactCleared = z.output<
  typeof churnContactClearedResponseSchema
>;
export type ChurnRiskQuery = z.output<typeof churnRiskQuerySchema>;
export type ChurnRiskSession = z.output<typeof churnRiskSessionSchema>;
export type ChurnRiskCustomer = z.output<typeof churnRiskCustomerSchema>;
export type ChurnRiskList = z.output<typeof churnRiskListResponseSchema>;
