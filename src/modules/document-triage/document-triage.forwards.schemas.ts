import { z } from "../../shared/http/openapi-zod.js";

const problemType = (name: string) =>
  `https://node-boilerplate.dev/problems/${name}`;

export const forwardProblemTypes = {
  notForwardable: problemType("document-not-forwardable"),
  alreadyForwarded: problemType("document-already-forwarded"),
} as const;

export const forwardDestinationSchema = z.enum(["FINANCE", "MANAGER"]);

export const forwardBodySchema = z
  .strictObject({
    documentId: z.uuid(),
    destination: forwardDestinationSchema,
  })
  .openapi("DocumentForwardRequest");

export const forwardResponseSchema = z
  .object({
    documentId: z.uuid(),
    destination: forwardDestinationSchema,
    summary: z.string().nullable(),
    forwardedAt: z.iso.datetime(),
    forwardedBy: z.object({ role: z.enum(["SELLER", "MANAGER"]) }),
  })
  .openapi("DocumentForward");

export const forwardListQuerySchema = z.object({
  box: z.enum(["received", "sent"]),
  // S3-43-A1: a ceiling keeps the OFFSET bounded.
  page: z.coerce.number().int().positive().max(10_000).default(1),
});

export const forwardListResponseSchema = z
  .object({
    items: z.array(
      forwardResponseSchema.extend({
        fileName: z.string(),
        fileAvailable: z.boolean(),
      }),
    ),
    page: z.int().positive(),
    totalPages: z.int().min(0),
  })
  .openapi("DocumentForwardList");

export const forwardStateResponseSchema = z
  .object({
    canForward: z.boolean(),
    forward: z
      .object({
        destination: forwardDestinationSchema,
        forwardedAt: z.iso.datetime(),
      })
      .nullable(),
  })
  .openapi("DocumentForwardState");

export const forwardIdParamSchema = z.object({ documentId: z.uuid() });

export const forwardSessionSchema = z.object({
  id: z.uuid(),
  role: z.enum(["SELLER", "MANAGER", "FINANCE"]),
});
