import { z } from "../../shared/http/openapi-zod.js";

/** The detail of every answer about a PDF the daily purge already erased. */
export const purgedFileDetail = "O arquivo foi apagado depois de 90 dias";

export const triageResultSchema = z
  .object({
    id: z.uuid(),
    fileName: z.string(),
    createdAt: z.iso.datetime(),
    status: z.enum(["classified", "unreadable", "failed"]),
    documentType: z.enum(["order", "contract", "other"]).nullable(),
    reason: z.string().nullable(),
    customer: z
      .object({ code: z.string(), companyName: z.string() })
      .nullable(),
    customerOptions: z.array(
      z.object({ code: z.string(), companyName: z.string(), cnpj: z.string() }),
    ),
    observations: z.array(z.string()),
    steps: z.array(z.object({ kind: z.string(), summary: z.string() })),
    /** Only for an `other` document; absent in results stored before it. */
    forwarding: z
      .object({
        summary: z.string().nullable(),
        suggestedDestination: z.enum(["FINANCE", "MANAGER"]).nullable(),
      })
      .nullable()
      .optional(),
  })
  .openapi("DocumentTriageResult");

export const triageListResponseSchema = z
  .object({
    items: z.array(
      triageResultSchema.pick({
        id: true,
        fileName: true,
        createdAt: true,
        status: true,
        documentType: true,
        customer: true,
      }),
    ),
    page: z.int().positive(),
    totalPages: z.int().min(0),
  })
  .openapi("DocumentTriageList");

export const triagePageQuerySchema = z.object({
  // S3-43-A1: a ceiling keeps the OFFSET bounded.
  page: z.coerce.number().int().positive().max(10_000).default(1),
});

export const triageIdParamSchema = z.object({ id: z.uuid() });

export const triageSessionSchema = z.object({
  id: z.uuid(),
  role: z.enum(["SELLER", "MANAGER"]),
});

const problemType = (name: string) =>
  `https://node-boilerplate.dev/problems/${name}`;

export const orderDraftProblemTypes = {
  notOrder: problemType("document-not-order"),
  customerRequired: problemType("document-customer-required"),
  customerFixed: problemType("document-customer-fixed"),
  inProgress: problemType("order-import-in-progress"),
  linesNotFound: problemType("order-lines-not-found"),
  extractionFailed: problemType("order-extraction-failed"),
  reviewStaleItems: problemType("import-review-stale-items"),
  reviewInvalid: problemType("import-review-invalid"),
} as const;

export const orderDraftBodySchema = z
  .strictObject({ customerCode: z.string().min(1).max(64).optional() })
  .openapi("OrderDraftRequest");

export const orderImportResponseSchema = z
  .object({
    orderId: z.uuid(),
    lines: z.array(
      z.object({
        lineNumber: z.int().positive(),
        printedText: z.string().nullable(),
        productCode: z.string().nullable(),
        quantity: z.int().positive().nullable(),
        unit: z.string().nullable(),
        erpUnitPriceCents: z.int().min(0).nullable(),
        printedUnitPriceCents: z.int().min(0).nullable(),
        status: z.enum(["matched", "needs_review", "not_found"]),
        decision: z.enum(["included", "excluded"]).nullable(),
        decidedProductCode: z.string().nullable(),
      }),
    ),
    review: z
      .object({ reviewedAt: z.iso.datetime(), current: z.boolean() })
      .nullable(),
  })
  .openapi("OrderImport");

const lineNumber = z.int().positive();
const productCode = z.string().min(1).max(64);

export const importReviewBodySchema = z
  .strictObject({
    // What the screen showed: the review is refused if the order moved on.
    items: z
      .array(
        z.strictObject({ productCode, quantity: z.int().positive().max(9999) }),
      )
      .max(50),
    lines: z
      .array(
        z.discriminatedUnion("decision", [
          z.strictObject({
            lineNumber,
            decision: z.literal("included"),
            productCode,
          }),
          z.strictObject({ lineNumber, decision: z.literal("excluded") }),
        ]),
      )
      .min(1)
      .max(200),
  })
  .openapi("OrderImportReviewRequest");
export const triagePurgeResponseSchema = z
  .object({ purged: z.int().nonnegative() })
  .openapi("DocumentTriagePurgeResult");
