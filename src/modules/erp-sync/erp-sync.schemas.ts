import { z } from "../../shared/http/openapi-zod.js";
import { SCHEDULER_SECRET_HEADER } from "../../shared/http/scheduler-secret.js";

export const syncStatusResponseSchema = z
  .object({
    lastSucceededAt: z.iso.datetime().nullable(),
    lastAttemptAt: z.iso.datetime().nullable(),
    lastOutcome: z.enum(["completed", "interrupted", "failed"]).nullable(),
    lastFailureKind: z.string().nullable(),
    cooldownUntil: z.iso.datetime().nullable(),
  })
  .openapi("ErpSyncStatus");

export const syncRunResponseSchema = z
  .object({
    status: z.enum([
      "completed",
      "interrupted",
      "cooling_down",
      "already_running",
      "failed",
    ]),
    kind: z.string().optional(),
    until: z.iso.datetime().optional(),
  })
  .openapi("ErpSyncRunResult");

export const SYNC_SECRET_HEADER = SCHEDULER_SECRET_HEADER;

const MAX_RUNS_PAGE_SIZE = 100;

export const syncRunsQuerySchema = z.object({
  page: z.coerce
    .number()
    .int()
    .min(1)
    .default(1)
    .openapi({ description: "Page number, from 1." }),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_RUNS_PAGE_SIZE)
    .default(20)
    .openapi({ description: "Records per page, from 1 to 100." }),
});

const count = z.int().min(0);

export const syncRunSchema = z
  .object({
    id: z.int(),
    kind: z.enum(["erp_sync", "history_load"]),
    startedAt: z.iso.datetime(),
    endedAt: z.iso.datetime().nullable(),
    result: z.enum(["running", "completed", "interrupted", "failed"]),
    failureKind: z.string().nullable(),
    failureHttpStatus: z.int().nullable(),
    recordsSaved: z.object({
      customers: count,
      products: count,
      receivables: count,
      total: count,
    }),
    rateLimitWaits: count,
    outageRetries: count,
  })
  .openapi("ErpSyncRun");

export const syncRunListResponseSchema = z
  .object({
    items: z.array(syncRunSchema),
    page: z.int().min(1),
    pageSize: z.int().min(1).max(MAX_RUNS_PAGE_SIZE),
    total: count,
  })
  .openapi("ErpSyncRunList");
