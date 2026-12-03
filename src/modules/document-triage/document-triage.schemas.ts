import { z } from "../../shared/http/openapi-zod.js";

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
  page: z.coerce.number().int().positive().default(1),
});

export const triageIdParamSchema = z.object({ id: z.uuid() });

export const triageSessionSchema = z.object({
  id: z.uuid(),
  role: z.enum(["SELLER", "MANAGER"]),
});
