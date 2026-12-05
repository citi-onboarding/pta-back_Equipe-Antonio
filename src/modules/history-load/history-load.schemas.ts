import { z } from "../../shared/http/openapi-zod.js";

const MAX_ISSUES_PAGE_SIZE = 100;
const MAX_ISSUES_PAGE = 100_000;
const count = z.int().min(0);
const generation = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .openapi({
    description: "Digest of the prepared generation the run loaded.",
  });
// Length limits bound only what a caller may ask for. The responses carry
// whatever reason code and file name the preparation stored.
const reasonCode = z.string().regex(/^[a-z][a-z0-9_]*$/);
const reason = reasonCode.openapi({
  description:
    "Fixed reason code from the history preparation, such as customer_unmatched or duplicate_item.",
});
export const problemActionSchema = z.enum([
  "corrected",
  "discarded",
  "pending",
]);
const sourceFile = z.string().min(1);

export const historyLoadIssuesQuerySchema = z.object({
  file: sourceFile
    .max(200)
    .optional()
    .openapi({ description: "Exact source file name, as in the summary." }),
  type: reasonCode
    .max(64)
    .optional()
    .openapi({ description: "Exact reason code." }),
  page: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_ISSUES_PAGE)
    .default(1)
    .openapi({ description: "Page number, from 1 to 100000." }),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_ISSUES_PAGE_SIZE)
    .default(50)
    .openapi({ description: "Lines per page, from 1 to 100." }),
});

export const historyLoadReportSchema = z
  .object({
    run: z
      .object({
        id: z.int(),
        startedAt: z.iso.datetime(),
        endedAt: z.iso.datetime().nullable(),
        generation: generation.nullable(),
      })
      .nullable()
      .openapi({ description: "Null until a history load completes." }),
    files: z.array(
      z.object({
        sourceFile,
        read: count,
        loaded: count.openapi({
          description:
            "Lines loaded into the history, with or without a correction.",
        }),
        corrected: count.openapi({
          description: "Loaded lines with at least one correction.",
        }),
        discarded: count,
        pending: count,
        problems: z.array(
          z.object({
            action: problemActionSchema,
            reason,
            count: count.openapi({
              description: "Lines of this file with this action and reason.",
            }),
          }),
        ),
      }),
    ),
  })
  .openapi("HistoryLoadReport");

export const historyLoadIssueListSchema = z
  .object({
    run: z
      .object({ id: z.int(), generation: generation.nullable() })
      .nullable(),
    items: z.array(
      z.object({
        sourceFile,
        sourceLine: z.int().min(1),
        action: problemActionSchema,
        reason,
      }),
    ),
    page: z.int().min(1),
    pageSize: z.int().min(1).max(MAX_ISSUES_PAGE_SIZE),
    total: count,
  })
  .openapi("HistoryLoadIssueList");
