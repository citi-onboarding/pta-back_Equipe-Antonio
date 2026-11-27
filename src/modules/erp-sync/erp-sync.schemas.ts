import { z } from "../../shared/http/openapi-zod.js";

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

export const SYNC_SECRET_HEADER = "X-Sync-Secret";
